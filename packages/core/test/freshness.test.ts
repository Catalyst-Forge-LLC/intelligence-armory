import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyQueue } from "../src/queue.js";
import {
  checkCatalog,
  checkPacks,
  compareTokens,
  formatFreshness,
  parseHtmlListing,
  parseOpds,
  parseUpstream,
  queueFreshnessUpdates,
  snapshotAgeDays,
  type Fetcher,
  type UpstreamBody,
} from "../src/freshness.js";
import type { CatalogItem, PackItem } from "../src/types.js";

const NOW = "2026-12-16T00:00:00.000Z";

function pack(partial: Partial<PackItem> & Pick<PackItem, "id" | "source">): PackItem {
  return {
    kind: "zim",
    name: partial.id,
    tier: "K0",
    use: ["reference"],
    bytes: partial.bytes ?? 1000,
    bytes_estimated: false,
    snapshot: partial.snapshot ?? "2026-06",
    supersedes: null,
    license: { id: "cc-by-sa-4.0", review: false, attribution: "Someone" },
    provenance: { publisher: "Test", source_url: "https://example.test/", resolution: "directory" },
    serves: [],
    checked: "2026-12-14",
    ...partial,
  };
}

function body(partial: Partial<UpstreamBody> & Pick<UpstreamBody, "body">): UpstreamBody {
  return {
    ok: true,
    status: 200,
    url: "https://example.test/",
    headers: {},
    offline: false,
    ...partial,
  };
}

function fetcher(map: Record<string, UpstreamBody | "offline">): Fetcher {
  return async (url) => {
    const hit = map[url];
    if (!hit || hit === "offline") {
      return { ok: false, status: 0, url, body: "", headers: {}, offline: true, error: "getaddrinfo ENOTFOUND" };
    }
    return { ...hit, url };
  };
}

