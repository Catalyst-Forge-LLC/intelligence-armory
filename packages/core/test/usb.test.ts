import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { loadBundledCatalog } from "../src/catalog.js";
import { loadBundledPacks } from "../src/packs.js";
import { payloadScripts, LIVE_STUB } from "../src/usb-live.js";
import { scriptsForTest } from "../src/usb-build.js";
import {
  burnInstructions,
  checkWriteDevice,
  decideUpdate,
  hostBuildHint,
  imageLayout,
  usbHostPackages,
  usbToolNames,
  ISO9660_MAX_FILE_BYTES,
  MINT_XFCE_PIN,
  mintRemasterArgv,
  parseUsbRecipe,
  planSummary,
  planText,
  planUsb,
  USB_BUILD_SCHEMA,
  type UsbBuildRecord,
  type UsbRecipe,
} from "../src/usb.js";

const NOW = "2026-12-16T00:00:00.000Z";

async function inputs() {
  return { catalog: await loadBundledCatalog(), packs: await loadBundledPacks() };
}

function assertFits(recipe: UsbRecipe): void {
  assert.ok(recipe.totals.used_bytes <= recipe.stick_bytes, planText(recipe));
  assert.ok(recipe.totals.free_bytes >= 0);
  assert.equal(recipe.totals.used_bytes, recipe.totals.reserved_bytes + recipe.totals.model_bytes + recipe.totals.pack_bytes);
  assert.ok(recipe.totals.model_bytes <= recipe.totals.model_budget_bytes || recipe.models.some((model) => model.reason === "requested" || model.reason === "local file"));
  for (const model of recipe.models) {
    if (model.memory_gb != null) assert.ok(model.memory_gb <= recipe.ram_gb, model.id);
  }
}

