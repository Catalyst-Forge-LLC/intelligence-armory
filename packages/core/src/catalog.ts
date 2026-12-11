import { generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { writeJson } from "./jsonfile.js";
import type { CatalogFile, CatalogItem, LocalCatalog } from "./types.js";
import { CATALOG_SCHEMA, LOCAL_CATALOG_SCHEMA } from "./types.js";

export function bundledCatalogPath(): string {
  return fileURLToPath(new URL("../data/catalog.json", import.meta.url));
}

export async function loadBundledCatalog(): Promise<CatalogFile> {
  return readCatalog(bundledCatalogPath());
}

export async function readCatalog(file: string): Promise<CatalogFile> {
  const text = await readFile(file, "utf8");
  return parseCatalog(text);
}

export function parseCatalog(text: string): CatalogFile {
  const value = JSON.parse(text) as CatalogFile;
  if (!value || value.schema !== CATALOG_SCHEMA || !Array.isArray(value.items)) {
    throw new Error("catalog.json is not an ia.catalog/1 document");
  }
  return value;
}

export function emptyLocalCatalog(): LocalCatalog {
  return { schema: LOCAL_CATALOG_SCHEMA, hidden: [], overrides: {}, items: [] };
}

/** Layer local overrides on a base catalog. Never mutates the local file. */
export function mergeCatalog(base: CatalogFile, local: LocalCatalog): CatalogFile {
  const hidden = new Set(local.hidden ?? []);
  const items: CatalogItem[] = [];
  for (const item of base.items) {
    if (hidden.has(item.id)) continue;
    const patch = local.overrides?.[item.id];
    if (!patch) {
      items.push(item);
      continue;
    }
    items.push({ ...item, ...patch, id: item.id, source: patch.source ?? item.source });
  }
  for (const extra of local.items ?? []) {
    if (!items.some((item) => item.id === extra.id) && !hidden.has(extra.id)) items.push(extra);
  }
  return { ...base, items };
}

export interface CatalogDiff {
  added: string[];
  removed: string[];
  changed: Array<{ id: string; fields: string[] }>;
}

const DIFF_FIELDS = ["bytes", "license", "quant", "role", "recommended", "name", "notes"] as const;

export function diffCatalog(current: CatalogFile, next: CatalogFile): CatalogDiff {
  const a = new Map(current.items.map((item) => [item.id, item]));
  const b = new Map(next.items.map((item) => [item.id, item]));
  const added: string[] = [];
  const removed: string[] = [];
  const changed: CatalogDiff["changed"] = [];
  for (const id of b.keys()) {
    if (!a.has(id)) added.push(id);
  }
  for (const id of a.keys()) {
    if (!b.has(id)) removed.push(id);
  }
  for (const [id, before] of a) {
    const after = b.get(id);
    if (!after) continue;
    const fields: string[] = [];
    for (const field of DIFF_FIELDS) {
      if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) fields.push(field);
    }
    const beforeGated = Boolean(before.source.gated);
    const afterGated = Boolean(after.source.gated);
    if (beforeGated !== afterGated) fields.push("gated");
    if (fields.length) changed.push({ id, fields });
  }
  added.sort();
  removed.sort();
  changed.sort((x, y) => x.id.localeCompare(y.id));
  return { added, removed, changed };
}

export function signCatalog(bytes: Buffer, privateKey: KeyObject): string {
  return sign(null, bytes, privateKey).toString("base64");
}

export function verifyCatalogSignature(bytes: Buffer, signatureB64: string, publicKeyPem: string): boolean {
  try {
    return verify(null, bytes, publicKeyPem, Buffer.from(signatureB64, "base64"));
  } catch {
    return false;
  }
}

export function generateCatalogKeyPair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

export interface SyncResult {
  accepted: boolean;
  wrote: boolean;
  reason: string;
  diff: CatalogDiff;
}

/**
 * Verify a fetched catalog and, only when `accept` is set and the signature
 * check passes, replace catalog.json. catalog.local.json is never written here.
 */
export async function syncCatalog(opts: {
  current: CatalogFile;
  nextText: string;
  signatureB64?: string | null;
  publicKeyPem?: string | null;
  trust: "bundled" | "pinned-key" | "unsigned";
  accept: boolean;
  destFile?: string;
}): Promise<SyncResult> {
  const next = parseCatalog(opts.nextText);
  const diff = diffCatalog(opts.current, next);
  if (opts.trust === "pinned-key") {
    if (!opts.publicKeyPem) {
      return { accepted: false, wrote: false, reason: "pinned-key trust requires a public key", diff };
    }
    if (!opts.signatureB64) {
      return { accepted: false, wrote: false, reason: "pinned-key trust requires a detached signature", diff };
    }
    const ok = verifyCatalogSignature(Buffer.from(opts.nextText, "utf8"), opts.signatureB64, opts.publicKeyPem);
    if (!ok) {
      return { accepted: false, wrote: false, reason: "catalog signature did not verify", diff };
    }
  }
  const empty =
    diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0;
  if (!opts.accept) {
    return {
      accepted: false,
      wrote: false,
      reason: empty ? "catalog matches; pass --accept to record it" : "diff ready; pass --accept to write catalog.json",
      diff,
    };
  }
  if (opts.destFile) await writeJson(opts.destFile, next);
  return {
    accepted: true,
    wrote: Boolean(opts.destFile),
    reason: empty ? "catalog unchanged" : "catalog.json updated",
    diff,
  };
}
