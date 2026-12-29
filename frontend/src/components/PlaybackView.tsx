import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { exchangePlayback, fetchRecordings, type Camera } from "../api";
import { useRecorder } from "../hooks/useRecorder";
import { useWebRtcStream } from "../hooks/useWebRtcStream";
import { useZoom } from "../hooks/useZoom";
import { saveSnapshot } from "../lib/capture";
import { Icon } from "./Icon";

export interface PlaybackPosition {
  date: string;
  second: number;
}

/** Semua waktu di sini adalah detik sejak 00.00 menurut jam NVR. */
interface Span {
  start: number;
  end: number;
}

interface Props {
  camera: Camera;
  positionRef: RefObject<PlaybackPosition | null>;
  onLive: () => void;
  onNotice: (message: string) => void;
}

const DAY = 86_400;
/** Menggeser garis waktu tidak boleh membuka sesi NVR di setiap piksel. */
const SEEK_DELAY_MS = 350;
const HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24];

const pad = (n: number) => String(n).padStart(2, "0");
const toClock = (s: number, separator = ".") =>
  [Math.floor(s / 3600), Math.floor(s / 60) % 60, Math.floor(s) % 60].map(pad).join(separator);
const toSecond = (time: string) => {
  const [h = 0, m = 0, s = 0] = time.split(":").map(Number);
  return h * 3600 + m * 60 + s;
};
const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};
const secondNow = () => toSecond(new Date().toTimeString().slice(0, 8));

