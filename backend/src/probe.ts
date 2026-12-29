import { connect } from "node:net";
import type { CameraConfig } from "./config.js";
import { EventLog } from "./events.js";
import { UptimeLog } from "./uptime.js";

export type CameraStatus = "online" | "offline" | "unknown";

export interface CameraStatusInfo {
  status: CameraStatus;
  /** ISO timestamp probe terakhir, null bila belum pernah. */
  checkedAt: string | null;
  /** Latensi TCP connect terakhir dalam ms, null bila offline/belum. */
  latencyMs: number | null;
  /** ISO timestamp sejak status ini berlaku, null bila belum diketahui. */
  since: string | null;
}

const UNKNOWN: CameraStatusInfo = {
  status: "unknown",
  checkedAt: null,
  latencyMs: null,
  since: null,
};

/** Probe gagal berturut-turut sebelum kamera dinyatakan offline. */
const FAILURES_BEFORE_OFFLINE = 2;

/**
 * Probe status hanya dengan TCP connect ke port RTSP.
 * Sengaja TANPA login/kredensial agar tidak memicu lockout akun kamera
 * akibat percobaan autentikasi berulang.
 */
export function tcpProbe(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<{ online: boolean; latencyMs: number | null }> {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = connect({ host, port });
    let settled = false;
    const done = (online: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ online, latencyMs: online ? Date.now() - started : null });
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

export class StatusMonitor {
  private readonly statuses = new Map<string, CameraStatusInfo>();
  private readonly failures = new Map<string, number>();
  private readonly probedAt = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private probing = false;

  constructor(
    private readonly cameras: CameraConfig[],
    private readonly intervalMs: number,
    private readonly timeoutMs: number,
    private readonly probeFn: typeof tcpProbe = tcpProbe,
    readonly events: EventLog = new EventLog(),
    readonly uptime: UptimeLog = new UptimeLog(),
  ) {}

  get(cameraId: string): CameraStatusInfo {
    return this.statuses.get(cameraId) ?? UNKNOWN;
  }

  /** Lupakan status kamera yang alamatnya berubah atau dihapus. */
  reset(cameraId: string): void {
    this.statuses.delete(cameraId);
    this.failures.delete(cameraId);
    this.probedAt.delete(cameraId);
  }

  private record(cameraId: string, online: boolean, latencyMs: number | null): void {
    const now = new Date();
    const previous = this.get(cameraId);
    // Waktu sejak probe sebelumnya. Dibatasi agar host yang sempat suspend tidak
    // terhitung sebagai waktu terpantau.
    const elapsedMs = Math.min(
      now.getTime() - (this.probedAt.get(cameraId) ?? now.getTime()),
      3 * this.intervalMs + this.timeoutMs,
    );
    this.probedAt.set(cameraId, now.getTime());
    const tally = (isOnline: boolean, newOutage = false) =>
      this.uptime.add(cameraId, isOnline, Math.max(0, elapsedMs) / 1000, newOutage, now);
    const failures = online ? 0 : (this.failures.get(cameraId) ?? 0) + 1;
    this.failures.set(cameraId, failures);

    // Satu paket hilang, atau jaringan server yang belum siap saat boot, bukan
    // gangguan: tahan status sebelumnya sampai gagal berulang.
    if (previous.status !== "offline" && !online && failures < FAILURES_BEFORE_OFFLINE) {
      this.statuses.set(cameraId, { ...previous, checkedAt: now.toISOString() });
      if (previous.status === "online") tally(true);
      return;
    }

    const status = online ? "online" : "offline";
    let since = previous.since;
    let newOutage = false;
    if (previous.status !== status) {
      since = now.toISOString();
      const last = this.events.last(cameraId);
      if (last?.type === status) {
        // Backend baru restart dan keadaannya sama dengan catatan terakhir.
        since = last.at;
      } else if (!online || last) {
        // Kamera yang online sejak pertama kali dipantau bukan sebuah kejadian.
        this.events.add(cameraId, status, now);
        newOutage = !online;
      }
    }
    tally(online, newOutage);
    this.statuses.set(cameraId, { status, checkedAt: now.toISOString(), latencyMs, since });
  }

  async probeAll(): Promise<void> {
    // Interval lebih pendek dari timeout tidak boleh menumpuk probe.
    if (this.probing) return;
    this.probing = true;
    try {
      await Promise.all(
        this.cameras
          .filter((camera) => camera.enabled)
          .map(async (camera) => {
            const { ip, rtspPort } = camera;
            const result = await this.probeFn(ip, rtspPort, this.timeoutMs);
            // Kamera bisa diubah/dihapus selagi probe berjalan; hasil lama dibuang.
            const current = this.cameras.find((c) => c.id === camera.id);
            if (!current?.enabled || current.ip !== ip || current.rtspPort !== rtspPort) return;
            this.record(camera.id, result.online, result.latencyMs);
          }),
      );
      this.uptime.flushIfDue();
    } finally {
      this.probing = false;
    }
  }

  start(): void {
    void this.probeAll();
    this.timer = setInterval(() => void this.probeAll(), this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.uptime.flush();
  }
}
