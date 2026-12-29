import { useCallback, useEffect, useRef, useState } from "react";
import { exchangeSdp } from "../api";

export type StreamState = "idle" | "connecting" | "live" | "reconnecting" | "error";

export interface StreamStats {
  bitrateKbps: number | null;
  roundTripMs: number | null;
  width: number | null;
  height: number | null;
}

interface Options {
  cameraId: string;
  stream: "sub" | "main";
  /** Stream hanya dijalankan bila true (lazy-load via IntersectionObserver). */
  active: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
}

const MAX_BACKOFF_MS = 15_000;

/**
 * Satu koneksi WebRTC recvonly ke go2rtc lewat signaling backend.
 * Auto-reconnect dengan exponential backoff bila koneksi putus/gagal.
 * Tanpa TURN: dashboard dan server berada di LAN yang sama.
 */
export function useWebRtcStream({ cameraId, stream, active, videoRef }: Options) {
  const [state, setState] = useState<StreamState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<StreamStats>({
    bitrateKbps: null,
    roundTripMs: null,
    width: null,
    height: null,
  });
  const [generation, setGeneration] = useState(0);
  const attemptRef = useRef(0);

  const reconnectNow = useCallback(() => {
    attemptRef.current = 0;
    setGeneration((g) => g + 1);
  }, []);

  useEffect(() => {
    if (!active) {
      setState("idle");
      return;
    }

    let cancelled = false;
    let pc: RTCPeerConnection | null = null;
    let retryTimer: number | undefined;
    let statsTimer: number | undefined;
    let lastBytes = 0;
    let lastStatsAt = 0;

    const scheduleRetry = (message: string) => {
      if (cancelled) return;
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
        let bitrateKbps: number | null = null;
        let roundTripMs: number | null = null;
        let width: number | null = null;
        let height: number | null = null;
        report.forEach((entry) => {
          if (entry.type === "inbound-rtp" && entry.kind === "video") {
            const now = entry.timestamp;
            if (lastStatsAt > 0 && now > lastStatsAt) {
              bitrateKbps = Math.round(
                ((entry.bytesReceived - lastBytes) * 8) / (now - lastStatsAt),
              );
            }
            lastBytes = entry.bytesReceived;
            lastStatsAt = now;
            width = entry.frameWidth ?? null;
            height = entry.frameHeight ?? null;
          }
          if (entry.type === "candidate-pair" && entry.state === "succeeded") {
            if (typeof entry.currentRoundTripTime === "number") {
              roundTripMs = Math.round(entry.currentRoundTripTime * 1000);
            }
          }
        });
        if (!cancelled) setStats({ bitrateKbps, roundTripMs, width, height });
      } catch {
        // Statistik bersifat opsional; abaikan kegagalan getStats.
      }
    };

    const connect = async () => {
      setState(attemptRef.current > 0 ? "reconnecting" : "connecting");
      setError(null);
      try {
        pc = new RTCPeerConnection({ iceServers: [] });
        pc.addTransceiver("video", { direction: "recvonly" });
        pc.addTransceiver("audio", { direction: "recvonly" });

        pc.ontrack = (event) => {
          const video = videoRef.current;
          if (video && event.streams[0]) {
            video.srcObject = event.streams[0];
            void video.play().catch(() => undefined);
          }
        };
        pc.onconnectionstatechange = () => {
          if (!pc || cancelled) return;
          if (pc.connectionState === "connected") {
            attemptRef.current = 0;
            setState("live");
            setError(null);
          } else if (
            pc.connectionState === "failed" ||
            pc.connectionState === "disconnected" ||
            pc.connectionState === "closed"
          ) {
            pc.close();
            scheduleRetry("Koneksi stream terputus, menyambung ulang…");
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        // Tunggu ICE gathering selesai agar offer lengkap (signaling non-trickle).
        await waitForIceGathering(pc);
        if (cancelled || !pc.localDescription) return;

        const answerSdp = await exchangeSdp(cameraId, stream, pc.localDescription.sdp);
        if (cancelled) return;
        await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
        statsTimer = window.setInterval(() => void collectStats(), 2000);
      } catch (err) {
        pc?.close();
        scheduleRetry(err instanceof Error ? err.message : "Gagal menyambung stream.");
      }
    };

    void connect();

    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      window.clearInterval(statsTimer);
      pc?.close();
      const video = videoRef.current;
      if (video) video.srcObject = null;
    };
    // generation memicu reconnect manual/otomatis
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraId, stream, active, generation]);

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
