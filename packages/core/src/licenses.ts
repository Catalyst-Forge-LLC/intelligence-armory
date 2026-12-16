import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CatalogItem, PackItem } from "./types.js";
import { formatBytes } from "./units.js";

export const LICENSE_REPORT_SCHEMA = "ia.licenses/1" as const;

/** Conditions that matter when someone copies the armory or a USB drive. */
export type RedistributionLimit =
  | "non-commercial"
  | "no-derivatives"
  | "share-alike"
  | "attribution-required"
  | "use-restriction"
  | "unverified";

/** Limits called out in the summary. Attribution is printed with the credit, not as a warning. */
const WARN_LIMITS = new Set<RedistributionLimit>([
  "non-commercial",
  "no-derivatives",
  "share-alike",
  "use-restriction",
  "unverified",
]);

const LIMIT_LABEL: Record<RedistributionLimit, string> = {
  "non-commercial": "non-commercial",
  "no-derivatives": "no-derivatives",
  "share-alike": "share-alike",
  "attribution-required": "attribution",
  "use-restriction": "use-restriction",
  unverified: "unverified",
};

export interface LicenseProfile {
  id: string;
  name: string;
  limits: RedistributionLimit[];
  /** One sentence for NOTICE. Not the license text. */
  summary: string;
}

const ATTRIBUTION = ["attribution-required"] as const;
const SHARE = ["share-alike", "attribution-required"] as const;
const USE = ["use-restriction"] as const;

const PROFILES: Record<string, Omit<LicenseProfile, "id">> = {
  "cc-by-4.0": {
    name: "CC BY 4.0",
    limits: [...ATTRIBUTION],
    summary: "Credit the authors and link to the license. Commercial use and adaptations are allowed.",
  },
  "cc-by-sa-2.5": {
    name: "CC BY-SA 2.5",
    limits: [...SHARE],
    summary: "Credit the authors. Adaptations must stay under the same license.",
  },
  "cc-by-sa-3.0": {
    name: "CC BY-SA 3.0",
    limits: [...SHARE],
    summary: "Credit the authors. Adaptations must stay under the same license.",
  },
  "cc-by-sa-4.0": {
    name: "CC BY-SA 4.0",
    limits: [...SHARE],
    summary: "Credit the authors. Adaptations must stay under the same license.",
  },
  "cc-by-nc-sa-3.0": {
    name: "CC BY-NC-SA 3.0",
    limits: ["non-commercial", "share-alike", "attribution-required"],
    summary: "Non-commercial use only. Credit the authors. Adaptations must stay under the same license.",
  },
  "cc-by-nc-sa-4.0": {
    name: "CC BY-NC-SA 4.0",
    limits: ["non-commercial", "share-alike", "attribution-required"],
    summary: "Non-commercial use only. Credit the authors. Adaptations must stay under the same license.",
  },
  "cc-by-nc-4.0": {
    name: "CC BY-NC 4.0",
    limits: ["non-commercial", "attribution-required"],
    summary: "Non-commercial use only. Credit the authors.",
  },
  "cc-by-nd-4.0": {
    name: "CC BY-ND 4.0",
    limits: ["no-derivatives", "attribution-required"],
    summary: "Share the work unchanged and credit the authors. Adaptations are not granted.",
  },
  "cc-by-nc-nd-4.0": {
    name: "CC BY-NC-ND 4.0",
    limits: ["non-commercial", "no-derivatives", "attribution-required"],
    summary: "Non-commercial use only, unchanged, with credit. Adaptations are not granted.",
  },
  "cc0-1.0": {
    name: "CC0 1.0",
    limits: [],
    summary: "The publisher waived copyright to the extent the law allows.",
  },
  "public-domain": {
    name: "Public domain",
    limits: [],
    summary: "No copyright is claimed by the publisher recorded here. Other rights can still apply.",
  },
  "odbl-1.0": {
    name: "ODbL 1.0",
    limits: [...SHARE],
    summary: "Credit OpenStreetMap contributors. A public database of a derivative must stay under ODbL.",
  },
  "odc-by": {
    name: "ODC-By",
    limits: [...ATTRIBUTION],
    summary: "Credit the dataset authors when you use or share the database.",
  },
  gfdl: {
    name: "GFDL",
    limits: [...SHARE],
    summary: "Credit the authors and keep the license. Modified versions must use the same license.",
  },
  "gpl-2.0": {
    name: "GPL-2.0",
    limits: [...SHARE],
    summary: "Share-alike. Distribute the corresponding source with the binary and keep the license notices.",
  },
  "gpl-3.0": {
    name: "GPL-3.0",
    limits: [...SHARE],
    summary: "Share-alike. Distribute the corresponding source with the binary and keep the license notices.",
  },
  "gpl-3.0-or-later": {
    name: "GPL-3.0-or-later",
    limits: [...SHARE],
    summary: "Share-alike. Distribute the corresponding source with the binary and keep the license notices.",
  },
  "agpl-3.0": {
    name: "AGPL-3.0",
    limits: [...SHARE],
    summary: "Share-alike, including use over a network. Keep the license notices and offer the source.",
  },
  mit: {
    name: "MIT",
    limits: [...ATTRIBUTION],
    summary: "Keep the copyright notice and the license text with copies.",
  },
  "mit-or-apache-2.0": {
    name: "MIT OR Apache-2.0",
    limits: [...ATTRIBUTION],
    summary: "Dual licensed. Keep the copyright and license notices. You may choose either license.",
  },
  "apache-2.0": {
    name: "Apache-2.0",
    limits: [...ATTRIBUTION],
    summary: "Keep the copyright, license, and NOTICE files. State changes you make.",
  },
  "bsd-3-clause": {
    name: "BSD-3-Clause",
    limits: [...ATTRIBUTION],
    summary: "Keep the copyright notice, the license conditions, and the no-endorsement clause.",
  },
  psf: {
    name: "Python Software Foundation license",
    limits: [...ATTRIBUTION],
    summary: "Keep the PSF copyright notice and license with copies of the documentation.",
  },
  postgresql: {
    name: "PostgreSQL License",
    limits: [...ATTRIBUTION],
    summary: "Keep the copyright notice and the permission paragraph with copies of the software and its documentation.",
  },
  gemma: {
    name: "Gemma",
    limits: [...USE],
    summary: "Use is limited by the Gemma terms. Read them before you share the weights or build on them.",
  },
  "nvidia-open": {
    name: "NVIDIA Open Model License",
    limits: [...USE],
    summary: "Use is limited by the NVIDIA open-model terms. Read them before you share the weights.",
  },
  other: {
    name: "Other",
    limits: ["unverified"],
    summary: "The catalog recorded a license it could not name. Read the publisher's terms before sharing this copy.",
  },
  unknown: {
    name: "Unknown",
    limits: ["unverified"],
    summary: "No license was recorded. Do not assume this file may be redistributed.",
  },
};

