import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { nodeSqliteRequiredMessage, nodeSupportsSqlite } from "../src/node-sqlite.js";

describe("node sqlite", () => {
  it("accepts Node 22.13 and rejects the Node 20 runtime that has no node:sqlite", () => {
    assert.equal(nodeSupportsSqlite("22.13.0"), true);
    assert.equal(nodeSupportsSqlite("22.24.0"), true);
    assert.equal(nodeSupportsSqlite("23.0.0"), true);
    assert.equal(nodeSupportsSqlite("22.12.9"), false);
    assert.equal(nodeSupportsSqlite("20.20.2"), false);
    assert.match(nodeSqliteRequiredMessage("v20.20.2"), /Node 22\.13\.0 or newer/);
    assert.match(nodeSqliteRequiredMessage("v20.20.2"), /v20\.20\.2/);
  });

  it("does not import node:sqlite until a command opens a database", async () => {
    const semantic = await readFile(new URL("../src/semantic-index.ts", import.meta.url), "utf8");
    const maps = await readFile(new URL("../src/maps.ts", import.meta.url), "utf8");
    const index = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");
    assert.match(semantic, /import type \{ DatabaseSync \} from "node:sqlite"/);
    assert.doesNotMatch(semantic, /import \{ DatabaseSync \} from "node:sqlite"/);
    assert.doesNotMatch(semantic, /from "sqlite-vec"/);
    assert.match(semantic, /importNodeSqlite\(/);
    assert.match(maps, /import type \{ DatabaseSync \} from "node:sqlite"/);
    assert.doesNotMatch(maps, /import \{ DatabaseSync \} from "node:sqlite"/);
    assert.match(index, /export \* from "\.\/node-sqlite\.js"/);
  });
});