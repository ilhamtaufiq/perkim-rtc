import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { CameraConfig } from "./config.js";

export interface NvrConfig {
  host: string;
  httpPort: number;
  rtspPort: number;
  username: string;
  password: string;
}

export class NvrError extends Error {
  constructor(
    message: string,
    readonly reason: "unreachable" | "auth" | "channel" | "other",
  ) {
    super(message);
  }
}

/** Potongan rekaman. Waktu dinding NVR, "YYYY-MM-DDTHH:MM:SS" tanpa zona. */
export interface Segment {
  start: string;
  end: string;
}

export const WALL_TIME = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;

const PAGE_SIZE = 40;
const MAX_PAGES = 50;
const CHANNEL_CACHE_MS = 10 * 60_000;
/** Setelah login ditolak, berhenti mencoba sebentar agar akun NVR tidak terkunci. */
const AUTH_COOLDOWN_MS = 5 * 60_000;

const md5 = (text: string) => createHash("md5").update(text).digest("hex");
const xmlText = (xml: string, tag: string) =>
  new RegExp(`<${tag}(?:\\s[^>]*)?>\\s*([^<]*?)\\s*</${tag}>`).exec(xml)?.[1] ?? null;
const xmlBlocks = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]);

/** Header Authorization untuk HTTP Digest (RFC 2617, MD5). */
export function digestHeader(
  challenge: string,
  method: string,
  uri: string,
  username: string,
  password: string,
  cnonce = randomBytes(8).toString("hex"),
): string {
  const param = (name: string) =>
    new RegExp(`(?:^|[\\s,])${name}=(?:"([^"]*)"|([^\\s,]+))`, "i").exec(challenge)?.slice(1).find(Boolean) ?? "";
  const realm = param("realm");
  const nonce = param("nonce");
  const opaque = param("opaque");
  const qop = param("qop").split(",").map((q) => q.trim()).includes("auth") ? "auth" : "";
  const ha1 = md5(`${username}:${realm}:${password}`);
  const ha2 = md5(`${method}:${uri}`);
  const response = qop
    ? md5(`${ha1}:${nonce}:00000001:${cnonce}:${qop}:${ha2}`)
    : md5(`${ha1}:${nonce}:${ha2}`);
  return (
    `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}"` +
    (qop ? `, qop=${qop}, nc=00000001, cnonce="${cnonce}"` : "") +
    (opaque ? `, opaque="${opaque}"` : "")
  );
}

/** Pencarian rekaman di NVR Hikvision lewat ISAPI. */
export class NvrClient {
  private channels: { at: number; byIp: Map<string, number> } | null = null;
  private authRejectedAt = -Infinity;