describe("usb planner", () => {
  it("leaves at least 1 GB free on a 32 GB stick", async () => {
    const { catalog, packs } = await inputs();
    const recipe = planUsb({ stick: "32gb", catalog, packs, now: NOW });
    assert.ok(recipe.totals.free_bytes >= 1_000_000_000, planText(recipe));
    assert.match(planSummary(recipe, "open Stick and press Build."), /left free/);
    assert.match(planSummary(recipe, "open Stick and press Build."), /Next: open Stick and press Build/);
  });

  it("fits three go-bag chat models on a 16 GB llama.cpp stick", async () => {
    const { catalog, packs } = await inputs();
    const recipe = planUsb({ stick: "16gb", catalog, packs, now: NOW });
    assert.equal(recipe.schema, "ia.usb.recipe/1");
    assert.equal(recipe.base.id, "debian-live");
    assert.equal(recipe.runtime, "llama.cpp");
    assert.equal(recipe.format, "img");
    assert.equal(recipe.bootable, true);
    assert.equal(recipe.buildable, true);
    assert.deepEqual(recipe.models.map((model) => model.id), [
      "hf:bartowski/Qwen2.5-7B-Instruct-GGUF",
      "hf:Qwen/Qwen3-4B-GGUF",
      "hf:unsloth/Phi-4-mini-instruct-GGUF",
    ]);
    for (const model of recipe.models) assert.ok(model.bytes < ISO9660_MAX_FILE_BYTES, model.id);
    assert.equal(recipe.packs.some((pack) => pack.id === "zim:wikipedia_en_all_mini"), false);
    assertFits(recipe);
    const round = parseUsbRecipe(JSON.parse(JSON.stringify(recipe)));
    assert.equal(round.stick_bytes, 16_000_000_000);
  });

  it("keeps the go-bag trio on a 64 GB stick and still leaves room for Wikipedia", async () => {
    const { catalog, packs } = await inputs();
    const recipe = planUsb({ stick: "64gb", catalog, packs, now: NOW });
    assertFits(recipe);
    assert.deepEqual(recipe.models.map((model) => model.id), [
      "hf:bartowski/Qwen2.5-7B-Instruct-GGUF",
      "hf:Qwen/Qwen3-4B-GGUF",
      "hf:unsloth/Phi-4-mini-instruct-GGUF",
      "hf:Qwen/Qwen3-Embedding-0.6B-GGUF",
    ]);
    assert.equal(recipe.models.at(-1)?.reason, "go-bag embedding");
    assert.equal(recipe.format, "img");
    assert.equal(recipe.packs.some((pack) => pack.id === "zim:wikipedia_en_all_mini"), true);
    assert.equal(recipe.models.some((model) => model.id === "hf:unsloth/Inkling-2-Mini-GGUF"), false);
  });

  it("keeps go-bag files that fit ISO 9660 and defers the ones that do not", async () => {
    const { catalog, packs } = await inputs();
    const recipe = planUsb({ stick: "64gb", base: "mint-xfce", catalog, packs, now: NOW });
    assert.equal(recipe.format, "iso");
    assert.equal(recipe.buildable, true);
    assert.ok(recipe.models.some((model) => model.id === "hf:Qwen/Qwen3-4B-GGUF"));
    assert.equal(recipe.models.some((model) => model.id === "hf:unsloth/Inkling-2-Mini-GGUF"), false);
    const wiki = recipe.deferred_packs.find((pack) => pack.id === "zim:wikipedia_en_all_mini");
    assert.match(wiki?.reason ?? "", /ISO 9660/);
    assert.ok(recipe.deferred_models.some((model) => /ISO 9660/.test(model.reason)));
    for (const pack of recipe.packs) assert.ok(pack.bytes < ISO9660_MAX_FILE_BYTES, pack.id);
    assert.equal(recipe.base.pin.sha256, MINT_XFCE_PIN.sha256);
    assert.equal(recipe.base.pin.bytes, 3_033_710_592);
    assertFits(recipe);
  });

  it("puts the smallest Ollama tag on a 16 GB stick", async () => {
    const { catalog, packs } = await inputs();
    const recipe = planUsb({ stick: "16gb", runtime: "ollama", ramGb: 8, catalog, packs, now: NOW });
    assert.deepEqual(recipe.models.map((model) => model.id), ["ollama:granite4.2:8b"]);
    assert.match(recipe.notes.join("\n"), /OllamaSetup.exe/);
    assertFits(recipe);
  });

  it("includes a local GGUF ahead of catalog models that do not fit", async () => {
    const { catalog, packs } = await inputs();
    const recipe = planUsb({
      stick: "16gb",
      catalog,
      packs,
      packTier: "off",
      modelFiles: [{ path: "weights/loose/stories15M.gguf", bytes: 19_000_000, name: "stories15M.gguf" }],
      now: NOW,
    });
    assert.equal(recipe.models[0]?.id, "file:weights/loose/stories15M.gguf");
    assert.ok(recipe.models.some((model) => model.id === "hf:Qwen/Qwen3-4B-GGUF"));
    assert.equal(recipe.packs.length, 0);
    assert.throws(() => planUsb({
      stick: "16gb",
      base: "mint-xfce",
      catalog,
      packs,
      modelFiles: [{ path: "weights/loose/big.gguf", bytes: ISO9660_MAX_FILE_BYTES, name: "big.gguf" }],
    }), /ISO 9660/);
  });

  it("refuses a requested model that needs more RAM than the stick assumes", async () => {
    const { catalog, packs } = await inputs();
    assert.throws(() => planUsb({
      stick: "64gb",
      ramGb: 8,
      catalog,
      packs,
      modelIds: ["hf:unsloth/Inkling-2-Mini-GGUF"],
    }), /needs 18.2 GB/);
  });
});

