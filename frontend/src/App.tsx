import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchCameras, fetchMe, login, logout, type Camera } from "./api";
import { CameraTile } from "./components/CameraTile";

type GridMode = 1 | 4 | 9 | 16;
const GRID_MODES: GridMode[] = [1, 4, 9, 16];

export default function App() {
  const [username, setUsername] = useState<string | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [gridMode, setGridMode] = useState<GridMode>(16);
  const [page, setPage] = useState(0);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [muted, setMuted] = useState(true);
  const focusRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    fetchMe()
      .then((me) => setUsername(me.username))
      .catch(() => setUsername(null))
      .finally(() => setAuthChecked(true));
  }, []);

  const refreshCameras = useCallback(async () => {
    try {
      setCameras(await fetchCameras());
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Gagal memuat daftar kamera.");
    }
  }, []);

  useEffect(() => {
    if (!username) return;
    void refreshCameras();
    const timer = window.setInterval(() => void refreshCameras(), 10_000);
    return () => window.clearInterval(timer);
  }, [username, refreshCameras]);

  const pageCount = Math.max(1, Math.ceil(cameras.length / gridMode));
  const safePage = Math.min(page, pageCount - 1);
  const visibleCameras = useMemo(
    () => cameras.slice(safePage * gridMode, safePage * gridMode + gridMode),
    [cameras, safePage, gridMode],
  );
  const focusedCamera = cameras.find((c) => c.id === focusedId) ?? null;
  const onlineCount = cameras.filter((c) => c.status === "online").length;

  if (!authChecked) {
    return <div className="center-note">Memuat…</div>;
  }
  if (!username) {
    return <LoginForm onLoggedIn={setUsername} />;
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <div>
            <h1>Live View CCTV</h1>
            <p>
              {onlineCount}/{cameras.length} kamera online
            </p>
          </div>
        </div>
        <div className="toolbar">
          {!focusedCamera && (
            <div className="grid-switch" role="group" aria-label="Mode grid">
              {GRID_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={gridMode === mode ? "active" : ""}
                  onClick={() => {
                    setGridMode(mode);
                    setPage(0);
                  }}
                >
                  {mode}
                </button>
              ))}
            </div>
          )}
          <button type="button" onClick={() => setMuted((m) => !m)}>
            {muted ? "Suara: Mati" : "Suara: Hidup"}
          </button>
          <span className="user-chip">{username}</span>
          <button
            type="button"
            onClick={() => {
              void logout().then(() => {
                setUsername(null);
                setCameras([]);
                setFocusedId(null);
              });
            }}
          >
            Keluar
          </button>
        </div>
      </header>

      {loadError && <div className="banner-error">{loadError}</div>}

      {focusedCamera ? (
        <main className="focus-wrap">
          <div className="focus-head">
            <button type="button" onClick={() => setFocusedId(null)}>
              ← Kembali ke grid
            </button>
            <span>
              {focusedCamera.name} · {focusedCamera.ip} · stream utama
            </span>
            <button
              type="button"
              onClick={() => {
                void focusRef.current?.requestFullscreen?.().catch(() => undefined);
              }}
            >
              Layar penuh
            </button>
          </div>
          <div ref={focusRef} className="focus-stage">
            <CameraTile
              key={focusedCamera.id}
              camera={focusedCamera}
              stream="main"
              muted={muted}
              focused
            />
          </div>
        </main>
      ) : (
        <main>
          <div
            className="grid"
            style={{
              gridTemplateColumns: `repeat(${Math.ceil(Math.sqrt(gridMode))}, minmax(0, 1fr))`,
            }}
          >
            {visibleCameras.map((camera) => (
              <CameraTile
                key={camera.id}
                camera={camera}
                stream={gridMode === 1 ? "main" : "sub"}
                muted={muted}
                onSelect={(selected) => setFocusedId(selected.id)}
              />
            ))}
            {visibleCameras.length === 0 && !loadError && (
              <div className="center-note">Belum ada kamera pada konfigurasi.</div>
            )}
          </div>
          {pageCount > 1 && (
            <div className="pager">
              <button
                type="button"
                disabled={safePage === 0}
                onClick={() => setPage(safePage - 1)}
              >
                ← Sebelumnya
              </button>
              <span>
                Halaman {safePage + 1} dari {pageCount}
              </span>
              <button
                type="button"
                disabled={safePage >= pageCount - 1}
                onClick={() => setPage(safePage + 1)}
              >
                Berikutnya →
              </button>
            </div>
          )}
          <p className="hint">
            Klik kamera untuk melihat stream utama. Menambah/mengubah kamera cukup edit{" "}
            <code>config/cameras.json</code> di server lalu jalankan ulang backend.
          </p>
        </main>
      )}
    </div>
  );
}

function LoginForm({ onLoggedIn }: { onLoggedIn: (username: string) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="login-wrap">
      <form
        className="login-card"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          setError(null);
          login(username, password)
            .then((me) => onLoggedIn(me.username))
            .catch((err: unknown) =>
              setError(err instanceof Error ? err.message : "Login gagal."),
            )
            .finally(() => setBusy(false));
        }}
      >
        <span className="brand-mark brand-mark-large" aria-hidden="true" />
        <h1>Live View CCTV</h1>
        <p>Masuk untuk melihat kamera di jaringan kantor.</p>
        <label>
          Username
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            required
          />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        {error && <div className="banner-error">{error}</div>}
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Memeriksa…" : "Masuk"}
        </button>
      </form>
    </div>
  );
}
