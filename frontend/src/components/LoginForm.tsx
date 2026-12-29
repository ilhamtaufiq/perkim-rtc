import { useState } from "react";
import { login } from "../api";

export function LoginForm({ onLoggedIn }: { onLoggedIn: (username: string) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="login">
      <Scene />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          setError(null);
          login(username, password)
            .then((me) => onLoggedIn(me.username))
            .catch((err: unknown) => setError(err instanceof Error ? err.message : "Login gagal."))
            .finally(() => setBusy(false));
        }}
      >
        <h1>Live View CCTV</h1>
        <p>Masuk untuk melihat kamera di jaringan kantor.</p>
        <label>
          Username
          <input
            id="login-username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            required
          />
        </label>
        <label>
          Password
          <input
            id="login-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        {error && (
          <div className="banner" role="alert">
            {error}
          </div>
        )}
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Memeriksa…" : "Masuk"}
        </button>
      </form>
    </div>
  );
}

const HOUSES = [
  [40, 560, 190], [250, 590, 160], [430, 548, 210], [660, 585, 170],
  [-60, 690, 230], [190, 715, 210], [420, 690, 240], [680, 720, 220],
];

/** Permukiman di lereng gunung saat senja, dilihat dari kamera di tiang. */
function Scene() {
  return (
    <svg className="scene" viewBox="0 0 860 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="sky" x2="0" y2="1">
          <stop offset="0" stopColor="#2f6f73" />
          <stop offset="1" stopColor="#f0c9a0" />
        </linearGradient>
      </defs>
      <rect width="860" height="900" fill="url(#sky)" />
      <circle cx="500" cy="190" r="54" fill="#fbe6c4" />
      <path d="M-20 520 C120 470 220 250 330 215 C370 205 390 225 420 260 C520 380 680 470 880 500V900H-20Z" fill="#5d8f88" />
      <path d="M330 215 C370 205 390 225 420 260 C520 380 680 470 880 500V560H470C440 430 390 320 330 215Z" fill="#4a7a76" />
      <path d="M-20 560 C180 470 360 520 520 500 S780 450 880 490V900H-20Z" fill="#2f5d56" />
      {HOUSES.map(([x, y, w]) => (
        <g key={`${x}-${y}`} transform={`translate(${x} ${y}) scale(${w / 200})`}>
          <path d="M20 60H180V170H20Z" fill="#f1e4cf" />
          <path d="M120 60H180V170H120Z" fill="#cdb99c" />
          <path d="M0 66 40 8H160L200 66Z" fill="#b5532f" />
          <path d="M120 66 160 8 200 66Z" fill="#8d3d22" />
          <path d="M44 88H92V122H44Z" fill="#ffd98a" />
          <path d="M134 90H162V170H134Z" fill="#5a3a2a" />
        </g>
      ))}
      <path d="M-20 850 C240 820 560 870 880 830V900H-20Z" fill="#173530" />
      <path d="M748 210H766V900H748Z" fill="#14211f" />
      <path d="M600 200 740 160 760 214 620 262Z" fill="#eef1ec" />
      <path d="M620 262 760 214 766 232 628 280Z" fill="#a9b4ae" />
      <path d="M592 204 612 198 632 268 612 274Z" fill="#17201c" />
      <circle cx="606" cy="237" r="10" fill="#d9483b" />
    </svg>
  );
}
