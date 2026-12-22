import { APP_VERSION } from "./version.js";
import path from "node:path";
import { resolveQueuePlan } from "./api.js";
import { loadArmory, readLocal, readQueue } from "./armory.js";
import { mergeCatalog, readCatalog } from "./catalog.js";
import { writeJson } from "./jsonfile.js";
import { findItem, fitReport, makePlan } from "./plan.js";
import { addCatalogJob, addFromPlan, dryRun, liveQueue, persistLiveQueue, queueStatus, startQueue } from "./queue.js";
import { filterInventory, scan } from "./scan.js";
import type { InventoryFile, MastersMode, PresetId, SortMode } from "./types.js";
import { parseBytes } from "./units.js";
import { listEndpoints } from "./endpoints.js";
import { searchMaps } from "./maps.js";
import { listPackSummaries, readCitation, searchPacks } from "./search.js";
import { semanticIndexStatus } from "./semantic-index.js";
import { parseVerifyOptions, verifyArmory } from "./verify.js";

export const MCP_TOOLS = [
  {
    name: "ia_scan",
    description: "Scan configured roots into inventory.json. Read-only with respect to model files.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "ia_inventory",
    description: "Read the last inventory. Optional flag substring and unreadable filter.",
    inputSchema: {
      type: "object",
      properties: {
        flag: { type: "string" },
        unreadable: { type: "boolean" },
      },
    },
  },
  {
    name: "ia_plan",
    description: "Write plan.json for a hardware preset, disk budget, and masters mode.",
    inputSchema: {
      type: "object",
      properties: {
        preset: { type: "string", enum: ["12gb", "24gb", "64gb", "128gb", "unlimited"] },
        budget: { type: "string", description: "For example 5tb" },
        masters: { type: "string", enum: ["keep", "drop"] },
        sort: { type: "string", enum: ["default", "largest", "smallest"] },
      },
    },
  },
  {
    name: "ia_fit",
    description: "List held and catalog items that run in the given gigabytes of memory.",
    inputSchema: { type: "object", properties: { gb: { type: "number" } }, required: ["gb"] },
  },
  {
    name: "ia_queue_add",
    description: "Queue a catalog id or the current plan. Does not download.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, from_plan: { type: "boolean" } },
    },
  },
  {
    name: "ia_queue_start",
    description: "Download queued jobs into the armory root. Requires confirm: true. Refuses otherwise.",
    inputSchema: {
      type: "object",
      properties: { confirm: { type: "boolean" }, dry_run: { type: "boolean" } },
      required: ["confirm"],
    },
  },
  {
    name: "ia_queue_status",
    description: "Read queue.json. Does not download.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "ia_verify",
    description: "Re-hash the armory against manifests/SHA256SUMS, including downloaded knowledge packs.",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", description: "Comma-separated tops: weights, runtimes, knowledge" },
        quick: { type: "boolean", description: "Compare sizes only. Does not re-hash." },
        sample: { type: "boolean", description: "Hash files up to 1 MiB and one in sixteen larger files." },
      },
    },
  },
  {
    name: "ia_maps_search",
    description: "Search the offline place and address index. Read-only. Does not download tiles or build the index.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Place, street, or address text." },
        limit: { type: "number" },
      },
      required: ["q"],
    },
  },
  {
    name: "ia_endpoints",
    description: "List loopback runs and registered OpenAI-compatible endpoints, including an ollanet config fragment. Does not start or stop anything.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "ia_packs",
    description: "List knowledge packs and whether each one is on disk. Read-only. Does not download.",
    inputSchema: {
      type: "object",
      properties: {
        tier: { type: "string", description: "Exact tier: K0, K1, K2, or K3." },
        downloaded: { type: "boolean", description: "When set, keep only packs that are or are not on disk." },
      },
    },
  },
  {
    name: "ia_search",
    description: "Search downloaded knowledge packs. Returns title, snippet, pack id, license, and a citation. ZIM hits cite the loopback kiwix-serve URL. Other packs cite a path under knowledge/. May start kiwix-serve on 127.0.0.1 when a ZIM is on disk and no server is running. Does not download.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        pack: { type: "string", description: "One pack id, or several separated by semicolons." },
        limit: { type: "number", description: "1 to 25. Default 10." },
        start: { type: "boolean", description: "Start kiwix-serve when none is running. Default true." },
      },
      required: ["query"],
    },
  },
  {
    name: "ia_index_status",
    description: "Read the semantic index: which packs are embedded, and whether a pack hash is stale. Does not embed or start a server.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "ia_read",
    description: "Read the text of one ia_search citation so it can be quoted. Accepts a loopback kiwix-serve URL or a knowledge/ path. Refuses any other host.",
    inputSchema: {
      type: "object",
      properties: {
        citation: { type: "string" },
      },
      required: ["citation"],
    },
  },
] as const;

export interface McpCallResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export async function callMcpTool(root: string, name: string, args: Record<string, unknown>): Promise<McpCallResult> {
  try {
    const value = await dispatchTool(root, name, args);
    return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
  } catch (error) {
    return {
      isError: true,
      content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
    };
  }
}

