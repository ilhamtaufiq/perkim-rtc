import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseCameras } from "../src/config.ts";
import { EventLog } from "../src/events.ts";
import { StatusMonitor } from "../src/probe.ts";

const cameras = parseCameras([{ id: "cam-01", name: "A", ip: "10.10.17.2" }]);

function makeMonitor(events: EventLog) {
  const state = { online: true };
  const monitor = new StatusMonitor(
    cameras,
    1000,
    100,
    async () => ({ online: state.online, latencyMs: state.online ? 2 : null }),
    events,
  );
  return { state, monitor };
}

test("satu probe gagal belum offline; dua kali gagal tercatat, lalu pulih", async () => {
  const events = new EventLog();
  const { state, monitor } = makeMonitor(events);
  await monitor.probeAll();
  assert.equal(monitor.get("cam-01").status, "online");
  assert.equal(events.list(10).length, 0);

  state.online = false;
  await monitor.probeAll();
  assert.equal(monitor.get("cam-01").status, "online");
  await monitor.probeAll();
  assert.equal(monitor.get("cam-01").status, "offline");
  await monitor.probeAll();
  assert.equal(events.list(10).length, 1);

  state.online = true;
  await monitor.probeAll();
  assert.deepEqual(events.list(10).map((e) => e.type), ["online", "offline"]);
  assert.equal(typeof events.list(1)[0].downtimeSeconds, "number");
});

test("riwayat bertahan antar-restart tanpa event ganda", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "events-")), "sub", "events.json");
  const first = makeMonitor(new EventLog(file));
  first.state.online = false;
  await first.monitor.probeAll();
  assert.equal(first.monitor.get("cam-01").status, "unknown");
  await first.monitor.probeAll();
  const since = first.monitor.get("cam-01").since;

  const events = new EventLog(file);
  const second = makeMonitor(events);
  second.state.online = false;
  await second.monitor.probeAll();
  await second.monitor.probeAll();
  assert.equal(events.list(10).length, 1);
  assert.equal(second.monitor.get("cam-01").since, since);
});

test("file riwayat rusak tidak menghentikan backend", () => {
  const file = join(mkdtempSync(join(tmpdir(), "events-")), "events.json");
  writeFileSync(file, "{rusak");
  assert.deepEqual(new EventLog(file).list(10), []);
});

test("ketersediaan dihitung dari jarak antar-probe", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 0, 2, 12) });
  const { state, monitor } = makeMonitor(new EventLog());
  await monitor.probeAll();
  const step = async (online: boolean) => {
    state.online = online;
    t.mock.timers.tick(1000);
    await monitor.probeAll();
  };
  await step(true);
  await step(false); // belum dianggap offline
  await step(false);
  await step(false);
  const [row] = monitor.uptime.report("2026-01", cameras).cameras;
  assert.deepEqual([row.onlineSeconds, row.offlineSeconds, row.outages], [2, 2, 1]);
});