describe("usb image layout and update", () => {
  it("lays out BIOS, ESP, root, and payload without passing the stick", () => {
    const layout = imageLayout({ rootBytes: 800_000_000, payloadBytes: 20_000_000, stickBytes: 16_000_000_000 });
    assert.ok(layout.totalBytes <= 16_000_000_000);
    const roles = layout.partitions.map((part) => part.role);
    assert.deepEqual(roles, ["bios", "esp", "root", "payload"]);
    let previous = 0;
    for (const part of layout.partitions) {
      assert.ok(part.startMib >= previous);
      assert.ok(part.endMib > part.startMib);
      previous = part.endMib;
    }
    const payload = layout.partitions[3];
    assert.ok(payload && payload.sizeBytes >= 20_000_000);
    assert.equal(payload?.label, "IA-PAYLOAD");
    assert.throws(() => imageLayout({ rootBytes: 20_000_000_000, payloadBytes: 20_000_000_000, stickBytes: 16_000_000_000 }), /stick budget/);
  });

  it("rewrites only the payload when the base is unchanged and the new files fit", () => {
    const previous: UsbBuildRecord = {
      schema: USB_BUILD_SCHEMA,
      image: "usb/ia-live.img",
      sha256: "abc",
      bytes: 100,
      format: "img",
      base_id: "base",
      os_sha256: "os",
      built_at: NOW,
      smoke: false,
      bootable: true,
      payload_partition: { number: 4, start_mib: 100, end_mib: 400, size_bytes: 300 * 1024 * 1024 },
    };
    assert.equal(decideUpdate(previous, { baseId: "base", format: "img", osSha256: "os" }, 10_000_000).action, "payload");
    assert.equal(decideUpdate(previous, { baseId: "other", format: "img", osSha256: "os" }, 10_000_000).action, "rebuild-all");
    assert.equal(decideUpdate(previous, { baseId: "base", format: "img", osSha256: "changed" }, 10_000_000).action, "rebuild-os");
    assert.equal(decideUpdate(previous, { baseId: "base", format: "img", osSha256: "os" }, 290 * 1024 * 1024).action, "rebuild-os");
  });
});

describe("usb write safety", () => {
  const image = "/armory/usb/ia-live.img";

  it("prints burn instructions and refuses to write without --confirm", () => {
    const text = burnInstructions("ia-live.img", "img", true);
    assert.match(text, /Rufus/);
    assert.match(text, /balenaEtcher/);
    assert.match(text, /dd/);
    assert.match(text, /does not write/);
    assert.match(text, /DD Image mode/);
    const refused = checkWriteDevice({
      device: "/dev/sdb",
      confirm: false,
      imagePath: image,
      systemDisks: ["/dev/sda"],
      mounted: [],
    });
    assert.equal(refused.ok, false);
    assert.match(refused.message, /--confirm/);
  });

  it("refuses partitions, the system disk, and a mounted disk", () => {
    const base = { confirm: true, imagePath: image, systemDisks: ["/dev/sda"], mounted: ["/dev/sdb1"] };
    assert.match(checkWriteDevice({ ...base, device: "/dev/sdb1" }).message, /whole disk/);
    assert.match(checkWriteDevice({ ...base, device: "/dev/nvme0n1p1" }).message, /whole disk/);
    assert.match(checkWriteDevice({ ...base, device: "/dev/sda" }).message, /running system/);
    assert.match(checkWriteDevice({ ...base, device: "/dev/sdb" }).message, /mounted/);
    const ok = checkWriteDevice({ ...base, device: "/dev/sdc", mounted: ["/dev/sda1"] });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.argv.slice(0, 2), ["dd", `if=${image}`]);
    assert.equal(ok.argv.at(-1), "status=progress");
    assert.match(checkWriteDevice({ ...base, device: "/dev/../sda", mounted: [] }).message, /unsafe/);
  });
});

