import assert from "node:assert/strict";
import test from "node:test";
import { buildRtspUrl, parseCameras, redactSecrets } from "../src/config.ts";

test("parseCameras menerima inventaris valid dengan default Hikvision", () => {
  const cameras = parseCameras({
    cameras: [{ id: "cam-01", name: "Kamera 01", ip: "10.10.17.2" }],
  });
  assert.equal(cameras.length, 1);
  assert.equal(cameras[0].rtspPort, 554);
  assert.equal(cameras[0].mainPath, "/Streaming/Channels/101");
  assert.equal(cameras[0].subPath, "/Streaming/Channels/102");
  assert.equal(cameras[0].enabled, true);
});

test("parseCameras menolak id duplikat dan IP tidak valid", () => {
  assert.throws(
    () =>
      parseCameras([
        { id: "cam-01", name: "A", ip: "10.10.17.2" },
        { id: "cam-01", name: "B", ip: "10.10.17.3" },
      ]),
    /duplikat/,
  );
  assert.throws(
    () => parseCameras([{ id: "cam-01", name: "A", ip: "10.10.17.999" }]),
    /tidak valid|bukan IPv4/,
  );
  assert.throws(
    () => parseCameras([{ id: "CAM 01", name: "A", ip: "10.10.17.2" }]),
    /tidak valid/,
  );
});

test("buildRtspUrl meng-encode kredensial khusus", () => {
  const [camera] = parseCameras([{ id: "cam-01", name: "A", ip: "10.10.17.2" }]);
  const url = buildRtspUrl(camera, "sub", "admin", "p@ss:w/rd#1");
  assert.equal(
    url,
    "rtsp://admin:p%40ss%3Aw%2Frd%231@10.10.17.2:554/Streaming/Channels/102",
  );
});

test("redactSecrets menyamarkan password mentah, ter-encode, dan di URL RTSP", () => {
  const secret = "p@ss w0rd";
  const text =
    `gagal rtsp://admin:${encodeURIComponent(secret)}@10.10.17.2:554/Streaming/Channels/101 ` +
    `password=${secret}`;
  const redacted = redactSecrets(text, [secret]);
  assert.ok(!redacted.includes(secret));
  assert.ok(!redacted.includes(encodeURIComponent(secret)));
  assert.ok(redacted.includes("rtsp://***:***@10.10.17.2"));
});
