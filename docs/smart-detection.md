# Smart Detection (Frigate + ISAPI)

Lapisan kejadian smart di atas live view: badge kejadian terakhir di tile
kamera dan panel **Kejadian smart** (ikon bintang di topbar). Dua sumber
kejadian digabung ke satu model event di backend
(`GET /api/smart-events`, `GET /api/smart-events/summary`, wajib login):

| Sumber | Cara kerja | Beban |
| --- | --- | --- |
| ISAPI kamera | Backend berlangganan alert stream tiap kamera (Digest auth, hanya membaca). Motion, line crossing, intrusion, dan target human/vehicle bila kamera AcuSense. | Nyaris nol, tanpa GPU |
| Frigate | Frigate mendeteksi objek (person/car/motorcycle/bicycle) di sub-stream, backend menerima event lewat MQTT topik `frigate/events`. | CPU/GPU + disk klip |

Keduanya **mati secara default**. Deploy biasa tanpa profile `smart` berjalan
persis seperti sebelumnya.

## Urutan mengaktifkan yang disarankan

### Tahap 1 — ISAPI dulu (gratis, tanpa service baru)

1. Pastikan smart event di kamera memang diaktifkan pengelola CCTV
   (motion/line crossing/intrusion dan target manusia/kendaraan bila ada).
   Backend tidak mengubah konfigurasi kamera.
2. Isi di `.env`: `SMART_ISAPI_ENABLED=1` (port HTTP kamera bukan 80:
   `SMART_ISAPI_HTTP_PORT`).
3. Restart backend. Log `ISAPI cam-XX: alert stream tersambung` menandakan
   koneksi per kamera berhasil. Bila kredensial ditolak, backend berhenti
   5 menit agar akun kamera tidak terkunci, lalu mencoba lagi.
4. Gerakkan objek di depan kamera; kejadian harus muncul di panel
   **Kejadian smart** dan badge tile berubah.

### Tahap 2 — Frigate (deteksi objek + klip kejadian)

1. Salin `config/frigate/config.example.yml` menjadi
   `config/frigate/config.yml`, lengkapi 15 kamera, samakan nama kamera
   Frigate dengan id dashboard (`cam-01` dst.) atau isi `FRIGATE_CAMERA_MAP`
   di `.env`.
2. Isi `SMART_MQTT_URL=mqtt://mosquitto:1883` di `.env`.
3. Jalankan profile-nya:

   ```sh
   docker compose --profile smart up -d
   ```

4. Broker Mosquitto dan UI/API Frigate **tidak dipublish** ke host/LAN.
   Untuk tuning zona sesaat, tambahkan sementara `127.0.0.1:5000:5000` pada
   service frigate lewat override lokal, lalu hapus lagi. Jangan publish
   Frigate/MQTT ke LAN atau internet tanpa autentikasi di depannya.

### Detector, YOLO, dan ByteTrack

Deteksi dan tracking berjalan di dalam Frigate, bukan di backend dashboard:

- **CPU** — cukup uji 1–2 kamera; 15 kamera sub-stream 5 fps akan berat.
- **OpenVINO** — GPU/CPU Intel; model YOLO (YOLOv8/YOLO11) diekspor ke ONNX.
- **TensorRT** — GPU NVIDIA (mis. RTX di host), paling kencang; butuh image
  Frigate varian tensorrt dan device reservation GPU di host/override.
- Model custom Ultralytics YOLO (mis. deteksi helm/seragam) dipasang sebagai
  model detector Frigate. **Lisensi:** Ultralytics dan weights YOLO tertentu
  berlisensi AGPL — periksa kewajiban lisensinya sebelum pemakaian di luar
  kebutuhan internal, atau gunakan model berlisensi permisif.
- Tracking objek antar-frame (keluarga ByteTrack) sudah menjadi bagian
  pipeline Frigate; backend menerima event yang sudah ter-tracking
  (`new`/`update`/`end` dengan id yang sama, dideduplikasi di store).

## Disk dan retensi

- Riwayat kejadian dashboard: file JSON di volume `backend_data`,
  maksimal `SMART_EVENTS_MAX` (default 1000) kejadian.
- Klip/snapshot Frigate: volume Docker `frigate_media` di disk host,
  contoh config merekam **hanya kejadian** (retensi klip 7 hari, snapshot
  14 hari), bukan 24 jam. Hitung dari bitrate main stream: 15 kamera
  2 Mbps rekam terus ≈ 324 GB/hari, sedangkan klip kejadian 5–10% waktu
  ≈ 16–32 GB/hari.
- Volume itu **tidak otomatis memakai disk backup1**. Bila klip ingin
  disimpan ke backup1, ikat folder khusus secara sadar (mis.
  `/mnt/backup1/perkim-rtc-recordings`) hanya ke container Frigate, dengan
  kuota dan retensi tegas, tanpa menyentuh arsip lama dan folder backup
  arumanis di disk yang sama.

## Gerbang terpisah: InsightFace dan PaddleOCR

Pengenalan wajah (InsightFace) dan pembacaan plat nomor (PaddleOCR)
**sengaja tidak diimplementasikan** di lapisan ini. Keduanya memproses data
biometrik/identitas dan butuh keputusan user terlebih dahulu soal kebutuhan,
dasar hukum/izin, siapa yang boleh melihat hasil, dan retensi. Titik
integrasi yang sudah disiapkan hanya sebatas label event: bila kelak
diputuskan, service terpisah dapat menerbitkan event berlabel (mis.
`face`/`plate`) ke model event yang sama tanpa mengubah dashboard.
Sampai keputusan itu ada, jangan pasang keduanya diam-diam di host produksi.

## Checklist uji lapangan (kamera/NVR asli)

- [ ] ISAPI: satu kamera motion, satu line crossing, satu intrusion
      memunculkan kejadian dengan label dan zona yang benar; kejadian
      selesai (`inactive`) menutup event yang sama, bukan menggandakan.
- [ ] ISAPI: kredensial salah tidak mengunci akun kamera (backend berhenti
      5 menit) dan log tidak memuat kredensial/URL berkredensial.
- [ ] Frigate: orang dan kendaraan terdeteksi di sub-stream, zona benar,
      event `new`/`update`/`end` menjadi satu baris di panel.
- [ ] Badge tile berubah saat kejadian berlangsung dan panel memperbarui
      tanpa reload halaman.
- [ ] Beban CPU/GPU dan disk Frigate terukur untuk 15 kamera; retensi klip
      benar-benar menghapus yang kedaluwarsa.
- [ ] Deploy biasa tanpa profile `smart` tetap jalan; tidak ada port baru
      yang ter-publish (`ss` di host) selain yang sudah ada.
- [ ] Endpoint `/api/smart-events` tanpa login menjawab 401.

## Yang belum teruji

Implementasi ini diverifikasi dengan unit test parser ISAPI/Frigate, store,
dan API, serta build backend/frontend. **Belum teruji** dengan kamera
Hikvision asli (alert stream dan format XML bisa berbeda antar-firmware),
Frigate/Mosquitto asli (termasuk build image Docker), dan beban detector
untuk 15 kamera. Anggap tahap 1–2 di atas sebagai uji lapangan pertama.
