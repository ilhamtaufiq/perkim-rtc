# Live View CCTV Hikvision (WebRTC)

Dashboard live-view berlatensi rendah untuk 15 kamera CCTV Hikvision di LAN
kantor, dibuka dari browser di jaringan yang sama. Tanpa plugin, tanpa
aplikasi tambahan di perangkat pengguna.

- **Grid** 15 kamera memakai sub-stream (`/Streaming/Channels/102`) yang ringan.
- **Klik kamera** untuk mode fokus memakai stream utama
  (`/Streaming/Channels/101`), lengkap dengan tombol layar penuh.
- Video dikirim lewat **WebRTC** (bukan HLS), latensi di LAN umumnya di bawah
  1–2 detik.
- **Tata letak** Semua (otomatis memenuhi layar), 1, 4, 1+5, 9, 16; pencarian,
  saringan status/lokasi, dan sematan kamera penting. Pilihan diingat per browser.
- **Patroli**: ganti halaman/kamera otomatis tiap 10–60 detik.
- **Mode dinding**: layar penuh tanpa menu untuk monitor ruang jaga; layar
  dijaga tetap menyala bila browser mendukung.
- **Satu kamera**: zoom digital, foto PNG bercap nama + waktu, rekam ke file
  lokal (maks. 10 menit), suara, jendela mengambang, pilihan stream Tajam/Hemat.
- **Riwayat gangguan**: kapan kamera putus dan berapa lama, pemberitahuan (dan
  bunyi opsional) saat kamera offline, ekspor CSV.
- **Rekaman NVR**: pilih tanggal, geser garis waktu 24 jam, simpan foto/klip.
- **Laporan bulanan** ketersediaan per kamera, siap cetak/PDF dan CSV.
- **Kelola kamera** dari dashboard (tambah, ubah, urutkan, hapus) dengan password admin.
- **Kejadian smart** (opsional, mati secara default): smart event bawaan
  kamera lewat ISAPI dan/atau deteksi objek Frigate lewat MQTT, tampil sebagai
  badge di tile dan panel kejadian. Lihat `docs/smart-detection.md`.
- Auto-reconnect, termasuk saat gambar beku atau go2rtc restart.
- Pintasan keyboard: tekan `?` di dashboard.
- Login dashboard wajib; kredensial kamera tidak pernah sampai ke browser.

## Arsitektur

```text
Kamera Hikvision (10.10.17.2–.16, RTSP 554)
        │  RTSP + Digest Auth
        ▼
   go2rtc (gateway RTSP → WebRTC) ── media WebRTC 8555 TCP/UDP ──► Browser
        ▲                                                            │
        │ API internal Docker (1984, tidak diekspos ke LAN)          │ HTTPS 443
   backend (Node/Fastify) ◄── signaling + API ── Caddy (TLS internal) ┘
        ▲                                                            │
        └────────────── frontend (React statis) ◄────────────────────┘
```

Komponen (semua via Docker Compose):

| Layanan    | Fungsi                                                                 |
|------------|------------------------------------------------------------------------|
| `go2rtc`   | Mengambil RTSP kamera, menyajikan WebRTC ke browser (port 8555).       |
| `backend`  | Login/sesi, daftar kamera + status, proxy signaling WebRTC ke go2rtc.  |
| `frontend` | Antarmuka React + TypeScript (statis, di belakang Caddy).              |
| `caddy`    | HTTPS dengan CA internal, satu-satunya pintu masuk dari LAN.           |

Keputusan keamanan penting:

- **API go2rtc (port 1984) tidak dipublish ke host/LAN.** API itu dapat
  membocorkan URL RTSP beserta kredensial kamera. Hanya backend, lewat
  jaringan internal Docker, yang boleh berbicara dengannya. Browser hanya
  berbicara dengan backend (setelah login) untuk signaling.
- Kredensial kamera hanya ada di `.env` di server (atau override per kamera
  di `config/cameras.json`), dibangun menjadi URL RTSP oleh backend, dan
  tidak pernah dikirim ke frontend, response API, atau log.
- Probe status kamera hanya TCP connect ke port 554 **tanpa login**, agar
  tidak memicu lockout akun kamera akibat percobaan autentikasi berulang.
- Tidak ada fitur scan jaringan dan tidak ada percobaan menebak password.
- Dashboard tidak dirancang untuk diekspos ke internet. Gunakan hanya di LAN
  kantor atau lewat VPN.

## Prasyarat

- Host Linux di LAN yang sama dengan kamera (subnet `10.10.17.0/24`),
  terhubung lewat kabel atau WiFi/LAN kantor yang sama.
- Docker Engine + plugin Docker Compose v2 (`docker compose version`).
- IP statis (atau reservasi DHCP) untuk host server, mis. `10.10.17.79`.
  IP ini harus tetap, karena dipakai sebagai alamat dashboard dan ICE
  candidate WebRTC.
