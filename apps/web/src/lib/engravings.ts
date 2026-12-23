import { ring } from "./mark";

/** Line pictures cut into the plates. Drawn here so the app ships no image files for them. */
export type Engraving = "models" | "library" | "maps" | "apps" | "learn" | "stick";

function models(): string {
  let d = "";
  for (let i = 0; i < 9; i += 1) d += ring(92 - 58 * (i / 8), 0.12, 8, (i / 8) * 1.9, 0.03, 16, (-i / 8) * 2, 200);
  for (let i = 0; i < 3; i += 1) d += ring(24 - 7 * i, 0.16, 5, i * 0.5, 0, 1, 0, 80);
  return d;
}

function library(): string {
  let d = "";
  for (let i = 0; i < 9; i += 1) {
    const y = -46 + i * 8;
    d += `M-92 ${y}Q-46 ${y - 24} 0 ${y + 4}Q46 ${y - 24} 92 ${y}`;
  }
  return `${d}M-92 -46V30M92 -46V30M0 -42V34M-92 30Q-46 6 0 40Q46 6 92 30M-92 40Q-46 16 0 50Q46 16 92 40`;
}

function maps(): string {
  let d = "";
  for (let i = 0; i < 9; i += 1) {
    const points: string[] = [];
    for (let k = 0; k < 120; k += 1) {
      const t = (2 * Math.PI * k) / 120;
      const q = (92 - i * 9.5) * (1 + 0.13 * Math.sin(2 * t + 0.6) + 0.09 * Math.sin(3 * t + i * 0.12) + 0.04 * Math.sin(5 * t));
      points.push(`${(q * Math.cos(t) * 1.02 + i * 3).toFixed(1)} ${(q * Math.sin(t) * 0.82 - i * 2.4).toFixed(1)}`);
    }
    d += `M${points.join("L")}Z`;
  }
  return `${d}M4 -14C-22 -44 -14 -72 10 -72S42 -44 16 -14L10 -6ZM1 -50A9 9 0 1 1 19 -50A9 9 0 1 1 1 -50Z`;
}

function apps(): string {
  let d = "";
  for (let i = 5; i >= 0; i -= 1) {
    const x = -90 + i * 8;
    const y = -26 - i * 8;
    d += `M${x} ${y + 8}a8 8 0 0 1 8 -8H${x + 132}a8 8 0 0 1 8 8V${y + 92}a8 8 0 0 1 -8 8`;
    if (i === 0) d += `H${x + 8}a8 8 0 0 1 -8 -8ZM${x} ${y + 20}H${x + 140}M${x + 20} ${y + 42}L${x + 36} ${y + 55}L${x + 20} ${y + 68}M${x + 46} ${y + 68}H${x + 74}`;
  }
  return d;
}

/** An atom: loops around a middle. */
function learn(): string {
  let d = "";
  for (let i = 0; i < 6; i += 1) {
    const turn = (Math.PI * i) / 6;
    const points: string[] = [];
    for (let k = 0; k < 90; k += 1) {
      const t = (2 * Math.PI * k) / 90;
      const [x, y] = [80 * Math.cos(t), 27 * Math.sin(t)];
      points.push(`${(x * Math.cos(turn) - y * Math.sin(turn)).toFixed(1)} ${(x * Math.sin(turn) + y * Math.cos(turn)).toFixed(1)}`);
    }
    d += `M${points.join("L")}Z`;
  }
  for (const r of [12, 7]) d += `M${-r} 0A${r} ${r} 0 1 1 ${r} 0A${r} ${r} 0 1 1 ${-r} 0Z`;
  return d;
}

function stick(): string {
  let d = "";
  for (let i = 0; i < 5; i += 1) {
    const o = i * 7;
    d += `M${-90 + o} ${-34 + o}H34V${34 - o}H${-90 + o}Z`;
  }
  return `${d}M34 -22H88V22H34ZM52 -10H64V0H52ZM52 6H64V14H52Z`;
}

const PATHS: Record<Engraving, string> = { models: models(), library: library(), maps: maps(), apps: apps(), learn: learn(), stick: stick() };

export function engravingPath(kind: Engraving): string {
  return PATHS[kind];
}
