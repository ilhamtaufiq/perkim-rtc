# Rencana Uji Manual & Checklist Acceptance

Dokumen ini untuk pengujian di host LAN kantor (tempat kamera berada).
Sebagian sudah terverifikasi otomatis saat pengembangan (ditandai ✅),
sisanya hanya bisa dibuktikan di jaringan kamera asli.

## Terverifikasi otomatis (di luar LAN kamera)

- ✅ Test backend: `cd backend && npm test` — validasi konfigurasi kamera,
  encoding kredensial di URL RTSP, redaksi rahasia di log, token sesi,
  penolakan akses tanpa login, daftar kamera tanpa kredensial, validasi
  signaling.
- ✅ Build backend: `cd backend && npm run build` (TypeScript strict).
- ✅ Build frontend: `cd frontend && npm run build` (typecheck + Vite),
  dan bundle hasil build tidak mengandung string kredensial/URL RTSP.
- ✅ Smoke test backend dengan go2rtc tiruan lokal: registrasi stream
  sub+main per kamera, login, status online/offline, proxy signaling,
  password kamera tidak muncul di log backend.

## Uji manual di host LAN

Prasyarat: `.env` dan `config/cameras.json` sudah diisi (lihat README),
kredensial kamera sudah diketahui dari pengelola CCTV.

### 1. Start & akses

- [ ] `./scripts/start.sh` (atau `docker compose up -d --build`) selesai
      tanpa error; `docker compose ps` menunjukkan 4 container berjalan.
- [ ] Dari perangkat lain di LAN yang sama, `https://<SERVER_IP>` membuka
      halaman login (peringatan sertifikat internal pada kunjungan pertama
      adalah wajar; setelah root CA dipercaya, tidak ada peringatan).
- [ ] Login dengan kredensial dashboard berhasil; password salah ditolak.
- [ ] Membuka `https://<SERVER_IP>/api/cameras` tanpa login (browser
      incognito) menghasilkan penolakan (401), bukan daftar kamera.
- [ ] Port API go2rtc tidak terjangkau dari LAN:
      `curl http://<SERVER_IP>:1984/` dari perangkat lain harus gagal
      terhubung (connection refused/timeout).

### 2. Live view

- [ ] Tata letak "Semua" menampilkan 15 kamera; kamera yang kredensialnya benar tampil
      gambar dalam < 3 detik setelah halaman dibuka.
- [ ] Latensi gambar terasa < 2 detik (mis. lambaikan tangan di depan kamera
      dan bandingkan).
- [ ] Tata letak 1/4/1+5/9/16 berfungsi; yang tidak memuat semua kamera
      menampilkan pager halaman.
- [ ] Pencarian, saringan status/lokasi, dan sematan mengubah isi grid.
- [ ] Patroli berganti halaman/kamera; mode dinding hanya menampilkan gambar.
- [ ] Foto dan rekaman terunduh dan bisa dibuka; zoom dan geser bekerja.
- [ ] Klik satu kamera membuka mode fokus stream utama (gambar lebih tajam
      dari grid); tombol "Layar penuh" bekerja; "Semua kamera" kembali.
- [ ] Tombol suara menghidupkan/mematikan audio (bila kamera punya audio).
- [ ] Indikator bitrate/resolusi muncul pada tile yang live.
- [ ] Tile yang di-scroll keluar layar berhenti memuat stream (cek tab
      Network/stats browser bila perlu), dan memuat lagi saat terlihat.

### 3. Ketahanan

- [ ] Cabut/matikan satu kamera (atau arahkan satu entri config ke IP yang
      tidak ada): tile-nya tampil offline, kamera lain tetap jalan, halaman
      tidak crash.
- [ ] Gangguan itu muncul di riwayat, bertahan setelah
      `docker compose restart backend`, dan ikut di ekspor CSV.
- [ ] `docker compose restart go2rtc`: semua video pulih tanpa me-restart backend.
- [ ] Nyalakan kembali kamera tersebut: status kembali online dan video
      tersambung ulang otomatis tanpa refresh halaman (maks. sekitar
      interval probe + backoff).
- [ ] Tombol ↻ pada tile menyambung ulang stream tile itu saja.
- [ ] Restart container go2rtc (`docker compose restart go2rtc`): stream
      pulih otomatis (backend mendaftarkan ulang saat start; bila go2rtc
      restart sendiri, tile reconnect — bila stream belum terdaftar ulang,
      restart backend juga).
- [ ] Restart host server: semua container naik lagi sendiri
      (`restart: unless-stopped`) dan dashboard bisa dibuka.

### Rekaman, laporan, dan kelola kamera

- [ ] Rekaman: tanggal hari ini menampilkan garis waktu; **jam pada gambar (OSD)
      sama dengan jam di garis waktu**. Bila selisih 7 jam, laporkan versi firmware NVR.
- [ ] Klik garis waktu, ±10 detik, jeda/putar, foto, dan simpan klip bekerja.
- [ ] Semua kamera ditemukan di NVR, atau nomor channel-nya sudah diisi manual.
- [ ] Kelola kamera menolak password dashboard dan menerima password admin.
- [ ] Mengubah nama/IP kamera langsung berlaku tanpa restart, dan bertahan setelah
      `docker compose restart backend`.
- [ ] Laporan bulan berjalan terisi, dan hasil cetak PDF rapi.

### 4. Keamanan

- [ ] Response `GET /api/cameras` (tab Network browser) tidak mengandung
      username/password kamera maupun URL `rtsp://`.
- [ ] `docker compose logs` tidak mengandung password kamera.
- [ ] Bundle frontend tidak mengandung kredensial (sudah dicek otomatis,
      ulangi bila frontend diubah).
- [ ] File `.env` dan `config/cameras.json` tidak ter-commit ke git
      (`git status` bersih dari keduanya).
- [ ] Dashboard tidak dapat diakses dari internet (tidak ada port forward
      80/443/8555 di router).

### 5. Perangkat & browser

- [ ] Chrome/Edge di PC kantor.
- [ ] Safari (macOS/iOS) bila dipakai — perhatikan codec H.265.
- [ ] Browser HP Android di WiFi/LAN kantor yang sama.
- [ ] Tampilan responsif: grid menyusut rapi di layar sempit.

## Checklist acceptance (sesuai spesifikasi)

- [ ] `docker compose up -d` berhasil di host Linux LAN kantor.
- [ ] Dashboard dapat diakses via HTTPS dari perangkat lain di LAN.
- [ ] Semua kamera berkredensial benar tampil < 3 detik; latensi LAN < 2 detik.
- [ ] Kamera mati/salah password tidak membuat halaman crash; tampil offline.
- [ ] Tidak ada string password kamera di bundle frontend, response API,
      atau log.
- [ ] Kode terstruktur, ada error handling dan dokumentasi (README ini +
      komentar kode).

## Catatan hasil uji

Isi setelah pengujian di lokasi:

| Tanggal | Penguji | Hasil | Catatan |
|---------|---------|-------|---------|
|         |         |       |         |
