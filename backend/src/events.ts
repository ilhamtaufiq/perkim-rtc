import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Satu perubahan status kamera. */
export interface CameraEvent {
  id: number;
  cameraId: string;
  type: "online" | "offline";
  /** ISO timestamp saat perubahan tercatat. */
  at: string;
  /** Untuk event "online": lama gangguan sebelumnya dalam detik. */
  downtimeSeconds: number | null;
}

function isEvent(value: unknown): value is CameraEvent {
  const e = value as CameraEvent | null;
  return (
    typeof e === "object" &&
    e !== null &&
    Number.isInteger(e.id) &&
    typeof e.cameraId === "string" &&
    (e.type === "online" || e.type === "offline") &&
    typeof e.at === "string" &&
    !Number.isNaN(Date.parse(e.at)) &&
    (e.downtimeSeconds === null || typeof e.downtimeSeconds === "number")
  );
}

/**
 * Riwayat gangguan kamera. Disimpan ke file JSON bila path diberikan supaya
 * bertahan saat backend restart; tanpa path, hanya di memori.
 * Kegagalan disk tidak boleh menghentikan live view, jadi hanya dicatat di log.
 */
export class EventLog {
  private events: CameraEvent[] = [];
  private writeFailed = false;

  constructor(
    private readonly filePath: string | null = null,
    private readonly maxEvents = 1000,
    private readonly log: (message: string) => void = () => {},
  ) {
    if (!filePath) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      if (Array.isArray(parsed)) this.events = parsed.filter(isEvent).slice(-maxEvents);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        log(`riwayat gangguan tidak terbaca, mulai dari kosong: ${filePath}`);
      }
    }
  }

  /** Event terakhir sebuah kamera, atau null. */
  last(cameraId: string): CameraEvent | null {
    return this.events.findLast((e) => e.cameraId === cameraId) ?? null;
  }

  add(cameraId: string, type: CameraEvent["type"], at: Date): CameraEvent {
    const previous = this.last(cameraId);
    const event: CameraEvent = {
      id: (this.events.at(-1)?.id ?? 0) + 1,
      cameraId,
      type,
      at: at.toISOString(),
      downtimeSeconds:
        type === "online" && previous?.type === "offline"
          ? Math.max(0, Math.round((at.getTime() - Date.parse(previous.at)) / 1000))
          : null,
    };
    this.events.push(event);
    if (this.events.length > this.maxEvents) this.events = this.events.slice(-this.maxEvents);
    this.persist();
    return event;
  }

  /** Terbaru lebih dulu. */
  list(limit: number): CameraEvent[] {
    return this.events.slice(-limit).reverse();
  }

  private persist(): void {
    if (!this.filePath) return;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      // Tulis ke file sementara lalu rename, agar file tidak rusak bila mati mendadak.
      const temp = `${this.filePath}.tmp`;
      writeFileSync(temp, JSON.stringify(this.events));
      renameSync(temp, this.filePath);
      this.writeFailed = false;
    } catch (error) {
      if (!this.writeFailed) {
        this.log(`riwayat gangguan gagal disimpan: ${(error as Error).message}`);
      }
      this.writeFailed = true;
    }
  }
}