describe("usb live scripts", () => {
  it("binds runners to loopback and does not write a disk", () => {
    const scripts = payloadScripts({
      models: [{ file: "models/stories.gguf", alias: "stories" }],
      zims: ["knowledge/zim/water/water.zim"],
      runtime: "llama.cpp",
      smoke: true,
      llamaBin: "/opt/ia/bin/llama/llama-server",
      ollamaBin: null,
    });
    assert.match(scripts["start.sh"], /127\.0\.0\.1/);
    assert.match(scripts["start.sh"], /IA_LIVE_READY/);
    assert.match(scripts["start.sh"], /IA_SMOKE_OK/);
    assert.match(scripts["start.sh"], /kiwix-serve/);
    assert.match(scripts["menu.sh"], /Chat UI/);
    assert.doesNotMatch(scripts["start.sh"], /\/dev\/sd/);
    assert.match(scriptsForTest.assemble, /IA-PAYLOAD/);
    assert.match(scriptsForTest.assemble, /grub-install --target=i386-pc --boot-directory=\/boot --modules="biosdisk part_gpt ext2"/);
    assert.match(scriptsForTest.assemble, /grub-mkstandalone/);
    assert.match(scriptsForTest.assemble, /--modules=/);
    assert.match(scriptsForTest.assemble, /BOOTX64.EFI/);
    assert.match(scriptsForTest.assemble, /mcopy/);
    assert.match(scriptsForTest.assemble, /--sizelimit/);
    assert.match(scriptsForTest.payload, /--sizelimit/);
    assert.match(scripts["start.sh"], /--address=127\.0\.0\.1/);
    assert.match(scripts["start.sh"], /--port=8081/);
    assert.doesNotMatch(scriptsForTest.assemble, /of=\/dev\/sd/);
    assert.match(scriptsForTest.payload, /IA-PAYLOAD/);
    assert.match(LIVE_STUB, /\/opt\/ia\/start\.sh/);
    const argv = mintRemasterArgv({
      sourceIso: "/cache/mint.iso",
      outIso: "/out/ia.iso",
      squashfs: "/cache/fs.squashfs",
      sizeFile: "/cache/fs.size",
      payloadDir: "/work/payload",
    });
    assert.ok(argv.includes("replay"));
    assert.equal(argv.some((arg) => arg.startsWith("/dev/sd")), false);
    assert.equal(hostBuildHint({
      platform: "linux",
      missing: [],
      base: "debian-live",
      armoryRoot: "/armory",
      repoDir: "/src",
    }), null);
  });
});

