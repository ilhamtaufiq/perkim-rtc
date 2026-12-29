import { useCallback, useEffect, useRef, useState } from "react";

export type StreamState = "idle" | "connecting" | "live" | "reconnecting" | "error";

export interface StreamStats {
  bitrateKbps: number | null;
  roundTripMs: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
}

const EMPTY_STATS: StreamStats = {
  bitrateKbps: null,
  roundTripMs: null,
  width: null,
  height: null,
  fps: null,
};

interface Options {
  /** Identitas sumber video; koneksi dibuat ulang saat nilainya berubah. */
  sourceKey: string;
  exchange: (offerSdp: string) => Promise<string>;
  /** false = berhenti dengan state "error" saat gagal (rekaman tidak bisa diulang dari tengah). */
  retry?: boolean;
  /** Stream hanya dijalankan bila true (lazy-load via IntersectionObserver). */
  active: boolean;
  /** Hasil probe backend; saat berubah menjadi true, sambung ulang tanpa menunggu backoff. */
  reachable: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
}

const MAX_BACKOFF_MS = 15_000;
const STATS_INTERVAL_MS = 2_000;
/** Tidak ada byte video baru selama ini = gambar beku, sambung ulang. */
const STALL_MS = 10_000;
/** Tersambung tetapi belum ada gambar selama ini = anggap gagal. */
const FIRST_FRAME_MS = 15_000;
/** "disconnected" sering pulih sendiri; beri waktu sebelum menyambung ulang. */
const DISCONNECT_GRACE_MS = 4_000;

/**
 * Satu koneksi WebRTC recvonly ke go2rtc lewat signaling backend.
 * Auto-reconnect dengan exponential backoff bila koneksi putus/gagal.
 * Tanpa TURN: dashboard dan server berada di LAN yang sama.
 */