export function licenseProfile(id: string): LicenseProfile {
  const key = id.trim().toLowerCase();
  const known = PROFILES[key];
  if (known) return { id: key, ...known, limits: [...known.limits] };
  return {
    id: key || "unknown",
    name: id.trim() || "Unknown",
    limits: ["unverified"],
    summary: "This license id is not in IA's table. Read the publisher's terms before sharing the drive.",
  };
}

/** Warning flags for a license id. Review stays a separate flag. */
export function licenseWarnings(id: string): RedistributionLimit[] {
  return licenseProfile(id).limits.filter((limit) => WARN_LIMITS.has(limit));
}

export interface LicenseSubject {
  kind: "pack" | "model" | "runtime" | "repo" | "note";
  id: string;
  name: string;
  license_id: string;
  review: boolean;
  attribution: string;
  bytes: number;
  source_url: string;
  snapshot: string | null;
}

export interface LicenseGroup {
  id: string;
  name: string;
  limits: RedistributionLimit[];
  summary: string;
  count: number;
  bytes: number;
  ids: string[];
}

export interface LicenseReport {
  schema: typeof LICENSE_REPORT_SCHEMA;
  scope: string;
  generated_at: string;
  items: LicenseSubject[];
  groups: LicenseGroup[];
  /** Redistribution limits other than plain attribution. */
  flags: Array<{ limit: RedistributionLimit; label: string; count: number; ids: string[] }>;
  review: string[];
  totals: { count: number; bytes: number };
  notice: string;
  attribution: string;
}

export function subjectFromPack(item: PackItem): LicenseSubject {
  return {
    kind: "pack",
    id: item.id,
    name: item.name,
    license_id: item.license.id,
    review: item.license.review,
    attribution: item.license.attribution ?? "",
    bytes: item.bytes,
    source_url: item.provenance?.source_url || item.source.url || "",
    snapshot: item.snapshot,
  };
}

export function subjectFromCatalog(item: CatalogItem): LicenseSubject {
  return {
    kind: item.kind === "runtime" || item.kind === "repo" || item.kind === "note" ? item.kind : "model",
    id: item.id,
    name: item.name,
    license_id: item.license.id,
    review: item.license.review,
    attribution: "",
    bytes: item.bytes,
    source_url: catalogSourceUrl(item),
    snapshot: item.source.revision && item.source.revision !== "main" ? item.source.revision : (item.source.releases?.[0]?.tag ?? null),
  };
}

