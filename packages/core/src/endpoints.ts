import path from "node:path";
import { trimChars } from "./html.js";
import { nowIso, readJson, withFileLock, writeAtomic } from "./jsonfile.js";
import { listRuns } from "./run.js";
import type { EndpointBackend, EndpointList, EndpointView, EndpointsFile, OllanetFragment, RegisteredEndpoint, RunRecord } from "./types.js";
import { ENDPOINTS_SCHEMA } from "./types.js";

export const ENDPOINT_NOTE =
  "ollanet does not read this file. Paste ollanet.hosts and ollanet.aliases into its config.json. " +
  "backend \"openai\" is how ollanet reaches oMLX, llama-server, vLLM, and LM Studio. " +
  "An oMLX server on port 8000 is kind \"omlx\" here and backend \"openai\" for ollanet. " +
  "Archive Ollama stays backend \"ollama\" on its loopback port; url is still the OpenAI-compatible /v1 base. " +
  "A runs.json row with kind kiwix is listed and left out of ollanet.hosts. Kiwix is not an ollanet chat backend.";

export interface AddEndpointOptions {
  name: string;
  url: string;
  model?: string;
  backend?: string;
  kind?: string;
  now?: string;
}

export interface ParsedEndpointUrl {
  url: string;
  host: string;
  port: number;
  backend: EndpointBackend;
  kind: string;
}

export function emptyEndpoints(): EndpointsFile {
  return { schema: ENDPOINTS_SCHEMA, endpoints: [] };
}

/** ollanet alias names cannot contain colons. Model tags such as gpt-oss:20b stay in models[]. */
export function ollanetAliasName(name: string): boolean {
  return /^[a-z][a-z0-9_-]*$/i.test(name.trim());
}