describe("freshness parsers", () => {
  it("reads an Apache listing and ignores checksum sidecars", () => {
    const html = `<a href="wikipedia_en_all_nopic_2026-06.zim">wikipedia_en_all_nopic_2026-06.zim</a>            2026-06-26 09:02   49G
<a href="wikipedia_en_all_nopic_2026-06.zim.sha256">wikipedia_en_all_nopic_2026-06.zim.sha256</a>  2026-06-26 09:02  65
<a href="wikipedia_en_all_nopic_2026-09.zim">wikipedia_en_all_nopic_2026-09.zim</a>            2026-09-02 01:00   50G
<a href="v19.0/">v19.0/</a>`;
    const listing = parseHtmlListing(html);
    assert.deepEqual(listing.files.map((file) => file.name), [
      "wikipedia_en_all_nopic_2026-06.zim",
      "wikipedia_en_all_nopic_2026-06.zim.sha256",
      "wikipedia_en_all_nopic_2026-09.zim",
    ]);
    assert.equal(listing.files[0]?.exact, false);
    assert.equal(listing.files[0]?.bytes, 49_000_000_000);
    assert.deepEqual(listing.versions, ["19.0"]);
  });

  it("reads an OPDS acquisition entry", () => {
    const xml = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <name>wikipedia_en_all_nopic</name>
    <updated>2026-09-01T00:00:00Z</updated>
    <link rel="http://opds-spec.org/acquisition/open-access" type="application/x-zim" href="https://lb.download.kiwix.org/zim/wikipedia/wikipedia_en_all_nopic_2026-09.zim.meta4" length="51000000000" />
  </entry>
</feed>`;
    const entries = parseOpds(xml);
    assert.equal(entries[0]?.filename, "wikipedia_en_all_nopic_2026-09.zim");
    assert.equal(entries[0]?.bytes, 51_000_000_000);
    const doc = parseUpstream(xml);
    assert.equal(doc.kind, "opds");
  });

  it("orders dates, build numbers, and versions", () => {
    assert.equal(compareTokens("2026-06", "2026-09"), -1);
    assert.equal(compareTokens("20261214", "20261216"), -1);
    assert.equal(compareTokens("b13146", "b14000"), -1);
    assert.equal(compareTokens("1.100.1", "1.100.1"), 0);
    assert.equal(compareTokens("go1.27.5", "go1.28.0"), -1);
    assert.equal(snapshotAgeDays("2026-06", NOW), 198);
    assert.equal(snapshotAgeDays("1.100.1", NOW), null);
  });
});

describe("freshness checks", () => {
  it("reports a newer Kiwix snapshot without downloading it, and can queue the new file", async () => {
    const item = pack({
      id: "zim:wikipedia_en_all_nopic",
      source: {
        type: "http",
        url: "https://download.kiwix.org/zim/wikipedia/wikipedia_en_all_nopic_2026-06.zim",
        directory: "https://download.kiwix.org/zim/wikipedia/",
        match: "wikipedia_en_all_nopic_",
        sha256_url: "https://download.kiwix.org/zim/wikipedia/wikipedia_en_all_nopic_2026-06.zim.sha256",
      },
      bytes: 49_000_000_000,
    });
    const html = `<a href="wikipedia_en_all_nopic_2026-06.zim">wikipedia_en_all_nopic_2026-06.zim</a>  49G
<a href="wikipedia_en_all_nopic_2026-06.zim.sha256">wikipedia_en_all_nopic_2026-06.zim.sha256</a>  65
<a href="wikipedia_en_all_nopic_2026-09.zim">wikipedia_en_all_nopic_2026-09.zim</a>  50G
<a href="wikipedia_en_all_nopic_2026-09.zim.sha256">wikipedia_en_all_nopic_2026-09.zim.sha256</a>  65`;
    const report = await checkPacks([item], {
      now: NOW,
      fetch: fetcher({ "https://download.kiwix.org/zim/wikipedia/": body({ body: html }) }),
    });
    assert.equal(report.online, true);
    assert.equal(report.outdated, 1);
    const hit = report.items[0];
    assert.equal(hit?.upstream, "2026-09");
    assert.equal(hit?.updates[0]?.name, "wikipedia_en_all_nopic_2026-09.zim");
    assert.equal(hit?.updates[0]?.sha256_url, "https://download.kiwix.org/zim/wikipedia/wikipedia_en_all_nopic_2026-09.zim.sha256");
    assert.equal(hit?.delta_bytes, null);
    const queue = emptyQueue();
    const added = queueFreshnessUpdates(queue, "/tmp/armory", [item], report, NOW);
    assert.equal(added.length, 1);
    assert.match(added[0]?.target ?? "", /wikipedia_en_all_nopic_2026-09\.zim$/);
    assert.doesNotMatch(added[0]?.target ?? "", /2026-06/);
    const again = queueFreshnessUpdates(queue, "/tmp/armory", [item], report, NOW);
    assert.equal(again.length, 0);
  });

  it("says offline and does not claim the catalog is current", async () => {
    const item = pack({
      id: "zim:ready_gov",
      snapshot: "2025-01",
      source: { type: "http", url: "https://download.kiwix.org/zim/zimit/ready.gov_en_all_2025-01.zim", directory: "https://download.kiwix.org/zim/zimit/", match: "ready.gov_en_all_" },
    });
    const report = await checkPacks([item], { now: NOW, fetch: fetcher({}) });
    assert.equal(report.online, false);
    assert.match(report.offline_reason ?? "", /Offline/);
    assert.equal(report.items[0]?.status, "offline");
    assert.equal(report.outdated, 0);
    const text = formatFreshness(report);
    assert.match(text, /Offline/);
    assert.match(text, /No files were downloaded/);
    assert.doesNotMatch(text, /current/);
  });

  it("uses OPDS when the directory listing is unavailable", async () => {
    const item = pack({
      id: "zim:wikipedia_en_all_nopic",
      source: {
        type: "http",
        url: "https://download.kiwix.org/zim/wikipedia/wikipedia_en_all_nopic_2026-06.zim",
        directory: "https://download.kiwix.org/zim/wikipedia/",
        match: "wikipedia_en_all_nopic_",
      },
    });
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><name>wikipedia_en_all_nopic</name>
<link rel="http://opds-spec.org/acquisition/open-access" href="https://lb.download.kiwix.org/zim/wikipedia/wikipedia_en_all_nopic_2026-09.zim.meta4" length="5100" /></entry></feed>`;
    const report = await checkPacks([item], {
      now: NOW,
      fetch: fetcher({
        "https://download.kiwix.org/zim/wikipedia/": body({ ok: false, status: 404, body: "", error: "HTTP 404" }),
        "https://opds.library.kiwix.org/catalog/v2/entries?count=5&name=wikipedia_en_all_nopic": body({ body: xml }),
      }),
    });
    assert.equal(report.items[0]?.status, "outdated");
    assert.equal(report.items[0]?.updates[0]?.url, "https://download.kiwix.org/zim/wikipedia/wikipedia_en_all_nopic_2026-09.zim");
    assert.equal(report.items[0]?.delta_bytes, 4100);
  });

  it("reports a newer Protomaps build with an exact size delta and does not replace the pin", async () => {
    const item = pack({
      id: "pmtiles:protomaps-planet",
      kind: "pmtiles",
      snapshot: "20261214",
      bytes: 100,
      source: {
        type: "http",
        url: "https://build.protomaps.com/20261214.pmtiles",
        directory: "https://build-metadata.protomaps.dev/builds.json",
        match: ".pmtiles",
      },
    });
    const json = JSON.stringify([
      { key: "20261214.pmtiles", size: 100 },
      { key: "20261216.pmtiles", size: 140 },
    ]);
    const report = await checkPacks([item], {
      now: NOW,
      fetch: fetcher({ "https://build-metadata.protomaps.dev/builds.json": body({ body: json }) }),
    });
    assert.equal(report.items[0]?.status, "outdated");
    assert.equal(report.items[0]?.upstream, "20261216");
    assert.equal(report.items[0]?.delta_bytes, 40);
    assert.equal(report.items[0]?.updates[0]?.name, "20261216.pmtiles");
    assert.equal(report.items[0]?.updates[0]?.url, "https://build.protomaps.com/20261216.pmtiles");
  });

  it("reports a moved Hub sha and does not queue a replacement", async () => {
    const item = pack({
      id: "dataset:example",
      kind: "dataset",
      snapshot: "aaaaaaaaaaaa",
      source: { type: "hf", repo: "example/data", revision: "aaaaaaaaaaaa1111" },
    });
    const report = await checkPacks([item], {
      now: NOW,
      fetch: fetcher({
        "https://huggingface.co/api/datasets/example/data": body({
          body: JSON.stringify({ sha: "bbbbbbbbbbbb2222", usedStorage: 5000, lastModified: "2026-12-01T00:00:00.000Z", id: "example/data" }),
        }),
      }),
    });
    assert.equal(report.items[0]?.status, "outdated");
    assert.equal(report.items[0]?.updates.length, 0);
    assert.match(report.items[0]?.detail ?? "", /Not queued/);
    const queue = emptyQueue();
    assert.equal(queueFreshnessUpdates(queue, "/tmp/armory", [item], report).length, 0);
  });

  it("leaves a git mirror unpinned when it has no snapshot", async () => {
    const item = pack({
      id: "git:rust",
      kind: "git-mirror",
      snapshot: null,
      source: { type: "git", git: [{ url: "https://github.com/rust-lang/rust.git", name: "rust" }] },
    });
    const report = await checkPacks([item], {
      now: NOW,
      fetch: fetcher({
        "https://api.github.com/repos/rust-lang/rust/commits/HEAD": body({
          body: JSON.stringify({ sha: "abc123abc123abc123", commit: { message: "x" } }),
        }),
      }),
    });
    assert.equal(report.items[0]?.status, "unpinned");
    assert.equal(report.items[0]?.upstream, "abc123abc123");
    assert.equal(report.items[0]?.updates.length, 0);
  });

  it("sees a newer GitHub release for a runtime and does not download the asset", async () => {
    const item = {
      id: "git:ggml-org/llama.cpp:bin",
      name: "llama.cpp",
      kind: "runtime",
      bytes: 10,
      checked: "2026-12-11",
      source: { type: "release", releases: [{ repo: "ggml-org/llama.cpp", tag: "b13146", patterns: ["llama-b13146-bin-ubuntu-x64.tar.gz"], dest: "llama.cpp" }] },
    } as CatalogItem;
    const report = await checkCatalog([item], {
      now: NOW,
      fetch: fetcher({
        "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest": body({
          body: JSON.stringify({
            tag_name: "b14000",
            assets: [{ name: "llama-b14000-bin-ubuntu-x64.tar.gz", size: 20, browser_download_url: "https://example.test/llama.tar.gz" }],
          }),
        }),
      }),
    });
    assert.equal(report.items[0]?.status, "outdated");
    assert.equal(report.items[0]?.upstream, "b14000");
    assert.equal(report.items[0]?.updates.length, 0);
    assert.match(report.items[0]?.detail ?? "", /Not queued/);
  });

  it("queues a newer Geofabrik dated extract and leaves the pinned PBF", async () => {
    const item = pack({
      id: "dump:geofabrik-luxembourg",
      kind: "dump",
      snapshot: "2026-12-15",
      bytes: 48_163_925,
      use: ["maps"],
      license: { id: "odbl-1.0", review: false, attribution: "OpenStreetMap contributors" },
      source: {
        type: "http",
        url: "https://download.geofabrik.de/europe/luxembourg/luxembourg-261215.osm.pbf",
        md5_url: "https://download.geofabrik.de/europe/luxembourg/luxembourg-261215.osm.pbf.md5",
        directory: "https://download.geofabrik.de/europe/luxembourg/",
      },
    });
    const html = `<a href="luxembourg-261215.osm.pbf">luxembourg-261215.osm.pbf</a>
<a href="luxembourg-261216.osm.pbf">luxembourg-261216.osm.pbf</a>
<a href="luxembourg-latest.osm.pbf">luxembourg-latest.osm.pbf</a>`;
    const report = await checkPacks([item], {
      now: NOW,
      fetch: fetcher({ "https://download.geofabrik.de/europe/luxembourg/": body({ body: html }) }),
    });
    assert.equal(report.items[0]?.status, "outdated");
    assert.equal(report.items[0]?.upstream, "261216");
    assert.equal(report.items[0]?.updates[0]?.url, "https://download.geofabrik.de/europe/luxembourg/luxembourg-261216.osm.pbf");
    assert.equal(report.items[0]?.updates[0]?.md5_url, "https://download.geofabrik.de/europe/luxembourg/luxembourg-261216.osm.pbf.md5");
  });

  it("reports a newer Protomaps build for an extract and does not queue the planet", async () => {
    const item = pack({
      id: "pmtiles:protomaps-world-z8",
      kind: "pmtiles",
      snapshot: "20261214",
      bytes: 566_227_011,
      use: ["maps"],
      license: { id: "odbl-1.0", review: false, attribution: "OpenStreetMap contributors" },
      source: {
        type: "http",
        url: "https://build.protomaps.com/20261214.pmtiles",
        extract: { filename: "world-z8.pmtiles", maxzoom: 8 },
      },
    });
    const json = JSON.stringify([
      { key: "20261214.pmtiles", size: 140_414_102_821 },
      { key: "20261216.pmtiles", size: 140_444_880_723 },
    ]);
    const report = await checkPacks([item], {
      now: NOW,
      fetch: fetcher({ "https://build-metadata.protomaps.dev/builds.json": body({ body: json }) }),
    });
    assert.equal(report.items[0]?.status, "outdated");
    assert.equal(report.items[0]?.upstream, "20261216");
    assert.equal(report.items[0]?.updates.length, 0);
    assert.match(report.items[0]?.detail ?? "", /ia maps extract/);
    assert.equal(report.items[0]?.delta_bytes, null);
  });

  it("keeps an OSMNames pin when the latest release dropped that asset", async () => {
    const item = pack({
      id: "dataset:osmnames-housenumbers",
      kind: "dataset",
      snapshot: "2019-05-17",
      bytes: 1_067_635_365,
      use: ["maps"],
      license: { id: "odbl-1.0", review: false, attribution: "OpenStreetMap contributors" },
      source: {
        type: "http",
        url: "https://github.com/OSMNames/OSMNames/releases/download/v2.1.1/planet-latest_housenumbers.tsv.gz",
      },
    });
    const report = await checkPacks([item], {
      now: NOW,
      fetch: fetcher({
        "https://api.github.com/repos/OSMNames/OSMNames/releases/latest": body({
          body: JSON.stringify({
            tag_name: "v2.2.0",
            assets: [{ name: "planet-latest_geonames.tsv.gz", size: 20, browser_download_url: "https://example.test/names.tsv.gz" }],
          }),
        }),
      }),
    });
    assert.equal(report.items[0]?.status, "current");
    assert.equal(report.items[0]?.upstream, "v2.2.0");
    assert.match(report.items[0]?.detail ?? "", /does not publish planet-latest_housenumbers\.tsv\.gz/);
    assert.equal(report.items[0]?.updates.length, 0);
  });
});
