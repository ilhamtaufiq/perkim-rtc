import assert from "node:assert/strict";
import test from "node:test";
import { parseCameras } from "../src/config.ts";
import { NvrClient, NvrError, digestHeader, mergeSegments } from "../src/nvr.ts";
import { UptimeLog } from "../src/uptime.ts";

const [camera] = parseCameras([{ id: "cam-01", name: "A", ip: "10.10.17.2", nvrChannel: 3 }]);
const nvrConfig = { host: "10.0.0.9", httpPort: 80, rtspPort: 554, username: "u", password: "p" };

test("digest sesuai contoh RFC 2617", () => {
  const header = digestHeader(
    'Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"',
    "GET", "/dir/index.html", "Mufasa", "Circle Of Life", "0a4f113b",
  );
  assert.ok(header.includes('response="6629fae49393a05397450978507c4ef1"'));
});

test("login NVR yang ditolak tidak dicoba berulang", async () => {
  let calls = 0;
  const client = new NvrClient(nvrConfig, (async () => {
    calls += 1;
    return new Response("", { status: 401, headers: { "www-authenticate": 'Digest realm="x", nonce="y"' } });
  }) as unknown as typeof fetch);
  const rejected = (e: NvrError) => e.reason === "auth";
  await assert.rejects(client.search(camera, "2026-01-02"), rejected);
  await assert.rejects(client.search(camera, "2026-01-02"), rejected);
  assert.equal(calls, 2);
});

test("hasil pencarian berhalaman digabung", async () => {
  const bodies: string[] = [];
  const page = (status: string, from: string, to: string) =>
    `<r><responseStatusStrg>${status}</responseStatusStrg><searchMatchItem><startTime>2026-01-02T${from}Z</startTime><endTime>2026-01-02T${to}Z</endTime></searchMatchItem></r>`;
  const client = new NvrClient(nvrConfig, (async (_url: string, init: RequestInit) => {
    bodies.push(String(init.body));
    return new Response(bodies.length === 1 ? page("MORE", "01:00:00", "02:00:00") : page("OK", "02:00:01", "03:00:00"));
  }) as unknown as typeof fetch);
  assert.deepEqual(await client.search(camera, "2026-01-02"), [
    { start: "2026-01-02T01:00:00", end: "2026-01-02T03:00:00" },
  ]);
  assert.ok(bodies[0].includes("<trackID>301</trackID>"));
  assert.ok(bodies[1].includes("<searchResultPostion>1<"));
});

test("potongan rekaman dipotong ke batas hari dan celah dipertahankan", () => {
  assert.deepEqual(
    mergeSegments(
      [
        { start: "2026-01-02T10:00:00", end: "2026-01-02T11:00:00" },
        { start: "2026-01-01T23:00:00", end: "2026-01-02T01:00:00" },
      ],
      "2026-01-02T00:00:00", "2026-01-02T23:59:59",
    ),
    [
      { start: "2026-01-02T00:00:00", end: "2026-01-02T01:00:00" },
      { start: "2026-01-02T10:00:00", end: "2026-01-02T11:00:00" },
    ],
  );
});

test("laporan membedakan offline dari tidak terpantau", () => {
  const log = new UptimeLog();
  const day = new Date(2026, 0, 2, 12);
  log.add("cam-01", true, 900, false, day);
  log.add("cam-01", false, 100, true, day);
  const report = log.report("2026-01", [camera], new Date(2026, 0, 3));
  assert.equal(report.elapsedSeconds, 2 * 86_400);
  const [row] = report.cameras;
  assert.deepEqual([row.onlineSeconds, row.offlineSeconds, row.outages], [900, 100, 1]);
  assert.equal(row.daily[0], null);
  assert.equal(row.daily[1], 90);
});
