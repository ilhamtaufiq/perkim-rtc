import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractAlertBlocks, parseIsapiEvent } from "../src/isapi.ts";
import { parseFrigateEvent, SmartEventStore } from "../src/smart.ts";

test("parser Frigate memetakan kamera, label, zona, dan skor", () => {
  const payload = JSON.stringify({
    type: "new",
    before: null,
    after: {
      id: "1710000000.123-abc",
      camera: "lobi",
      label: "person",
      current_zones: ["pintu"],
      entered_zones: ["pintu"],
      start_time: 1710000000,
      end_time: null,
      top_score: 0.91,
    },
  });
  const event = parseFrigateEvent(payload, (name) => (name === "lobi" ? "cam-01" : null));
  assert.equal(event?.cameraId, "cam-01");
  assert.equal(event?.source, "frigate");
  assert.equal(event?.label, "person");
  assert.deepEqual(event?.zones, ["pintu"]);
  assert.equal(event?.score, 0.91);
  assert.equal(event?.endedAt, null);
  assert.equal(parseFrigateEvent("bukan json", () => "cam-01"), null);
  assert.equal(parseFrigateEvent(payload, () => null), null);
});

test("store smart deduplikasi update/end dan persisten", () => {
  const file = join(mkdtempSync(join(tmpdir(), "smart-")), "smart-events.json");
  const store = new SmartEventStore(file, 10);
  const base = {
    cameraId: "cam-01",
    source: "frigate" as const,
    externalId: "evt-1",
    label: "car",
    zones: ["parkir"],
    score: 0.7,
    startedAt: "2026-12-29T10:00:00.000Z",
    endedAt: null,
  };
  store.upsert(base);
  store.upsert({ ...base, score: 0.95, endedAt: "2026-12-29T10:00:30.000Z" });
  assert.equal(store.list(10).length, 1);
  assert.equal(store.list(10)[0].score, 0.95);
  assert.equal(store.list(10)[0].endedAt, "2026-12-29T10:00:30.000Z");

  const reopened = new SmartEventStore(file, 10);
  assert.equal(reopened.list(10).length, 1);
  const summary = reopened.summary(["cam-01", "cam-02"], new Date("2026-12-29T12:00:00Z"));
  assert.equal(summary[0].total, 1);
  assert.equal(summary[0].last24h, 1);
  assert.equal(summary[1].total, 0);
});

const ISAPI_XML = `<?xml version="1.0" encoding="UTF-8"?>
<EventNotificationAlert version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
<ipAddress>10.10.17.2</ipAddress><portNo>80</portNo><protocol>HTTP</protocol>
<macAddress>aa:bb:cc:dd:ee:ff</macAddress><channelID>1</channelID>
<dateTime>2026-12-29T10:15:00+07:00</dateTime><activePostCount>1</activePostCount>
<eventType>linedetection</eventType><eventState>active</eventState>
<eventDescription>Line Crossing alarm</eventDescription>
<DetectionRegionList><DetectionRegionEntry><regionID>2</regionID>
<targetType>human</targetType></DetectionRegionEntry></DetectionRegionList>
</EventNotificationAlert>`;

test("parser ISAPI membaca line crossing AcuSense sebagai person", () => {
  const parsed = parseIsapiEvent(ISAPI_XML, "cam-01");
  assert.equal(parsed?.state, "active");
  assert.equal(parsed?.label, "person");
  assert.deepEqual(parsed?.zones, ["zona-2"]);
  assert.equal(parsed?.at, "2026-12-29T03:15:00.000Z");

  const motion = parseIsapiEvent(
    ISAPI_XML.replace("linedetection", "VMD").replace("<targetType>human</targetType>", ""),
    "cam-01",
  );
  assert.equal(motion?.label, "motion");

  const heartbeat = parseIsapiEvent(
    ISAPI_XML.replace("linedetection", "heartBeat"),
    "cam-01",
  );
  assert.equal(heartbeat, null);
});

test("extractAlertBlocks memotong blok multipart dan menyimpan sisa", () => {
  const stream = `--boundary\r\nContent-Type: application/xml\r\n\r\n${ISAPI_XML}\r\n--boundary\r\n<EventNotificationAlert`;
  const { blocks, rest } = extractAlertBlocks(stream);
  assert.equal(blocks.length, 1);
  assert.ok(blocks[0].includes("linedetection"));
  assert.ok(rest.includes("EventNotificationAlert"));
});
