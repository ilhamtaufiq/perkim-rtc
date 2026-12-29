import type { Camera } from "../api";
import type { StreamState } from "../hooks/useWebRtcStream";
import { formatDuration, formatMoment, secondsSince } from "../lib/format";

interface Props {
  camera: Camera;
  state: StreamState;
  error: string | null;
}

export function StreamOverlay({ camera, state, error }: Props) {
  if (camera.status === "offline") {
    return (
      <div className="overlay overlay-offline">
        <strong>Kamera offline</strong>
        {camera.since && (
          <span>
            Sejak {formatMoment(camera.since)}, {formatDuration(secondsSince(camera.since))}
          </span>
        )}
      </div>
    );
  }
  return (
    <div className="overlay">
      <strong>{state === "reconnecting" ? "Menyambung ulang…" : "Menghubungkan…"}</strong>
      {error && <span>{error}</span>}
    </div>
  );
}