- Kredensial kamera Hikvision (username/password RTSP). Saat aplikasi ini
  dibuat kredensial **belum diketahui** — tanyakan ke pengelola CCTV.
  Jangan menebak/brute-force password.
- Port host yang bebas: `80`, `443` (TCP+UDP), `8555` (TCP+UDP).
- Firewall host mengizinkan port di atas dari LAN.

## Cara menjalankan pertama kali

```bash
# 1. Salin contoh konfigurasi
cp .env.example .env
cp config/cameras.example.json config/cameras.json

# 2. Edit .env:
#    - SERVER_IP          IP LAN host ini, mis. 10.10.17.79
#    - SITE_ADDRESS       https://<SERVER_IP>
#    - DASHBOARD_PASSWORD password login dashboard (minimal 10 karakter)
#    - SESSION_SECRET     string acak panjang (openssl rand -hex 32)
#    - CAMERA_USERNAME / CAMERA_PASSWORD   kredensial kamera
nano .env

# 3. (Opsional) sesuaikan nama kamera di config/cameras.json

# 4. Jalankan
sh scripts/start.sh
#    atau manual:
docker compose up -d --build

# 5. Buka dashboard dari perangkat lain di LAN yang sama
#    https://10.10.17.79   (sesuaikan dengan SERVER_IP)
```

Login dengan `DASHBOARD_USERNAME`/`DASHBOARD_PASSWORD` dari `.env`.

Perintah berguna:

```bash
docker compose ps               # status container
docker compose logs -f          # log semua layanan
docker compose logs -f backend  # log backend saja
docker compose restart backend  # setelah mengubah config/cameras.json
docker compose down             # berhenti (data sertifikat Caddy tetap tersimpan)
```

## Sertifikat HTTPS internal

Browser membutuhkan *secure context* (HTTPS) untuk WebRTC, jadi dashboard
disajikan lewat HTTPS dengan CA internal Caddy. Pada kunjungan pertama
browser akan memperingatkan sertifikat tidak dikenal — itu wajar untuk CA
internal. Ada dua pilihan:

1. **Terima peringatan** di tiap browser (klik "Lanjutan" → "Tetap lanjutkan").
   Cukup untuk pemakaian internal, tetapi peringatan muncul lagi di perangkat
   atau browser baru.
2. **Percayai root CA Caddy sekali** di tiap perangkat agar tidak ada
   peringatan. Ambil root CA dari container:

   ```bash
   docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./caddy-root-ca.crt
   ```

   Lalu instal `caddy-root-ca.crt` sebagai *trusted root certificate*:
   - Windows: klik dua kali → Install Certificate → Local Machine →
     Trusted Root Certification Authorities.
   - macOS: buka dengan Keychain Access → tambahkan ke System keychain →
     atur Trust menjadi "Always Trust".
   - Android: Settings → Security → Encryption & credentials →
     Install a certificate → CA certificate.
   - iOS: kirim file ke perangkat, instal profil, lalu aktifkan di
     Settings → General → About → Certificate Trust Settings.

   Root CA tersimpan di volume `caddy_data`, jadi tidak berubah selama volume
   itu tidak dihapus. Jangan membagikan file `root.key` (kunci privat CA)
   ke siapa pun; yang dibagikan hanya `root.crt`.

## Konfigurasi kamera

Inventaris kamera ada di `config/cameras.json` (contoh:
`config/cameras.example.json`, 15 kamera `10.10.17.2`–`10.10.17.16`).
Field per kamera:

| Field       | Keterangan                                                        |
|-------------|-------------------------------------------------------------------|
| `id`        | Unik, huruf kecil/angka/tanda hubung, mis. `cam-01`.              |
| `name`      | Nama tampil di dashboard.                                         |
| `group`     | Opsional, lokasi untuk pengelompokan, mis. `"Lobi"`. Maks 60 karakter. |
| `ip`        | IP kamera di LAN.                                                 |
| `rtspPort`  | Default `554`.                                                    |
| `mainPath`  | Default `/Streaming/Channels/101` (stream utama).                 |
| `subPath`   | Default `/Streaming/Channels/102` (sub-stream untuk grid).        |
| `nvrChannel` | Opsional, nomor channel kamera di NVR. Kosong = dicocokkan lewat IP. |
| `enabled`   | `false` untuk menyembunyikan kamera tanpa menghapusnya.           |
| `username`/`password` | Opsional, hanya bila kamera ini kredensialnya berbeda dari `CAMERA_USERNAME`/`CAMERA_PASSWORD` di `.env`. |

Setelah mengubah file ini: `docker compose restart backend`
(backend mendaftarkan ulang stream ke go2rtc saat start).

