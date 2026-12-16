import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  findPack,
  formatBytes,
  indexMapPlaces,
  listMaps,
  mapExtractPlan,
  openPacks,
  recordPackDownload,
  searchMaps,
  type MapHit,
} from "@ia/core";
import { flagString } from "./args.js";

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
