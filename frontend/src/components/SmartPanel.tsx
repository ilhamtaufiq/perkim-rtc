import type { SmartEvent, SmartState } from "../api";
import { formatMoment } from "../lib/format";
import { Icon } from "./Icon";

export const SMART_LABELS: Record<string, string> = {
  person: "Orang",
  car: "Mobil",
  motorcycle: "Motor",
  bicycle: "Sepeda",
  vehicle: "Kendaraan",
  motion: "Gerakan",
  "line-crossing": "Melewati garis",
  intrusion: "Memasuki area",
  face: "Wajah terdeteksi",
};

export const smartLabel = (label: string) => SMART_LABELS[label] ?? label;

interface Props {
  events: SmartEvent[];
  enabled: SmartState;
  onSelect: (id: string) => void;
  onClose: () => void;
}

export function SmartPanel(props: Props) {
  const { events, enabled, onSelect, onClose } = props;
  const anyEnabled = enabled.frigate || enabled.isapi;
  return (
    <aside className="activity" aria-label="Kejadian smart">
      <header>
        <h2>Kejadian smart</h2>
        <button type="button" aria-label="Tutup kejadian smart" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      <p className="activity-now">
        {anyEnabled
          ? `Sumber aktif: ${[enabled.frigate && "Frigate", enabled.isapi && "smart event kamera (ISAPI)"]
              .filter(Boolean)
              .join(", ")}.`
          : "Smart detection belum diaktifkan di server. Aktifkan ISAPI kamera atau profile Frigate untuk mulai menerima kejadian."}
      </p>
      <ol className="event-list">
        {events.map((event) => (
          <li key={event.id}>
            <button type="button" onClick={() => onSelect(event.cameraId)}>
              <span className="dot dot-online" />
              <span>
                <b>{smartLabel(event.label)}</b> di {event.cameraName}
                <small>
                  {event.source === "frigate" ? "Frigate" : "Kamera (ISAPI)"}
                  {event.zones.length > 0 && ` · ${event.zones.join(", ")}`}
                  {event.score !== null && ` · ${Math.round(event.score * 100)}%`}
                  {event.endedAt === null && " · berlangsung"}
                </small>
              </span>
              <time dateTime={event.startedAt}>{formatMoment(event.startedAt)}</time>
            </button>
          </li>
        ))}
        {events.length === 0 && (
          <li className="empty">
            {anyEnabled
              ? "Belum ada kejadian smart tercatat."
              : "Tidak ada kejadian karena smart detection masih mati."}
          </li>
        )}
      </ol>
    </aside>
  );
}
