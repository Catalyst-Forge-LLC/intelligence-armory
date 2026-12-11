const MULT: Record<string, number> = {
  b: 1,
  kb: 1e3,
  mb: 1e6,
  gb: 1e9,
  tb: 1e12,
};

/** Parse `5tb`, `12 GB`, `500mb`, or a raw byte count. Decimal SI units, matching the catalog. */
export function parseBytes(input: string | number): number {
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input < 0) throw new Error(`Cannot parse size: ${input}`);
    return Math.round(input);
  }
  const m = /^(\d+(?:\.\d+)?)\s*(tb|gb|mb|kb|b)?$/i.exec(input.trim());
  if (!m) throw new Error(`Cannot parse size: ${input}`);
  const n = Number(m[1]);
  const unit = (m[2] ?? "b").toLowerCase();
  const mult = MULT[unit];
  if (mult === undefined) throw new Error(`Cannot parse size: ${input}`);
  return Math.round(n * mult);
}

export function formatBytes(n: number): string {
  const sign = n < 0 ? "-" : "";
  const v = Math.abs(n);
  if (v >= 1e12) return `${sign}${(v / 1e12).toFixed(2)} TB`;
  if (v >= 1e9) return `${sign}${(v / 1e9).toFixed(2)} GB`;
  if (v >= 1e6) return `${sign}${(v / 1e6).toFixed(2)} MB`;
  if (v >= 1e3) return `${sign}${(v / 1e3).toFixed(2)} KB`;
  return `${sign}${Math.round(v)} B`;
}
