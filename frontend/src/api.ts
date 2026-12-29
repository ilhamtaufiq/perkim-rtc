export type CameraStatus = "online" | "offline" | "unknown";

export interface Camera {
  id: string;
  name: string;
  ip: string;
  status: CameraStatus;
  checkedAt: string | null;
  latencyMs: number | null;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const data = (await response.json().catch(() => ({}))) as { error?: string } & T;
  if (!response.ok) {
    throw new Error(data.error ?? `Permintaan gagal (HTTP ${response.status})`);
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
    throw new Error(message);
  }
  return text;
}
