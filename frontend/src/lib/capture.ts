import type { Camera, CameraEvent, Report } from "../api";
import { formatFull } from "./format";

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** mis. "kamera-01_2026-01-31_14-05-09" — waktu lokal, aman untuk nama file. */
export function captureName(camera: Camera, at = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const slug = camera.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return (
    `${slug || camera.id}_${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}` +
    `_${p(at.getHours())}-${p(at.getMinutes())}-${p(at.getSeconds())}`
  );
}

/** Simpan frame saat ini sebagai PNG, dengan nama kamera + waktu di bawah gambar. */
export async function saveSnapshot(
  video: HTMLVideoElement | null,
  camera: Camera,
  at = new Date(),
): Promise<void> {
  if (!video?.videoWidth) throw new Error("Belum ada gambar untuk disimpan.");
  const { videoWidth: width, videoHeight: height } = video;
  const strip = Math.max(22, Math.round(height * 0.05));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height + strip;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(video, 0, 0, width, height);
  ctx.fillStyle = "#101413";
  ctx.fillRect(0, height, width, strip);
  ctx.fillStyle = "#eef1ec";
  ctx.font = `600 ${Math.round(strip * 0.55)}px "Archivo Variable", sans-serif`;
  ctx.textBaseline = "middle";
  ctx.fillText(`${camera.name}  ·  ${formatFull(at)}`, strip * 0.5, height + strip / 2, width - strip);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Gambar gagal disimpan.");
  downloadBlob(blob, `${captureName(camera, at)}.png`);
}

const cell = (value: string) => {
  // Cegah nama kamera dibaca sebagai rumus oleh Excel.
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
};

function downloadCsv(filename: string, lines: string[]): void {
  downloadBlob(
    new Blob([`\uFEFF${lines.join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" }),
    filename,
  );
}

export function exportReportCsv(report: Report): void {
  downloadCsv(`ketersediaan-cctv-${report.month}.csv`, [
    "Kamera;Lokasi;Ketersediaan (%);Gangguan;Offline (detik);Online (detik);Tidak terpantau (detik)",
    ...report.cameras.map((c) => {
      const monitored = c.onlineSeconds + c.offlineSeconds;
      return [
        cell(c.name),
        cell(c.group ?? ""),
        monitored ? ((c.onlineSeconds / monitored) * 100).toFixed(3).replace(".", ",") : "",
        c.outages,
        c.offlineSeconds,
        c.onlineSeconds,
        Math.max(0, report.elapsedSeconds - monitored),
      ].join(";");
    }),
  ]);
}

export function exportEventsCsv(events: CameraEvent[]): void {
  const rows = events.map((e) =>
    [
      cell(formatFull(new Date(e.at))),
      cell(e.cameraName),
      e.type === "offline" ? "Offline" : "Kembali online",
      e.downtimeSeconds ?? "",
    ].join(";"),
  );
  downloadCsv("riwayat-gangguan-cctv.csv", ["Waktu;Kamera;Kejadian;Lama gangguan (detik)", ...rows]);
}

/** Nada pendek dua kali untuk kamera yang baru offline. */
export function playAlert(): void {
  try {
    const ctx = new AudioContext();
    for (const [start, freq] of [[0, 660], [0.22, 495]]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.18, ctx.currentTime + start);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + 0.2);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + start);
      osc.stop(ctx.currentTime + start + 0.2);
    }
    window.setTimeout(() => void ctx.close(), 1000);
  } catch {
    // Audio tidak tersedia; notifikasi visual tetap muncul.
  }
}
