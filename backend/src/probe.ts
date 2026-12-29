import { connect } from "node:net";
import type { CameraConfig } from "./config.js";

export type CameraStatus = "online" | "offline" | "unknown";

export interface CameraStatusInfo {
  status: CameraStatus;
  /** ISO timestamp probe terakhir, null bila belum pernah. */
  checkedAt: string | null;
  /** Latensi TCP connect terakhir dalam ms, null bila offline/belum. */
  latencyMs: number | null;
}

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
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly cameras: CameraConfig[],
    private readonly intervalMs: number,
    private readonly timeoutMs: number,
    private readonly probeFn: typeof tcpProbe = tcpProbe,
  ) {
    for (const camera of cameras) {
      this.statuses.set(camera.id, { status: "unknown", checkedAt: null, latencyMs: null });
    }
  }

  get(cameraId: string): CameraStatusInfo {
    return this.statuses.get(cameraId) ?? { status: "unknown", checkedAt: null, latencyMs: null };
  }

  async probeAll(): Promise<void> {
    await Promise.all(
      this.cameras
        .filter((camera) => camera.enabled)
        .map(async (camera) => {
          const result = await this.probeFn(camera.ip, camera.rtspPort, this.timeoutMs);
          this.statuses.set(camera.id, {
            status: result.online ? "online" : "offline",
            checkedAt: new Date().toISOString(),
            latencyMs: result.latencyMs,
          });
        }),
    );
  }

  start(): void {
    void this.probeAll();
    this.timer = setInterval(() => void this.probeAll(), this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
