import type { Camera, CameraEvent } from "../api";
import { exportEventsCsv } from "../lib/capture";
import { formatDuration, formatMoment, secondsSince } from "../lib/format";
import { Icon } from "./Icon";

interface Props {
  events: CameraEvent[];
  cameras: Camera[];
  alertSound: boolean;
  onAlertSound: (value: boolean) => void;
  onSelect: (id: string) => void;
  onClose: () => void;
}

export function ActivityPanel(props: Props) {
  const { events, cameras, alertSound, onAlertSound, onSelect, onClose } = props;
  const offline = cameras.filter((camera) => camera.status === "offline");
  const perCamera = new Map<string, number>();
  for (const event of events) {
    if (event.type === "offline" && secondsSince(event.at) < 86_400) {
      perCamera.set(event.cameraName, (perCamera.get(event.cameraName) ?? 0) + 1);
    }
  }
  const worst = [...perCamera].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const max = worst[0]?.[1] ?? 1;

  return (
    <aside className="activity" aria-label="Riwayat gangguan">
      <header>
        <h2>Riwayat gangguan</h2>
        <button type="button" aria-label="Tutup riwayat" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      <p className="activity-now">
        {offline.length === 0
          ? "Tidak ada kamera yang offline saat ini."
          : `${offline.length} kamera offline saat ini: ${offline.map((c) => c.name).join(", ")}.`}
      </p>
      {max > 1 && (
        <section>
          <h3>Paling sering putus, 24 jam terakhir</h3>
          {worst.map(([name, count]) => (
            <div className="bar-row" key={name}>
              <span>{name}</span>
              <i style={{ width: `${(count / max) * 100}%` }} />
              <b>{count}×</b>
            </div>
          ))}
        </section>
      )}
      <ol className="event-list">
        {events.map((event) => (
          <li key={event.id}>
            <button type="button" onClick={() => onSelect(event.cameraId)}>
              <span className={`dot dot-${event.type}`} />
              <span>
                <b>{event.cameraName}</b>
                {event.type === "offline" ? " offline" : " kembali online"}
                {event.downtimeSeconds !== null && (
                  <small>Terputus {formatDuration(event.downtimeSeconds)}</small>
                )}
              </span>
              <time dateTime={event.at}>{formatMoment(event.at)}</time>
            </button>
          </li>
        ))}
        {events.length === 0 && <li className="empty">Belum ada gangguan tercatat.</li>}
      </ol>
      <footer>
        <label>
          <input
            id="alert-sound"
            type="checkbox"
            checked={alertSound}
            onChange={(event) => onAlertSound(event.target.checked)}
          />
          Bunyikan saat kamera offline
        </label>
        <button type="button" disabled={events.length === 0} onClick={() => exportEventsCsv(events)}>
          Unduh CSV
        </button>
      </footer>
    </aside>
  );
}
