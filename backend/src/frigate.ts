import mqtt, { type MqttClient } from "mqtt";
import type { CameraConfig } from "./config.js";
import { parseFrigateEvent, type SmartEventStore } from "./smart.js";

export interface FrigateMqttConfig {
  /** URL broker, mis. mqtt://mosquitto:1883. RAHASIA bila memuat kredensial. */
  url: string;
  username: string;
  password: string;
  topic: string;
  /** Pemetaan nama kamera Frigate -> id kamera dashboard. */
  cameraMap: Record<string, string>;
}

/**
 * Subscriber event Frigate lewat MQTT (topik frigate/events).
 * Frigate melakukan deteksi (detector CPU/OpenVINO/TensorRT; model YOLO custom
 * dan tracking ByteTrack berada di jalur Frigate) — backend hanya menerima
 * hasil akhirnya dan tidak menjalankan model sendiri.
 */
export class FrigateIngestor {
  private client: MqttClient | null = null;
  private readonly log: (message: string) => void;

  constructor(
    private readonly config: FrigateMqttConfig,
    private readonly cameras: () => CameraConfig[],
    private readonly store: SmartEventStore,
    log: (message: string) => void = () => {},
  ) {
    this.log = log;
  }

  /** Nama kamera Frigate -> id dashboard: peta env, lalu id, lalu nama. */
  resolveCamera(frigateCamera: string): string | null {
    const mapped = this.config.cameraMap[frigateCamera];
    const enabled = this.cameras().filter((c) => c.enabled);
    if (mapped && enabled.some((c) => c.id === mapped)) return mapped;
    if (enabled.some((c) => c.id === frigateCamera)) return frigateCamera;
    const byName = enabled.find(
      (c) => c.name.toLowerCase().replace(/[\s_]+/g, "-") === frigateCamera.toLowerCase(),
    );
    return byName?.id ?? null;
  }

  start(): void {
    const client = mqtt.connect(this.config.url, {
      username: this.config.username || undefined,
      password: this.config.password || undefined,
      reconnectPeriod: 5_000,
      connectTimeout: 10_000,
      // Broker internal saja; jangan pernah log URL/kredensial.
      clientId: `perkim-rtc-${Math.random().toString(16).slice(2, 10)}`,
    });
    this.client = client;
    client.on("connect", () => {
      this.log("MQTT Frigate: tersambung ke broker");
      client.subscribe(this.config.topic, { qos: 0 }, (error) => {
        if (error) this.log("MQTT Frigate: gagal berlangganan topik event");
      });
    });
    client.on("message", (_topic, payload) => {
      const event = parseFrigateEvent(payload.toString("utf8"), (name) =>
        this.resolveCamera(name),
      );
      if (event) this.store.upsert(event);
    });
    // Pesan error mqtt.js bisa memuat URL broker; jangan diteruskan ke log.
    client.on("error", () => this.log("MQTT Frigate: koneksi broker bermasalah, menyambung ulang"));
    client.on("offline", () => this.log("MQTT Frigate: broker tidak terjangkau, menyambung ulang"));
  }

  stop(): void {
    this.client?.end(true);
    this.client = null;
  }
}
