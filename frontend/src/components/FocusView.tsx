import { useCallback, useEffect, useRef, useState } from "react";
import { exchangeSdp, type Camera } from "../api";
import { useRecorder } from "../hooks/useRecorder";
import { useWebRtcStream } from "../hooks/useWebRtcStream";
import { useZoom } from "../hooks/useZoom";
import { saveSnapshot } from "../lib/capture";
import { formatBitrate } from "../lib/format";
import { Icon } from "./Icon";
import { StreamOverlay } from "./StreamOverlay";

interface Props {
  camera: Camera;
  pinned: boolean;
  onTogglePin: () => void;
  /** null = NVR belum diatur di server. */
  onRecordings: (() => void) | null;
  onBack: () => void;
  onStep: (direction: 1 | -1) => void;
  onNotice: (message: string) => void;
  /** Rekaman berjalan: patroli tidak boleh berpindah kamera. */
  onRecordingChange: (recording: boolean) => void;
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export function FocusView(props: Props) {
  const { camera, pinned, onTogglePin, onRecordings, onBack, onStep, onNotice, onRecordingChange } = props;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [stream, setStream] = useState<"main" | "sub">("main");
  const [muted, setMuted] = useState(true);
  const { stageRef, zoom, transform, zoomBy, reset } = useZoom();
  const { state, error, stats, reconnectNow } = useWebRtcStream({
    sourceKey: `${camera.id}/${stream}/${camera.revision}`,
    exchange: (sdp) => exchangeSdp(camera.id, stream, sdp),
    active: true,
    reachable: camera.status === "online",
    videoRef,
  });
  const live = state === "live";
  const recorder = useRecorder(videoRef, camera, live);

  useEffect(() => {
    onRecordingChange(recorder.recording);
    return () => onRecordingChange(false);
  }, [recorder.recording, onRecordingChange]);

  const snapshot = useCallback(() => {
    saveSnapshot(videoRef.current, camera).then(
      () => onNotice(`Foto ${camera.name} disimpan`),
      (err: Error) => onNotice(err.message),
    );
  }, [camera, onNotice]);

  const toggleRecording = () => {
    if (recorder.recording) {
      recorder.stop();
      onNotice("Rekaman disimpan ke folder unduhan");
      return;
    }
    try {
      recorder.start();
    } catch (err) {
      onNotice((err as Error).message);
    }
  };

  const fullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen?.().catch(() => undefined);
  }, [stageRef]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if ((event.target as HTMLElement).closest("input, select, dialog")) return;
      const key = event.key.toLowerCase();
      if (key === "s" && live) snapshot();
      else if (key === "m") setMuted((m) => !m);
      else if (key === "f") fullscreen();
      else if (key === "+" || key === "=") zoomBy(1.5);
      else if (key === "-") zoomBy(1 / 1.5);
      else if (key === "0") reset();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [live, snapshot, fullscreen, zoomBy, reset]);

  const pip = () => {
    if (document.pictureInPictureElement) void document.exitPictureInPicture();
    else
      videoRef.current
        ?.requestPictureInPicture()
        .catch(() => onNotice("Jendela mengambang tidak tersedia di browser ini."));
  };

  return (
    <section className="focus" aria-label={camera.name}>
      <header className="focus-head">
        <button type="button" onClick={onBack}>
          <Icon name="back" />
          Semua kamera
        </button>
        <div className="focus-title">
          <h2>{camera.name}</h2>
          <span>{[camera.group, camera.ip].filter(Boolean).join(" · ")}</span>
        </div>
        {onRecordings && (
          <button type="button" onClick={onRecordings}>
            <Icon name="history" />
            Rekaman
          </button>
        )}
        <button type="button" aria-pressed={pinned} onClick={onTogglePin}>
          <Icon name="pin" />
          {pinned ? "Disematkan" : "Sematkan"}
        </button>
        <div className="segmented" role="group" aria-label="Kualitas video">
          <button
            type="button"
            aria-pressed={stream === "main"}
            disabled={recorder.recording}
            onClick={() => setStream("main")}
          >
            Tajam
          </button>
          <button
            type="button"
            aria-pressed={stream === "sub"}
            disabled={recorder.recording}
            onClick={() => setStream("sub")}
          >
            Hemat
          </button>
        </div>
      </header>

      <div ref={stageRef} className="stage" data-zoomed={zoom > 1}>
        <video ref={videoRef} autoPlay playsInline muted={muted} style={{ transform }} />
        {!live && <StreamOverlay camera={camera} state={state} error={error} />}
        {recorder.recording && (
          <span className="rec">Merekam {clock(recorder.seconds ?? 0)}</span>
        )}
      </div>

      <footer className="focus-foot">
        <div className="controls">
          <button type="button" aria-label="Kamera sebelumnya" onClick={() => onStep(-1)}>
            <Icon name="back" />
          </button>
          <button type="button" aria-label="Kamera berikutnya" onClick={() => onStep(1)}>
            <Icon name="next" />
          </button>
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
            {recorder.recording ? "Berhenti" : "Rekam"}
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
        <div className="controls">
          <button
            type="button"
            aria-label={muted ? "Hidupkan suara" : "Matikan suara"}
            aria-pressed={!muted}
            onClick={() => setMuted(!muted)}
          >
            <Icon name={muted ? "mute" : "sound"} />
          </button>
          {document.pictureInPictureEnabled && (
            <button type="button" aria-label="Jendela mengambang" disabled={!live} onClick={pip}>
              <Icon name="pip" />
            </button>
          )}
          <button type="button" aria-label="Sambung ulang" onClick={reconnectNow}>
            <Icon name="refresh" />
          </button>
          <button type="button" aria-label="Layar penuh" onClick={fullscreen}>
            <Icon name="expand" />
          </button>
        </div>
        {live && stats.bitrateKbps !== null && (
          <span className="focus-stats">
            {[
              stats.width && `${stats.width}×${stats.height}`,
              stats.fps && `${stats.fps} fps`,
              formatBitrate(stats.bitrateKbps),
              stats.roundTripMs !== null && `${stats.roundTripMs} ms`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )}
      </footer>
    </section>
  );
}
