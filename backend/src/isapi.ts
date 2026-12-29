import type { CameraConfig } from "./config.js";
import { digestHeader } from "./nvr.js";
import { normalizeLabel, type SmartEventInput, type SmartEventStore } from "./smart.js";

/**
 * Ingest smart event bawaan kamera Hikvision lewat ISAPI alert stream.
 * Hanya membaca: tidak mengubah konfigurasi kamera, tidak menebak kredensial.
 * Kredensial memakai akun kamera yang sudah ada di env/inventaris.
 */

export interface IsapiParsedEvent {
  /** "active" saat kejadian mulai, "inactive" saat selesai. */
  state: "active" | "inactive";
  label: string;
  zones: string[];
  at: string;
  /** Kunci pasangan active/inactive untuk kamera+jenis+zona yang sama. */
  key: string;
}

const xmlText = (xml: string, tag: string) =>
  new RegExp(`<${tag}(?:\\s[^>]*)?>\\s*([^<]*?)\\s*</${tag}>`, "i").exec(xml)?.[1]?.trim() ?? null;

/** Jenis event ISAPI yang diteruskan; heartbeat dan sejenisnya diabaikan. */
const EVENT_LABELS: Record<string, string> = {
  vmd: "motion",
  motiondetection: "motion",
  linedetection: "line-crossing",
  fielddetection: "intrusion",
  regionentrance: "intrusion",
  regionexiting: "intrusion",
  loitering: "intrusion",
  unattendedbaggage: "intrusion",
  attendedbaggage: "intrusion",
  facedetection: "face",
  peoplecounting: "person",
  vehicle: "vehicle",
  vehicledetection: "vehicle",
};

/**
 * Parse satu blok <EventNotificationAlert> dari alert stream.
 * Target AcuSense (human/vehicle) mengalahkan label jenis event bila ada.
 */
export function parseIsapiEvent(xml: string, cameraId: string, now = new Date()): IsapiParsedEvent | null {
  const eventType = (xmlText(xml, "eventType") ?? "").toLowerCase().replace(/[\s_-]+/g, "");
  const baseLabel = EVENT_LABELS[eventType];
  if (!baseLabel) return null;
  const stateRaw = (xmlText(xml, "eventState") ?? "active").toLowerCase();
  const state = stateRaw === "inactive" ? "inactive" : "active";

  const target =
    xmlText(xml, "targetType") ??
    xmlText(xml, "detectionTarget") ??
    (/human|person/i.test(xmlText(xml, "eventDescription") ?? "")
      ? "human"
      : /vehicle|car/i.test(xmlText(xml, "eventDescription") ?? "")
        ? "vehicle"
        : null);
  const label = target ? normalizeLabel(target) : baseLabel;

  const regionId = xmlText(xml, "regionID") ?? xmlText(xml, "RegionID");
  const regionName = xmlText(xml, "regionName");
  const zones = regionName
    ? [regionName.slice(0, 60)]
    : regionId
      ? [`zona-${regionId.slice(0, 20)}`]
      : [];

  const dateTime = xmlText(xml, "dateTime");
  const parsedAt = dateTime ? Date.parse(dateTime) : NaN;
  const at = Number.isNaN(parsedAt) ? now.toISOString() : new Date(parsedAt).toISOString();

  return {
    state,
    label,
    zones,
    at,
    key: `${cameraId}:${eventType}:${zones.join(",")}:${label}`,
  };
}

/** Potong blok EventNotificationAlert lengkap dari buffer stream multipart. */
export function extractAlertBlocks(buffer: string): { blocks: string[]; rest: string } {
  const blocks: string[] = [];
  let rest = buffer;
  for (;;) {
    const start = rest.search(/<EventNotificationAlert[\s>]/i);
    if (start < 0) {
      // Simpan ekor buffer agar tag yang terpotong antar-chunk tidak hilang.
      return { blocks, rest: rest.slice(-64) };
    }
    const endTag = "</EventNotificationAlert>";
    const end = rest.toLowerCase().indexOf(endTag.toLowerCase(), start);
    if (end < 0) return { blocks, rest: rest.slice(start) };
    blocks.push(rest.slice(start, end + endTag.length));
    rest = rest.slice(end + endTag.length);
  }
}

export interface IsapiOptions {
  httpPort: number;
  username: string;
  password: string;
  log?: (message: string) => void;
  fetchFn?: typeof fetch;
}

const AUTH_COOLDOWN_MS = 5 * 60_000;
const MAX_BACKOFF_MS = 60_000;

/**
 * Satu koneksi alert stream per kamera, reconnect exponential backoff.
 * Bila auth ditolak, berhenti 5 menit agar akun kamera tidak terkunci.
 */
