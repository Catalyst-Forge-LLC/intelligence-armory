import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseArgs } from "../dist/args.js";

describe("parseArgs", () => {
  it("strips one leading -- so pnpm's separator does not swallow flags", () => {
    const parsed = parseArgs(["--", "init", "--root", "S:/IntelligenceArmory", "--scan", "D:/models"]);
    assert.deepEqual(parsed.positionals, ["init"]);
    assert.equal(parsed.flags.root, "S:/IntelligenceArmory");
    assert.equal(parsed.flags.scan, "D:/models");
  });

  it("still treats a later -- as the end of flags", () => {
    const parsed = parseArgs(["init", "--", "--root", "S:/IntelligenceArmory"]);
    assert.deepEqual(parsed.positionals, ["init", "--root", "S:/IntelligenceArmory"]);
    assert.equal(parsed.flags.root, undefined);
  });
});
