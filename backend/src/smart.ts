import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type SmartSource = "frigate" | "isapi";

/** Satu kejadian smart detection dari Frigate atau smart event kamera (ISAPI). */
export interface SmartEvent {
  /** Id internal dashboard, naik terus. */
  id: number;
  cameraId: string;
  source: SmartSource;
  /** Id kejadian di sumbernya; pasangan (source, externalId) unik. */
  externalId: string;
  /** Label ternormalisasi: person, car, motorcycle, bicycle, vehicle, motion, line-crossing, intrusion, dll. */
  label: string;
  zones: string[];
  /** Skor keyakinan 0..1 bila sumber memberikannya. */
  score: number | null;
  startedAt: string;
  endedAt: string | null;
  updatedAt: string;
}

export type SmartEventInput = Omit<SmartEvent, "id" | "updatedAt">;

const cleanText = (value: unknown, max = 80): string =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

export function normalizeLabel(raw: string): string {
  const label = raw.trim().toLowerCase().replace(/[\s_]+/g, "-");
  const aliases: Record<string, string> = {
    human: "person",
    people: "person",
    pedestrian: "person",
    automobile: "car",
    motorbike: "motorcycle",
    "line-crossing-detection": "line-crossing",
    linedetection: "line-crossing",
    fielddetection: "intrusion",
    regionentrance: "intrusion",
    regionexiting: "intrusion",
    vmd: "motion",
    motiondetection: "motion",
  };
  return aliases[label] ?? (label || "unknown");
}

function isSmartEvent(value: unknown): value is SmartEvent {
  const e = value as SmartEvent | null;
  return (
    typeof e === "object" &&
    e !== null &&
    Number.isInteger(e.id) &&
    typeof e.cameraId === "string" &&
    (e.source === "frigate" || e.source === "isapi") &&
    typeof e.externalId === "string" &&
    typeof e.label === "string" &&
    Array.isArray(e.zones) &&
    e.zones.every((z) => typeof z === "string") &&
    (e.score === null || typeof e.score === "number") &&
    typeof e.startedAt === "string" &&
    !Number.isNaN(Date.parse(e.startedAt)) &&
    (e.endedAt === null || typeof e.endedAt === "string") &&
    typeof e.updatedAt === "string"
  );
}

/**
 * Penyimpanan kejadian smart: file JSON di DATA_DIR bila ada, selain itu memori.
 * Upsert berdasarkan (source, externalId) agar pesan update/end Frigate dan
 * pengulangan ISAPI tidak menggandakan kejadian yang sama.
 */
export class SmartEventStore {
  private events: SmartEvent[] = [];
  private writeFailed = false;