export class IsapiAlertIngestor {
  private stopped = false;
  private controller: AbortController | null = null;
  private readonly open = new Map<string, string>();
  private readonly log: (message: string) => void;
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly camera: CameraConfig,
    private readonly store: SmartEventStore,
    private readonly options: IsapiOptions,
  ) {
    this.log = options.log ?? (() => {});
    this.fetchFn = options.fetchFn ?? fetch;
  }

  start(): void {
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    this.controller?.abort();
  }

  private async loop(): Promise<void> {
    let backoff = 1_000;
    while (!this.stopped) {
      try {
        await this.connectOnce();
        backoff = 1_000;
      } catch (error) {
        if (this.stopped) return;
        const auth = error instanceof Error && error.message === "auth";
        const wait = auth ? AUTH_COOLDOWN_MS : backoff;
        this.log(
          `ISAPI ${this.camera.id}: ${auth ? "kredensial ditolak, berhenti 5 menit" : "koneksi terputus"}, ` +
            `coba lagi dalam ${Math.round(wait / 1000)} detik`,
        );
        backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
        await sleep(wait, () => this.stopped);
      }
    }
  }

  private async connectOnce(): Promise<void> {
    const path = "/ISAPI/Event/notification/alertStream";
    const url = `http://${this.camera.ip}:${this.options.httpPort}${path}`;
    const username = this.camera.username ?? this.options.username;
    const password = this.camera.password ?? this.options.password;
    this.controller = new AbortController();
    const send = (authorization?: string) =>
      this.fetchFn(url, {
        headers: authorization ? { authorization } : {},
        redirect: "error",
        signal: this.controller!.signal,
      });

    let response = await send();
    if (response.status === 401) {
      const challenge = response.headers.get("www-authenticate") ?? "";
      await response.body?.cancel().catch(() => undefined);
      // Hanya Digest: Basic akan mengirim password kamera tanpa enkripsi.
      if (!/digest/i.test(challenge)) throw new Error("auth");
      const digest = challenge.slice(challenge.search(/digest/i));
      response = await send(digestHeader(digest, "GET", path, username, password));
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error("auth");
      }
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`http-${response.status}`);
    }
    this.log(`ISAPI ${this.camera.id}: alert stream tersambung`);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        // Cegah buffer tumbuh tanpa batas dari stream yang tidak wajar.
        if (buffer.length > 1_000_000) buffer = buffer.slice(-100_000);
        const extracted = extractAlertBlocks(buffer);
        buffer = extracted.rest;
        for (const block of extracted.blocks) this.handle(block);
      }
    } finally {
      reader.releaseLock();
    }
  }

  private handle(xml: string): void {
    const parsed = parseIsapiEvent(xml, this.camera.id);
    if (!parsed) return;
    if (parsed.state === "active") {
      const externalId = `${parsed.key}:${parsed.at}`;
      this.open.set(parsed.key, externalId);
      const input: SmartEventInput = {
        cameraId: this.camera.id,
        source: "isapi",
        externalId,
        label: parsed.label,
        zones: parsed.zones,
        score: null,
        startedAt: parsed.at,
        endedAt: null,
      };
      this.store.upsert(input);
    } else {
      const externalId = this.open.get(parsed.key);
      this.open.delete(parsed.key);
      if (!externalId) return;
      this.store.upsert({
        cameraId: this.camera.id,
        source: "isapi",
        externalId,
        label: parsed.label,
        zones: parsed.zones,
        score: null,
        startedAt: parsed.at,
        endedAt: parsed.at,
      });
    }
  }
}

/** Kelola ingestor per kamera; reconcile mengikuti perubahan inventaris. */
export class IsapiManager {
  private readonly ingestors = new Map<string, { signature: string; ingestor: IsapiAlertIngestor }>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly cameras: () => CameraConfig[],
    private readonly store: SmartEventStore,
    private readonly options: IsapiOptions,
  ) {}

  start(): void {
    this.reconcile();
    this.timer = setInterval(() => this.reconcile(), 30_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    for (const { ingestor } of this.ingestors.values()) ingestor.stop();
    this.ingestors.clear();
  }

  private reconcile(): void {
    const wanted = new Map(
      this.cameras()
        .filter((c) => c.enabled)
        .map((c) => [c.id, c]),
    );
    for (const [id, entry] of this.ingestors) {
      const camera = wanted.get(id);
      const signature = camera ? `${camera.ip}:${camera.username ?? ""}` : "";
      if (!camera || signature !== entry.signature) {
        entry.ingestor.stop();
        this.ingestors.delete(id);
      }
    }
    for (const camera of wanted.values()) {
      if (!this.ingestors.has(camera.id)) {
        const ingestor = new IsapiAlertIngestor(camera, this.store, this.options);
        this.ingestors.set(camera.id, {
          signature: `${camera.ip}:${camera.username ?? ""}`,
          ingestor,
        });
        ingestor.start();
      }
    }
  }
}

function sleep(ms: number, cancelled: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      if (cancelled() || Date.now() - started >= ms) resolve();
      else setTimeout(tick, Math.min(500, ms));
    };
    tick();
  });
}
