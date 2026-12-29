import { readFileSync } from "node:fs";
import { loadInventory } from "./inventory.js";
import type { NvrConfig } from "./nvr.js";
import type { FrigateMqttConfig } from "./frigate.js";

/** Satu kamera dari file inventaris (config/cameras.json). */
export interface CameraConfig {
  id: string;
  name: string;
  /** Opsional: lokasi/kelompok untuk filter di dashboard, mis. "Lobi". */
  group: string | null;
  ip: string;
  /** Port RTSP, default 554. */
  rtspPort: number;
  /** Path main stream, default /Streaming/Channels/101 (Hikvision). */
  mainPath: string;
  /** Path sub-stream untuk grid, default /Streaming/Channels/102. */
  subPath: string;
  enabled: boolean;
  /** Opsional: override kredensial global dari env untuk kamera ini saja. */
  username?: string;
  password?: string;
  /** Opsional: nomor channel di NVR; kosong = dicocokkan lewat IP. */
  nvrChannel?: number;
}

export interface AppConfig {
  host: string;
  port: number;
  go2rtcUrl: string;
  dashboardUsername: string;
  dashboardPassword: string;
  sessionSecret: string;
  sessionTtlSeconds: number;
  cameraUsername: string;
  cameraPassword: string;
  probeIntervalMs: number;
  probeTimeoutMs: number;
  /** Folder data persisten, null = hanya di memori dan kamera tidak bisa dikelola. */
  dataDir: string | null;
  /** Password untuk mengubah kamera dari dashboard; kosong = fitur mati. */
  adminPassword: string;
  /** null = fitur rekaman mati. */
  nvr: NvrConfig | null;
  /** null = ingest event Frigate lewat MQTT mati. */
  frigateMqtt: FrigateMqttConfig | null;
  /** true = ingest smart event ISAPI per kamera aktif. */
  smartIsapi: boolean;
  smartIsapiHttpPort: number;
  smartEventsMax: number;
  /** true bila daftar kamera berasal dari DATA_DIR, bukan config/cameras.json. */
  camerasManaged: boolean;
  cameras: CameraConfig[];
}

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
// IPv4 atau hostname sederhana. Sengaja ketat: nilai ini masuk ke URL RTSP.
const HOST_PATTERN =
  /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$|^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const PATH_PATTERN = /^\/[A-Za-z0-9\-._~!$&'()*+,;=:@%\/]*$/;

function fail(message: string): never {
  throw new Error(`Konfigurasi tidak valid: ${message}`);
}

function parseCamera(raw: unknown, index: number): CameraConfig {
  if (typeof raw !== "object" || raw === null) fail(`cameras[${index}] harus objek`);
  const c = raw as Record<string, unknown>;

  const id = String(c.id ?? "");
  if (!ID_PATTERN.test(id)) fail(`cameras[${index}].id "${id}" tidak valid (huruf kecil, angka, tanda hubung)`);

  const name = String(c.name ?? "").trim();
  if (!name || name.length > 80) fail(`cameras[${index}].name wajib diisi (maks 80 karakter)`);

  const group = String(c.group ?? "").trim();
  if (group.length > 60) fail(`cameras[${index}].group maks 60 karakter`);

  const ip = String(c.ip ?? "").trim();
  // String yang seluruhnya angka+titik harus IPv4 valid (bukan hostname),
  // agar "10.10.17.999" tidak lolos sebagai hostname numerik.
  const looksLikeIpv4 = /^[0-9.]+$/.test(ip);
  const ipv4Pattern =
    /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
  if (looksLikeIpv4 ? !ipv4Pattern.test(ip) : !HOST_PATTERN.test(ip)) {
    fail(`cameras[${index}].ip "${ip}" bukan IPv4/hostname yang valid`);
  }

  const rtspPort = c.rtspPort === undefined ? 554 : Number(c.rtspPort);
  if (!Number.isInteger(rtspPort) || rtspPort < 1 || rtspPort > 65535) {
    fail(`cameras[${index}].rtspPort harus 1-65535`);
  }

  const mainPath = String(c.mainPath ?? "/Streaming/Channels/101");
  const subPath = String(c.subPath ?? "/Streaming/Channels/102");
  for (const [field, value] of [["mainPath", mainPath], ["subPath", subPath]] as const) {
    if (!PATH_PATTERN.test(value) || value.includes("..")) {
      fail(`cameras[${index}].${field} "${value}" tidak valid`);
    }
  }

  const camera: CameraConfig = {
    id,
    name,
    group: group || null,
    ip,
    rtspPort,
    mainPath,
    subPath,
    enabled: c.enabled === undefined ? true : Boolean(c.enabled),
  };
  if (typeof c.username === "string" && c.username) camera.username = c.username;
  if (typeof c.password === "string" && c.password) camera.password = c.password;
  if (c.nvrChannel !== undefined && c.nvrChannel !== null) {
    const channel = Number(c.nvrChannel);
    if (!Number.isInteger(channel) || channel < 1 || channel > 256) {
      fail(`cameras[${index}].nvrChannel harus 1-256`);
    }
    camera.nvrChannel = channel;
  }
  return camera;
}

export function parseCameras(raw: unknown): CameraConfig[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw as { cameras?: unknown } | null)?.cameras;
  if (!Array.isArray(list) || list.length === 0) {
    fail('file kamera harus berisi array atau objek {"cameras": [...]} dengan minimal 1 kamera');
  }
  const cameras = list.map(parseCamera);
  const seen = new Set<string>();
  for (const camera of cameras) {
    if (seen.has(camera.id)) fail(`id kamera duplikat: ${camera.id}`);
    seen.add(camera.id);
  }
  return cameras;
}