export function parseEndpointUrl(raw: string, overrides: { backend?: string; kind?: string } = {}): ParsedEndpointUrl {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(`not a URL: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("endpoint URL must be http or https");
  }
  if (parsed.username || parsed.password) throw new Error("endpoint URL must not include a username or password");
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new Error("endpoint URL is missing a host");
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`port must be an integer from 1 to 65535`);
  const pathname = trimChars(parsed.pathname, "/", "end");
  const looksOpenAI = pathname === "/v1" || pathname.endsWith("/v1") || port === 8000 || port === 8080 || port === 1234;
  let backend: EndpointBackend = port === 11434 || port === 11435 ? "ollama" : looksOpenAI ? "openai" : "ollama";
  if (overrides.backend?.trim()) {
    const requested = overrides.backend.trim().toLowerCase();
    if (requested === "omlx") {
      throw new Error('ollanet calls oMLX an openai backend. Pass --backend openai --kind omlx.');
    }
    if (requested !== "openai" && requested !== "ollama") {
      throw new Error(`backend must be openai or ollama, not ${overrides.backend}`);
    }
    backend = requested;
  }
  let kind = defaultKind(backend, port);
  if (overrides.kind?.trim()) {
    const requested = overrides.kind.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(requested)) throw new Error(`kind must be a short token, not ${overrides.kind}`);
    kind = requested;
  }
  const url = canonicalUrl(parsed.protocol, host, port, backend);
  return { url, host, port, backend, kind };
}

export async function addEndpoint(root: string, opts: AddEndpointOptions): Promise<RegisteredEndpoint> {
  const name = opts.name.trim();
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) {
    throw new Error("endpoint name must start with a letter and use only letters, digits, _ and -");
  }
  const parsed = parseEndpointUrl(opts.url, { backend: opts.backend, kind: opts.kind });
  const model = opts.model?.trim() ?? "";
  const endpoint: RegisteredEndpoint = {
    name,
    url: parsed.url,
    host: parsed.host,
    port: parsed.port,
    backend: parsed.backend,
    kind: parsed.kind,
    models: model ? [model] : [],
    added_at: opts.now ?? nowIso(),
  };
  await mutateEndpoints(root, (file) => {
    if (file.endpoints.some((row) => row.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`endpoint ${name} is already registered. ia endpoints remove ${name} first.`);
    }
    file.endpoints.push(endpoint);
  });
  return endpoint;
}

export async function removeEndpoint(root: string, name: string): Promise<RegisteredEndpoint> {
  const target = name.trim();
  let removed: RegisteredEndpoint | null = null;
  await mutateEndpoints(root, (file) => {
    const index = file.endpoints.findIndex((row) => row.name.toLowerCase() === target.toLowerCase());
    if (index < 0) throw new Error(`no endpoint named ${target}`);
    removed = file.endpoints[index] ?? null;
    file.endpoints.splice(index, 1);
  });
  if (!removed) throw new Error(`no endpoint named ${target}`);
  return removed;
}

export async function readEndpoints(root: string): Promise<EndpointsFile> {
  return readEndpointsFile(root);
}

/** Local runs that are listening, plus registered remotes. This is the ollanet view. */
export async function listEndpoints(root: string): Promise<EndpointList> {
  const runs = await listRuns(root);
  const registered = await readEndpointsFile(root);
  const endpoints: EndpointView[] = [];
  const taken = new Set(registered.endpoints.map((endpoint) => endpoint.name.toLowerCase()));
  for (const run of runs.runs) {
    if (run.state !== "running") continue;
    const view = runView(run, taken);
    endpoints.push(view);
    taken.add(view.name.toLowerCase());
  }
  for (const endpoint of registered.endpoints) endpoints.push(registeredView(endpoint));
  return {
    schema: ENDPOINTS_SCHEMA,
    endpoints,
    ollanet: ollanetFragment(endpoints),
    runs: runs.runs,
    registered: registered.endpoints,
    note: ENDPOINT_NOTE,
  };
}

/** True for an OpenAI-compatible or Ollama host ollanet can prompt. Kiwix is not one of those. */
export function isOllanetChatBackend(endpoint: Pick<EndpointView, "backend" | "kind" | "runtime">): endpoint is EndpointView & { backend: EndpointBackend } {
  if (endpoint.kind === "kiwix" || endpoint.runtime === "kiwix" || endpoint.backend === "kiwix") return false;
  return endpoint.backend === "openai" || endpoint.backend === "ollama";
}

export function ollanetFragment(endpoints: readonly EndpointView[]): OllanetFragment {
  const chat = endpoints.filter(isOllanetChatBackend);
  const hosts = chat.map((endpoint) => ({
    name: endpoint.name,
    host: endpoint.host,
    port: endpoint.port,
    backend: endpoint.backend,
  }));
  const aliases: OllanetFragment["aliases"] = {};
  for (const endpoint of chat) {
    for (const pair of aliasPairs(endpoint)) {
      const key = pair.name.toLowerCase();
      if (aliases[key]) continue;
      aliases[key] = { machine: endpoint.name, model: pair.model };
    }
  }
  return { hosts, aliases };
}

/** A short alias points at the server model. Tags with a colon stay on the endpoint and are not alias names. */
function aliasPairs(endpoint: EndpointView): Array<{ name: string; model: string }> {
  const pairs: Array<{ name: string; model: string }> = [];
  const primary = endpoint.models[0] ?? "";
  const alias = endpoint.alias?.trim() ?? "";
  if (alias && ollanetAliasName(alias)) pairs.push({ name: alias, model: primary || alias });
  for (const model of endpoint.models) {
    if (ollanetAliasName(model)) pairs.push({ name: model, model });
  }
  return pairs;
}

function runView(run: RunRecord, taken: Set<string>): EndpointView {
  let name = `armory-${run.port}`;
  if (taken.has(name.toLowerCase())) name = `${name}-${run.id.slice(-4)}`;
  const models = [run.model];
  return {
    name,
    source: "run",
    url: run.endpoint,
    host: run.host,
    port: run.port,
    backend: run.backend,
    kind: run.kind,
    models,
    alias: run.alias,
    run_id: run.id,
    catalog_id: run.catalog_id,
    state: run.state,
    binary: run.binary,
    runtime: run.runtime,
  };
}

function registeredView(endpoint: RegisteredEndpoint): EndpointView {
  return {
    name: endpoint.name,
    source: "registered",
    url: endpoint.url,
    host: endpoint.host,
    port: endpoint.port,
    backend: endpoint.backend,
    kind: endpoint.kind,
    models: endpoint.models,
    alias: endpoint.models.find((model) => ollanetAliasName(model)) ?? null,
  };
}

function defaultKind(backend: EndpointBackend, port: number): string {
  if (backend === "ollama" || port === 11434 || port === 11435) return "ollama";
  if (port === 8000) return "omlx";
  if (port === 8080) return "llama-server";
  if (port === 1234) return "lm-studio";
  return "openai";
}

function canonicalUrl(protocol: string, host: string, port: number, backend: EndpointBackend): string {
  const decorated = host.includes(":") ? `[${host}]` : host;
  const defaultPort = protocol === "https:" ? 443 : 80;
  const portPart = port === defaultPort ? "" : `:${port}`;
  const suffix = backend === "openai" ? "/v1" : "";
  return `${protocol}//${decorated}${portPart}${suffix}`;
}

function endpointsPath(root: string): string {
  return path.join(root, "endpoints.json");
}

async function readEndpointsFile(root: string): Promise<EndpointsFile> {
  try {
    const file = await readJson<EndpointsFile>(endpointsPath(root));
    if (file.schema !== ENDPOINTS_SCHEMA || !Array.isArray(file.endpoints)) {
      throw new Error("endpoints.json is not an ia.endpoints/1 document");
    }
    return file;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyEndpoints();
    throw error;
  }
}

async function mutateEndpoints(root: string, fn: (file: EndpointsFile) => void): Promise<void> {
  const dest = endpointsPath(root);
  await withFileLock(dest, async () => {
    const file = await readEndpointsFile(root);
    fn(file);
    await writeAtomic(dest, `${JSON.stringify(file, null, 2)}\n`);
  });
}
