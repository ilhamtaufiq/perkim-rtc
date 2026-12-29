export type CameraStatus = "online" | "offline" | "unknown";

export interface Camera {
  id: string;
  name: string;
  group: string | null;
  ip: string;
  status: CameraStatus;
  checkedAt: string | null;
  latencyMs: number | null;
  /** Sejak kapan status sekarang berlaku. */
  since: string | null;
  /** Naik saat pengaturan kamera diubah. */
  revision: number;
}

export interface Segment {
  /** Waktu dinding NVR, "YYYY-MM-DDTHH:MM:SS". */
  start: string;
  end: string;
}

export interface Report {
  month: string;
  elapsedSeconds: number;
  cameras: Array<{
    id: string;
    name: string;
    group: string | null;
    onlineSeconds: number;
    offlineSeconds: number;
    outages: number;
    daily: Array<number | null>;
  }>;
}

export interface AdminCamera {
  id: string;
  name: string;
  group: string | null;
  ip: string;
  rtspPort: number;
  mainPath: string;
  subPath: string;
  enabled: boolean;
  username?: string;
  hasPassword: boolean;
  nvrChannel?: number;
}

export interface AdminList {
  cameras: AdminCamera[];
  warning?: string;
}

export interface CameraEvent {
  id: number;
  cameraId: string;
  cameraName: string;
  type: "online" | "offline";
  at: string;
  downtimeSeconds: number | null;
}

export interface SmartState {
  frigate: boolean;
  isapi: boolean;
}

export interface SmartEvent {
  id: number;
  cameraId: string;
  cameraName: string;
  source: "frigate" | "isapi";
  label: string;
  zones: string[];
  score: number | null;
  startedAt: string;
  endedAt: string | null;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const data = (await response.json().catch(() => ({}))) as { error?: string } & T;
  if (!response.ok) {
    throw new ApiError(data.error ?? `Permintaan gagal (HTTP ${response.status})`, response.status);
  }
  return data;
}

export async function fetchMe(): Promise<{ username: string; playback: boolean }> {
  return requestJson("/api/me");
}

export async function login(username: string, password: string): Promise<{ username: string }> {
  return requestJson("/api/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
}

export async function logout(): Promise<void> {
  await requestJson("/api/logout", { method: "POST", body: "{}" }).catch(() => undefined);
}

export async function fetchCameras(): Promise<Camera[]> {
  const data = await requestJson<{ cameras: Camera[] }>("/api/cameras");
  return data.cameras;
}

export async function fetchSmartEvents(): Promise<{ enabled: SmartState; events: SmartEvent[] }> {
  return requestJson("/api/smart-events?limit=100");
}

export async function fetchEvents(): Promise<CameraEvent[]> {
  const data = await requestJson<{ events: CameraEvent[] }>("/api/events?limit=500");
  return data.events;
}

/**
 * Signaling WebRTC lewat backend (yang mem-proxy ke go2rtc internal).
 * Browser tidak pernah melihat kredensial kamera maupun API go2rtc.
 */
export const exchangeSdp = (cameraId: string, stream: "sub" | "main", offerSdp: string) =>
  postOffer(`/api/cameras/${encodeURIComponent(cameraId)}/webrtc?stream=${stream}`, offerSdp);

/** Seperti exchangeSdp, untuk rekaman NVR. */
export const exchangePlayback = (cameraId: string, start: string, end: string, offerSdp: string) =>
  postOffer(
    `/api/cameras/${encodeURIComponent(cameraId)}/playback?${new URLSearchParams({ start, end })}`,
    offerSdp,
  );

export async function fetchRecordings(cameraId: string, date: string): Promise<Segment[]> {
  const data = await requestJson<{ segments: Segment[] }>(
    `/api/cameras/${encodeURIComponent(cameraId)}/recordings?date=${date}`,
  );
  return data.segments;
}

export const fetchReport = (month: string) => requestJson<Report>(`/api/report?month=${month}`);

const send = <T>(method: string, path: string, body: unknown = {}) =>
  requestJson<T>(path, { method, body: JSON.stringify(body) });

export const admin = {
  state: () => requestJson<{ enabled: boolean; unlocked: boolean }>("/api/admin"),
  unlock: (password: string) => send("POST", "/api/admin/unlock", { password }),
  lock: () => send("POST", "/api/admin/lock"),
  list: () => requestJson<AdminList>("/api/admin/cameras"),
  save: (id: string | null, fields: Record<string, unknown>) =>
    id
      ? send<AdminList>("PUT", `/api/admin/cameras/${id}`, fields)
      : send<AdminList>("POST", "/api/admin/cameras", fields),
  remove: (id: string) => send<AdminList>("DELETE", `/api/admin/cameras/${id}`),
  reorder: (ids: string[]) => send<AdminList>("PUT", "/api/admin/order", { ids }),
};

async function postOffer(path: string, offerSdp: string): Promise<string> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/sdp" },
    body: offerSdp,
  });
  const text = await response.text();
  if (!response.ok) {
    let message = `Signaling gagal (HTTP ${response.status})`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) message = parsed.error;
    } catch {
      // abaikan, pakai pesan umum
    }
    throw new ApiError(message, response.status);
  }
  return text;
}
