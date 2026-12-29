#!/bin/sh
# Menulis konfigurasi go2rtc lalu menjalankannya.
#
# Penting:
# - API go2rtc (1984) hanya untuk backend di jaringan internal Docker.
#   JANGAN publish port ini ke host: API-nya bisa membocorkan URL RTSP
#   beserta kredensial kamera.
# - webrtc.candidates harus IP LAN host server (SERVER_IP) agar browser
#   di LAN bisa menjangkau media WebRTC di port 8555 (TCP+UDP).
set -eu

: "${SERVER_IP:?SERVER_IP wajib diisi di .env (IP LAN host server, mis. 10.10.17.79)}"

CONFIG_FILE="/tmp/go2rtc.yaml"
cat > "$CONFIG_FILE" <<EOF
api:
  listen: ":1984"
rtsp:
  # Server RTSP go2rtc tidak dipakai; batasi ke loopback container saja.
  listen: "127.0.0.1:8554"
webrtc:
  listen: ":8555"
  candidates:
    - "${SERVER_IP}:8555"
log:
  level: info
# Stream kamera didaftarkan dinamis oleh backend lewat API internal,
# jadi tidak ada kredensial kamera di file konfigurasi ini.
EOF

echo "go2rtc: WebRTC candidate ${SERVER_IP}:8555, API internal :1984"
exec go2rtc -config "$CONFIG_FILE"
