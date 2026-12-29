import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  fetchCameras,
  fetchEvents,
  fetchMe,
  fetchSmartEvents,
  logout,
  type Camera,
  type CameraEvent,
  type SmartEvent,
  type SmartState,
} from "./api";
import { ActivityPanel } from "./components/ActivityPanel";
import { CameraTile } from "./components/CameraTile";
import { FocusView } from "./components/FocusView";
import { Icon, type IconName } from "./components/Icon";
import { LoginForm } from "./components/LoginForm";
import { ManageView } from "./components/ManageView";
import { PlaybackView, type PlaybackPosition } from "./components/PlaybackView";
import { ReportView } from "./components/ReportView";
import { Sidebar, type StatusFilter } from "./components/Sidebar";
import { SmartPanel } from "./components/SmartPanel";
import { gridShape, LAYOUTS, tilesPerPage, type Layout } from "./lib/layout";
import { playAlert } from "./lib/capture";
import { usePersistentState } from "./lib/usePersistentState";

const POLL_MS = 5_000;
const PATROL_SECONDS = [10, 20, 30, 60];
/** Grid tetap hidup sebentar di balik mode fokus agar kembali terasa instan. */
const GRID_KEEPALIVE_MS = 20_000;

const SHORTCUTS = [
  ["1–6", "Pilih tata letak"],
  ["← →", "Halaman atau kamera sebelumnya/berikutnya"],
  ["P", "Mulai atau hentikan patroli"],
  ["W", "Mode dinding (layar penuh)"],
  ["/", "Cari kamera"],
  ["Esc", "Kembali ke semua kamera"],
  ["S", "Simpan foto (satu kamera)"],
  ["F", "Layar penuh (satu kamera)"],
  ["M", "Suara (satu kamera)"],
  ["+ − 0", "Zoom (satu kamera)"],
];

type View = "wall" | "camera" | "playback" | "report" | "manage";
interface Route {
  view: View;
  cameraId: string | null;
}

/** Halaman aktif disimpan di hash URL agar tombol Back dan tautan bekerja. */
function readRoute(): Route {
  const [, page, id] = /^#\/(kamera|rekaman|laporan|kelola)(?:\/([a-z0-9-]+))?$/.exec(location.hash) ?? [];
  if (page === "kamera" && id) return { view: "camera", cameraId: id };
  if (page === "rekaman" && id) return { view: "playback", cameraId: id };
  if (page === "laporan") return { view: "report", cameraId: null };
  if (page === "kelola") return { view: "manage", cameraId: null };
  return { view: "wall", cameraId: null };
}
const go = (path: string) => {
  location.hash = `#/${path}`;
};
const isBoolean = (v: unknown) => typeof v === "boolean";

export default function App() {
  const [username, setUsername] = useState<string | null>(null);
  const [playback, setPlayback] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);

  useEffect(() => {
    // Dimuat ulang setelah login untuk mengetahui fitur yang aktif di server.
    fetchMe()
      .then((me) => {
        setUsername(me.username);
        setPlayback(me.playback);
      })
      .catch(() => setUsername(null))
      .finally(() => setAuthChecked(true));
  }, [username]);

  if (!authChecked) return <div className="loading">Memuat…</div>;
  if (!username) return <LoginForm onLoggedIn={setUsername} />;
  return <Dashboard username={username} playback={playback} onSignedOut={() => setUsername(null)} />;
}

interface DashboardProps {
  username: string;
  /** true bila NVR sudah diatur di server. */
  playback: boolean;
  onSignedOut: () => void;
}