async function dispatchTool(root: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "ia_queue_start" && args.confirm !== true) {
    throw new Error("ia_queue_start downloads files and requires confirm: true. Refusing to start.");
  }
  const config = await loadArmory(root);
  const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
  if (name === "ia_scan") {
    const inventory = await scan({ roots: config.roots.scan });
    await writeJson(path.join(root, "inventory.json"), inventory);
    return inventory;
  }
  if (name === "ia_inventory") {
    const { readFile } = await import("node:fs/promises");
    const inventory = JSON.parse(await readFile(path.join(root, "inventory.json"), "utf8")) as InventoryFile;
    return filterInventory(inventory, { flag: args.flag ? String(args.flag) : undefined, unreadable: args.unreadable === true });
  }
  if (name === "ia_plan") {
    const preset = (args.preset ? String(args.preset) : config.hardware.preset) as PresetId;
    const masters = (args.masters ? String(args.masters) : config.masters) as MastersMode;
    const sort = (args.sort ? String(args.sort) : config.sort) as SortMode;
    const budgetBytes = args.budget != null ? parseBytes(String(args.budget)) : config.budget.bytes;
    let held = 0;
    try {
      const inventory = JSON.parse(await (await import("node:fs/promises")).readFile(path.join(root, "inventory.json"), "utf8")) as InventoryFile;
      held = inventory.totals.unique_bytes;
    } catch {
      held = 0;
    }
    const plan = makePlan(catalog, { preset, masters, sort, budgetBytes, targetRoot: root, alreadyHeldBytes: held });
    await writeJson(path.join(root, "plan.json"), plan);
    return plan;
  }
  if (name === "ia_fit") {
    const gb = Number(args.gb);
    if (!Number.isFinite(gb)) throw new Error("gb is required");
    let inventory: InventoryFile | null = null;
    try {
      inventory = JSON.parse(await (await import("node:fs/promises")).readFile(path.join(root, "inventory.json"), "utf8")) as InventoryFile;
    } catch {
      inventory = null;
    }
    return fitReport(catalog, inventory, gb);
  }
  if (name === "ia_queue_add") {
    const live = liveQueue(root);
    const queue = live ?? await readQueue(root);
    if (args.from_plan === true) {
      const plan = await resolveQueuePlan(root);
      addFromPlan(queue, root, catalog, plan.selected.map((item) => item.id));
    } else if (args.id) {
      const item = findItem(catalog, String(args.id));
      if (!item) throw new Error(`Unknown catalog id ${args.id}`);
      addCatalogJob(queue, root, item);
    } else {
      throw new Error("pass id or from_plan: true");
    }
    if (live) await persistLiveQueue(root);
    else await writeJson(path.join(root, "queue.json"), queue);
    return queueStatus(queue);
  }
  if (name === "ia_queue_start") {
    const queue = await readQueue(root);
    const token = Boolean(process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN);
    if (args.dry_run === true) {
      return dryRun(root, queue, { freeBytes: null, reserveBytes: config.budget.reserve_bytes, hfToken: token });
    }
    const queueFile = path.join(root, "queue.json");
    const result = await startQueue({
      root,
      queue,
      reserveBytes: config.budget.reserve_bytes,
      hfToken: token,
      onUpdate: () => writeJson(queueFile, queue),
    });
    await writeJson(queueFile, queue);
    return result;
  }
  if (name === "ia_queue_status") return queueStatus(liveQueue(root) ?? await readQueue(root));
  if (name === "ia_verify") return verifyArmory(root, parseVerifyOptions(args));
  if (name === "ia_maps_search") {
    const q = String(args.q ?? "").trim();
    if (!q) throw new Error("pass q");
    const limit = args.limit == null ? 8 : Number(args.limit);
    return searchMaps(root, q, limit);
  }
  if (name === "ia_endpoints") return listEndpoints(root);
  if (name === "ia_packs") {
    return listPackSummaries(root, {
      tier: args.tier != null && args.tier !== "" ? String(args.tier) : undefined,
      downloaded: typeof args.downloaded === "boolean" ? args.downloaded : undefined,
    });
  }
  if (name === "ia_search") {
    let limit: number | undefined;
    if (args.limit != null && args.limit !== "") {
      limit = Number(args.limit);
      if (!Number.isInteger(limit)) throw new Error("limit must be an integer from 1 to 25");
    }
    return searchPacks(root, {
      query: args.query == null ? "" : String(args.query),
      packs: args.pack == null || args.pack === "" ? [] : String(args.pack).split(/[;]/).map((id) => id.trim()).filter(Boolean),
      limit,
      start: args.start !== false,
    });
  }
  if (name === "ia_read") return readCitation(root, { citation: args.citation == null ? "" : String(args.citation) });
  if (name === "ia_index_status") return semanticIndexStatus(root);
  throw new Error(`Unknown MCP tool ${name}`);
}

export interface JsonRpc {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

/** Handle one MCP JSON-RPC message. Notifications return null. */
export async function handleMcpMessage(root: string, message: JsonRpc): Promise<JsonRpc | null> {
  const id = message.id ?? null;
  if (message.method === "notifications/initialized" || message.method === "notifications/cancelled") return null;
  if (message.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "ia", version: APP_VERSION },
      },
    };
  }
  if (message.method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  }
  if (message.method === "tools/call") {
    const params = message.params ?? {};
    const name = String(params.name ?? "");
    const args = (params.arguments as Record<string, unknown> | undefined) ?? {};
    const result = await callMcpTool(root, name, args);
    return { jsonrpc: "2.0", id, result };
  }
  if (message.method === "ping") return { jsonrpc: "2.0", id, result: {} };
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${message.method}` } };
}