export function useWebRtcStream(options: Options) {
  const { sourceKey, exchange, retry = true, active, reachable, videoRef } = options;
  const exchangeRef = useRef(exchange);
  exchangeRef.current = exchange;
  const [state, setState] = useState<StreamState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<StreamStats>(EMPTY_STATS);
  const [generation, setGeneration] = useState(0);
  const attemptRef = useRef(0);

  const reconnectNow = useCallback(() => {
    attemptRef.current = 0;
    setGeneration((g) => g + 1);
  }, []);

  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    if (reachable && stateRef.current === "reconnecting") reconnectNow();
  }, [reachable, reconnectNow]);

  useEffect(() => {
    if (!active) {
      setState("idle");
      setError(null);
      setStats(EMPTY_STATS);
      return;
    }

    let cancelled = false;
    let pc: RTCPeerConnection | null = null;
    let retryTimer: number | undefined;
    let statsTimer: number | undefined;
    let lastBytes = 0;
    let lastStatsAt = 0;
    let lastProgressAt = 0;
    let graceTimer: number | undefined;
    let firstFrameTimer: number | undefined;
    let failed = false;
    const video = videoRef.current;

    const onFrame = () => {
      if (cancelled || failed) return;
      window.clearTimeout(firstFrameTimer);
      attemptRef.current = 0;
      setState("live");
      setError(null);
    };
    video?.addEventListener("loadeddata", onFrame);

    const scheduleRetry = (message: string) => {
      if (cancelled || failed) return;
      failed = true;
      window.clearTimeout(graceTimer);
      window.clearTimeout(firstFrameTimer);
      window.clearInterval(statsTimer);
      pc?.close();
      setStats(EMPTY_STATS);
      if (!retry) {
        setState("error");
        setError(message);
        return;
      }
      attemptRef.current += 1;
      const delay = Math.min(1000 * 2 ** (attemptRef.current - 1), MAX_BACKOFF_MS);
      setState("reconnecting");
      setError(message);
      retryTimer = window.setTimeout(() => {
        if (!cancelled) setGeneration((g) => g + 1);
      }, delay);
    };

    const collectStats = async () => {
      if (!pc || cancelled) return;
      try {
        const report = await pc.getStats();
        let stalled = false;
        let bitrateKbps: number | null = null;
        let roundTripMs: number | null = null;
        let width: number | null = null;
        let height: number | null = null;
        let fps: number | null = null;
        report.forEach((entry) => {
          if (entry.type === "inbound-rtp" && entry.kind === "video") {
            const now = entry.timestamp;
            if (lastStatsAt > 0 && now > lastStatsAt) {
              bitrateKbps = Math.round(
                ((entry.bytesReceived - lastBytes) * 8) / (now - lastStatsAt),
              );
            }
            if (entry.bytesReceived > lastBytes || lastProgressAt === 0) lastProgressAt = now;
            else if (now - lastProgressAt > STALL_MS) stalled = true;
            lastBytes = entry.bytesReceived;
            lastStatsAt = now;
            width = entry.frameWidth ?? null;
            height = entry.frameHeight ?? null;
            fps = entry.framesPerSecond ? Math.round(entry.framesPerSecond) : null;
          }
          if (entry.type === "candidate-pair" && entry.state === "succeeded") {
            if (typeof entry.currentRoundTripTime === "number") {
              roundTripMs = Math.round(entry.currentRoundTripTime * 1000);
            }
          }
        });
        if (cancelled || failed) return;
        if (stalled) scheduleRetry("Gambar berhenti mengalir, menyambung ulang…");
        else setStats({ bitrateKbps, roundTripMs, width, height, fps });
      } catch {
        // Statistik bersifat opsional; abaikan kegagalan getStats.
      }
    };

    const connect = async () => {
      setState(attemptRef.current > 0 ? "reconnecting" : "connecting");
      if (attemptRef.current === 0) setError(null);
      try {
        pc = new RTCPeerConnection({ iceServers: [] });
        pc.addTransceiver("video", { direction: "recvonly" });
        pc.addTransceiver("audio", { direction: "recvonly" });

        pc.ontrack = (event) => {
          // Track audio dan video berada di stream yang sama; cukup pasang sekali.
          if (!video || !event.streams[0] || video.srcObject === event.streams[0]) return;
          video.srcObject = event.streams[0];
          video.play().catch((err: unknown) => {
            // Browser memblokir autoplay bersuara: tetap tampilkan gambar tanpa suara.
            if (err instanceof DOMException && err.name === "NotAllowedError") {
              video.muted = true;
              void video.play().catch(() => undefined);
            }
          });
        };
        pc.onconnectionstatechange = () => {
          if (!pc || cancelled) return;
          window.clearTimeout(graceTimer);
          if (pc.connectionState === "connected") {
            firstFrameTimer = window.setTimeout(() => {
              if (stateRef.current !== "live") {
                scheduleRetry("Tersambung, tetapi kamera tidak mengirim gambar yang bisa diputar.");
              }
            }, FIRST_FRAME_MS);
          } else if (pc.connectionState === "failed") {
            scheduleRetry("Koneksi video ke server gagal. Periksa port 8555.");
          } else if (pc.connectionState === "disconnected") {
            graceTimer = window.setTimeout(
              () => scheduleRetry("Koneksi stream terputus, menyambung ulang…"),
              DISCONNECT_GRACE_MS,
            );
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        // Tunggu ICE gathering selesai agar offer lengkap (signaling non-trickle).
        await waitForIceGathering(pc);
        if (cancelled || !pc.localDescription) return;

        const answerSdp = await exchangeRef.current(pc.localDescription.sdp);
        if (cancelled) return;
        await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
        statsTimer = window.setInterval(() => void collectStats(), STATS_INTERVAL_MS);
      } catch (err) {
        scheduleRetry(err instanceof Error ? err.message : "Gagal menyambung stream.");
      }
    };

    void connect();

    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      window.clearInterval(statsTimer);
      window.clearTimeout(graceTimer);
      window.clearTimeout(firstFrameTimer);
      pc?.close();
      video?.removeEventListener("loadeddata", onFrame);
      if (video) video.srcObject = null;
    };
    // generation memicu reconnect manual/otomatis
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey, active, generation]);

  return { state, error, stats, reconnectNow };
}

function waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const timeout = window.setTimeout(resolve, 3000);
    const check = () => {
      if (pc.iceGatheringState === "complete") {
        window.clearTimeout(timeout);
        pc.removeEventListener("icegatheringstatechange", check);
        resolve();
      }
    };
    pc.addEventListener("icegatheringstatechange", check);
  });
}
