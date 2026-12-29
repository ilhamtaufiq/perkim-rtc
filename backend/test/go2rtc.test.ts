import assert from "node:assert/strict";
import test from "node:test";
import { parseCameras, type AppConfig } from "../src/config.ts";
import { SignalingError, createGo2rtcClient } from "../src/go2rtc.ts";

const cameras = parseCameras([{ id: "cam-01", name: "A", ip: "10.10.17.2" }]);
const config = {
  go2rtcUrl: "http://go2rtc:1984",
  cameraUsername: "admin",
  cameraPassword: "rahasia-kamera",
  cameras,
} as AppConfig;

test("stream yang dilupakan go2rtc didaftarkan ulang lalu signaling diulang", async () => {
  const calls: string[] = [];
  let registered = false;
  const client = createGo2rtcClient(config, (async (_url: string, init: RequestInit) => {
    calls.push(init.method!);
    if (init.method === "PUT") {
      registered = true;
      return new Response("");
    }
    return registered ? new Response("v=0") : new Response("stream not found", { status: 404 });
  }) as typeof fetch);
  assert.equal(await client.exchangeSdp(cameras[0], "sub", "v=0"), "v=0");
  assert.deepEqual(calls, ["POST", "PUT", "POST"]);
});

test("penyebab kegagalan diklasifikasi tanpa membocorkan isi respons", async () => {
  const cases = [
    ["streams: wrong user/pass rtsp://admin:rahasia-kamera@10.10.17.2", "auth"],
    ["streams: codecs not matched: video:H265", "codec"],
    ["i/o timeout", "other"],
  ] as const;
  for (const [body, reason] of cases) {
    const client = createGo2rtcClient(config, (async () =>
      new Response(body, { status: 500 })) as unknown as typeof fetch);
    await assert.rejects(client.exchangeSdp(cameras[0], "sub", "v=0"), (error: SignalingError) => {
      assert.equal(error.reason, reason);
      assert.ok(!error.message.includes("rahasia-kamera"));
      return true;
    });
  }
});
