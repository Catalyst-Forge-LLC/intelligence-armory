/**
 * The engraved mark on each plate. It is drawn from the item's id, so the same
 * file always wears the same mark. It is a way to recognize a file, not a check
 * that the file is intact. `ia verify` is that check.
 */

function hashBytes(seed: string): number[] {
  let h = 2166136261;
  const out: number[] = [];
  for (let k = 0; k < 8; k += 1) {
    for (const c of `${seed}${k}`) {
      h ^= c.codePointAt(0) ?? 0;
      h = Math.imul(h, 16777619) >>> 0;
    }
    h ^= h >>> 13;
    h = Math.imul(h, 1540483477) >>> 0;
    out.push((h >>> 9) & 255);
  }
  return out;
}

/** A closed ring whose radius carries two waves. */
export function ring(radius: number, a: number, n: number, p: number, b: number, m: number, q: number, steps: number, dy = 0): string {
  const points: string[] = [];
  for (let i = 0; i < steps; i += 1) {
    const t = (2 * Math.PI * i) / steps;
    const r = radius * (1 + a * Math.sin(n * t + p) + b * Math.sin(m * t + q));
    points.push(`${(r * Math.cos(t)).toFixed(1)} ${(r * Math.sin(t) + dy).toFixed(1)}`);
  }
  return `M${points.join("L")}Z`;
}

const RIMS = [
  "M104 0A104 104 0 1 1 -104 0A104 104 0 1 1 104 0Z",
  "M-92 -104H92V20C92 70 40 98 0 112C-40 98 -92 70 -92 20Z",
  "M-44 -106H44L106 -44V44L44 106H-44L-106 44V-44Z",
  "M0 -116L104 -58V58L0 116L-104 58V-58Z",
];

export interface MarkPath {
  lines: string;
  rim: string;
}

const cache = new Map<string, MarkPath>();

export function markPath(seed: string, fine = false): MarkPath {
  const key = `${fine ? "f" : "c"}:${seed}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const h = hashBytes(seed);
  const at = (i: number) => h[i] ?? 0;
  const n = 5 + (at(0) % 8);
  const m = at(1) % 2 ? n * 2 : n + 2 + (at(1) % 5);
  const twist = (0.5 + at(2) / 255) * (at(3) % 2 ? 1 : -1);
  const rings = fine ? 14 : 5;
  const steps = fine ? 300 : 120;
  const shape = at(6) % 4;
  // The shield narrows toward its point, so its rings are smaller and sit higher.
  const scale = shape === 1 ? 0.8 : 1;
  const dy = shape === 1 ? -14 : 0;
  let lines = "";
  for (let i = 0; i < rings; i += 1) {
    const f = i / (rings - 1);
    lines += ring((88 - 46 * f) * scale, 0.1 + (0.05 * at(4)) / 255, n, twist * f * 3.2, 0.035, m, -twist * f * 4, steps, dy);
  }
  for (let i = 0; i < (fine ? 6 : 2); i += 1) {
    const f = i / 6;
    lines += ring((34 - 18 * f) * scale, 0.16, 3 + (at(5) % 6), f * 2.4 * twist, 0, 1, 0, fine ? 160 : 70, dy);
  }
  const path = { lines, rim: RIMS[shape] ?? RIMS[0]! };
  cache.set(key, path);
  return path;
}
