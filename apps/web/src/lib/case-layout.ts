export type PlateState = "held" | "missing" | "running" | "bad";

export interface CaseItem {
  id: string;
  name: string;
  bytes: number;
  state: PlateState;
  /** 0 to 100 while a file is arriving. */
  percent?: number | null;
}

export interface Tile extends CaseItem {
  x: number;
  y: number;
  w: number;
  h: number;
  /** How many small files this tile stands for. 0 for a single file. */
  group: number;
}

type Sized = CaseItem & { size: number; group: number };

/** Squarified treemap: each rectangle's area follows its size. */
function squarify(items: Sized[], width: number, height: number): Tile[] {
  const total = items.reduce((sum, item) => sum + item.size, 0);
  if (total <= 0 || width <= 0 || height <= 0) return [];
  const scale = (width * height) / total;
  const out: Tile[] = [];
  const rest = [...items];
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;
  while (rest.length > 0) {
    const side = Math.min(w, h);
    let row: Sized[] = [];
    let best = Infinity;
    while (rest.length > 0) {
      const next = [...row, rest[0]!];
      const depth = next.reduce((sum, item) => sum + item.size * scale, 0) / side;
      const worst = Math.max(...next.map((item) => {
        const length = (item.size * scale) / depth;
        return Math.max(length / depth, depth / length);
      }));
      if (worst > best) break;
      best = worst;
      row = next;
      rest.shift();
    }
    const depth = row.reduce((sum, item) => sum + item.size * scale, 0) / side;
    let offset = 0;
    const across = w >= h;
    for (const item of row) {
      const length = (item.size * scale) / depth;
      const { size: _size, ...plain } = item;
      out.push(across ? { ...plain, x, y: y + offset, w: depth, h: length } : { ...plain, x: x + offset, y, w: length, h: depth });
      offset += length;
    }
    if (across) {
      x += depth;
      w -= depth;
    } else {
      y += depth;
      h -= depth;
    }
  }
  return out;
}

const MIN_WIDTH = 100;
const MIN_HEIGHT = 84;

/**
 * Lay files into the case. Files too small to label are gathered into one plate,
 * kept apart by whether they are here or still to come. Nothing is dropped:
 * a gathered plate says how many files it holds.
 */
export function layoutCase(items: CaseItem[], width: number, height: number): Tile[] {
  if (width <= 0 || height <= 0 || items.length === 0) return [];
  const sorted = [...items].sort((a, b) => b.bytes - a.bytes);
  for (let keep = Math.min(sorted.length, 16); ; keep -= 1) {
    const shown: Sized[] = sorted.slice(0, keep).map((item) => ({ ...item, size: item.bytes, group: 0 }));
    const small = sorted.slice(keep);
    for (const here of [true, false]) {
      const part = small.filter((item) => (item.state !== "missing" && item.state !== "running") === here);
      if (part.length === 1) shown.push({ ...part[0]!, size: part[0]!.bytes, group: 0 });
      else if (part.length > 1) {
        const bytes = part.reduce((sum, item) => sum + item.bytes, 0);
        shown.push({
          id: here ? "group:here" : "group:missing",
          name: `${part.length} smaller files`,
          bytes,
          size: bytes,
          state: !here ? "missing" : part.some((item) => item.state === "bad") ? "bad" : "held",
          group: part.length,
        });
      }
    }
    // A tiny file still gets a plate big enough to press.
    const total = shown.reduce((sum, item) => sum + item.size, 0);
    const floor = Math.max(1, total * Math.min(0.2, (MIN_WIDTH * MIN_HEIGHT * 1.6) / (width * height)));
    const sized = shown.map((item) => ({ ...item, size: Math.max(item.size, floor) })).sort((a, b) => b.size - a.size);
    const tiles = squarify(sized, width, height);
    if (keep <= 1 || tiles.every((tile) => tile.w >= MIN_WIDTH && tile.h >= MIN_HEIGHT)) return tiles;
  }
}
