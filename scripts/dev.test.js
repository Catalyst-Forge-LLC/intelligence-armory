import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { formatOrigin, isServerSource, parsePort, resolveDevRoot } from "./dev.mjs";

describe("dev root", () => {
  it("uses IA_ROOT when it is set", () => {
    const expected = path.resolve("/tmp/ia-root-example");
    const root = resolveDevRoot({
      cwd: path.resolve("/work/repo"),
      env: { IA_ROOT: expected },
      repoRoot: path.resolve("/work/repo"),
      exists: () => true,
    });
    assert.equal(root, expected);
  });

  it("walks up from cwd for armory.json", () => {
    const found = path.resolve("/work");
    const root = resolveDevRoot({
      cwd: path.resolve("/work/repo/packages"),
      env: {},
      repoRoot: path.resolve("/work/repo"),
      exists: (file) => file === path.join(found, "armory.json"),
    });
    assert.equal(root, found);
  });

  it("falls back to a gitignored .ia-dev directory", () => {
    const repoRoot = path.resolve("/work/repo");
    const root = resolveDevRoot({
      cwd: repoRoot,
      env: {},
      repoRoot,
      exists: () => false,
    });
    assert.equal(root, path.join(repoRoot, ".ia-dev"));
  });
});

describe("dev urls", () => {
  it("formats loopback and ipv6 origins", () => {
    assert.equal(formatOrigin("127.0.0.1", 7788), "http://127.0.0.1:7788");
    assert.equal(formatOrigin("::1", 7788), "http://[::1]:7788");
    assert.equal(formatOrigin("[::1]", 7788), "http://[::1]:7788");
  });

  it("parses ports and rejects values that cannot bind", () => {
    assert.equal(parsePort("IA_PORT", undefined, 7788), 7788);
    assert.equal(parsePort("IA_WEB_PORT", "5174", 5173), 5174);
    assert.throws(() => parsePort("IA_PORT", "nope", 7788), /IA_PORT/);
    assert.throws(() => parsePort("IA_PORT", "0", 7788), /IA_PORT/);
    assert.throws(() => parsePort("IA_PORT", "70000", 7788), /IA_PORT/);
  });
});

describe("dev server watch", () => {
  it("reloads the API for TypeScript sources and ignores everything else", () => {
    assert.equal(isServerSource("api.ts"), true);
    assert.equal(isServerSource("src\\serve.ts"), true);
    assert.equal(isServerSource("routes/verify.ts"), true);
    assert.equal(isServerSource("api.d.ts"), false);
    assert.equal(isServerSource("api.js"), false);
    assert.equal(isServerSource(""), false);
  });
});
