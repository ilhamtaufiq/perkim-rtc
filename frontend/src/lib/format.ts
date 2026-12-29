const time = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit" });
const dayTime = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const full = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "medium" });

export function formatMoment(iso: string): string {
  const date = new Date(iso);
  const today = date.toDateString() === new Date().toDateString();
  return (today ? time : dayTime).format(date);
}

export const formatFull = (date: Date): string => full.format(date);

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))} detik`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} menit`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} jam ${minutes % 60} menit` : `${hours} jam`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days} hari ${hours % 24} jam` : `${days} hari`;
}

export const secondsSince = (iso: string): number => (Date.now() - Date.parse(iso)) / 1000;

export function formatBitrate(kbps: number): string {
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1).replace(".", ",")} Mbps` : `${kbps} kbps`;
}
