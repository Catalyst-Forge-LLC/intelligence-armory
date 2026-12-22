import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "node:test";
import { commandExists } from "../src/usb-build.js";

it("finds a program on the path without asking a shell", { skip: process.platform === "win32" }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ia tools "));
  const before = process.env.PATH;
  try {
    await writeFile(path.join(dir, "ia-tool"), "#!/bin/sh\n");
    await writeFile(path.join(dir, "ia-text"), "words");
    await mkdir(path.join(dir, "ia-folder"));
    await chmod(path.join(dir, "ia-tool"), 0o755);
    await chmod(path.join(dir, "ia-text"), 0o644);
    process.env.PATH = ["relative", "/no/such/folder", dir].join(path.delimiter);
    const found = await Promise.all(["ia-tool", "ia-text", "ia-folder", "ia-missing", "ia-tool; true", "../ia-tool"].map(commandExists));
    assert.deepEqual(found, [true, false, false, false, false, false]);
  } finally {
    process.env.PATH = before;
    await rm(dir, { recursive: true, force: true });
  }
});
