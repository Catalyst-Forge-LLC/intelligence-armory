import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  addMapRegion,
  ensureMapRegions,
  findPack,
  formatBytes,
  HOME_REGION_HINT,
  indexMapPlaces,
  listMapRegions,
  listMaps,
  loadArmory,
  mapExtractPlan,
  mapRegions,
  openPacks,
  recordPackDownload,
  removeMapRegion,
  searchGeofabrikRegions,
  searchMaps,
  type MapHit,
} from "@ia/core";
import { flagList, flagString } from "./args.js";

function emit(json: boolean, value: unknown, text: string): void {
  if (json) process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  else process.stdout.write(`${text}\n`);
}

export async function runMapsCommand(
  root: string,
  args: string[],
  flags: Record<string, string | boolean>,
  json: boolean,
): Promise<void> {
  const sub = args[0] ?? "list";
  if (sub === "regions") {
    await regionsCommand(root, args.slice(1), json);
    return;
  }
  if (sub === "list") {
    const body = await listMaps(root);
    const lines = body.archives.map((archive) => {
      const state = archive.present ? "here" : "missing";
      const tier = archive.tier ?? "file";
      return `${state}\t${tier}\t${formatBytes(archive.bytes)}\t${archive.id}`;
    });
    const index = body.index.present
      ? `geocoder ${body.index.path} (${body.index.rows ?? "?"} places)`
      : "geocoder not built. ia maps index";
    emit(json, body, [...lines, index].join("\n"));
    return;
  }
  if (sub === "search") {
    const query = args.slice(1).join(" ").trim();
    if (!query) throw new Error("ia maps search <place or address>");
    const limit = Number(flagString(flags, "limit") ?? "8");
    const body = await searchMaps(root, query, limit);
    if (!body.index) throw new Error(body.detail ?? "No geocoder index.");
    const lines = body.results.map((hit) => formatHit(hit));
    emit(json, body, lines.length ? lines.join("\n") : "No matches");
    return;
  }
  if (sub === "index") {
    const from = flagString(flags, "from");
    const files = args.slice(1);
    if (from) files.unshift(from);
    const body = await indexMapPlaces(root, files);
    emit(json, body, `Indexed ${body.rows} places into ${body.path}`);
    return;
  }
  if (sub === "extract") {
    const id = args[1] ?? flagString(flags, "pack");
    if (!id) throw new Error("ia maps extract <pack-id>");
    const { packs } = await openPacks(root);
    const item = findPack(packs, id);
    if (!item) throw new Error(`Unknown pack id ${id}`);
    const plan = mapExtractPlan(root, item);
    if (flags["dry-run"] === true) {
      emit(json, { argv: plan.argv, target: plan.target }, plan.argv.join(" "));
      return;
    }
    await mkdir(path.dirname(plan.abs), { recursive: true });
    await runPmtiles(plan.argv);
    await recordPackDownload(root, plan.target);
    emit(json, { target: plan.target }, `Extracted ${plan.target}`);
    return;
  }
  throw new Error("ia maps expects list, search, index, or extract");
}

export async function saveRegionsFromFlags(root: string, flags: Record<string, string | boolean>): Promise<void> {
  const ids = flagList(flags, "region");
  if (ids.length === 0) return;
  await ensureMapRegions(root, ids);
}

export async function writeRegionHint(root: string, verbose = false): Promise<void> {
  const config = await loadArmory(root);
  if (mapRegions(config).length > 0) return;
  const line = verbose
    ? HOME_REGION_HINT
    : "No home region yet. Pick one on the Stick page, or pass --region.";
  process.stderr.write(`${line}\n`);
}

async function regionsCommand(root: string, args: string[], json: boolean): Promise<void> {
  const action = args[0] ?? "list";
  if (action === "list") {
    const body = await listMapRegions(root);
    const lines = body.regions.map((region) => {
      const tiles = region.tiles.bytes_estimated ? `${formatBytes(region.tiles.bytes)} est.` : formatBytes(region.tiles.bytes);
      return `${region.id}\t${region.name}\tPBF ${formatBytes(region.pbf.bytes)}\ttiles ${tiles}`;
    });
    emit(json, body, lines.length ? lines.join("\n") : (body.suggestion ?? "No regions"));
    return;
  }
  if (action === "search") {
    const query = args.slice(1).join(" ").trim();
    if (!query) throw new Error("ia maps regions search <name or id>");
    const regions = await searchGeofabrikRegions(query);
    const lines = regions.map((region) => `${region.id}\t${region.name}`);
    emit(json, { regions }, lines.length ? lines.join("\n") : "No regions");
    return;
  }
  if (action === "add") {
    const ids = args.slice(1);
    if (ids.length === 0) throw new Error("ia maps regions add <id>");
    const added = [];
    for (const id of ids) added.push(await addMapRegion(root, id));
    const lines = added.map((region) => `${region.id}\t${region.name}\tPBF ${formatBytes(region.pbf.bytes)}\ttiles ${formatBytes(region.tiles.bytes)} est.`);
    emit(json, { regions: added }, lines.join("\n"));
    return;
  }
  if (action === "remove") {
    const id = args.slice(1).join(" ").trim();
    if (!id) throw new Error("ia maps regions remove <id>");
    const removed = await removeMapRegion(root, id);
    emit(json, { removed }, `Removed ${removed.id}. The downloaded files stay.`);
    return;
  }
  throw new Error("ia maps regions expects list, search, add, or remove");
}

function formatHit(hit: MapHit): string {
  return `${hit.display} (${hit.lat.toFixed(5)}, ${hit.lon.toFixed(5)})`;
}

function runPmtiles(argv: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0] ?? "pmtiles", argv.slice(1), { stdio: "inherit" });
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        reject(new Error("Command not found: pmtiles. Install go-pmtiles and put it on PATH. https://github.com/protomaps/go-pmtiles/releases"));
        return;
      }
      reject(error);
    });
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`pmtiles exited ${code ?? "unknown"}`));
    });
  });
}
