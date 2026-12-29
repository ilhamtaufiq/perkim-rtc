import {
  buildRtspUrl,
  redactSecrets,
  streamName,
  type AppConfig,
  type CameraConfig,
} from "./config.js";

export type FetchFn = typeof fetch;

export interface Go2rtcClient {
  /** Daftarkan stream sub+main semua kamera aktif. Mengembalikan jumlah stream terdaftar. */
  registerAllCameras(): Promise<number>;
  /** Teruskan SDP offer dari browser ke go2rtc, kembalikan SDP answer. */
  exchangeSdp(camera: CameraConfig, kind: "sub" | "main", offerSdp: string): Promise<string>;
}

export function createGo2rtcClient(
  config: AppConfig,
  fetchFn: FetchFn = fetch,
  log: (message: string) => void = () => {},
): Go2rtcClient {
  const secrets = [
    config.cameraPassword,
    ...config.cameras.map((c) => c.password ?? ""),
  ].filter(Boolean);

  async function registerStream(camera: CameraConfig, kind: "sub" | "main"): Promise<void> {
    const name = streamName(camera, kind);
    const rtspUrl = buildRtspUrl(camera, kind, config.cameraUsername, config.cameraPassword);
    const url =
      `${config.go2rtcUrl}/api/streams` +
      `?name=${encodeURIComponent(name)}&src=${encodeURIComponent(rtspUrl)}`;
    const response = await fetchFn(url, { method: "PUT" });
    if (!response.ok) {
      // Jangan sertakan URL (mengandung kredensial) di pesan error.
      throw new Error(`go2rtc menolak registrasi stream ${name} (HTTP ${response.status})`);
    }
  }

  return {
    async registerAllCameras() {
      let count = 0;
      for (const camera of config.cameras) {
        if (!camera.enabled) continue;
        for (const kind of ["sub", "main"] as const) {
          await registerStream(camera, kind);
          count += 1;
        }
      }
      log(`go2rtc: ${count} stream kamera terdaftar`);
      return count;
    },

    async exchangeSdp(camera, kind, offerSdp) {
      const name = streamName(camera, kind);
      let response: Response;
      try {
        response = await fetchFn(
          `${config.go2rtcUrl}/api/webrtc?src=${encodeURIComponent(name)}`,
          {
            method: "POST",
            headers: { "content-type": "application/sdp" },
            body: offerSdp,
            signal: AbortSignal.timeout(10_000),
          },
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(redactSecrets(`go2rtc tidak terjangkau: ${message}`, secrets));
      }
      const answer = await response.text();
      if (!response.ok) {
        throw new Error(
          redactSecrets(
            `go2rtc gagal membuat sesi WebRTC untuk ${name} (HTTP ${response.status})`,
            secrets,
          ),
        );
      }
      return answer;
    },
  };
}

/**
 * Registrasi stream dengan retry (go2rtc mungkin belum siap saat backend start).
 * Tidak pernah me-log URL RTSP/kredensial.
 */
export async function registerWithRetry(
  client: Go2rtcClient,
  options: { attempts?: number; delayMs?: number; log?: (m: string) => void } = {},
): Promise<boolean> {
  const attempts = options.attempts ?? 30;
  const delayMs = options.delayMs ?? 2_000;
  const log = options.log ?? (() => {});
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await client.registerAllCameras();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`go2rtc belum siap (percobaan ${attempt}/${attempts}): ${message}`);
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  log("go2rtc: registrasi stream gagal setelah semua percobaan; signaling akan dicoba lagi saat ada permintaan");
  return false;
}
