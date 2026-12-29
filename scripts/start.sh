#!/bin/sh
# Menjalankan dashboard live-view CCTV.
# Pemakaian: ./scripts/start.sh
set -eu

cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "File .env belum ada. Salin contohnya lalu isi nilainya:"
  echo "  cp .env.example .env"
  echo "Lalu edit .env: SERVER_IP, password dashboard, kredensial kamera."
  exit 1
fi

if [ ! -f config/cameras.json ]; then
  echo "File config/cameras.json belum ada. Salin contohnya:"
  echo "  cp config/cameras.example.json config/cameras.json"
  exit 1
fi

if grep -q "GANTI-DENGAN-PASSWORD" .env; then
  echo "PERINGATAN: DASHBOARD_PASSWORD di .env masih placeholder. Ganti dulu sebelum dipakai."
  exit 1
fi

# shellcheck disable=SC1091
SERVER_IP_VALUE="$(grep -E '^SERVER_IP=' .env | tail -1 | cut -d= -f2-)"
SERVER_IP_VALUE="${SERVER_IP_VALUE:-10.10.17.79}"

echo "Membangun dan menjalankan container..."
docker compose up -d --build

echo
echo "Status container:"
docker compose ps

echo
echo "Dashboard: https://${SERVER_IP_VALUE}"
echo "Browser akan memperingatkan sertifikat internal pada kunjungan pertama;"
echo "lihat bagian sertifikat di README untuk cara mempercayai CA internal Caddy."
echo "Log: docker compose logs -f"
