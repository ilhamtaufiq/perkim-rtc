import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import {
  SESSION_COOKIE,
  ADMIN_COOKIE,
  clearSessionCookieHeader,
  createSessionToken,
  parseCookies,
  safeEqual,
  sessionCookieHeader,
  verifySessionToken,
} from "./auth.js";
import { configSecrets, redactSecrets, type CameraConfig, type AppConfig } from "./config.js";
import { SignalingError, type Go2rtcClient } from "./go2rtc.js";
import { InventoryError, type Inventory } from "./inventory.js";
import { NvrError, WALL_TIME, type NvrClient } from "./nvr.js";
import { StatusMonitor } from "./probe.js";
import { SmartEventStore } from "./smart.js";
import { localDay } from "./uptime.js";

/** Pesan untuk operator; teks asli go2rtc tidak pernah diteruskan ke browser. */
const SIGNALING_MESSAGES: Record<SignalingError["reason"], string> = {
  gateway: "Gateway video (go2rtc) tidak menjawab. Periksa container go2rtc di server.",
  auth: "Kamera menolak username/password. Periksa kredensial kamera di server.",
  codec: "Format video kamera tidak didukung browser ini. Ubah encoding kamera ke H.264.",
  other: "Stream kamera belum tersedia. Periksa status kamera lalu coba lagi.",
};

const NVR_MESSAGES: Record<NvrError["reason"], string> = {
  unreachable: "NVR tidak menjawab. Periksa apakah NVR menyala dan NVR_HOST sudah benar.",
  auth: "NVR menolak username/password. Perbaiki di server, lalu tunggu 5 menit atau restart backend.",
  channel: "Kamera ini tidak ditemukan di NVR. Isi nomor channel NVR di Kelola kamera.",
  other: "NVR gagal memproses permintaan. Coba lagi sebentar.",
};

const ADMIN_TTL_SECONDS = 30 * 60;

export interface ServerDeps {
  config: AppConfig;
  go2rtc: Go2rtcClient;
  monitor: StatusMonitor;
  inventory: Inventory;
  nvr: NvrClient | null;
  smartEvents?: SmartEventStore;
  logger?: boolean;
}

/** Rate limiter sederhana per IP (in-memory, cukup untuk satu instance LAN). */
class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxHits: number,
    private readonly windowMs: number,
  ) {}

  allow(key: string, now: number = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    // Buang IP yang sudah tidak aktif agar map tidak tumbuh terus.
    if (this.hits.size > 500) {
      for (const [ip, times] of this.hits) {
        if ((times.at(-1) ?? 0) <= cutoff) this.hits.delete(ip);
      }
    }
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length >= this.maxHits) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}