  constructor(
    private readonly config: NvrConfig,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private async request(method: "GET" | "POST", path: string, body?: string): Promise<string> {
    const refused = () => new NvrError("NVR menolak username/password", "auth");
    if (Date.now() - this.authRejectedAt < AUTH_COOLDOWN_MS) throw refused();
    const send = async (authorization?: string) => {
      try {
        return await this.fetchFn(`http://${this.config.host}:${this.config.httpPort}${path}`, {
          method,
          body,
          redirect: "error",
          headers: {
            ...(body ? { "content-type": "application/xml" } : {}),
            ...(authorization ? { authorization } : {}),
          },
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        throw new NvrError(`NVR tidak terjangkau: ${(error as Error).message}`, "unreachable");
      }
    };
    let response = await send();
    if (response.status === 401) {
      const challenge = response.headers.get("www-authenticate") ?? "";
      await response.body?.cancel();
      // Hanya Digest: Basic akan mengirim password NVR tanpa enkripsi.
      if (!/digest/i.test(challenge)) throw new NvrError("NVR tidak menawarkan Digest auth", "auth");
      const { username, password } = this.config;
      const digest = challenge.slice(challenge.search(/digest/i));
      response = await send(digestHeader(digest, method, path, username, password));
      if (response.status === 401 || response.status === 403) {
        this.authRejectedAt = Date.now();
        throw refused();
      }
    }
    const text = await response.text();
    if (!response.ok) throw new NvrError(`NVR menjawab HTTP ${response.status} untuk ${path}`, "other");
    return text;
  }

  /** Nomor channel NVR: isian manual, atau dicocokkan lewat IP kamera. */
  async channelFor(camera: CameraConfig): Promise<number> {
    if (camera.nvrChannel) return camera.nvrChannel;
    if (!this.channels || Date.now() - this.channels.at > CHANNEL_CACHE_MS) {
      const xml = await this.request("GET", "/ISAPI/ContentMgmt/InputProxy/channels");
      const byIp = new Map<string, number>();
      for (const block of xmlBlocks(xml, "InputProxyChannel")) {
        const ip = xmlText(block, "ipAddress");
        const id = Number(xmlText(block, "id"));
        if (ip && Number.isInteger(id) && id > 0) byIp.set(ip, id);
      }
      this.channels = { at: Date.now(), byIp };
    }
    const channel = this.channels.byIp.get(camera.ip);
    if (!channel) throw new NvrError(`IP ${camera.ip} tidak terdaftar di NVR`, "channel");
    return channel;
  }

  /** Rekaman pada satu tanggal, dipotong ke 00:00:00–23:59:59 dan digabung bila bersambung. */
  async search(camera: CameraConfig, date: string): Promise<Segment[]> {
    const trackId = (await this.channelFor(camera)) * 100 + 1;
    const dayStart = `${date}T00:00:00`;
    const dayEnd = `${date}T23:59:59`;
    const searchId = randomUUID().toUpperCase();
    const found: Segment[] = [];
    for (let page = 0, position = 0; page < MAX_PAGES; page += 1) {
      // "searchResultPostion" memang ejaan resmi ISAPI Hikvision.
      const xml = await this.request(
        "POST",
        "/ISAPI/ContentMgmt/search",
        `<?xml version="1.0" encoding="utf-8"?><CMSearchDescription><searchID>${searchId}</searchID>` +
          `<trackList><trackID>${trackId}</trackID></trackList><timeSpanList><timeSpan>` +
          `<startTime>${dayStart}Z</startTime><endTime>${dayEnd}Z</endTime></timeSpan></timeSpanList>` +
          `<maxResults>${PAGE_SIZE}</maxResults><searchResultPostion>${position}</searchResultPostion>` +
          `<metadataList><metadataDescriptor>//recordType.meta.std-cgi.com</metadataDescriptor></metadataList>` +
          `</CMSearchDescription>`,
      );
      const items = xmlBlocks(xml, "searchMatchItem");
      for (const item of items) {
        const start = xmlText(item, "startTime")?.slice(0, 19) ?? "";
        const end = xmlText(item, "endTime")?.slice(0, 19) ?? "";
        if (WALL_TIME.test(start) && WALL_TIME.test(end)) found.push({ start, end });
      }
      if (items.length === 0 || xmlText(xml, "responseStatusStrg") !== "MORE") break;
      position += items.length;
    }
    return mergeSegments(found, dayStart, dayEnd);
  }

  /** URL RTSP rekaman. RAHASIA: memuat kredensial NVR. */
  async playbackUrl(camera: CameraConfig, start: string, end: string): Promise<string> {
    const { host, rtspPort, username, password } = this.config;
    const compact = (time: string) => `${time.replace(/[-:]/g, "")}Z`;
    return (
      `rtsp://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${rtspPort}` +
      `/Streaming/tracks/${(await this.channelFor(camera)) * 100 + 1}` +
      `?starttime=${compact(start)}&endtime=${compact(end)}`
    );
  }
}

/** Format ISO tanpa zona bisa dibandingkan sebagai teks. */
export function mergeSegments(segments: Segment[], min: string, max: string): Segment[] {
  const clipped = segments
    .map((s) => ({ start: s.start < min ? min : s.start, end: s.end > max ? max : s.end }))
    .filter((s) => s.start < s.end)
    .sort((a, b) => (a.start < b.start ? -1 : 1));
  const merged: Segment[] = [];
  const seconds = (time: string) => Date.parse(`${time}Z`) / 1000;
  for (const segment of clipped) {
    const last = merged.at(-1);
    // NVR memecah rekaman menjadi file; jeda beberapa detik bukan celah.
    if (last && seconds(segment.start) - seconds(last.end) <= 5) {
      if (segment.end > last.end) last.end = segment.end;
    } else merged.push(segment);
  }
  return merged;
}
