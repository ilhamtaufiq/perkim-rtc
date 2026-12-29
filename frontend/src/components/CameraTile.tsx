import { useEffect, useRef, useState } from "react";
import { exchangeSdp, type Camera } from "../api";
import { useWebRtcStream } from "../hooks/useWebRtcStream";
import { saveSnapshot } from "../lib/capture";
import { formatBitrate } from "../lib/format";
import { Icon } from "./Icon";
import { StreamOverlay } from "./StreamOverlay";

interface Props {
  camera: Camera;
  stream: "sub" | "main";
  /** false = hentikan stream (grid tertutup mode fokus). */
  active: boolean;
  pinned: boolean;
  onSelect: () => void;
  onTogglePin: () => void;
  onNotice: (message: string) => void;
}

export function CameraTile(props: Props) {
  const { camera, stream, active, pinned, onSelect, onTogglePin, onNotice } = props;
  const containerRef = useRef<HTMLElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [visible, setVisible] = useState(false);

  // Lazy-load: stream hanya berjalan saat tile terlihat di layar.
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.at(-1)?.isIntersecting ?? false),
      { rootMargin: "120px", threshold: 0.05 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const { state, error, stats, reconnectNow } = useWebRtcStream({
    sourceKey: `${camera.id}/${stream}/${camera.revision}`,
    exchange: (sdp) => exchangeSdp(camera.id, stream, sdp),
    active: visible && active,
    reachable: camera.status === "online",
    videoRef,
  });

  return (
    <article ref={containerRef} className="tile" data-state={state}>
      <video ref={videoRef} autoPlay playsInline muted />
      {state !== "live" && <StreamOverlay camera={camera} state={state} error={error} />}
      <button
        type="button"
        className="tile-open"
        onClick={onSelect}
        aria-label={`Buka ${camera.name}`}
      />
      <div className="tile-bar">
        <span className={`dot dot-${camera.status}`} />
        <span className="tile-name">{camera.name}</span>
        {state === "live" && stats.bitrateKbps !== null && (
          <span className="tile-stats">
            {stats.height ? `${stats.height}p · ` : ""}
            {formatBitrate(stats.bitrateKbps)}
          </span>
        )}
      </div>
      <div className="tile-actions">
        <button
          type="button"
          aria-pressed={pinned}
          aria-label={pinned ? `Lepas sematan ${camera.name}` : `Sematkan ${camera.name}`}
          title={pinned ? "Lepas sematan" : "Sematkan di urutan awal"}
          onClick={onTogglePin}
        >
          <Icon name="pin" />
        </button>
        <button
          type="button"
          disabled={state !== "live"}
          aria-label={`Simpan foto ${camera.name}`}
          title="Simpan foto"
          onClick={() => {
            saveSnapshot(videoRef.current, camera).then(
              () => onNotice(`Foto ${camera.name} disimpan`),
              (err: Error) => onNotice(err.message),
            );
          }}
        >
          <Icon name="camera" />
        </button>
        <button
          type="button"
          aria-label={`Sambung ulang ${camera.name}`}
          title="Sambung ulang"
          onClick={reconnectNow}
        >
          <Icon name="refresh" />
        </button>
      </div>
    </article>
  );
}
