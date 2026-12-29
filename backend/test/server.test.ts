import assert from "node:assert/strict";
import test from "node:test";
import type { AppConfig } from "../src/config.ts";
import { parseCameras } from "../src/config.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Inventory } from "../src/inventory.ts";
import { NvrClient } from "../src/nvr.ts";
import type { Go2rtcClient } from "../src/go2rtc.ts";
import { StatusMonitor } from "../src/probe.ts";
import { buildApp } from "../src/server.ts";

const CAMERA_PASSWORD = "password-kamera-rahasia";

function makeApp(nvrFetch?: typeof fetch) {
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
    dataDir: null,
    adminPassword: "password-admin-kuat",
    nvr: null,
    frigateMqtt: null,
    smartIsapi: false,
    smartIsapiHttpPort: 80,
    smartEventsMax: 1000,
    camerasManaged: false,
    cameras,
  };
  const synced: string[] = [];
  const played: string[] = [];
  const go2rtc: Go2rtcClient = {
    async syncCamera(id, camera) {
      synced.push(`${id}:${camera?.enabled ? camera.ip : "hapus"}`);
    },
    async exchangeOnce(url) {
      played.push(url);
      return "v=0";
    },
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
  const file = join(mkdtempSync(join(tmpdir(), "inv-")), "cameras.json");
  const nvr = nvrFetch
    ? new NvrClient({ host: "10.0.0.9", httpPort: 80, rtspPort: 554, username: "nvr", password: "p@ss-nvr" }, nvrFetch)
    : null;
  const app = buildApp({ config, go2rtc, monitor, inventory: new Inventory(cameras, file), nvr, logger: false });
  return Object.assign(app, { synced, played, file });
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

test("kelola kamera terkunci tanpa password admin, dan password tidak pernah dikirim balik", async () => {
  const app = makeApp();
  const cookie = await loginCookie(app);
  const url = "/api/admin/cameras";
  assert.equal((await app.inject({ method: "GET", url })).statusCode, 401);
  assert.equal((await app.inject({ method: "GET", url, headers: { cookie } })).statusCode, 403);
  // Token sesi biasa tidak boleh lolos sebagai token admin.
  const forged = `${cookie}; ${cookie.replace("liveview_session", "liveview_admin")}`;
  assert.equal((await app.inject({ method: "GET", url, headers: { cookie: forged } })).statusCode, 403);
  const unlock = (password: string) =>
    app.inject({ method: "POST", url: "/api/admin/unlock", headers: { cookie }, payload: { password } });
  assert.equal((await unlock("password-dashboard-kuat")).statusCode, 403);
  const ok = await unlock("password-admin-kuat");
  const admin = { cookie: `${cookie}; ${String(ok.headers["set-cookie"]).split(";")[0]}` };

  const added = await app.inject({
    method: "POST", url, headers: admin,
    payload: { name: "Gudang", ip: "10.10.17.9", password: "rahasia-gudang" },
  });
  assert.equal(added.statusCode, 200);
  assert.ok(!added.body.includes("rahasia-gudang"));
  assert.equal(added.json().cameras[2].hasPassword, true);

  const bad = await app.inject({ method: "PUT", url: `${url}/cam-03`, headers: admin, payload: { ip: "10.10.17.999" } });
  assert.equal(bad.statusCode, 400);

  // Password tetap ada bila tidak dikirim ulang, dan terbaca lagi dari disk.
  await app.inject({ method: "PUT", url: `${url}/cam-03`, headers: admin, payload: { ip: "10.10.17.8" } });
  const { loadCamerasFile } = await import("../src/config.ts");
  const saved = loadCamerasFile(app.file)[2];
  assert.equal(saved.password, "rahasia-gudang");
  assert.equal(saved.ip, "10.10.17.8");

  const order = await app.inject({
    method: "PUT", url: "/api/admin/order", headers: admin, payload: { ids: ["cam-03", "cam-01", "cam-02"] },
  });
  assert.deepEqual(order.json().cameras.map((c: { id: string }) => c.id), ["cam-03", "cam-01", "cam-02"]);
  await app.inject({ method: "DELETE", url: `${url}/cam-01`, headers: admin });
  assert.deepEqual(app.synced, ["cam-03:10.10.17.9", "cam-03:10.10.17.8", "cam-01:hapus"]);
  await app.close();
});

test("laporan memvalidasi bulan", async () => {
  const app = makeApp();
  const cookie = await loginCookie(app);
  const get = (month: string) =>
    app.inject({ method: "GET", url: `/api/report?month=${month}`, headers: { cookie } });
  assert.equal((await get("2026-13")).statusCode, 400);
  const report = (await get("2026-02")).json();
  assert.equal(report.cameras.length, 2);
  assert.equal(report.cameras[0].daily.length, 28);
  await app.close();
});

test("rekaman: cari per tanggal, putar lewat URL NVR, input divalidasi", async () => {
  const app = makeApp((async (url: string) =>
    new Response(
      String(url).endsWith("/channels")
        ? "<InputProxyChannel><id>7</id><ipAddress>10.10.17.2</ipAddress></InputProxyChannel>"
        : "<CMSearchResult><responseStatusStrg>OK</responseStatusStrg><searchMatchItem><timeSpan><startTime>2026-01-02T08:00:00Z</startTime><endTime>2026-01-02T09:00:00Z</endTime></timeSpan></searchMatchItem></CMSearchResult>",
    )) as unknown as typeof fetch);
  const cookie = await loginCookie(app);
  const found = await app.inject({ method: "GET", url: "/api/cameras/cam-01/recordings?date=2026-01-02", headers: { cookie } });
  assert.deepEqual(found.json(), { segments: [{ start: "2026-01-02T08:00:00", end: "2026-01-02T09:00:00" }] });
  const unmapped = await app.inject({ method: "GET", url: "/api/cameras/cam-02/recordings?date=2026-01-02", headers: { cookie } });
  assert.match(unmapped.json().error, /tidak ditemukan di NVR/);

  const play = (start: string) =>
    app.inject({
      method: "POST",
      url: `/api/cameras/cam-01/playback?start=${encodeURIComponent(start)}&end=2026-01-02T09:00:00`,
      headers: { cookie, "content-type": "application/sdp" },
      payload: "v=0",
    });
  assert.equal((await play("2026-01-02T08:30:00")).statusCode, 200);
  assert.deepEqual(app.played, [
    "rtsp://nvr:p%40ss-nvr@10.0.0.9:554/Streaming/tracks/701?starttime=20260102T083000Z&endtime=20260102T090000Z",
  ]);
  assert.equal((await play("2026-01-02T08:30:00#exec:id")).statusCode, 400);
  await app.close();
});

test("endpoint kejadian smart wajib login dan kosong secara default", async () => {
  const app = makeApp();
  const anon = await app.inject({ method: "GET", url: "/api/smart-events" });
  assert.equal(anon.statusCode, 401);
  const cookie = await loginCookie(app);
  const list = await app.inject({ method: "GET", url: "/api/smart-events", headers: { cookie } });
  assert.equal(list.statusCode, 200);
  assert.deepEqual(list.json().events, []);
  assert.deepEqual(list.json().enabled, { frigate: false, isapi: false });
  const summary = await app.inject({
    method: "GET",
    url: "/api/smart-events/summary",
    headers: { cookie },
  });
  assert.equal(summary.statusCode, 200);
  assert.equal(summary.json().cameras.length, 2);
  await app.close();
});
