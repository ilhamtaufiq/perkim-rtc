import { loadConfig } from "./config.js";
import { EventLog } from "./events.js";
import { createGo2rtcClient, registerWithRetry } from "./go2rtc.js";
import { Inventory } from "./inventory.js";
import { NvrClient } from "./nvr.js";
import { StatusMonitor, tcpProbe } from "./probe.js";
import { buildApp } from "./server.js";
import { SmartEventStore } from "./smart.js";
import { FrigateIngestor } from "./frigate.js";
import { IsapiManager } from "./isapi.js";
import { UptimeLog } from "./uptime.js";

async function main(): Promise<void> {
  const config = loadConfig();

  if (!config.cameraUsername || !config.cameraPassword) {
    console.warn(
      "PERINGATAN: CAMERA_USERNAME/CAMERA_PASSWORD belum diisi di .env — " +
        "stream akan gagal autentikasi (401) sampai kredensial kamera diisi.",
    );
  }

  const inDataDir = (name: string) => config.dataDir && `${config.dataDir}/${name}`;
  if (config.camerasManaged) {
    console.log(
      `Daftar kamera dibaca dari ${inDataDir("cameras.json")} (dikelola lewat dashboard); ` +
        "config/cameras.json tidak dipakai.",
    );
  }

  const go2rtc = createGo2rtcClient(config, fetch, (m) => console.log(m));
  const monitor = new StatusMonitor(
    config.cameras,
    config.probeIntervalMs,
    config.probeTimeoutMs,
    tcpProbe,
    new EventLog(inDataDir("events.json"), 1000, (m) => console.warn(m)),
    new UptimeLog(inDataDir("uptime.json"), (m) => console.warn(m)),
  );
  const smartEvents = new SmartEventStore(
    inDataDir("smart-events.json"),
    config.smartEventsMax,
    (m) => console.warn(m),
  );
  const app = buildApp({
    config,
    go2rtc,
    monitor,
    inventory: new Inventory(config.cameras, inDataDir("cameras.json")),
    nvr: config.nvr && new NvrClient(config.nvr),
    smartEvents,
  });

  // Ingest smart detection, keduanya opsional dan mati secara default.
  const frigate = config.frigateMqtt
    ? new FrigateIngestor(config.frigateMqtt, () => config.cameras, smartEvents, (m) =>
        console.log(m),
      )
    : null;
  frigate?.start();
  const isapi = config.smartIsapi
    ? new IsapiManager(() => config.cameras, smartEvents, {
        httpPort: config.smartIsapiHttpPort,
        username: config.cameraUsername,
        password: config.cameraPassword,
        log: (m) => console.log(m),
      })
    : null;
  isapi?.start();
  if (frigate || isapi) {
    console.log(
      `Smart detection aktif: ${[frigate && "Frigate MQTT", isapi && "ISAPI kamera"].filter(Boolean).join(", ")}`,
    );
  }

  monitor.start();
  // Registrasi stream tidak memblokir start server; retry di latar belakang.
  void registerWithRetry(go2rtc, { log: (m) => console.log(m) }).then((ok) => {
    if (!ok) {
      // Coba lagi berkala agar dashboard pulih sendiri bila go2rtc restart.
      const timer = setInterval(() => {
        void registerWithRetry(go2rtc, { attempts: 1, log: (m) => console.log(m) }).then(
          (done) => {
            if (done) clearInterval(timer);
          },
        );
      }, 30_000);
      timer.unref?.();
    }
  });

  const shutdown = async (signal: string) => {
    console.log(`Menerima ${signal}, menutup server...`);
    monitor.stop();
    frigate?.stop();
    isapi?.stop();
    await app.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  await app.listen({ host: config.host, port: config.port });
  console.log(
    `Backend live-view berjalan di ${config.host}:${config.port} ` +
      `(${config.cameras.filter((c) => c.enabled).length} kamera aktif)`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
