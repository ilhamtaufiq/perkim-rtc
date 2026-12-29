import { readFileSync } from "node:fs";
import type { CameraConfig } from "./config.js";
import { writeJsonAtomic } from "./files.js";

/** [detik online, detik offline, jumlah gangguan] */
type Tally = [number, number, number];
type Days = Record<string, Record<string, Tally>>;

const KEEP_DAYS = 400;
const FLUSH_MS = 60_000;

export interface CameraReport {
  id: string;
  name: string;
  group: string | null;
  onlineSeconds: number;
  offlineSeconds: number;
  outages: number;
  /** Per tanggal (indeks 0 = tanggal 1): persen online, null bila tidak terpantau. */
  daily: Array<number | null>;
}

export interface MonthReport {
  month: string;
  /** Detik yang sudah berjalan di bulan itu, pembanding untuk waktu terpantau. */
  elapsedSeconds: number;
  cameras: CameraReport[];
}

const pad = (n: number) => String(n).padStart(2, "0");
/** Tanggal menurut zona waktu server (env TZ). */
export const localDay = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * Akumulasi waktu online/offline per kamera per hari. Waktu saat backend mati
 * tidak masuk hitungan mana pun, sehingga laporan bisa menampilkannya sebagai
 * "tidak terpantau" alih-alih menganggapnya online.
 */
export class UptimeLog {
  private days: Days = {};
  private lastFlush = 0;
  private writeFailed = false;

  constructor(
    private readonly filePath: string | null = null,
    private readonly log: (message: string) => void = () => {},
  ) {
    if (!filePath) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        this.days = parsed as Days;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        log(`catatan ketersediaan tidak terbaca, mulai dari kosong: ${filePath}`);
      }
    }
  }

  add(cameraId: string, online: boolean, seconds: number, newOutage: boolean, now: Date): void {
    const day = (this.days[localDay(now)] ??= {});
    const tally = (day[cameraId] ??= [0, 0, 0]);
    tally[online ? 0 : 1] += seconds;
    if (newOutage) tally[2] += 1;
  }

  flushIfDue(now = Date.now()): void {
    if (now - this.lastFlush >= FLUSH_MS) this.flush(now);
  }

  flush(now = Date.now()): void {
    this.lastFlush = now;
    if (!this.filePath) return;
    for (const day of Object.keys(this.days).sort().slice(0, -KEEP_DAYS)) delete this.days[day];
    try {
      writeJsonAtomic(this.filePath, this.days);
      this.writeFailed = false;
    } catch (error) {
      if (!this.writeFailed) {
        this.log(`catatan ketersediaan gagal disimpan: ${(error as Error).message}`);
      }
      this.writeFailed = true;
    }
  }

  /** `month` berformat YYYY-MM. */
  report(month: string, cameras: CameraConfig[], now = new Date()): MonthReport {
    const [year, monthNumber] = month.split("-").map(Number);
    const start = new Date(year, monthNumber - 1, 1);
    const end = new Date(year, monthNumber, 1);
    const dayCount = new Date(year, monthNumber, 0).getDate();
    const elapsedMs = Math.min(now.getTime(), end.getTime()) - start.getTime();
    return {
      month,
      elapsedSeconds: Math.max(0, Math.round(elapsedMs / 1000)),
      cameras: cameras.map((camera) => {
        const total: Tally = [0, 0, 0];
        const daily = Array.from({ length: dayCount }, (_, i) => {
          const tally = this.days[`${month}-${pad(i + 1)}`]?.[camera.id];
          if (!tally) return null;
          for (const k of [0, 1, 2] as const) total[k] += tally[k];
          const monitored = tally[0] + tally[1];
          return monitored > 0 ? (tally[0] / monitored) * 100 : null;
        });
        return {
          id: camera.id,
          name: camera.name,
          group: camera.group,
          onlineSeconds: Math.round(total[0]),
          offlineSeconds: Math.round(total[1]),
          outages: total[2],
          daily,
        };
      }),
    };
  }
}
