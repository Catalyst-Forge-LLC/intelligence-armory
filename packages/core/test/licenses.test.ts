import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadBundledPacks } from "../src/packs.js";
import {
  buildLicenseReport,
  licenseWarnings,
  subjectFromPack,
  writeLicenseFiles,
} from "../src/licenses.js";

describe("license report", () => {
  it("flags non-commercial and share-alike, and keeps attribution", async () => {
    const packs = await loadBundledPacks();
    const ifixit = packs.items.find((item) => item.id === "zim:ifixit_en_all");
    assert.ok(ifixit);
    assert.equal(ifixit.license.review, false);
    assert.deepEqual(licenseWarnings(ifixit.license.id), ["non-commercial", "share-alike"]);
    const wiki = packs.items.find((item) => item.id === "zim:wikipedia_en_all_nopic");
    assert.ok(wiki);
    const stack = packs.items.find((item) => item.id === "dataset:the-stack-v2-dedup");
    assert.ok(stack);
    const report = buildLicenseReport(
      [subjectFromPack(ifixit), subjectFromPack(wiki), subjectFromPack(stack)],
      "test",
      "2026-12-16T00:00:00.000Z",
    );
    const nc = report.flags.find((flag) => flag.limit === "non-commercial");
    assert.deepEqual(nc?.ids, ["zim:ifixit_en_all"]);
    assert.equal(report.flags.some((flag) => flag.limit === "share-alike" && flag.ids.includes("zim:wikipedia_en_all_nopic")), true);
    assert.equal(report.review.includes("dataset:the-stack-v2-dedup"), true);
    assert.match(report.notice, /CC BY-NC-SA 3\.0/);
    assert.match(report.notice, /Non-commercial use only/);
    assert.match(report.notice, /iFixit/);
    assert.match(report.attribution, /Wikipedia contributors/);
    assert.match(report.notice, /records these licenses/);
    const dir = await mkdtemp(path.join(tmpdir(), "ia-notice-"));
    const wrote = await writeLicenseFiles(dir, report);
    assert.deepEqual(wrote, ["NOTICE", "ATTRIBUTION"]);
    assert.match(await readFile(path.join(dir, "NOTICE"), "utf8"), /zim:ifixit_en_all/);
    assert.match(await readFile(path.join(dir, "ATTRIBUTION"), "utf8"), /iFixit — iFixit repair guides/);
  });

  it("says when a selection is empty", () => {
    const report = buildLicenseReport([], "armory", "2026-12-16T00:00:00.000Z");
    assert.equal(report.totals.count, 0);
    assert.match(report.notice, /no catalogued items/);
    assert.equal(report.flags.length, 0);
  });
});