function Dashboard({ username, playback, onSignedOut }: DashboardProps) {
  const [cameras, setCameras] = useState<Camera[] | null>(null);
  const [events, setEvents] = useState<CameraEvent[]>([]);
  const [smartEvents, setSmartEvents] = useState<SmartEvent[]>([]);
  const [smartEnabled, setSmartEnabled] = useState<SmartState>({ frigate: false, isapi: false });
  const [smartOpen, setSmartOpen] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [route, setRoute] = useState(readRoute);
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [group, setGroup] = useState("");
  const [patrol, setPatrol] = useState(false);
  const [recording, setRecording] = useState(false);
  const [wall, setWall] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [notices, setNotices] = useState<Array<{ id: number; text: string; alert: boolean }>>([]);
  const [layout, setLayout] = usePersistentState<Layout>("layout", "all", (v) =>
    LAYOUTS.some((l) => l.id === v),
  );
  const [pins, setPins] = usePersistentState<string[]>(
    "pins",
    [],
    (v) => Array.isArray(v) && v.every((id) => typeof id === "string"),
  );
  const [cover, setCover] = usePersistentState("cover", false, isBoolean);
  const [alertSound, setAlertSound] = usePersistentState("alertSound", false, isBoolean);
  const [patrolSeconds, setPatrolSeconds] = usePersistentState("patrolSeconds", 20, (v) =>
    PATROL_SECONDS.includes(v as number),
  );
  const [seenEventId, setSeenEventId] = usePersistentState("seenEvent", 0, Number.isInteger);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const helpRef = useRef<HTMLDialogElement | null>(null);
  const noticeId = useRef(0);

  const notify = useCallback((text: string, alert = false) => {
    const id = ++noticeId.current;
    setNotices((list) => [...list.slice(-3), { id, text, alert }]);
    window.setTimeout(
      () => setNotices((list) => list.filter((n) => n.id !== id)),
      alert ? 12_000 : 3_500,
    );
  }, []);
  const onNotice = useCallback((text: string) => notify(text), [notify]);

  // --- Data ---
  const signedOutRef = useRef(onSignedOut);
  signedOutRef.current = onSignedOut;
  const refresh = useCallback(async () => {
    try {
      const [nextCameras, nextEvents, nextSmart] = await Promise.all([
        fetchCameras(),
        fetchEvents(),
        fetchSmartEvents(),
      ]);
      setCameras(nextCameras);
      setEvents(nextEvents);
      setSmartEvents(nextSmart.events);
      setSmartEnabled(nextSmart.enabled);
      setLoadError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) signedOutRef.current();
      else setLoadError("Server dashboard tidak menjawab. Status kamera di bawah mungkin sudah usang.");
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  // Beri tahu hanya untuk perubahan yang terjadi selama halaman terbuka.
  const previousStatus = useRef(new Map<string, Camera["status"]>());
  useEffect(() => {
    if (!cameras) return;
    let alarm = false;
    for (const camera of cameras) {
      const before = previousStatus.current.get(camera.id);
      if (before === "online" && camera.status === "offline") {
        notify(`${camera.name} offline`, true);
        alarm = true;
      } else if (before === "offline" && camera.status === "online") {
        notify(`${camera.name} kembali online`);
      }
      previousStatus.current.set(camera.id, camera.status);
    }
    if (alarm && alertSound) playAlert();
  }, [cameras, alertSound, notify]);

  // --- Saringan & urutan ---
  const all = useMemo(() => cameras ?? [], [cameras]);
  const groups = useMemo(
    () => [...new Set(all.map((c) => c.group).filter((g): g is string => g !== null))],
    [all],
  );
  const scoped = useMemo(() => {
    const text = query.trim().toLowerCase();
    return all.filter(
      (c) =>
        (!group || c.group === group) &&
        (!text || c.name.toLowerCase().includes(text) || c.ip.includes(text)),
    );
  }, [all, group, query]);
  const matches: Record<StatusFilter, (c: Camera) => boolean> = {
    all: () => true,
    online: (c) => c.status === "online",
    offline: (c) => c.status === "offline",
    pinned: (c) => pins.includes(c.id),
  };
  const counts = {
    all: scoped.length,
    online: scoped.filter(matches.online).length,
    offline: scoped.filter(matches.offline).length,
    pinned: scoped.filter(matches.pinned).length,
  };
  const filtered = scoped.filter(matches[status]);
  const ordered = [
    ...filtered.filter((c) => pins.includes(c.id)),
    ...filtered.filter((c) => !pins.includes(c.id)),
  ];

  const togglePin = (id: string) =>
    setPins(pins.includes(id) ? pins.filter((pin) => pin !== id) : [...pins, id]);

  const perPage = tilesPerPage(layout, ordered.length);
  const pageCount = Math.max(1, Math.ceil(ordered.length / perPage));
  const safePage = Math.min(page, pageCount - 1);
  const shown = ordered.slice(safePage * perPage, (safePage + 1) * perPage);
  const selected = all.find((c) => c.id === route.cameraId) ?? null;
  const focused = route.view === "camera" ? selected : null;
  // Tautan ke kamera yang sudah dihapus jatuh kembali ke grid.
  const view: View = route.cameraId && !selected ? "wall" : route.view;
  const latestSmart = useMemo(() => {
    const map = new Map<string, SmartEvent>();
    for (const event of smartEvents) {
      if (!map.has(event.cameraId)) map.set(event.cameraId, event);
    }
    return map;
  }, [smartEvents]);
  const online = all.filter(matches.online).length;
  const offline = all.filter(matches.offline).length;
  // Nomor event mulai lagi dari 1 bila riwayat di server dihapus.
  const seen = seenEventId > (events[0]?.id ?? 0) ? 0 : seenEventId;
  const unread = events.filter((e) => e.type === "offline" && e.id > seen).length;

  useEffect(() => {
    const onHash = () => {
      setRoute(readRoute());
      setListOpen(false);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const openCamera = useCallback((id: string | null) => {
    go(id ? `kamera/${id}` : "");
    setListOpen(false);
  }, []);
  // Tanggal dan jam rekaman dipertahankan saat berpindah kamera.
  const playbackPosition = useRef<PlaybackPosition | null>(null);
  const selectCamera = (id: string) => {
    if (view === "playback") go(`rekaman/${id}`);
    else openCamera(id);
  };

  const step = (direction: 1 | -1, skipOffline = false) => {
    if (focused) {
      const pool = (ordered.length > 0 ? ordered : all).filter(
        (c) => !skipOffline || c.status !== "offline",
      );
      if (pool.length === 0) return;
      const index = pool.findIndex((c) => c.id === focused.id);
      const next = index < 0 ? 0 : (index + direction + pool.length) % pool.length;
      openCamera(pool[next].id);
    } else {
      setPage((safePage + direction + pageCount) % pageCount);
    }
  };

  // --- Patroli: ganti halaman, atau ganti kamera bila satu halaman sudah memuat semua ---
  const togglePatrol = () => {
    if (!patrol && !focused && pageCount === 1) {
      const first = ordered.find((c) => c.status !== "offline");
      if (!first) return notify("Tidak ada kamera online untuk patroli.");
      openCamera(first.id);
    }
    setPatrol(!patrol);
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    if (!patrol || recording || (view !== "wall" && view !== "camera")) return;
    const timer = window.setInterval(() => stepRef.current(1, true), patrolSeconds * 1000);
    return () => window.clearInterval(timer);
  }, [patrol, recording, patrolSeconds, route, page, view]);
  const leaveFocus = () => {
    setPatrol(false);
    openCamera(null);
  };

  // --- Mode dinding ---
  const toggleWall = () => {
    if (wall) {
      setWall(false);
      if (document.fullscreenElement) void document.exitFullscreen();
    } else {
      setWall(true);
      void document.documentElement.requestFullscreen?.().catch(() => undefined);
    }
  };
  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement) setWall(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  useWakeLock(wall || patrol);

  // --- Pintasan keyboard ---
  const onKeyRef = useRef<(event: KeyboardEvent) => void>(() => {});
  onKeyRef.current = (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("input, select, textarea, dialog")) {
      if (event.key === "Escape") (event.target as HTMLElement).blur();
      return;
    }
    if (view !== "wall" && view !== "camera") {
      if (event.key === "?") helpRef.current?.showModal();
      else if (event.key === "Escape") {
        if (wall) toggleWall();
        else if (activityOpen) setActivityOpen(false);
        else if (view === "playback" && selected) openCamera(selected.id);
        else go("");
      }
      return;
    }
    const preset = LAYOUTS[Number(event.key) - 1];
    if (preset && !focused) {
      setLayout(preset.id);
      setPage(0);
    } else if (event.key === "ArrowRight") step(1);
    else if (event.key === "ArrowLeft") step(-1);
    else if (event.key === "Escape") {
      if (wall) toggleWall();
      else if (activityOpen) setActivityOpen(false);
      else if (focused) leaveFocus();
    } else if (event.key === "/") {
      event.preventDefault();
      setListOpen(true);
      requestAnimationFrame(() => searchRef.current?.focus());
    } else if (event.key === "?") helpRef.current?.showModal();
    else if (event.key.toLowerCase() === "p") togglePatrol();
    else if (event.key.toLowerCase() === "w") toggleWall();
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyRef.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const gridActive = useKeepAlive(view === "wall", GRID_KEEPALIVE_MS);
  const { ref: gridRef, width, height } = useSize();
  const shape = gridShape(layout, shown.length, width, height);

  return (
    <div className="app" data-wall={wall}>
      <header className="topbar">
        <button
          type="button"
          className="only-narrow"
          aria-label="Daftar kamera"
          aria-expanded={listOpen}
          onClick={() => setListOpen(!listOpen)}
        >
          <Icon name="menu" />
        </button>
        <h1>
          <a href="#/">Live View CCTV</a>
        </h1>
        {cameras && (
          <p className="summary" data-bad={offline > 0}>
            {offline > 0 ? `${offline} kamera offline` : `${online} dari ${all.length} online`}
          </p>
        )}
        <Clock />
        <NavButton icon="report" label="Laporan" active={view === "report"} path="laporan" />
        <NavButton icon="settings" label="Kelola kamera" active={view === "manage"} path="kelola" />
        <button
          type="button"
          aria-label="Kejadian smart"
          title="Kejadian smart"
          aria-expanded={smartOpen}
          onClick={() => {
            setSmartOpen(!smartOpen);
            setActivityOpen(false);
          }}
        >
          <Icon name="spark" />
        </button>
        <button
          type="button"
          aria-label={`Riwayat gangguan${unread ? `, ${unread} baru` : ""}`}
          title="Riwayat gangguan"
          aria-expanded={activityOpen}
          onClick={() => {
            setActivityOpen(!activityOpen);
            setSmartOpen(false);
            setSeenEventId(events[0]?.id ?? 0);
          }}
        >
          <Icon name="bell" />
          {unread > 0 && <span className="badge">{unread > 99 ? "99+" : unread}</span>}
        </button>
        <button
          type="button"
          className="only-wide"
          aria-label="Pintasan keyboard"
          title="Pintasan keyboard"
          onClick={() => helpRef.current?.showModal()}
        >
          <Icon name="help" />
        </button>
        <button
          type="button"
          aria-label={`Keluar dari akun ${username}`}
          title={`Keluar (${username})`}
          onClick={() => void logout().then(onSignedOut)}
        >
          <Icon name="logout" />
        </button>
      </header>

      <div className="body">
        <Sidebar
          cameras={ordered}
          counts={counts}
          groups={groups}
          query={query}
          status={status}
          group={group}
          focusedId={route.cameraId}
          pins={pins}
          open={listOpen}
          searchRef={searchRef}
          onQuery={setQuery}
          onStatus={setStatus}
          onGroup={setGroup}
          onSelect={selectCamera}
        />
        {listOpen && <div className="scrim" onClick={() => setListOpen(false)} />}

        <main>
          {loadError && (
            <div className="banner" role="alert">
              {loadError}
            </div>
          )}
          <div className="wall" data-behind={view !== "wall"}>
            <div className="toolbar">
              <div className="segmented" role="group" aria-label="Tata letak">
                {LAYOUTS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={layout === item.id}
                    title={item.title}
                    onClick={() => {
                      setLayout(item.id);
                      setPage(0);
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <button type="button" className="only-wide" aria-pressed={cover} onClick={() => setCover(!cover)}>
                Penuhi bingkai
              </button>
              {pageCount > 1 && (
                <div className="pager">
                  <button type="button" aria-label="Halaman sebelumnya" onClick={() => step(-1)}>
                    <Icon name="back" />
                  </button>
                  <span>
                    {safePage + 1} / {pageCount}
                  </span>
                  <button type="button" aria-label="Halaman berikutnya" onClick={() => step(1)}>
                    <Icon name="next" />
                  </button>
                </div>
              )}
              <span className="spacer" />
              <PatrolControl
                active={patrol}
                seconds={patrolSeconds}
                onToggle={togglePatrol}
                onSeconds={setPatrolSeconds}
              />
              <button type="button" className="only-wide" onClick={toggleWall}>
                <Icon name="expand" />
                Mode dinding
              </button>
            </div>
            <div
              ref={gridRef}
              className="grid"
              data-cover={cover}
              data-scroll={shape.scroll}
              data-spotlight={layout === "spotlight"}
              style={{
                gridTemplateColumns: `repeat(${shape.columns}, minmax(0, 1fr))`,
                gridTemplateRows: shape.scroll ? undefined : `repeat(${shape.rows}, minmax(0, 1fr))`,
              }}
            >
              {shown.map((camera) => (
                <CameraTile
                  key={camera.id}
                  camera={camera}
                  stream={layout === "1" ? "main" : "sub"}
                  active={gridActive}
                  pinned={pins.includes(camera.id)}
                  smartEvent={latestSmart.get(camera.id) ?? null}
                  onSelect={() => openCamera(camera.id)}
                  onTogglePin={() => togglePin(camera.id)}
                  onNotice={onNotice}
                />
              ))}
            </div>
            {cameras && shown.length === 0 && (
              <div className="nothing">
                <p>Tidak ada kamera yang cocok dengan saringan.</p>
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setStatus("all");
                    setGroup("");
                  }}
                >
                  Tampilkan semua kamera
                </button>
              </div>
            )}
          </div>
          {focused && (
            <>
              <FocusView
                key={focused.id}
                camera={focused}
                pinned={pins.includes(focused.id)}
                onTogglePin={() => togglePin(focused.id)}
                onRecordings={
                  playback
                    ? () => {
                        setPatrol(false);
                        go(`rekaman/${focused.id}`);
                      }
                    : null
                }
                onBack={leaveFocus}
                onStep={step}
                onNotice={onNotice}
                onRecordingChange={setRecording}
              />
              {patrol && (
                <div className="patrol-note">
                  <PatrolControl
                    active
                    seconds={patrolSeconds}
                    onToggle={togglePatrol}
                    onSeconds={setPatrolSeconds}
                  />
                  {recording && <span>Patroli menunggu rekaman selesai</span>}
                </div>
              )}
            </>
          )}
          {view === "playback" && selected && (
            <PlaybackView
              key={selected.id}
              camera={selected}
              positionRef={playbackPosition}
              onLive={() => openCamera(selected.id)}
              onNotice={onNotice}
            />
          )}
          {view === "report" && <ReportView />}
          {view === "manage" && (
            <ManageView groups={groups} onNotice={onNotice} onChanged={() => void refresh()} />
          )}
        </main>

        {smartOpen && (
          <SmartPanel
            events={smartEvents}
            enabled={smartEnabled}
            onSelect={openCamera}
            onClose={() => setSmartOpen(false)}
          />
        )}
        {activityOpen && (
          <ActivityPanel
            events={events}
            cameras={all}
            alertSound={alertSound}
            onAlertSound={setAlertSound}
            onSelect={openCamera}
            onClose={() => setActivityOpen(false)}
          />
        )}
      </div>

      <div className="notices" role="status">
        {notices.map((notice) => (
          <p key={notice.id} data-alert={notice.alert}>
            {notice.text}
          </p>
        ))}
      </div>

      <dialog
        ref={helpRef}
        aria-label="Pintasan keyboard"
        onClick={(event) => {
          if (event.target === helpRef.current) helpRef.current?.close();
        }}
      >
        <h2>Pintasan keyboard</h2>
        <dl>
          {SHORTCUTS.map(([key, label]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
        <form method="dialog">
          <button type="submit">Tutup</button>
        </form>
      </dialog>
    </div>
  );
}

function NavButton(props: { icon: IconName; label: string; active: boolean; path: string }) {
  return (
    <button
      type="button"
      className="nav"
      aria-label={props.label}
      aria-current={props.active ? "page" : undefined}
      onClick={() => go(props.active ? "" : props.path)}
    >
      <Icon name={props.icon} />
      <span className="only-wide">{props.label}</span>
    </button>
  );
}

function PatrolControl(props: {
  active: boolean;
  seconds: number;
  onToggle: () => void;
  onSeconds: (value: number) => void;
}) {
  return (
    <div className="patrol">
      <button
        type="button"
        aria-pressed={props.active}
        title="Ganti tampilan otomatis"
        onClick={props.onToggle}
      >
        <Icon name={props.active ? "pause" : "play"} />
        Patroli
      </button>
      <select
        aria-label="Jeda patroli"
        value={props.seconds}
        onChange={(event) => props.onSeconds(Number(event.target.value))}
      >
        {PATROL_SECONDS.map((s) => (
          <option key={s} value={s}>
            {s} dtk
          </option>
        ))}
      </select>
    </div>
  );
}

const clockTime = new Intl.DateTimeFormat("id-ID", { timeStyle: "medium" });
const clockDate = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long" });

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <time className="clock">
      <span>{clockDate.format(now)}</span>
      <b>{clockTime.format(now)}</b>
    </time>
  );
}

/** true selama `on`, lalu tetap true selama `ms` setelah `on` menjadi false. */
function useKeepAlive(on: boolean, ms: number): boolean {
  const [alive, setAlive] = useState(on);
  useEffect(() => {
    if (on) {
      setAlive(true);
      return;
    }
    const timer = window.setTimeout(() => setAlive(false), ms);
    return () => window.clearTimeout(timer);
  }, [on, ms]);
  return on || alive;
}

function useSize() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 1280, height: 720 });
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      // Grid yang disembunyikan mode fokus berukuran 0; pertahankan ukuran terakhir.
      if (width > 0) setSize({ width, height });
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return { ref, ...size };
}

/** Cegah layar monitor mati selama mode dinding/patroli. */
function useWakeLock(on: boolean): void {
  useEffect(() => {
    if (!on || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (cancelled) void next.release();
        else lock = next;
      } catch {
        // Ditolak browser (mis. hemat baterai); tidak penting untuk live view.
      }
    };
    void acquire();
    // Browser melepas kunci saat tab disembunyikan.
    document.addEventListener("visibilitychange", acquire);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", acquire);
      void lock?.release();
    };
  }, [on]);
}
