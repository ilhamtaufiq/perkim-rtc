import { randomUUID } from "node:crypto";
import {
  buildRtspUrl,
  configSecrets,
  redactSecrets,
  streamName,
  type AppConfig,
  type CameraConfig,
} from "./config.js";

export type FetchFn = typeof fetch;

/** Kegagalan signaling dengan penyebab yang aman ditampilkan ke operator. */
export class SignalingError extends Error {
  constructor(
    message: string,
    readonly reason: "gateway" | "auth" | "codec" | "other",
  ) {
    super(message);
  }
}

function classifyFailure(body: string): SignalingError["reason"] {
  if (/wrong user\/pass|unauthorized|\b401\b/i.test(body)) return "auth";
  if (/codecs? not match/i.test(body)) return "codec";
  return "other";
}

export interface Go2rtcClient {
  /** Daftarkan stream sub+main semua kamera aktif. Mengembalikan jumlah stream terdaftar. */
  registerAllCameras(): Promise<number>;
  /** Samakan stream satu kamera dengan inventaris (setelah ditambah/diubah/dihapus). */
  syncCamera(id: string, camera: CameraConfig | undefined): Promise<void>;
  /** Putar URL RTSP sekali pakai (rekaman NVR). */
  exchangeOnce(rtspUrl: string, offerSdp: string): Promise<string>;
  /** Teruskan SDP offer dari browser ke go2rtc, kembalikan SDP answer. */
  exchangeSdp(camera: CameraConfig, kind: "sub" | "main", offerSdp: string): Promise<string>;
}

export function createGo2rtcClient(
  config: AppConfig,
  fetchFn: FetchFn = fetch,
  log: (message: string) => void = () => {},
): Go2rtcClient {
  async function putStream(name: string, rtspUrl: string): Promise<void> {
    const url =
      `${config.go2rtcUrl}/api/streams` +
      `?name=${encodeURIComponent(name)}&src=${encodeURIComponent(rtspUrl)}`;
    const response = await fetchFn(url, { method: "PUT", signal: AbortSignal.timeout(10_000) });
    await response.body?.cancel();
    if (!response.ok) {
      // Jangan sertakan URL (mengandung kredensial) di pesan error.
      throw new Error(`go2rtc menolak registrasi stream ${name} (HTTP ${response.status})`);
    }
  }

  async function deleteStream(name: string): Promise<void> {
    const response = await fetchFn(
      `${config.go2rtcUrl}/api/streams?src=${encodeURIComponent(name)}`,
      { method: "DELETE", signal: AbortSignal.timeout(10_000) },
    );
    await response.body?.cancel();
  }

  const registerStream = (camera: CameraConfig, kind: "sub" | "main"): Promise<void> =>
    putStream(
      streamName(camera, kind),
      buildRtspUrl(camera, kind, config.cameraUsername, config.cameraPassword),
    );

  async function postOffer(name: string, offerSdp: string): Promise<Response> {
    try {
      return await fetchFn(`${config.go2rtcUrl}/api/webrtc?src=${encodeURIComponent(name)}`, {
        method: "POST",
        headers: { "content-type": "application/sdp" },
        body: offerSdp,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new SignalingError(
        redactSecrets(`go2rtc tidak terjangkau: ${message}`, configSecrets(config)),
        "gateway",
      );
    }
  }

  async function readAnswer(name: string, response: Response): Promise<string> {
    const answer = await response.text();
    if (response.ok) return answer;
    // Isi respons hanya diklasifikasi, tidak disalin: bisa memuat URL RTSP.
    const reason = classifyFailure(answer);
    throw new SignalingError(
      `go2rtc gagal membuat sesi WebRTC untuk ${name} (HTTP ${response.status}, ${reason})`,
      reason,
    );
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
      let response = await postOffer(name, offerSdp);
      if (response.status === 404) {
        // go2rtc restart dan melupakan stream dinamis: daftarkan ulang lalu coba sekali lagi.
        await response.body?.cancel();
        log(`go2rtc: stream ${name} tidak dikenal, mendaftarkan ulang`);
        await registerStream(camera, kind);
        response = await postOffer(name, offerSdp);
      }
      return readAnswer(name, response);
    },

    async syncCamera(id, camera) {
      for (const kind of ["sub", "main"] as const) {
        if (camera?.enabled) await registerStream(camera, kind);
        else await deleteStream(`${id}-${kind}`);
      }
    },

    async exchangeOnce(rtspUrl, offerSdp) {
      const name = `playback-${randomUUID()}`;
      try {
        await putStream(name, rtspUrl);
      } catch {
        throw new SignalingError("go2rtc gagal menyiapkan rekaman", "gateway");
      }
      try {
        return await readAnswer("rekaman", await postOffer(name, offerSdp));
      } finally {
        // Sesi yang sudah tersambung tetap berjalan; hanya namanya yang dilepas.
        void deleteStream(name).catch(() => undefined);
      }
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
