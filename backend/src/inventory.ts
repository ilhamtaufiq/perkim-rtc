import { existsSync } from "node:fs";
import { loadCamerasFile, parseCameras, type CameraConfig } from "./config.js";
import { writeJsonAtomic } from "./files.js";

/** Kesalahan input admin yang aman ditampilkan apa adanya. */
export class InventoryError extends Error {}

const TEXT_FIELDS = ["name", "group", "ip", "mainPath", "subPath", "username", "password"] as const;
const FIELDS = [...TEXT_FIELDS, "rtspPort", "enabled", "nvrChannel"] as const;

/**
 * Daftar kamera yang bisa diubah saat berjalan. `cameras` adalah array yang sama
 * dengan config.cameras dan diubah di tempat, sehingga monitor status dan klien
 * go2rtc selalu melihat isi terbaru.
 */
export class Inventory {
  private readonly revisions = new Map<string, number>();

  constructor(
    readonly cameras: CameraConfig[],
    private readonly filePath: string | null,
  ) {}

  get writable(): boolean {
    return this.filePath !== null;
  }

  /** Naik tiap kamera diubah, supaya browser menyambung ulang stream-nya. */
  revision(id: string): number {
    return this.revisions.get(id) ?? 0;
  }

  /** `usedIds`: ID yang masih punya riwayat, jangan dipakai ulang oleh kamera lain. */
  add(input: unknown, usedIds: Iterable<string> = []): CameraConfig {
    const taken = new Set([...this.cameras.map((c) => c.id), ...usedIds]);
    let number = this.cameras.length + 1;
    const makeId = () => `cam-${String(number).padStart(2, "0")}`;
    while (taken.has(makeId())) number += 1;
    const id = makeId();
    this.commit([...this.cameras, this.merge({ id }, input)]);
    return this.find(id)!;
  }

  update(id: string, input: unknown): CameraConfig {
    const current = this.find(id);
    if (!current) throw new InventoryError("Kamera tidak ditemukan.");
    this.commit(this.cameras.map((c) => (c.id === id ? this.merge({ ...c }, input) : c)));
    this.revisions.set(id, this.revision(id) + 1);
    return this.find(id)!;
  }

  remove(id: string): void {
    if (!this.find(id)) throw new InventoryError("Kamera tidak ditemukan.");
    if (this.cameras.length === 1) {
      throw new InventoryError("Kamera terakhir tidak bisa dihapus. Nonaktifkan saja.");
    }
    this.commit(this.cameras.filter((c) => c.id !== id));
  }

  reorder(ids: unknown): void {
    const valid =
      Array.isArray(ids) &&
      ids.length === this.cameras.length &&
      new Set(ids).size === ids.length &&
      ids.every((id) => this.find(id));
    if (!valid) throw new InventoryError("Daftar kamera sudah berubah. Muat ulang lalu coba lagi.");
    this.commit((ids as string[]).map((id) => this.find(id)!));
  }

  find(id: string): CameraConfig | undefined {
    return this.cameras.find((c) => c.id === id);
  }

  /** Field yang tidak dikirim tidak berubah; null menghapus nilainya. */
  private merge(base: Record<string, unknown>, input: unknown): Record<string, unknown> {
    if (typeof input !== "object" || input === null) throw new InventoryError("Data kamera tidak valid.");
    const patch = input as Record<string, unknown>;
    for (const field of FIELDS) {
      const value = patch[field];
      if (value === undefined) continue;
      if (value === null || value === "") delete base[field];
      else if ((TEXT_FIELDS as readonly string[]).includes(field) && typeof value !== "string") {
        throw new InventoryError(`Isian ${field} harus berupa teks.`);
      } else base[field] = value;
    }
    return base;
  }

  private commit(next: unknown[]): void {
    if (!this.filePath) throw new InventoryError("Penyimpanan server (DATA_DIR) belum diatur.");
    let parsed: CameraConfig[];
    try {
      parsed = parseCameras(next);
    } catch (error) {
      const message = (error as Error).message.replace(/^Konfigurasi tidak valid: (cameras\[\d+\]\.)?/, "");
      throw new InventoryError(message);
    }
    // Simpan dulu; bila disk gagal, keadaan di memori tidak ikut berubah.
    writeJsonAtomic(this.filePath, { cameras: parsed });
    this.cameras.splice(0, this.cameras.length, ...parsed);
  }
}

/** Setelah diubah lewat dashboard, daftar di DATA_DIR menggantikan config/cameras.json. */
export function loadInventory(
  seedPath: string,
  managedPath: string | null,
): { cameras: CameraConfig[]; managed: boolean } {
  const managed = managedPath !== null && existsSync(managedPath);
  return { cameras: loadCamerasFile(managed ? managedPath : seedPath), managed };
}