### Mengubah kamera lewat dashboard

Isi `ADMIN_PASSWORD` di `.env` (berbeda dari `DASHBOARD_PASSWORD`), lalu buka
menu **Kelola kamera**. Password terpisah ini penting: orang yang bisa mengganti
IP kamera bisa mengarahkan kredensial kamera ke perangkat miliknya.

Sejak perubahan pertama disimpan, daftar kamera dibaca dari volume
`backend_data` (`/data/cameras.json`) dan **`config/cameras.json` tidak dipakai
lagi**. Untuk kembali ke file itu:

```bash
docker compose exec backend rm /data/cameras.json
docker compose restart backend
```

### Rekaman dari NVR

Isi `NVR_HOST`, `NVR_USERNAME`, dan `NVR_PASSWORD` di `.env`, lalu
`docker compose up -d`. Tombol **Rekaman** muncul di tampilan satu kamera.

- Pakai akun NVR khusus dengan izin *Remote Playback*, bukan admin.
- NVR harus mengizinkan ISAPI dengan autentikasi Digest (port HTTP, bawaan 80)
  dan RTSP (bawaan 554).
- Channel dicocokkan lewat IP kamera di NVR. Bila kamera dicolok ke port PoE NVR,
  IP-nya berbeda; isi nomor channel di Kelola kamera.
- Waktu mengikuti jam NVR. Pastikan jam NVR benar.
- Setelah NVR menolak login, backend berhenti mencoba selama 5 menit agar akun
  tidak terkunci. Restart backend setelah memperbaiki password.
- Rekaman H.265 hanya tampil di browser yang mendukungnya, sama seperti siaran
  langsung.

### Laporan bulanan

Pencatatan dimulai sejak versi ini dipasang; bulan sebelumnya kosong. Data
disimpan 400 hari. Waktu saat server mati ditandai "tidak terpantau" dan tidak
memengaruhi persentase. Batas hari mengikuti `TZ` (bawaan `Asia/Jakarta`).

Kamera dinyatakan offline setelah dua probe gagal berturut-turut (sekitar
2 × `PROBE_INTERVAL_MS`). Riwayat gangguan (1000 kejadian terakhir) tersimpan
di volume Docker `backend_data`.

Catatan codec: **sub-stream sebaiknya H.264** agar WebRTC dapat diputar di
semua browser. go2rtc tidak melakukan transcode secara default; stream
H.265 hanya jalan di browser/perangkat tertentu (mis. Safari atau Chrome
dengan dukungan hardware H.265). Bila grid hitam tetapi kamera online, cek
pengaturan encoding sub-stream di kamera dan ubah ke H.264 (perubahan
konfigurasi kamera dilakukan pengelola CCTV, bukan aplikasi ini).

### Smart detection (opsional)

Dua sumber kejadian, keduanya mati secara default dan deploy biasa tidak
berubah: smart event kamera lewat ISAPI (`SMART_ISAPI_ENABLED=1`) dan
deteksi objek Frigate lewat MQTT (profile Compose `smart` +
`SMART_MQTT_URL=mqtt://mosquitto:1883`). Urutan aktivasi, kebutuhan
CPU/GPU/disk, retensi klip, dan gerbang privasi pengenalan wajah/plat nomor
dibahas di `docs/smart-detection.md`.

## Struktur repo

```text
.
├── docker-compose.yml        # go2rtc + backend + frontend + caddy
├── .env.example              # contoh variabel lingkungan (salin ke .env)
├── config/
│   ├── cameras.example.json  # contoh inventaris 15 kamera
│   ├── frigate/              # contoh config Frigate (profile smart)
│   └── mosquitto/            # config broker MQTT internal (profile smart)
├── backend/                  # Node + Fastify + TypeScript
│   ├── src/                  # config, auth, go2rtc client, probe, server
│   └── test/                 # test backend (node:test)
├── frontend/                 # React + TypeScript + Vite
│   └── src/                  # App, CameraTile, hook WebRTC
├── go2rtc/                   # Dockerfile + entrypoint (config dari SERVER_IP)
├── caddy/Caddyfile           # HTTPS internal + reverse proxy
├── scripts/start.sh          # pemeriksaan awal + docker compose up
├── docs/pengujian.md         # rencana uji manual + checklist acceptance
└── docs/smart-detection.md   # aktivasi ISAPI/Frigate + gerbang privasi
```

## Pengembangan

Backend:

```bash
cd backend
npm install
npm test          # unit + API test
npm run build     # kompilasi TypeScript ke dist/
```

Frontend:

```bash
cd frontend
npm install
npm run dev       # Vite dev server, /api di-proxy ke 127.0.0.1:3000
npm run build     # typecheck + build produksi
```

