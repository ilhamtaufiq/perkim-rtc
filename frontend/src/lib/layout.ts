export type Layout = "all" | "1" | "4" | "spotlight" | "9" | "16";

export const LAYOUTS: Array<{ id: Layout; label: string; title: string }> = [
  { id: "all", label: "Semua", title: "Semua kamera dalam satu layar" },
  { id: "1", label: "1", title: "Satu kamera, stream utama" },
  { id: "4", label: "4", title: "Empat kamera" },
  { id: "spotlight", label: "1+5", title: "Satu besar, lima kecil" },
  { id: "9", label: "9", title: "Sembilan kamera" },
  { id: "16", label: "16", title: "Enam belas kamera" },
];

export function tilesPerPage(layout: Layout, total: number): number {
  if (layout === "all") return Math.max(1, total);
  return layout === "spotlight" ? 6 : Number(layout);
}

const NARROW = 700;
const MIN_TILE_HEIGHT = 110;

/**
 * Jumlah kolom yang membuat gambar 16:9 sebesar mungkin tanpa scroll.
 * Layar sempit, atau kamera terlalu banyak untuk satu layar, memakai scroll.
 */
export function gridShape(layout: Layout, count: number, width: number, height: number) {
  const slots = Math.max(1, layout === "all" ? count : tilesPerPage(layout, count));
  if (width < NARROW) {
    return { columns: layout === "1" ? 1 : 2, rows: 0, scroll: true };
  }
  if (layout === "spotlight") return { columns: 3, rows: 3, scroll: false };
  let best = { columns: 1, rows: slots, tile: 0 };
  for (let columns = 1; columns <= slots; columns += 1) {
    const rows = Math.ceil(slots / columns);
    const tile = Math.min(width / columns, (height / rows) * (16 / 9));
    if (tile > best.tile) best = { columns, rows, tile };
  }
  if ((best.tile * 9) / 16 < MIN_TILE_HEIGHT) {
    return { columns: Math.max(2, Math.floor(width / 260)), rows: 0, scroll: true };
  }
  return { columns: best.columns, rows: best.rows, scroll: false };
}