export function buildLicenseReport(items: readonly LicenseSubject[], scope: string, now = new Date().toISOString()): LicenseReport {
  const sorted = [...items].sort((a, b) => a.license_id.localeCompare(b.license_id) || a.id.localeCompare(b.id));
  const groups = new Map<string, LicenseGroup>();
  for (const item of sorted) {
    const profile = licenseProfile(item.license_id);
    const group = groups.get(profile.id) ?? {
      id: profile.id,
      name: profile.name,
      limits: profile.limits,
      summary: profile.summary,
      count: 0,
      bytes: 0,
      ids: [],
    };
    group.count += 1;
    group.bytes += item.bytes;
    group.ids.push(item.id);
    groups.set(profile.id, group);
  }
  const flags = new Map<RedistributionLimit, string[]>();
  for (const item of sorted) {
    const limits = new Set(licenseProfile(item.license_id).limits);
    if (item.review) limits.add("unverified");
    for (const limit of limits) {
      if (!WARN_LIMITS.has(limit)) continue;
      const ids = flags.get(limit) ?? [];
      ids.push(item.id);
      flags.set(limit, ids);
    }
  }
  const review = sorted.filter((item) => item.review).map((item) => item.id);
  const report: LicenseReport = {
    schema: LICENSE_REPORT_SCHEMA,
    scope,
    generated_at: now,
    items: sorted,
    groups: [...groups.values()],
    flags: [...flags.entries()].map(([limit, ids]) => ({ limit, label: LIMIT_LABEL[limit], count: ids.length, ids })),
    review,
    totals: { count: sorted.length, bytes: sorted.reduce((sum, item) => sum + item.bytes, 0) },
    notice: "",
    attribution: "",
  };
  report.notice = renderNotice(report);
  report.attribution = renderAttribution(report);
  return report;
}

export function formatLicenseReport(report: LicenseReport): string {
  const lines: string[] = [];
  lines.push(`Licenses — ${report.scope}`);
  lines.push(`${report.totals.count} ${report.totals.count === 1 ? "item" : "items"}, ${formatBytes(report.totals.bytes)}`);
  if (report.items.length === 0) {
    lines.push("Nothing in this selection.");
    lines.push("IA records licenses. It does not grant them.");
    return `${lines.join("\n")}\n`;
  }
  if (report.flags.length) {
    lines.push("Redistribution limits:");
    for (const flag of report.flags) lines.push(`  ${flag.label}  ${flag.count}  ${flag.ids.join(", ")}`);
  } else {
    lines.push("No non-commercial, no-derivatives, share-alike, or use-restriction flags in this selection.");
  }
  for (const group of report.groups) {
    const warnings = group.limits.filter((limit) => WARN_LIMITS.has(limit)).map((limit) => LIMIT_LABEL[limit]);
    const tail = warnings.length ? `  ${warnings.join(", ")}` : "";
    lines.push("");
    lines.push(`${group.name}  ${group.count}  ${formatBytes(group.bytes)}${tail}`);
    lines.push(`  ${group.summary}`);
    for (const id of group.ids) {
      const item = report.items.find((row) => row.id === id);
      if (!item) continue;
      const credit = item.attribution ? ` — ${item.attribution}` : "";
      const review = item.review ? "  [review]" : "";
      lines.push(`  ${item.id}  ${item.name}${credit}${review}`);
    }
  }
  if (report.review.length) {
    lines.push("");
    lines.push(`License review still open: ${report.review.join(", ")}`);
  }
  lines.push("");
  lines.push("IA records licenses. It does not grant them.");
  return `${lines.join("\n")}\n`;
}