export function loadCamerasFile(path: string): CameraConfig[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    fail(`file inventaris kamera tidak bisa dibaca: ${path} (salin config/cameras.example.json menjadi config/cameras.json)`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text!);
  } catch {
    fail(`file inventaris kamera bukan JSON valid: ${path}`);
  }
  return parseCameras(parsed);
}

function envInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const value = env[key];
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) fail(`${key} harus bilangan bulat positif`);
  return parsed;
}

function loadNvr(env: NodeJS.ProcessEnv): NvrConfig | null {
  const host = env.NVR_HOST?.trim() ?? "";
  if (!host) return null;
  if (!HOST_PATTERN.test(host)) fail("NVR_HOST bukan IPv4/hostname yang valid");
  if (!env.NVR_USERNAME || !env.NVR_PASSWORD) {
    fail("NVR_USERNAME dan NVR_PASSWORD wajib diisi bila NVR_HOST diisi");
  }
  return {
    host,
    httpPort: envInt(env, "NVR_HTTP_PORT", 80),
    rtspPort: envInt(env, "NVR_RTSP_PORT", 554),
    username: env.NVR_USERNAME,
    password: env.NVR_PASSWORD,
  };
}

function loadFrigateMqtt(env: NodeJS.ProcessEnv): FrigateMqttConfig | null {
  const url = env.SMART_MQTT_URL?.trim() ?? "";
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    fail("SMART_MQTT_URL bukan URL yang valid");
  }
  if (!["mqtt:", "mqtts:", "ws:", "wss:"].includes(parsed!.protocol)) {
    fail("SMART_MQTT_URL harus memakai mqtt://, mqtts://, ws://, atau wss://");
  }
  let cameraMap: Record<string, string> = {};
  const rawMap = env.FRIGATE_CAMERA_MAP?.trim();
  if (rawMap) {
    try {
      const value: unknown = JSON.parse(rawMap);
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
      for (const [key, val] of Object.entries(value)) {
        if (typeof val !== "string" || !ID_PATTERN.test(val)) throw new Error();
        cameraMap[key] = val;
      }
    } catch {
      fail('FRIGATE_CAMERA_MAP harus JSON objek nama Frigate ke id kamera, mis. {"lobi":"cam-01"}');
    }
  }
  return {
    url,
    username: env.SMART_MQTT_USERNAME ?? "",
    password: env.SMART_MQTT_PASSWORD ?? "",
    topic: env.SMART_MQTT_TOPIC?.trim() || "frigate/events",
    cameraMap,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const dashboardUsername = env.DASHBOARD_USERNAME?.trim() ?? "";
  const dashboardPassword = env.DASHBOARD_PASSWORD ?? "";
  if (!dashboardUsername || !dashboardPassword) {
    fail("DASHBOARD_USERNAME dan DASHBOARD_PASSWORD wajib diisi di .env (login dashboard)");
  }
  if (dashboardPassword.length < 10) {
    fail("DASHBOARD_PASSWORD minimal 10 karakter");
  }

  const adminPassword = env.ADMIN_PASSWORD ?? "";
  if (adminPassword && adminPassword.length < 10) fail("ADMIN_PASSWORD minimal 10 karakter");
  if (adminPassword && adminPassword === dashboardPassword) {
    fail("ADMIN_PASSWORD harus berbeda dari DASHBOARD_PASSWORD");
  }

  const dataDir = env.DATA_DIR ? env.DATA_DIR.replace(/\/+$/, "") : null;
  const inventory = loadInventory(
    env.CAMERAS_CONFIG ?? "/config/cameras.json",
    dataDir && `${dataDir}/cameras.json`,
  );

  return {
    host: env.HOST ?? "0.0.0.0",
    port: envInt(env, "PORT", 3000),
    go2rtcUrl: (env.GO2RTC_URL ?? "http://go2rtc:1984").replace(/\/+$/, ""),
    dashboardUsername,
    dashboardPassword,
    // Jika SESSION_SECRET kosong, turunkan dari password dashboard agar sesi
    // tetap konsisten antar-restart. Disarankan mengisi SESSION_SECRET sendiri.
    sessionSecret: env.SESSION_SECRET || `derived:${dashboardPassword}`,
    sessionTtlSeconds: envInt(env, "SESSION_TTL_SECONDS", 12 * 60 * 60),
    cameraUsername: env.CAMERA_USERNAME ?? "",
    cameraPassword: env.CAMERA_PASSWORD ?? "",
    probeIntervalMs: envInt(env, "PROBE_INTERVAL_MS", 15_000),
    probeTimeoutMs: envInt(env, "PROBE_TIMEOUT_MS", 2_500),
    dataDir,
    adminPassword,
    nvr: loadNvr(env),
    frigateMqtt: loadFrigateMqtt(env),
    smartIsapi: ["1", "true", "yes"].includes((env.SMART_ISAPI_ENABLED ?? "").trim().toLowerCase()),
    smartIsapiHttpPort: envInt(env, "SMART_ISAPI_HTTP_PORT", 80),
    smartEventsMax: envInt(env, "SMART_EVENTS_MAX", 1000),
    cameras: inventory.cameras,
    camerasManaged: inventory.managed,
  };
}