  constructor(
    private readonly filePath: string | null = null,
    private readonly maxEvents = 1000,
    private readonly log: (message: string) => void = () => {},
  ) {
    if (!filePath) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      if (Array.isArray(parsed)) {
        this.events = parsed.filter(isSmartEvent).slice(-maxEvents);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        log(`riwayat kejadian smart tidak terbaca, mulai dari kosong: ${filePath}`);
      }
    }
  }

  upsert(input: SmartEventInput, now = new Date()): SmartEvent {
    const existing = this.events.find(
      (e) => e.source === input.source && e.externalId === input.externalId,
    );
    if (existing) {
      existing.cameraId = input.cameraId;
      existing.label = input.label;
      if (input.zones.length > 0) existing.zones = input.zones;
      if (input.score !== null) {
        existing.score = Math.max(existing.score ?? 0, input.score);
      }
      // Waktu mulai paling awal yang menang; waktu selesai tidak mundur.
      if (input.startedAt < existing.startedAt) existing.startedAt = input.startedAt;
      if (input.endedAt && (!existing.endedAt || input.endedAt > existing.endedAt)) {
        existing.endedAt = input.endedAt;
      }
      existing.updatedAt = now.toISOString();
      this.persist();
      return existing;
    }
    const event: SmartEvent = {
      ...input,
      id: (this.events.at(-1)?.id ?? 0) + 1,
      updatedAt: now.toISOString(),
    };
    this.events.push(event);
    if (this.events.length > this.maxEvents) {
      this.events = this.events.slice(-this.maxEvents);
    }
    this.persist();
    return event;
  }

  /** Terbaru lebih dulu (berdasarkan waktu mulai, lalu id). */
  list(limit: number): SmartEvent[] {
    return [...this.events]
      .sort((a, b) =>
        a.startedAt === b.startedAt ? b.id - a.id : a.startedAt < b.startedAt ? 1 : -1,
      )
      .slice(0, limit);
  }

  /** Ringkasan per kamera: total, 24 jam terakhir, dan kejadian terakhir. */
  summary(cameraIds: string[], now = new Date()) {
    const dayAgo = now.getTime() - 86_400_000;
    return cameraIds.map((cameraId) => {
      const mine = this.events.filter((e) => e.cameraId === cameraId);
      const last = mine.length
        ? [...mine].sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0]
        : null;
      return {
        cameraId,
        total: mine.length,
        last24h: mine.filter((e) => Date.parse(e.startedAt) >= dayAgo).length,
        active: mine.filter((e) => e.endedAt === null).length,
        lastEventAt: last?.startedAt ?? null,
        lastLabel: last?.label ?? null,
        lastSource: last?.source ?? null,
      };
    });
  }

  private persist(): void {
    if (!this.filePath) return;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const temp = `${this.filePath}.tmp`;
      writeFileSync(temp, JSON.stringify(this.events));
      renameSync(temp, this.filePath);
      this.writeFailed = false;
    } catch (error) {
      if (!this.writeFailed) {
        this.log(`riwayat kejadian smart gagal disimpan: ${(error as Error).message}`);
      }
      this.writeFailed = true;
    }
  }
}

interface FrigateObject {
  id?: unknown;
  camera?: unknown;
  label?: unknown;
  current_zones?: unknown;
  entered_zones?: unknown;
  start_time?: unknown;
  end_time?: unknown;
  top_score?: unknown;
  score?: unknown;
}

const epochToIso = (value: unknown): string | null => {
  const seconds = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(seconds * 1000).toISOString();
};

const zoneList = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.map((z) => cleanText(z, 60)).filter(Boolean))].slice(0, 20)
    : [];

/**
 * Parse pesan topik `frigate/events`: { type: "new"|"update"|"end", before, after }.
 * `resolveCamera` memetakan nama kamera Frigate ke id kamera dashboard;
 * mengembalikan null bila kamera tidak dikenal atau payload tidak valid.
 */
export function parseFrigateEvent(
  payload: string,
  resolveCamera: (frigateCamera: string) => string | null,
): SmartEventInput | null {
  let parsed: { type?: unknown; before?: FrigateObject; after?: FrigateObject };
  try {
    parsed = JSON.parse(payload) as typeof parsed;
  } catch {
    return null;
  }
  const type = cleanText(parsed.type, 10);
  if (type !== "new" && type !== "update" && type !== "end") return null;
  const object = parsed.after ?? parsed.before;
  if (!object) return null;
  const externalId = cleanText(object.id, 120);
  const frigateCamera = cleanText(object.camera, 80);
  const startedAt = epochToIso(object.start_time);
  if (!externalId || !frigateCamera || !startedAt) return null;
  const cameraId = resolveCamera(frigateCamera);
  if (!cameraId) return null;
  const scoreRaw = object.top_score ?? object.score;
  const score =
    typeof scoreRaw === "number" && Number.isFinite(scoreRaw)
      ? Math.min(1, Math.max(0, scoreRaw))
      : null;
  return {
    cameraId,
    source: "frigate",
    externalId,
    label: normalizeLabel(cleanText(object.label, 40) || "unknown"),
    zones: zoneList(object.current_zones).length
      ? zoneList(object.current_zones)
      : zoneList(object.entered_zones),
    score,
    startedAt,
    endedAt: epochToIso(object.end_time),
  };
}
