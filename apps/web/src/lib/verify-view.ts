export type VerifyVerdict = "not_baselined" | "clean" | "changed" | "missing" | "untracked";
export type StatusFilter = "all" | "changed" | "missing" | "extra";

export interface Issue {
  path: string;
  status: string;
  expected_sha256?: string;
  actual_sha256?: string;
}

export interface Report {
  ok: boolean;
  verdict?: VerifyVerdict;
  checked_at?: string;
  checked: number;
  passed: number;
  missing: Issue[];
  changed: Issue[];
  extra: Issue[];
}

export interface FileGroup {
  key: string;
  files: Issue[];
}

export const PAGE_SIZE = 40;

const RANK: Record<string, number> = { changed: 0, missing: 1, extra: 2 };

/** Same rules as `verifyVerdict` in @ia/core. An empty manifest is never Clean. */
export function verifyVerdict(report: Pick<Report, "checked" | "passed" | "missing" | "changed" | "extra">): VerifyVerdict {
  if (report.checked <= 0) return "not_baselined";
  if (report.changed.length > 0) return "changed";
  if (report.missing.length > 0) return "missing";
  if (report.extra.length > 0) return "untracked";
  if (report.passed !== report.checked) return "changed";
  return "clean";
}

export function verdictOf(report: Report): VerifyVerdict {
  return report.verdict ?? verifyVerdict(report);
}

export function verdictLabel(verdict: VerifyVerdict): string {
  switch (verdict) {
    case "not_baselined":
      return "Not recorded yet";
    case "clean":
      return "All good";
    case "changed":
      return "Some files changed";
    case "missing":
      return "Some files are missing";
    case "untracked":
      return "Some files aren’t recorded";
  }
}

export function verdictTone(verdict: VerifyVerdict): "good" | "warn" | "bad" {
  if (verdict === "clean") return "good";
  if (verdict === "changed" || verdict === "missing") return "bad";
  return "warn";
}

export function statusLabel(status: string): string {
  if (status === "extra") return "Untracked";
  if (status === "changed") return "Changed";
  if (status === "missing") return "Missing";
  return status;
}

export function recordedHash(issue: Issue): string | undefined {
  return issue.actual_sha256 || issue.expected_sha256;
}

function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

/** Explains the verdict and the next step. The caller appends the local timestamp. */
export function bannerExplanation(report: Report): string {
  const onDisk = report.passed + report.extra.length;
  switch (verdictOf(report)) {
    case "not_baselined":
      return onDisk
        ? `Record ${countLabel(onDisk, "file")} now, and later checks can tell you if any were damaged.`
        : "There’s nothing to record until files are packed.";
    case "clean":
      return `All ${countLabel(report.passed, "recorded file")} match.`;
    case "changed": {
      const also = [
        report.missing.length ? `${countLabel(report.missing.length, "file")} ${report.missing.length === 1 ? "is" : "are"} missing` : "",
        report.extra.length ? `${countLabel(report.extra.length, "file")} ${report.extra.length === 1 ? "isn’t" : "aren’t"} recorded` : "",
      ].filter(Boolean);
      const tail = also.length ? ` Also, ${also.join(", and ")}.` : "";
      return `${countLabel(report.changed.length, "file")} no longer ${report.changed.length === 1 ? "matches" : "match"} what you recorded.${tail} Nothing was deleted. Replace them, or record again if you changed them on purpose.`;
    }
    case "missing": {
      const untracked = report.extra.length ? ` ${countLabel(report.extra.length, "other file")} ${report.extra.length === 1 ? "isn’t" : "aren’t"} recorded.` : "";
      return `${countLabel(report.missing.length, "recorded file")} ${report.missing.length === 1 ? "is" : "are"} gone from the drive.${untracked} Get them back, or record again if you removed them on purpose.`;
    }
    case "untracked":
      return `Every recorded file matches. ${countLabel(report.extra.length, "newer file")} ${report.extra.length === 1 ? "isn’t" : "aren’t"} recorded yet.`;
  }
}

/** Folder that holds a runtime or repo, for example `runtimes/bin/llama.cpp`. */
export function groupKey(filePath: string): string {
  const parts = filePath.split("/").filter(Boolean);
  if (parts.length <= 1) return parts[0] ?? filePath;
  if (parts.length >= 4) return parts.slice(0, 3).join("/");
  return parts.slice(0, -1).join("/");
}

export function compareIssues(a: Issue, b: Issue): number {
  const rank = (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9);
  if (rank !== 0) return rank;
  return a.path.localeCompare(b.path);
}

export function selectIssues(report: Report, filter: StatusFilter, query: string): Issue[] {
  const q = query.trim().toLowerCase();
  return [...report.changed, ...report.missing, ...report.extra]
    .filter((issue) => {
      if (filter !== "all" && issue.status !== filter) return false;
      if (!q) return true;
      return issue.path.toLowerCase().includes(q);
    })
    .sort(compareIssues);
}

export function groupUntracked(files: Issue[]): FileGroup[] {
  const map = new Map<string, Issue[]>();
  for (const file of files) {
    const key = groupKey(file.path);
    const list = map.get(key);
    if (list) list.push(file);
    else map.set(key, [file]);
  }
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, grouped]) => ({ key, files: grouped.sort((a, b) => a.path.localeCompare(b.path)) }));
}

export function pageOf<T>(items: T[], page: number, size = PAGE_SIZE): T[] {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const safe = Math.min(Math.max(0, page), pages - 1);
  const start = safe * size;
  return items.slice(start, start + size);
}

export function pageCount(total: number, size = PAGE_SIZE): number {
  return Math.max(1, Math.ceil(total / size));
}
