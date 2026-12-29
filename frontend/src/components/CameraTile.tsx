import { useEffect, useRef, useState } from "react";
import type { Camera } from "../api";
import { useWebRtcStream } from "../hooks/useWebRtcStream";

interface Props {
  camera: Camera;
  stream: "sub" | "main";
  muted: boolean;
  /** true = mode fokus (stream utama, info lengkap). */
  focused?: boolean;
  onSelect?: (camera: Camera) => void;
}

export function CameraTile({ camera, stream, muted, focused = false, onSelect }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [visible, setVisible] = useState(focused);

  // Lazy-load: stream hanya berjalan saat tile terlihat di layar.
  useEffect(() => {
    if (focused) {
      setVisible(true);
      return;
    }
    const element = containerRef.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries[0]?.isIntersecting ?? false),
      { rootMargin: "120px", threshold: 0.05 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [focused]);

  const { state, error, stats, reconnectNow } = useWebRtcStream({
    cameraId: camera.id,
    stream,
    active: visible,
    videoRef,
  });

  const statusLabel =
    camera.status === "online"
      ? "Online"
      : camera.status === "offline"
        ? "Offline"
        : "Memeriksa…";

  return (
    <div
      ref={containerRef}
      className={`tile${focused ? " tile-focused" : ""}`}
      onClick={() => onSelect?.(camera)}
      role={onSelect ? "button" : undefined}
      tabIndex={onSelect ? 0 : undefined}
      onKeyDown={(event) => {
        if (onSelect && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onSelect(camera);
        }
      }}
      aria-label={`${camera.name} (${camera.ip})`}
    >
      <video ref={videoRef} autoPlay playsInline muted={muted} />
      {state !== "live" && (
        <div className="tile-overlay">
          <span className="tile-overlay-title">
            {camera.status === "offline"
              ? "Kamera offline"
              : state === "reconnecting"
                ? "Menyambung ulang…"
                : "Menghubungkan…"}
          </span>
          {error && state !== "connecting" && (
            <span className="tile-overlay-error">{error}</span>
          )}
        </div>
      )}
      <div className="tile-bar">
        <span className={`dot dot-${camera.status}`} aria-hidden="true" />
        <span className="tile-name">{camera.name}</span>
        <span className="tile-ip">{camera.ip}</span>
        <span className="tile-status">{statusLabel}</span>
        {state === "live" && stats.bitrateKbps !== null && (
          <span className="tile-stats">
            {stats.width && stats.height ? `${stats.width}×${stats.height} · ` : ""}
            {stats.bitrateKbps >= 1000
              ? `${(stats.bitrateKbps / 1000).toFixed(1)} Mbps`
              : `${stats.bitrateKbps} kbps`}
            {stats.roundTripMs !== null ? ` · ${stats.roundTripMs} ms` : ""}
          </span>
        )}
        <button
          type="button"
          className="tile-reconnect"
          title="Sambung ulang stream ini"
          onClick={(event) => {
            event.stopPropagation();
            reconnectNow();
          }}
        >
          ↻
        </button>
      </div>
    </div>
  );
}