describe("host build hint", () => {
  const missing = ["debootstrap", "parted", "mkfs.vfat", "mcopy", "mmd", "grub-mkstandalone"];
  const armory = "D:\\IntelligenceArmory";
  const repo = "D:\\src\\intelligence-armory";
  const apt = `sudo apt install ${usbHostPackages("debian-live").join(" ")}`;

  function linesOf(text: string): string[] {
    return text.split("\n");
  }

  it("prints Git Bash commands with the resolved paths and the real package list", () => {
    const hint = hostBuildHint({
      platform: "win32",
      missing,
      base: "debian-live",
      armoryRoot: armory,
      repoDir: repo,
      msystem: "MINGW64",
    });
    assert.ok(hint);
    assert.doesNotMatch(hint, /`/);
    assert.doesNotMatch(hint, /xorriso/);
    assert.doesNotMatch(hint, /squashfs-tools/);
    assert.match(hint, /^- debootstrap \(package debootstrap\)$/m);
    assert.match(hint, /^- mkfs\.vfat \(package dosfstools\)$/m);
    assert.match(hint, /^- mcopy \(package mtools\)$/m);
    assert.match(hint, /^- mmd \(package mtools\)$/m);
    assert.match(hint, /^- grub-mkstandalone \(package grub-common, grub-efi-amd64-bin\)$/m);
    const packages = usbHostPackages("debian-live").join(", ");
    assert.match(hint, new RegExp(`A debian-live image needs these Debian packages: ${packages}\\.`));
    const lines = linesOf(hint);
    assert.ok(lines.includes("The container is privileged because the disk image is assembled with mounts and grub-install."));
    assert.ok(lines.includes(`docker build -t ia-usb -f "D:/src/intelligence-armory/scripts/usb-builder.Dockerfile" "D:/src/intelligence-armory"`));
    assert.ok(lines.includes(`MSYS_NO_PATHCONV=1 docker run --privileged --rm -v "D:/IntelligenceArmory":/armory ia-usb usb build --root /armory`));
    assert.equal(hint.includes("packages/cli/dist"), false);
    assert.equal(hint.includes("\":/src"), false);
    assert.equal(hint.includes("-w /src"), false);
    assert.ok(lines.includes("wsl"));
    assert.ok(lines.includes("git clone https://github.com/Catalyst-Forge-LLC/intelligence-armory.git ~/intelligence-armory"));
    assert.ok(lines.includes("cd ~/intelligence-armory"));
    assert.ok(lines.includes("corepack enable"));
    assert.ok(lines.includes("pnpm install"));
    assert.equal(hint.includes("/mnt/d/src"), false);
    assert.ok(lines.includes(apt));
    assert.ok(lines.includes(`pnpm ia usb build --root "/mnt/d/IntelligenceArmory"`));
    for (const line of lines) {
      if (/^(docker |MSYS_NO_PATHCONV=1 |wsl$|git clone |cd |corepack |sudo apt |pnpm )/.test(line)) {
        assert.equal(line, line.trim());
        assert.equal(line.includes(" then "), false);
      }
    }
  });

  it("uses a PowerShell docker run when MSYSTEM is unset", () => {
    const hint = hostBuildHint({
      platform: "win32",
      missing,
      base: "debian-live",
      armoryRoot: armory,
      repoDir: repo,
    }) ?? "";
    assert.equal(hint.includes("MSYS_NO_PATHCONV"), false);
    assert.ok(hint.split("\n").includes(`docker run --privileged --rm -v "D:/IntelligenceArmory:/armory" ia-usb usb build --root /armory`));
    assert.match(hint, /pnpm ia usb build --root "\/mnt\/d\/IntelligenceArmory"/);
  });

  it("keeps a macOS hint on one docker line and skips WSL", () => {
    const hint = hostBuildHint({
      platform: "darwin",
      missing: [],
      base: "debian-live",
      armoryRoot: "/Users/me/IntelligenceArmory",
      repoDir: "/Users/me/src/intelligence-armory",
    }) ?? "";
    assert.equal(hint.includes("wsl"), false);
    assert.equal(hint.includes("MSYS_NO_PATHCONV"), false);
    assert.ok(hint.split("\n").includes(`docker run --privileged --rm -v "/Users/me/IntelligenceArmory":/armory ia-usb usb build --root /armory`));
  });

  it("tells a Linux host to apt install only the packages for that base", () => {
    const live = hostBuildHint({
      platform: "linux",
      missing: ["debootstrap"],
      base: "debian-live",
      armoryRoot: "/armory",
      repoDir: "/src",
    }) ?? "";
    assert.match(live, /^- debootstrap \(package debootstrap\)$/m);
    assert.ok(live.split("\n").includes(apt));
    assert.equal(live.includes("docker run"), false);
    assert.equal(live.includes("xorriso"), false);
    const mint = hostBuildHint({
      platform: "linux",
      missing: usbToolNames("mint-xfce"),
      base: "mint-xfce",
      armoryRoot: "/armory",
      repoDir: "/src",
    }) ?? "";
    assert.ok(mint.split("\n").includes(`sudo apt install ${usbHostPackages("mint-xfce").join(" ")}`));
    assert.equal(mint.includes("debootstrap"), false);
    assert.match(mint, /xorriso/);
    assert.match(mint, /squashfs-tools/);
  });

  it("installs every host package the Dockerfile claims to provide", async () => {
    const docker = await readFile(new URL("../../../scripts/usb-builder.Dockerfile", import.meta.url), "utf8");
    const ignore = await readFile(new URL("../../../.dockerignore", import.meta.url), "utf8");
    assert.match(docker, /^FROM node:22-bookworm$/m);
    assert.doesNotMatch(docker, /node:20/);
    assert.match(docker, /corepack pnpm install --frozen-lockfile/);
    assert.match(docker, /corepack pnpm build/);
    assert.match(docker, /ENTRYPOINT \["node", "\/src\/packages\/cli\/dist\/main\.js"\]/);
    for (const base of ["debian-live", "mint-xfce", "payload"] as const) {
      for (const pkg of usbHostPackages(base)) {
        assert.match(docker, new RegExp(`^    ${pkg} \\\\?$`, "m"), pkg);
      }
    }
    for (const name of ["node_modules", "dist", ".git", "weights", "knowledge", "usb"]) {
      assert.match(ignore, new RegExp(`(^|\\n)${name}(\\n|$)`), name);
    }
  });
});
