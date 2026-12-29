import { useCallback, useEffect, useRef, useState } from "react";
import type { Camera } from "../api";
import { captureName, downloadBlob } from "../lib/capture";

/** Rekaman ditahan di memori browser, jadi dibatasi. */
const MAX_SECONDS = 10 * 60;
const TYPES = ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];

/** Rekam stream yang sedang diputar ke file lokal. Berhenti otomatis bila stream putus. */
export function useRecorder(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  camera: Camera,
  live: boolean,
  /** Waktu gambar yang sedang tampil, untuk nama file. */
  now: () => Date = () => new Date(),
) {
  const nowRef = useRef(now);
  nowRef.current = now;
  const recorderRef = useRef<MediaRecorder | null>(null);
  const [seconds, setSeconds] = useState<number | null>(null);

  const stop = useCallback(() => {
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  }, []);

  const start = useCallback(() => {
    const source = videoRef.current?.srcObject;
    const mimeType =
      typeof MediaRecorder === "undefined"
        ? undefined
        : TYPES.find((type) => MediaRecorder.isTypeSupported(type));
    if (!(source instanceof MediaStream) || !mimeType) {
      throw new Error("Browser ini tidak mendukung perekaman.");
    }
    // Track audio kosong (kamera tanpa mikrofon) membuat hasil rekaman macet.
    const tracks = source.getTracks().filter((track) => track.kind === "video" || !track.muted);
    const recorder = new MediaRecorder(new MediaStream(tracks), { mimeType });
    const chunks: Blob[] = [];
    const name = captureName(camera, nowRef.current());
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    recorder.onstop = () => {
      recorderRef.current = null;
      setSeconds(null);
      if (chunks.length > 0) {
        const extension = mimeType.startsWith("video/mp4") ? "mp4" : "webm";
        downloadBlob(new Blob(chunks, { type: mimeType }), `${name}.${extension}`);
      }
    };
    recorder.start(1000);
    recorderRef.current = recorder;
    setSeconds(0);
  }, [camera, videoRef]);

  const recording = seconds !== null;
  useEffect(() => {
    if (!recording) return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      setSeconds((current) => (current === null ? null : elapsed));
      if (elapsed >= MAX_SECONDS) stop();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [recording, stop]);

  useEffect(() => {
    if (!live) stop();
  }, [live, stop]);
  useEffect(() => stop, [stop]);

  return { recording, seconds, start, stop };
}
