# Gateway RTSP -> WebRTC.
# Image resmi go2rtc; entrypoint kita menulis config dari env SERVER_IP
# agar ICE candidate memakai IP LAN host (bukan IP internal Docker).
FROM alexxit/go2rtc:latest
COPY entrypoint.sh /usr/local/bin/liveview-entrypoint.sh
RUN chmod +x /usr/local/bin/liveview-entrypoint.sh
ENTRYPOINT ["/usr/local/bin/liveview-entrypoint.sh"]
