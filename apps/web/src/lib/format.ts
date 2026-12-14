export function formatBytes(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return "—";
  const sign = n < 0 ? "-" : "";
  const v = Math.abs(n);
  if (v >= 1e12) return `${sign}${(v / 1e12).toFixed(2)} TB`;
  if (v >= 1e9) return `${sign}${(v / 1e9).toFixed(2)} GB`;
  if (v >= 1e6) return `${sign}${(v / 1e6).toFixed(2)} MB`;
  if (v >= 1e3) return `${sign}${(v / 1e3).toFixed(1)} KB`;
  return `${sign}${Math.round(v)} B`;
}

export function budgetLabel(bytes: number): string {
  if (bytes % 1e12 === 0) return `${bytes / 1e12}tb`;
  if (bytes % 1e9 === 0) return `${bytes / 1e9}gb`;
  return String(bytes);
}

/** Keep both ends of a hash or other long token visible. */
export function shortenMiddle(value: string, head = 8, tail = 6): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}
