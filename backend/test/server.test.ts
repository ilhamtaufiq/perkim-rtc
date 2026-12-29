import assert from "node:assert/strict";
import test from "node:test";
import type { AppConfig } from "../src/config.ts";
import { parseCameras } from "../src/config.ts";
import type { Go2rtcClient } from "../src/go2rtc.ts";
import { StatusMonitor } from "../src/probe.ts";
import { buildApp } from "../src/server.ts";

const CAMERA_PASSWORD = "password-kamera-rahasia";

function makeApp() {
  const cameras = parseCameras([
    { id: "cam-01", name: "Kamera 01", ip: "10.10.17.2" },
    { id: "cam-02", name: "Kamera 02", ip: "10.10.17.3" },
  ]);
  const config: AppConfig = {
    host: "127.0.0.1",
    port: 3000,
    go2rtcUrl: "http://go2rtc:1984",
    dashboardUsername: "admin",
    dashboardPassword: "password-dashboard-kuat",
    sessionSecret: "secret-uji",
    sessionTtlSeconds: 3600,
    cameraUsername: "admin",
    cameraPassword: CAMERA_PASSWORD,
    probeIntervalMs: 15_000,
    probeTimeoutMs: 100,
    eventsFile: null,
    cameras,
  };
  const go2rtc: Go2rtcClient = {
    async registerAllCameras() {
      return 4;
    },
    async exchangeSdp(camera, kind, offer) {
      assert.ok(offer.startsWith("v=0"));
      return `v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=${camera.id}-${kind}\r\n`;
    },
  };
  const monitor = new StatusMonitor(cameras, 15_000, 100, async () => ({
    online: true,
    latencyMs: 3,
  }));
  return buildApp({ config, go2rtc, monitor, logger: false });
}

async function loginCookie(app: ReturnType<typeof makeApp>): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/login",
    payload: { username: "admin", password: "password-dashboard-kuat" },
  });
  assert.equal(response.statusCode, 200);
  const cookie = response.headers["set-cookie"];
  assert.ok(typeof cookie === "string" && cookie.includes("HttpOnly"));
  return cookie.split(";")[0];
}

test("endpoint kamera dan signaling menolak akses tanpa login", async () => {
  const app = makeApp();
  const cameras = await app.inject({ method: "GET", url: "/api/cameras" });
  assert.equal(cameras.statusCode, 401);
  const signaling = await app.inject({
    method: "POST",
    url: "/api/cameras/cam-01/webrtc?stream=sub",
    headers: { "content-type": "application/sdp" },
    payload: "v=0\r\n",
  });
  assert.equal(signaling.statusCode, 401);
  await app.close();
});

test("login salah ditolak, login benar memberi cookie sesi", async () => {
  const app = makeApp();
  const wrong = await app.inject({
    method: "POST",
    url: "/api/login",
    payload: { username: "admin", password: "salah" },
  });
  assert.equal(wrong.statusCode, 401);
  await loginCookie(app);
  await app.close();
});

test("daftar kamera tidak membocorkan kredensial kamera", async () => {
  const app = makeApp();
  const cookie = await loginCookie(app);
  const response = await app.inject({
    method: "GET",
    url: "/api/cameras",
    headers: { cookie },
  });
  assert.equal(response.statusCode, 200);
  assert.ok(!response.body.includes(CAMERA_PASSWORD));
  assert.ok(!response.body.includes("password"));
  assert.ok(!response.body.includes("rtsp://"));
  const data = response.json() as { cameras: Array<{ id: string; status: string }> };
  assert.equal(data.cameras.length, 2);
  assert.equal(data.cameras[0].id, "cam-01");
  await app.close();
});

test("signaling meneruskan offer dan memvalidasi input", async () => {
  const app = makeApp();
  const cookie = await loginCookie(app);

  const ok = await app.inject({
    method: "POST",
    url: "/api/cameras/cam-01/webrtc?stream=main",
    headers: { cookie, "content-type": "application/sdp" },
    payload: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n",
  });
  assert.equal(ok.statusCode, 200);
  assert.ok(ok.body.includes("cam-01-main"));

  const badStream = await app.inject({
    method: "POST",
    url: "/api/cameras/cam-01/webrtc?stream=ultra",
    headers: { cookie, "content-type": "application/sdp" },
    payload: "v=0\r\n",
  });
  assert.equal(badStream.statusCode, 400);

  const unknown = await app.inject({
    method: "POST",
    url: "/api/cameras/cam-99/webrtc?stream=sub",
    headers: { cookie, "content-type": "application/sdp" },
    payload: "v=0\r\n",
  });
  assert.equal(unknown.statusCode, 404);

  const badSdp = await app.inject({
    method: "POST",
    url: "/api/cameras/cam-01/webrtc?stream=sub",
    headers: { cookie, "content-type": "application/sdp" },
    payload: "bukan sdp",
  });
  assert.equal(badSdp.statusCode, 400);
  await app.close();
});

test("healthz terbuka tanpa informasi sensitif", async () => {
  const app = makeApp();
  const response = await app.inject({ method: "GET", url: "/healthz" });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: "ok" });
  await app.close();
});

test("riwayat gangguan butuh login dan memvalidasi limit", async () => {
  const app = makeApp();
  assert.equal((await app.inject({ method: "GET", url: "/api/events" })).statusCode, 401);
  const cookie = await loginCookie(app);
  const ok = await app.inject({ method: "GET", url: "/api/events", headers: { cookie } });
  assert.deepEqual(ok.json(), { events: [] });
  const bad = await app.inject({ method: "GET", url: "/api/events?limit=0", headers: { cookie } });
  assert.equal(bad.statusCode, 400);
  await app.close();
});