export function renderNotice(report: LicenseReport): string {
  const lines: string[] = [];
  lines.push("NOTICE");
  lines.push("");
  lines.push("Third-party notices for this Intelligence Armory copy.");
  lines.push(`Scope: ${report.scope}`);
  lines.push(`Generated: ${report.generated_at}`);
  lines.push("Intelligence Armory records these licenses. It does not grant them.");
  lines.push("Copying this drive does not change the license of anything on it.");
  if (report.items.length === 0) {
    lines.push("");
    lines.push("This selection has no catalogued items.");
    lines.push("");
    return `${lines.join("\n")}\n`;
  }
  if (report.flags.length) {
    lines.push("");
    lines.push("Redistribution limits");
    for (const flag of report.flags) {
      lines.push(`- ${flag.label} (${flag.count}): ${flag.ids.join(", ")}`);
    }
  }
  for (const group of report.groups) {
    lines.push("");
    lines.push(`=== ${group.name} ===`);
    if (group.limits.length) lines.push(`Limits: ${group.limits.map((limit) => LIMIT_LABEL[limit]).join(", ")}.`);
    lines.push(group.summary);
    for (const id of group.ids) {
      const item = report.items.find((row) => row.id === id);
      if (!item) continue;
      lines.push("");
      lines.push(`- ${item.name} (${item.id})`);
      lines.push(`  Credit: ${item.attribution || "not recorded"}`);
      if (item.source_url) lines.push(`  Source: ${item.source_url}`);
      if (item.snapshot) lines.push(`  Snapshot: ${item.snapshot}`);
      if (item.review) lines.push("  License review is still open. Read the publisher's terms before sharing this item.");
    }
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function renderAttribution(report: LicenseReport): string {
  const lines: string[] = [];
  lines.push("ATTRIBUTION");
  lines.push("");
  lines.push(`Generated ${report.generated_at} by Intelligence Armory.`);
  lines.push(`Scope: ${report.scope}`);
  lines.push("Credits for this copy. This file is not a license grant.");
  if (report.items.length === 0) {
    lines.push("");
    lines.push("This selection has no catalogued items.");
    lines.push("");
    return `${lines.join("\n")}\n`;
  }
  lines.push("");
  for (const item of report.items) {
    const profile = licenseProfile(item.license_id);
    const warnings = licenseWarnings(item.license_id);
    if (item.review && !warnings.includes("unverified")) warnings.push("unverified");
    const limit = warnings.length ? ` (${warnings.map((flag) => LIMIT_LABEL[flag]).join(", ")})` : "";
    const credit = item.attribution || "credit not recorded";
    lines.push(`- ${credit} — ${item.name} — ${profile.name}${limit}`);
    if (item.source_url) lines.push(`  ${item.source_url}`);
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export interface RecipeNoticeInput {
  stick: string;
  created_at: string;
  models: ReadonlyArray<{ id: string; name: string; bytes: number }>;
  packs: ReadonlyArray<{ id: string; name: string; bytes: number }>;
}

/**
 * The items `ia licenses --usb`, `ia usb build`, and `ia bag` name in NOTICE.
 * A model or pack that is not in the catalog is recorded as unknown and still under review.
 */
export function subjectsForRecipe(
  catalog: { items: readonly CatalogItem[] },
  packs: { items: readonly PackItem[] },
  recipe: RecipeNoticeInput,
): LicenseSubject[] {
  const subjects: LicenseSubject[] = [];
  for (const model of recipe.models) {
    const item = catalog.items.find((row) => row.id === model.id);
    subjects.push(item ? subjectFromCatalog(item) : {
      kind: "model",
      id: model.id,
      name: model.name,
      license_id: "unknown",
      review: true,
      attribution: "",
      bytes: model.bytes,
      source_url: "",
      snapshot: null,
    });
  }
  for (const pack of recipe.packs) {
    const item = packs.items.find((row) => row.id === pack.id);
    subjects.push(item ? subjectFromPack(item) : {
      kind: "pack",
      id: pack.id,
      name: pack.name,
      license_id: "unknown",
      review: true,
      attribution: "",
      bytes: pack.bytes,
      source_url: "",
      snapshot: null,
    });
  }
  return subjects;
}

/** NOTICE and ATTRIBUTION for one USB recipe. `ia usb build` and `ia bag` both write this report. */
export function licenseReportForRecipe(
  catalog: { items: readonly CatalogItem[] },
  packs: { items: readonly PackItem[] },
  recipe: RecipeNoticeInput,
): LicenseReport {
  return buildLicenseReport(subjectsForRecipe(catalog, packs, recipe), `usb ${recipe.stick}`, recipe.created_at);
}

/** Write NOTICE and ATTRIBUTION into a directory. Creates the directory. */
export async function writeLicenseFiles(dir: string, report: LicenseReport): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "NOTICE"), report.notice);
  await writeFile(path.join(dir, "ATTRIBUTION"), report.attribution);
  return ["NOTICE", "ATTRIBUTION"];
}

function catalogSourceUrl(item: CatalogItem): string {
  const source = item.source;
  if (source.type === "hf" && source.repo) return `https://huggingface.co/${source.repo}`;
  if (source.releases?.[0]) {
    const release = source.releases[0];
    return `https://github.com/${release.repo}/releases/tag/${release.tag}`;
  }
  if (source.git?.[0]?.url) return source.git[0].url;
  if (source.files?.[0]?.url) return source.files[0].url;
  if (source.type === "ollama" && source.tag) return `https://ollama.com/library/${source.tag.split(":")[0]}`;
  return "";
}