export function PlaybackView({ camera, positionRef, onLive, onNotice }: Props) {
  const [date, setDate] = useState(() => positionRef.current?.date ?? today());
  const [spans, setSpans] = useState<Span[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchCount, setSearchCount] = useState(0);
  const [cursor, setCursor] = useState(
    () => positionRef.current?.second ?? Math.max(0, secondNow() - 600),
  );
  const [clip, setClip] = useState<(Span & { session: number }) | null>(null);
  /** Pengguna ingin memutar, termasuk selama jeda sebelum sesi dibuka. */
  const [wanted, setWanted] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const seekTimer = useRef<number | undefined>(undefined);
  const { stageRef, zoom, transform, zoomBy, reset } = useZoom();

  const { state, error } = useWebRtcStream({
    sourceKey: `${camera.id}/${date}/${clip?.session}`,
    exchange: (sdp) =>
      exchangePlayback(
        camera.id,
        `${date}T${toClock(clip!.start, ":")}`,
        `${date}T${toClock(clip!.end, ":")}`,
        sdp,
      ),
    retry: false,
    active: clip !== null,
    reachable: true,
    videoRef,
  });
  const live = clip !== null && state === "live";

  const momentRef = useRef(new Date());
  const [y, m, d] = date.split("-").map(Number);
  momentRef.current = new Date(y, m - 1, d, 0, 0, cursor);
  const recorder = useRecorder(videoRef, camera, live, () => momentRef.current);

  useEffect(() => {
    positionRef.current = { date, second: cursor };
  }, [date, cursor, positionRef]);

  useEffect(() => {
    let cancelled = false;
    setSpans(null);
    setSearchError(null);
    fetchRecordings(camera.id, date).then(
      (segments) => {
        if (cancelled) return;
        setSpans(
          segments.map((s) => ({ start: toSecond(s.start.slice(11)), end: toSecond(s.end.slice(11)) })),
        );
      },
      (err: Error) => {
        if (!cancelled) setSearchError(err.message);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [camera.id, date, searchCount]);

  const stop = useCallback(() => {
    window.clearTimeout(seekTimer.current);
    setWanted(false);
    setClip(null);
  }, []);
  useEffect(() => () => window.clearTimeout(seekTimer.current), []);

  /** Putar dari detik tertentu; di celah, lompat ke rekaman berikutnya. */
  const playFrom = useCallback(
    (second: number) => {
      window.clearTimeout(seekTimer.current);
      const span = spans?.find((s) => s.end - 1 > second);
      if (!span) {
        stop();
        onNotice("Tidak ada rekaman setelah waktu ini.");
        return;
      }
      const start = Math.max(span.start, Math.floor(second));
      setCursor(start);
      setWanted(true);
      // Putuskan yang lama sekarang; sesi baru dibuka setelah geseran berhenti.
      setClip(null);
      seekTimer.current = window.setTimeout(
        () => setClip((c) => ({ start, end: span.end, session: (c?.session ?? 0) + Date.now() })),
        SEEK_DELAY_MS,
      );
    },
    [spans, onNotice, stop],
  );

  const seek = (second: number) => {
    const target = Math.min(DAY - 1, Math.max(0, second));
    setCursor(target);
    if (spans?.length) playFrom(target);
  };

  // Posisi = awal klip + lama video berjalan. Di akhir klip lanjut ke rekaman
  // berikutnya; harus diputus dari sini karena go2rtc akan mengulang klip dari awal.
  useEffect(() => {
    if (!live || !clip) return;
    const base = videoRef.current?.currentTime ?? 0;
    const timer = window.setInterval(() => {
      const position = clip.start + (videoRef.current?.currentTime ?? base) - base;
      if (position >= clip.end) playFrom(clip.end);
      else setCursor(position);
    }, 250);
    return () => window.clearInterval(timer);
  }, [live, clip, playFrom]);

  const snapshot = () => {
    saveSnapshot(videoRef.current, camera, momentRef.current).then(
      () => onNotice(`Foto ${camera.name} disimpan`),
      (err: Error) => onNotice(err.message),
    );
  };
  const toggleRecording = () => {
    if (recorder.recording) {
      recorder.stop();
      onNotice("Klip disimpan ke folder unduhan");
      return;
    }
    try {
      recorder.start();
    } catch (err) {
      onNotice((err as Error).message);
    }
  };

  const changeDate = (value: string) => {
    if (!/^\d{4}-\d\d-\d\d$/.test(value)) return;
    stop();
    setDate(value);
  };
  const shiftDate = (days: number) => {
    const next = new Date(y, m - 1, d + days);
    changeDate(`${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`);
  };

  const recorded = spans?.reduce((sum, s) => sum + s.end - s.start, 0) ?? 0;
  const pending = wanted && !live && state !== "error";

  return (
    <section className="focus" aria-label={`Rekaman ${camera.name}`}>
      <header className="focus-head">
        <button type="button" onClick={onLive}>
          <Icon name="back" />
          Siaran langsung
        </button>
        <div className="focus-title">
          <h2>Rekaman {camera.name}</h2>
          <span>{[camera.group, camera.ip].filter(Boolean).join(" · ")}</span>
        </div>
        <div className="controls">
          <button type="button" aria-label="Tanggal sebelumnya" onClick={() => shiftDate(-1)}>
            <Icon name="back" />
          </button>
          <input
            id="playback-date"
            type="date"
            aria-label="Tanggal rekaman"
            value={date}
            max={today()}
            onChange={(event) => changeDate(event.target.value)}
          />
          <button
            type="button"
            aria-label="Tanggal berikutnya"
            disabled={date >= today()}
            onClick={() => shiftDate(1)}
          >
            <Icon name="next" />
          </button>
        </div>
      </header>

      <div ref={stageRef} className="stage" data-zoomed={zoom > 1}>
        <video ref={videoRef} autoPlay playsInline muted style={{ transform }} />
        {!live && (
          <div className="overlay">
            {searchError ? (
              <>
                <strong>Rekaman tidak bisa dimuat</strong>
                <span>{searchError}</span>
              </>
            ) : spans === null ? (
              <strong>Mencari rekaman di NVR…</strong>
            ) : spans.length === 0 ? (
              <strong>Tidak ada rekaman pada tanggal ini</strong>
            ) : pending ? (
              <strong>Membuka rekaman {toClock(cursor)}…</strong>
            ) : state === "error" && clip ? (
              <>
                <strong>Pemutaran berhenti</strong>
                <span>{error}</span>
              </>
            ) : (
              <strong>Pilih waktu pada garis di bawah, atau tekan Putar</strong>
            )}
          </div>
        )}
        {recorder.recording && <span className="rec">Merekam klip</span>}
      </div>

      <div className="timeline">
        <div className="track">
          {spans?.map((s) => (
            <i
              key={s.start}
              style={{ left: `${(s.start / DAY) * 100}%`, width: `${((s.end - s.start) / DAY) * 100}%` }}
            />
          ))}
          <b style={{ left: `${(cursor / DAY) * 100}%` }} />
          <input
            id="playback-seek"
            type="range"
            min={0}
            max={DAY - 1}
            step={1}
            value={Math.floor(cursor)}
            disabled={!spans?.length}
            aria-label="Waktu rekaman"
            aria-valuetext={toClock(cursor)}
            onChange={(event) => seek(Number(event.target.value))}
          />
        </div>
        <div className="hours" aria-hidden="true">
          {HOURS.map((hour) => (
            <span key={hour} style={{ left: `${(hour / 24) * 100}%` }}>
              {pad(hour)}
            </span>
          ))}
        </div>
      </div>

      <footer className="focus-foot">
        <div className="controls">
          <button
            type="button"
            className="primary"
            disabled={!spans?.length}
            onClick={() => (live || pending ? stop() : playFrom(cursor))}
          >
            <Icon name={live || pending ? "pause" : "play"} />
            {live || pending ? "Jeda" : "Putar"}
          </button>
          <input
            id="playback-time"
            type="time"
            step={1}
            aria-label="Lompat ke jam"
            value={toClock(cursor, ":")}
            onChange={(event) => {
              if (event.target.value) seek(toSecond(event.target.value));
            }}
          />
        </div>
        <div className="controls">
          {[-60, -10, 10, 60].map((step) => (
            <button
              key={step}
              type="button"
              disabled={!spans?.length}
              onClick={() => seek(cursor + step)}
            >
              {step > 0 ? "+" : "−"}
              {Math.abs(step) === 60 ? "1 mnt" : "10 dtk"}
            </button>
          ))}
        </div>
        <div className="controls">
          <button type="button" disabled={!live} onClick={snapshot}>
            <Icon name="camera" />
            Foto
          </button>
          <button
            type="button"
            className={recorder.recording ? "recording" : ""}
            disabled={!live}
            onClick={toggleRecording}
          >
            <span className="rec-dot" />
            {recorder.recording ? "Selesai" : "Simpan klip"}
          </button>
        </div>
        <div className="controls">
          <button type="button" aria-label="Perkecil" disabled={zoom <= 1} onClick={() => zoomBy(1 / 1.5)}>
            <Icon name="minus" />
          </button>
          <button type="button" className="zoom-value" title="Kembalikan ukuran" onClick={reset}>
            {zoom.toFixed(1).replace(".", ",")}×
          </button>
          <button type="button" aria-label="Perbesar" onClick={() => zoomBy(1.5)}>
            <Icon name="plus" />
          </button>
        </div>
        <span className="focus-stats">
          {spans && spans.length > 0 && `Terekam ${(recorded / 3600).toFixed(1).replace(".", ",")} jam`}
        </span>
        <button
          type="button"
          aria-label="Cari ulang rekaman"
          title="Cari ulang rekaman"
          onClick={() => setSearchCount((n) => n + 1)}
        >
          <Icon name="refresh" />
        </button>
      </footer>
    </section>
  );
}
