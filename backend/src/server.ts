import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import {
  SESSION_COOKIE,
  clearSessionCookieHeader,
  createSessionToken,
  parseCookies,
  safeEqual,
  sessionCookieHeader,
  verifySessionToken,
} from "./auth.js";
import { redactSecrets, type AppConfig } from "./config.js";
import { SignalingError, type Go2rtcClient } from "./go2rtc.js";
import { StatusMonitor } from "./probe.js";

/** Pesan untuk operator; teks asli go2rtc tidak pernah diteruskan ke browser. */
const SIGNALING_MESSAGES: Record<SignalingError["reason"], string> = {
  gateway: "Gateway video (go2rtc) tidak menjawab. Periksa container go2rtc di server.",
  auth: "Kamera menolak username/password. Periksa kredensial kamera di server.",
  codec: "Format video kamera tidak didukung browser ini. Ubah encoding kamera ke H.264.",
  other: "Stream kamera belum tersedia. Periksa status kamera lalu coba lagi.",
};

export interface ServerDeps {
  config: AppConfig;
  go2rtc: Go2rtcClient;
  monitor: StatusMonitor;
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
  const { config, go2rtc, monitor } = deps;
  const secrets = [
    config.cameraPassword,
    config.dashboardPassword,
    ...config.cameras.map((c) => c.password ?? ""),
  ].filter(Boolean);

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
      req.log.error(redactSecrets(String(error), secrets));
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
    return reply.header("set-cookie", clearSessionCookieHeader()).send({ ok: true });
  });

  app.get("/api/me", async (req, reply) => {
    const user = currentUser(req);
    if (!user) return reply.code(401).send({ error: "Belum login." });
    return { username: user };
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
          redactSecrets(
            `signaling gagal untuk ${camera.id}/${kind}: ${
              error instanceof Error ? error.message : String(error)
            }`,
            secrets,
          ),
        );
        return reply
          .code(502)
          .send({ error: SIGNALING_MESSAGES[error instanceof SignalingError ? error.reason : "other"] });
      }
    },
  );

  return app;
}
