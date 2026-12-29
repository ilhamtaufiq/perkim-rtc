import type { RefObject } from "react";
import type { Camera } from "../api";
import { Icon } from "./Icon";

export type StatusFilter = "all" | "online" | "offline" | "pinned";
const FILTERS: Array<[StatusFilter, string]> = [
  ["all", "Semua"],
  ["online", "Online"],
  ["offline", "Offline"],
  ["pinned", "Sematan"],
];

interface Props {
  cameras: Camera[];
  counts: Record<StatusFilter, number>;
  groups: string[];
  query: string;
  status: StatusFilter;
  group: string;
  focusedId: string | null;
  pins: string[];
  open: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  onQuery: (value: string) => void;
  onStatus: (value: StatusFilter) => void;
  onGroup: (value: string) => void;
  onSelect: (id: string) => void;
}

export function Sidebar(props: Props) {
  const { cameras, counts, groups, query, status, group, focusedId, pins } = props;
  const sections = groups.length > 0 ? [...groups, ""] : [""];
  return (
    <aside className="sidebar" data-open={props.open} aria-label="Daftar kamera">
      <label className="search">
        <Icon name="search" />
        <input
          ref={props.searchRef}
          id="camera-search"
          type="search"
          placeholder="Cari nama atau IP"
          aria-label="Cari kamera"
          value={query}
          onChange={(event) => props.onQuery(event.target.value)}
        />
      </label>
      <div className="filters" role="group" aria-label="Saring status">
        {FILTERS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={status === value}
            onClick={() => props.onStatus(value)}
          >
            {label} <b>{counts[value]}</b>
          </button>
        ))}
      </div>
      {groups.length > 0 && (
        <select
          id="camera-group"
          aria-label="Saring lokasi"
          value={group}
          onChange={(event) => props.onGroup(event.target.value)}
        >
          <option value="">Semua lokasi</option>
          {groups.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      )}
      <nav className="camera-list" aria-label="Kamera">
        {sections.map((section) => {
          const items = cameras.filter((camera) => (camera.group ?? "") === section);
          if (items.length === 0) return null;
          return (
            <div key={section}>
              {groups.length > 0 && <h3>{section || "Tanpa lokasi"}</h3>}
              {items.map((camera) => (
                <button
                  key={camera.id}
                  type="button"
                  className="camera-row"
                  aria-current={camera.id === focusedId}
                  onClick={() => props.onSelect(camera.id)}
                >
                  <span className={`dot dot-${camera.status}`} />
                  <span className="camera-row-name">{camera.name}</span>
                  {pins.includes(camera.id) && <Icon name="pin" />}
                  <span className="camera-row-info">
                    {camera.status === "offline"
                      ? "Offline"
                      : camera.latencyMs !== null
                        ? `${camera.latencyMs} ms`
                        : "…"}
                  </span>
                </button>
              ))}
            </div>
          );
        })}
        {cameras.length === 0 && <p className="empty">Tidak ada kamera yang cocok.</p>}
      </nav>
    </aside>
  );
}