Menjalankan backend di luar Docker membutuhkan env yang sama seperti di
`.env` plus `CAMERAS_CONFIG` menunjuk ke file inventaris dan `GO2RTC_URL`
menunjuk ke go2rtc yang berjalan.

## Troubleshooting

### Kamera tampil "offline" padahal menyala

- Pastikan host server benar-benar satu LAN dengan kamera dan bisa menjangkau
  IP kamera (mis. `ping 10.10.17.2` dari host server).
- Status "online" berarti port RTSP 554 kamera menerima koneksi TCP dari
  server. Bila ping bisa tetapi status offline, periksa firewall/VLAN yang
  memblokir port 554.
- **WiFi client isolation**: sebagian access point mengisolasi klien WiFi
  satu sama lain sehingga perangkat di WiFi yang sama tetap tidak bisa saling
  menjangkau. Bila server atau kamera terhubung via WiFi dan tidak saling
  terlihat, matikan client isolation di AP, atau hubungkan server lewat kabel.

### Status online tetapi video tidak tampil / terus "menyambung ulang"

- **Kredensial salah (401 RTSP)**: periksa `CAMERA_USERNAME`/`CAMERA_PASSWORD`
  di `.env`. Log go2rtc (`docker compose logs go2rtc`) akan menunjukkan
  penolakan autentikasi dari kamera. Ingat: jangan menebak password —
  percobaan login berulang dapat mengunci akun kamera.
- **ICE gagal / video hitam padahal signaling berhasil**: media WebRTC
  berjalan di port `8555` TCP+UDP ke `SERVER_IP`. Pastikan:
  - `SERVER_IP` di `.env` adalah IP LAN host yang benar (bukan IP Docker,
    bukan IP lama setelah host berpindah alamat), lalu
    `docker compose up -d` ulang agar go2rtc memakai candidate baru.
  - Firewall host mengizinkan `8555/tcp` dan `8555/udp` dari LAN.
  - Browser membuka dashboard lewat IP yang sama dengan `SERVER_IP`.
- **Codec H.265**: lihat catatan codec di bagian Konfigurasi kamera.
- Kamera tertentu saja yang gagal: kamera di `10.10.17.16` diketahui memakai
  web UI lama; bila stream-nya bermasalah sedangkan yang lain normal, periksa
  pengaturan RTSP/encoding kamera itu secara khusus (path channel, codec,
  dan apakah RTSP diaktifkan) lewat pengelola CCTV.

### Browser memperingatkan sertifikat

Wajar untuk CA internal. Ikuti bagian "Sertifikat HTTPS internal" di atas.
Bila alamat yang dibuka tidak sama dengan `SITE_ADDRESS` (mis. membuka lewat
IP lain), sertifikat juga akan ditolak karena nama tidak cocok.

### Login gagal / sesi cepat berakhir

- Periksa `DASHBOARD_USERNAME`/`DASHBOARD_PASSWORD` di `.env`, lalu
  `docker compose up -d` agar backend membaca ulang env.
- Cookie sesi bersifat `Secure`, jadi dashboard harus dibuka lewat HTTPS.
  Membuka lewat HTTP akan dialihkan Caddy ke HTTPS.
- Terlalu banyak percobaan login gagal dari satu IP akan dibatasi sementara
  (rate limit); tunggu beberapa menit.

### Dashboard tidak bisa dibuka sama sekali

- `docker compose ps` — semua container harus `running`/`healthy`.
- `docker compose logs caddy backend` untuk melihat error start
  (mis. `DASHBOARD_PASSWORD` belum diisi, atau `config/cameras.json` belum
  dibuat — backend akan berhenti dengan pesan yang jelas).
- Pastikan tidak ada layanan lain di host yang memakai port 80/443/8555.

## Batasan & asumsi

- Foto dan rekaman dibuat di browser dan masuk ke folder unduhan perangkat
  pengguna, bukan ke server. Ini bukan pengganti NVR.
- Aplikasi ini untuk **live view** dan memutar rekaman yang sudah ada di NVR. PTZ dan
  event/alarm tidak termasuk.
- Satu akun dashboard bersama (bukan multi-user). Untuk kebutuhan multi-user
  dan audit, tambahkan manajemen pengguna di backend.
- Tanpa TURN server: browser dan server harus berada di LAN yang sama (atau
  VPN yang membuat keduanya saling menjangkau langsung). Variabel untuk TURN
  dapat ditambahkan nanti bila dashboard perlu diakses dari jaringan lain.
- Audio diteruskan bila kamera menyediakannya dan codec-nya didukung browser;
  dashboard mulai dalam keadaan mute.
- Asumsi yang ditandai TODO di `.env.example`: IP host contoh `10.10.17.79`
  dan kredensial kamera yang belum diketahui.

Rencana uji manual dan checklist acceptance: [docs/pengujian.md](docs/pengujian.md).