/** Nama stream di go2rtc, mis. "cam-01-sub" / "cam-01-main". */
export function streamName(camera: CameraConfig, kind: "sub" | "main"): string {
  return `${camera.id}-${kind}`;
}

/**
 * Bangun URL RTSP lengkap termasuk kredensial.
 * PERINGATAN: hasil fungsi ini rahasia — jangan pernah di-log atau dikirim ke browser.
 */
export function buildRtspUrl(
  camera: CameraConfig,
  kind: "sub" | "main",
  fallbackUsername: string,
  fallbackPassword: string,
): string {
  const username = camera.username ?? fallbackUsername;
  const password = camera.password ?? fallbackPassword;
  const path = kind === "main" ? camera.mainPath : camera.subPath;
  const auth = username
    ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}@`
    : "";
  return `rtsp://${auth}${camera.ip}:${camera.rtspPort}${path}`;
}

/** Semua rahasia yang tidak boleh muncul di log. Dihitung ulang karena kamera bisa berubah. */
export function configSecrets(config: AppConfig): string[] {
  return [
    config.cameraPassword,
    config.dashboardPassword,
    config.adminPassword,
    config.nvr?.password ?? "",
    config.frigateMqtt?.password ?? "",
    ...config.cameras.map((c) => c.password ?? ""),
  ].filter(Boolean);
}

/** Samarkan kredensial pada teks apa pun sebelum masuk log/pesan error. */
export function redactSecrets(text: string, secrets: string[]): string {
  let result = text.replace(/(rtsp:\/\/)[^@\s/]+@/gi, "$1***:***@");
  for (const secret of secrets) {
    if (secret) result = result.split(secret).join("***");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) result = result.split(encoded).join("***");
  }
  return result;
}
