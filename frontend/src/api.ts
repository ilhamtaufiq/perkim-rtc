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
}

export interface CameraEvent {
  id: number;
  cameraId: string;
  cameraName: string;
  type: "online" | "offline";
  at: string;
  downtimeSeconds: number | null;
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

export async function fetchMe(): Promise<{ username: string }> {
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

export async function fetchEvents(): Promise<CameraEvent[]> {
  const data = await requestJson<{ events: CameraEvent[] }>("/api/events?limit=500");
  return data.events;
}

/**
 * Signaling WebRTC lewat backend (yang mem-proxy ke go2rtc internal).
 * Browser tidak pernah melihat kredensial kamera maupun API go2rtc.
 */
export async function exchangeSdp(
  cameraId: string,
  stream: "sub" | "main",
  offerSdp: string,
): Promise<string> {
  const response = await fetch(
    `/api/cameras/${encodeURIComponent(cameraId)}/webrtc?stream=${stream}`,
    {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/sdp" },
      body: offerSdp,
    },
  );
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