export function buildApp(deps: ServerDeps): FastifyInstance {
  const { config, go2rtc, monitor, inventory, nvr } = deps;
  const smartEvents = deps.smartEvents ?? new SmartEventStore(null, config.smartEventsMax);
  const redact = (text: string) => redactSecrets(text, configSecrets(config));

  const app = Fastify({
    logger: deps.logger ?? true,
    bodyLimit: 256 * 1024,
    // Di belakang Caddy; IP klien asli dari X-Forwarded-For untuk rate limit.
    trustProxy: true,
  });

  // SDP offer dikirim sebagai text/plain atau application/sdp.
  app.addContentTypeParser(
    ["application/sdp", "text/plain"],
    { parseAs: "string" },
    (_req, body, done) => done(null, body),
  );

  const loginLimiter = new RateLimiter(10, 5 * 60 * 1000);
  const adminLimiter = new RateLimiter(10, 5 * 60 * 1000);
  const apiLimiter = new RateLimiter(600, 60 * 1000);

  app.addHook("onRequest", async (req, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    reply.header("cache-control", "no-store");
    if (req.url.startsWith("/api/") && !apiLimiter.allow(req.ip)) {
      return reply.code(429).send({ error: "Terlalu banyak permintaan, coba lagi sebentar." });
    }
  });

  app.setErrorHandler((error, req, reply) => {
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) {
      req.log.error(redact(String(error)));
      return reply.code(500).send({ error: "Terjadi kesalahan di server." });
    }
    return reply.code(status).send({ error: "Permintaan tidak valid." });
  });

  function currentUser(req: FastifyRequest): string | null {
    const cookies = parseCookies(req.headers.cookie);
    const payload = verifySessionToken(cookies[SESSION_COOKIE], config.sessionSecret);
    if (!payload || payload.sub !== config.dashboardUsername) return null;
    return payload.sub;
  }

  async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
    if (currentUser(req)) return true;
    await reply.code(401).send({ error: "Belum login." });
    return false;
  }

  // Healthcheck container: tanpa auth, tanpa informasi sensitif.
  app.get("/healthz", async () => ({ status: "ok" }));

  app.post("/api/login", async (req, reply) => {
    if (!loginLimiter.allow(req.ip)) {
      return reply
        .code(429)
        .send({ error: "Terlalu banyak percobaan login. Tunggu beberapa menit." });
    }
    const body = (req.body ?? {}) as { username?: unknown; password?: unknown };
    const username = typeof body.username === "string" ? body.username : "";
    const password = typeof body.password === "string" ? body.password : "";
    const ok =
      safeEqual(username, config.dashboardUsername) &&
      safeEqual(password, config.dashboardPassword);
    if (!ok) {
      return reply.code(401).send({ error: "Username atau password salah." });
    }
    const token = createSessionToken(
      config.dashboardUsername,
      config.sessionSecret,
      config.sessionTtlSeconds,
    );
    return reply
      .header("set-cookie", sessionCookieHeader(token, config.sessionTtlSeconds))
      .send({ username: config.dashboardUsername });
  });

  app.post("/api/logout", async (_req, reply) => {
    return reply
      .header("set-cookie", [clearSessionCookieHeader(), clearSessionCookieHeader(ADMIN_COOKIE)])
      .send({ ok: true });
  });

  app.get("/api/me", async (req, reply) => {
    const user = currentUser(req);
    if (!user) return reply.code(401).send({ error: "Belum login." });
    return {
      username: user,
      playback: nvr !== null,
      smart: { frigate: config.frigateMqtt !== null, isapi: config.smartIsapi },
    };
  });

  // Daftar kamera + status. TIDAK PERNAH menyertakan username/password/URL RTSP.
  app.get("/api/cameras", async (req, reply) => {
    if (!(await requireAuth(req, reply))) return;
    return {
      cameras: config.cameras
        .filter((camera) => camera.enabled)
        .map((camera) => {
          const info = monitor.get(camera.id);
          return {
            id: camera.id,
            name: camera.name,
            group: camera.group,
            ip: camera.ip,
            status: info.status,
            checkedAt: info.checkedAt,
            latencyMs: info.latencyMs,
            since: info.since,
            revision: inventory.revision(camera.id),
          };
        }),
    };
  });

  // Riwayat gangguan, terbaru lebih dulu. Kamera nonaktif/terhapus disaring.
  app.get<{ Querystring: { limit?: string } }>("/api/events", async (req, reply) => {
    if (!(await requireAuth(req, reply))) return;
    const limit = req.query.limit === undefined ? 200 : Number(req.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      return reply.code(400).send({ error: "Parameter limit harus 1-1000." });
    }
    const names = new Map(config.cameras.filter((c) => c.enabled).map((c) => [c.id, c.name]));
    return {
      events: monitor.events
        .list(1000)
        .filter((event) => names.has(event.cameraId))
        .slice(0, limit)
        .map((event) => ({ ...event, cameraName: names.get(event.cameraId) })),
    };
  });

  // Kejadian smart detection (Frigate/ISAPI), terbaru lebih dulu.
  app.get<{ Querystring: { limit?: string } }>("/api/smart-events", async (req, reply) => {
    if (!(await requireAuth(req, reply))) return;
    const limit = req.query.limit === undefined ? 100 : Number(req.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      return reply.code(400).send({ error: "Parameter limit harus 1-1000." });
    }
    const names = new Map(config.cameras.filter((c) => c.enabled).map((c) => [c.id, c.name]));
    return {
      enabled: { frigate: config.frigateMqtt !== null, isapi: config.smartIsapi },
      events: smartEvents
        .list(1000)
        .filter((event) => names.has(event.cameraId))
        .slice(0, limit)
        .map((event) => ({ ...event, cameraName: names.get(event.cameraId) })),
    };
  });

  app.get("/api/smart-events/summary", async (req, reply) => {
    if (!(await requireAuth(req, reply))) return;
    const enabled = config.cameras.filter((c) => c.enabled);
    const names = new Map(enabled.map((c) => [c.id, c.name]));
    return {
      enabled: { frigate: config.frigateMqtt !== null, isapi: config.smartIsapi },
      cameras: smartEvents
        .summary(enabled.map((c) => c.id))
        .map((row) => ({ ...row, cameraName: names.get(row.cameraId) })),
    };
  });

  /**
   * Signaling WebRTC (WHEP-style): browser POST SDP offer,
   * backend meneruskan ke go2rtc di jaringan internal Docker.
   * API go2rtc sendiri tidak pernah diekspos ke LAN/browser.
   */
  app.post<{ Params: { id: string }; Querystring: { stream?: string } }>(
    "/api/cameras/:id/webrtc",
    async (req, reply) => {
      if (!(await requireAuth(req, reply))) return;

      const kind = req.query.stream ?? "sub";
      if (kind !== "sub" && kind !== "main") {
        return reply.code(400).send({ error: 'Parameter stream harus "sub" atau "main".' });
      }
      const camera = config.cameras.find((c) => c.id === req.params.id && c.enabled);
      if (!camera) {
        return reply.code(404).send({ error: "Kamera tidak ditemukan." });
      }
      const offer = typeof req.body === "string" ? req.body : "";
      if (!offer.startsWith("v=0") || offer.length > 128 * 1024) {
        return reply.code(400).send({ error: "SDP offer tidak valid." });
      }

      try {
        const answer = await go2rtc.exchangeSdp(camera, kind, offer);
        return reply.type("application/sdp").send(answer);
      } catch (error) {
        req.log.warn(
          redact(
            `signaling gagal untuk ${camera.id}/${kind}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
        );
        return reply
          .code(502)
          .send({ error: SIGNALING_MESSAGES[error instanceof SignalingError ? error.reason : "other"] });
      }
    },
  );

  // --- Laporan ketersediaan ---

  app.get<{ Querystring: { month?: string } }>("/api/report", async (req, reply) => {
    if (!(await requireAuth(req, reply))) return;
    const month = req.query.month ?? localDay(new Date()).slice(0, 7);
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) {
      return reply.code(400).send({ error: "Bulan harus berformat YYYY-MM." });
    }
    return monitor.uptime.report(month, config.cameras.filter((c) => c.enabled));
  });

  // --- Rekaman NVR ---

  /** Kamera + klien NVR, atau null setelah mengirim respons galat. */
  async function playbackTarget(req: FastifyRequest, reply: FastifyReply, id: string) {
    if (!(await requireAuth(req, reply))) return null;
    if (!nvr) {
      await reply.code(404).send({ error: "NVR belum diatur di server (NVR_HOST)." });
      return null;
    }
    const camera = config.cameras.find((c) => c.id === id && c.enabled);
    if (!camera) {
      await reply.code(404).send({ error: "Kamera tidak ditemukan." });
      return null;
    }
    return { nvr, camera };
  }

  function sendPlaybackError(req: FastifyRequest, reply: FastifyReply, error: unknown) {
    req.log.warn(redact(`rekaman gagal: ${error instanceof Error ? error.message : String(error)}`));
    let message = NVR_MESSAGES.other;
    if (error instanceof NvrError) message = NVR_MESSAGES[error.reason];
    else if (error instanceof SignalingError) {
      if (error.reason === "auth") message = NVR_MESSAGES.auth;
      else if (error.reason === "other") message = "Rekaman pada waktu ini tidak bisa diputar.";
      else message = SIGNALING_MESSAGES[error.reason];
    }
    return reply.code(502).send({ error: message });
  }

  app.get<{ Params: { id: string }; Querystring: { date?: string } }>(
    "/api/cameras/:id/recordings",
    async (req, reply) => {
      const target = await playbackTarget(req, reply, req.params.id);
      if (!target) return reply;
      const date = req.query.date ?? "";
      if (!WALL_TIME.test(`${date}T00:00:00`)) {
        return reply.code(400).send({ error: "Tanggal harus berformat YYYY-MM-DD." });
      }
      try {
        return { segments: await target.nvr.search(target.camera, date) };
      } catch (error) {
        return sendPlaybackError(req, reply, error);
      }
    },
  );

  app.post<{ Params: { id: string }; Querystring: { start?: string; end?: string } }>(
    "/api/cameras/:id/playback",
    async (req, reply) => {
      const target = await playbackTarget(req, reply, req.params.id);
      if (!target) return reply;
      const { start = "", end = "" } = req.query;
      if (!WALL_TIME.test(start) || !WALL_TIME.test(end) || start >= end) {
        return reply.code(400).send({ error: "Rentang waktu rekaman tidak valid." });
      }
      const offer = typeof req.body === "string" ? req.body : "";
      if (!offer.startsWith("v=0") || offer.length > 128 * 1024) {
        return reply.code(400).send({ error: "SDP offer tidak valid." });
      }
      try {
        const url = await target.nvr.playbackUrl(target.camera, start, end);
        return reply.type("application/sdp").send(await go2rtc.exchangeOnce(url, offer));
      } catch (error) {
        return sendPlaybackError(req, reply, error);
      }
    },
  );

  // --- Kelola kamera ---
  // Butuh password admin terpisah: orang yang bisa mengganti IP kamera bisa
  // mengarahkan kredensial kamera ke perangkat miliknya.

  const adminEnabled = config.adminPassword !== "" && inventory.writable;
  // Password admin ikut menjadi kunci, agar pemegang password dashboard tidak
  // bisa memalsukan token saat SESSION_SECRET diturunkan dari password itu.
  const adminSecret = `${config.sessionSecret}:admin:${config.adminPassword}`;

  const isAdmin = (req: FastifyRequest): boolean =>
    adminEnabled &&
    currentUser(req) !== null &&
    verifySessionToken(parseCookies(req.headers.cookie)[ADMIN_COOKIE], adminSecret) !== null;

  async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
    if (!(await requireAuth(req, reply))) return false;
    if (isAdmin(req)) return true;
    await reply.code(403).send({ error: "Buka kunci dengan password admin terlebih dahulu." });
    return false;
  }

  app.get("/api/admin", async (req, reply) => {
    if (!(await requireAuth(req, reply))) return;
    return { enabled: adminEnabled, unlocked: isAdmin(req) };
  });

  app.post("/api/admin/unlock", async (req, reply) => {
    if (!(await requireAuth(req, reply))) return;
    if (!adminEnabled) {
      return reply.code(404).send({ error: "ADMIN_PASSWORD belum diatur di server." });
    }
    if (!adminLimiter.allow(req.ip)) {
      return reply.code(429).send({ error: "Terlalu banyak percobaan. Tunggu beberapa menit." });
    }
    const password = (req.body as { password?: unknown } | null)?.password;
    if (typeof password !== "string" || !safeEqual(password, config.adminPassword)) {
      return reply.code(403).send({ error: "Password admin salah." });
    }
    const token = createSessionToken("admin", adminSecret, ADMIN_TTL_SECONDS);
    return reply
      .header("set-cookie", sessionCookieHeader(token, ADMIN_TTL_SECONDS, ADMIN_COOKIE))
      .send({ ok: true });
  });

  app.post("/api/admin/lock", async (_req, reply) =>
    reply.header("set-cookie", clearSessionCookieHeader(ADMIN_COOKIE)).send({ ok: true }),
  );

  /** Password tidak pernah dikirim balik; cukup ada/tidaknya. */
  const adminView = ({ password, ...camera }: CameraConfig) => ({
    ...camera,
    hasPassword: password !== undefined,
  });
  const listForAdmin = () => ({ cameras: config.cameras.map(adminView) });

  app.get("/api/admin/cameras", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    return listForAdmin();
  });

  /** Jalankan perubahan inventaris, lalu terapkan ke monitor dan go2rtc. */
  async function change(req: FastifyRequest, reply: FastifyReply, action: () => string | null) {
    let id: string | null;
    try {
      id = action();
    } catch (error) {
      if (error instanceof InventoryError) return reply.code(400).send({ error: error.message });
      req.log.error(redact(`inventaris gagal disimpan: ${String(error)}`));
      return reply.code(500).send({ error: "Perubahan gagal disimpan di server." });
    }
    if (id) {
      monitor.reset(id);
      void monitor.probeAll();
      try {
        await go2rtc.syncCamera(id, inventory.find(id));
      } catch (error) {
        req.log.warn(redact(`sinkronisasi ${id} ke go2rtc gagal: ${(error as Error).message}`));
        return { ...listForAdmin(), warning: "Tersimpan, tetapi gateway video belum menerima perubahan. Restart go2rtc bila gambar tidak muncul." };
      }
    }
    return listForAdmin();
  }

  app.post("/api/admin/cameras", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    const usedIds = monitor.events.list(1000).map((event) => event.cameraId);
    return change(req, reply, () => inventory.add(req.body, usedIds).id);
  });

  app.put("/api/admin/order", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    return change(req, reply, () => {
      inventory.reorder((req.body as { ids?: unknown } | null)?.ids);
      return null;
    });
  });

  app.put<{ Params: { id: string } }>("/api/admin/cameras/:id", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    return change(req, reply, () => inventory.update(req.params.id, req.body).id);
  });

  app.delete<{ Params: { id: string } }>("/api/admin/cameras/:id", async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return;
    return change(req, reply, () => {
      inventory.remove(req.params.id);
      return req.params.id;
    });
  });

  return app;
}
