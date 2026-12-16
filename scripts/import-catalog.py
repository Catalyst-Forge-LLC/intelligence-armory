#!/usr/bin/env python3
"""Convert the December 2026 survey catalog into ia.catalog/1.

The survey file is a flat list of 132 download rows (id, name, tier, cat,
src, gb, have, df, cmd, note). This script turns each row into the v1
catalog item schema: structured source, bytes, license, gated flag, role,
and the presets that select it when Tier 1 BF16 masters are kept.

Run from the repo root:
  python3 scripts/import-catalog.py
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "data" / "sources" / "december-2026-survey.json"
OUTPUT = ROOT / "packages" / "core" / "data" / "catalog.json"

CHECKED = "2026-12-11"

CATEGORIES = {
    "General LLM": "general-llm",
    "Frontier LLM": "frontier-llm",
    "Runtime / engine": "runtime",
    "Speech": "speech",
    "Compact / daily": "compact",
    "Vision & OCR": "vision-ocr",
    "Embeddings & rerank": "embeddings",
    "Image gen": "image-gen",
    "Video gen": "video-gen",
    "Coding": "coding",
    "Source repo / app": "source-repo",
    "Uncensored": "uncensored",
    "Music": "music",
}

# Preset (ram GB, run ceiling GB, practical slack of 2× RAM).
PRESETS = [
    ("12gb", 12, 10, False),
    ("24gb", 24, 22, False),
    ("64gb", 64, 50, False),
    ("128gb", 128, 112, True),
    ("unlimited", None, None, False),
]

QUANT_TOKENS = [
    "UD-Q4_K_XL",
    "UD-Q5_K_XL",
    "UD-Q2_K_XL",
    "UD-IQ4_XS",
    "IQ4_XS",
    "Q4_K_M",
    "Q8_0",
    "Q4_0",
    "NVFP4",
    "MXFP4",
    "FP8",
    "BF16",
    "F16",
    "F32",
]


def tokenize(line: str) -> list[str]:
    """Split a command line on whitespace, honoring double quotes."""
    out: list[str] = []
    cur: list[str] = []
    quote = False
    for ch in line:
        if ch == '"':
            quote = not quote
            continue
        if ch.isspace() and not quote:
            if cur:
                out.append("".join(cur))
                cur = []
            continue
        cur.append(ch)
    if cur:
        out.append("".join(cur))
    return out


def parse_commands(cmd: str) -> list[list[str]]:
    lines = []
    for raw in (cmd or "").splitlines():
        raw = raw.strip()
        if not raw or raw.startswith("#"):
            continue
        lines.append(tokenize(raw))
    return lines


def git_name(url: str) -> str:
    url = url.rstrip("/")
    if url.endswith(".git"):
        url = url[: -len(".git")]
    parts = url.split("/")
    owner, repo = parts[-2], parts[-1]
    return f"{owner}__{repo}.git"


def parse_source(cmd: str) -> dict:
    hf: list[dict] = []
    ollama: list[str] = []
    git: list[dict] = []
    releases: list[dict] = []
    pip: list[str] = []
    for tokens in parse_commands(cmd):
        if len(tokens) >= 3 and tokens[0] == "hf" and tokens[1] == "download":
            repo = tokens[2]
            include: list[str] = []
            exclude: list[str] = []
            i = 3
            while i < len(tokens):
                if tokens[i] == "--include" and i + 1 < len(tokens):
                    include.append(tokens[i + 1])
                    i += 2
                    continue
                if tokens[i] == "--exclude" and i + 1 < len(tokens):
                    exclude.append(tokens[i + 1])
                    i += 2
                    continue
                i += 1
            hf.append(
                {
                    "repo": repo,
                    "revision": "main",
                    "include": include,
                    "exclude": exclude,
                }
            )
        elif len(tokens) >= 3 and tokens[0] == "ollama" and tokens[1] == "pull":
            ollama.append(tokens[2])
        elif len(tokens) >= 5 and tokens[0] == "git" and tokens[1] == "clone":
            # git clone --mirror URL DEST
            url = tokens[-2]
            git.append({"url": url, "name": git_name(url)})
        elif tokens and tokens[0] == "gh" and "release" in tokens and "download" in tokens:
            tag = ""
            repo = ""
            patterns: list[str] = []
            dest = ""
            i = 0
            while i < len(tokens):
                if tokens[i] == "-R" and i + 1 < len(tokens):
                    repo = tokens[i + 1]
                    i += 2
                    continue
                if tokens[i] == "-D" and i + 1 < len(tokens):
                    dest = tokens[i + 1].replace("\\", "/").rstrip("/").split("/")[-1]
                    i += 2
                    continue
                if tokens[i] == "-p" and i + 1 < len(tokens):
                    patterns.append(tokens[i + 1])
                    i += 2
                    continue
                if tokens[i] == "download":
                    if i + 1 < len(tokens) and not tokens[i + 1].startswith("-"):
                        tag = tokens[i + 1]
                    i += 1
                    continue
                i += 1
            releases.append(
                {"repo": repo, "tag": tag, "patterns": patterns, "dest": dest or "release"}
            )
        elif tokens and tokens[0] == "pip" and "download" in tokens:
            pkgs = []
            for tok in tokens[2:]:
                if tok == "-d":
                    break
                if tok.startswith("-"):
                    break
                pkgs.append(tok)
            pip.extend(pkgs)
        else:
            raise SystemExit(f"unparsed command: {tokens}")

    gated = False
    if hf:
        primary = hf[0]
        source = {
            "type": "hf",
            "repo": primary["repo"],
            "revision": "main",
            "include": primary["include"],
            "exclude": primary["exclude"],
            "gated": gated,
        }
        if len(hf) > 1:
            source["also"] = hf[1:]
        return source
    if ollama and not git and not releases and not pip:
        return {"type": "ollama", "tag": ollama[0], "gated": False}
    if pip and not git and not releases:
        return {"type": "pip", "pip": pip, "gated": False}
    if (git or releases) and not hf:
        source = {"type": "git" if git else "release", "gated": False}
        if git:
            source["git"] = git
            source["type"] = "git"
        if releases:
            source["releases"] = releases
            if not git:
                source["type"] = "release"
        return source
    if not hf and not ollama and not git and not releases and not pip:
        return {"type": "inventory-note", "gated": False}
    raise SystemExit(f"mixed command not handled: {cmd!r}")


def find_quant(name: str, source: dict) -> str | None:
    blob = name
    for key in ("include", "exclude"):
        blob += " " + " ".join(source.get(key) or [])
    for extra in source.get("also") or []:
        blob += " " + " ".join(extra.get("include") or [])
    upper = blob.upper().replace("-", "-")
    for token in QUANT_TOKENS:
        if token.upper() in blob.upper():
            return token
    return None


def infer_format(name: str, source: dict, quant: str | None, category: str) -> str:
    blob = name.lower()
    if source["type"] == "pip":
        return "wheel"
    if source["type"] in ("git", "release"):
        if source.get("releases") and not source.get("git"):
            return "binary"
        if source.get("releases") and source.get("git"):
            return "git+binary"
        return "git"
    if source["type"] == "inventory-note":
        return "mixed"
    if "gguf" in blob or any("gguf" in p.lower() for p in (source.get("include") or [])):
        return "gguf"
    if "mlx" in blob:
        return "mlx"
    if quant == "NVFP4" or "nvfp4" in blob:
        return "nvfp4"
    if quant == "MXFP4" or "mxfp4" in blob:
        return "safetensors"
    if quant == "FP8" or re.search(r"\bfp8\b", blob):
        return "safetensors"
    if source["type"] == "ollama":
        return "gguf"
    if category in ("image-gen", "video-gen", "music"):
        return "safetensors"
    return "safetensors"


def infer_role(name: str, fmt: str, tier: str, kind: str, quant: str | None) -> str:
    if kind == "note":
        return "note"
    if kind == "repo":
        return "repo"
    if kind == "runtime":
        return "runtime"
    if re.search(r"master", name, re.I):
        return "master"
    if quant == "BF16" and "gguf" not in name.lower():
        return "master"
    if quant == "FP8" and tier in ("T1", "T2") and "gguf" not in name.lower():
        return "master"
    return "run-copy"


def infer_kind(category: str, tier: str, source: dict) -> str:
    if source["type"] == "inventory-note":
        return "note"
    if tier == "RT" and category == "source-repo":
        return "repo"
    if tier == "RT":
        return "runtime"
    return "model"


def license_of(name: str, note: str, repo: str | None) -> dict:
    text = note or ""
    low = text.lower()
    review = False
    if "license is listed as other" in low or 'license is "other"' in low or "license is 'other'" in low:
        return {"id": "other", "review": True}
    if "license not stated" in low:
        return {"id": "unknown", "review": True}
    if "apache-2.0" in low or "apache 2.0" in low:
        ident = "apache-2.0"
    elif re.search(r"\bmit\b", text):
        ident = "mit"
    elif "agpl" in low:
        ident = "agpl-3.0"
    elif "nvidia open" in low:
        ident = "nvidia-open"
    elif repo and (repo.startswith("google/gemma") or "gemma" in (repo or "").lower() or "gemma" in name.lower()):
        ident = "gemma"
    else:
        ident = "unknown"
    return {"id": ident, "review": review}


def params_of(name: str) -> dict:
    compact = name.replace(" ", "")
    moe = re.search(
        r"(\d+(?:\.\d+)?)([bBtT])-[aA](\d+(?:\.\d+)?)[bB]",
        compact,
    )
    if moe:
        total = float(moe.group(1))
        if moe.group(2).lower() == "t":
            total *= 1000
        active = float(moe.group(3))
        return {"total_b": total, "active_b": active, "moe": True}
    dense = re.search(r"(\d+(?:\.\d+)?)[bB]\b", name)
    if dense:
        total = float(dense.group(1))
        return {"total_b": total, "active_b": total, "moe": False}
    return {"total_b": None, "active_b": None, "moe": False}


def family_of(survey_id: str, source: dict, name: str) -> str:
    if source["type"] == "ollama":
        tag = source.get("tag") or survey_id
        tag = tag.lower().replace(":", "-")
        tag = re.sub(r"-q\d.*$", "", tag)
        tag = re.sub(r"-(nvfp4|mxfp4|fp8)$", "", tag)
        return tag
    if source["type"] == "hf":
        repo = source["repo"].split("/", 1)[1].lower()
        repo = re.sub(r"-(gguf|mlx-4bit|nvfp4|fp8|bf16).*$", "", repo)
        return repo
    if source["type"] == "inventory-note":
        return survey_id.lower()
    if source.get("git"):
        return source["git"][0]["name"].replace(".git", "").lower()
    if source.get("releases"):
        return source["releases"][0]["repo"].split("/")[-1].lower()
    if source["type"] == "pip":
        return "python-wheelhouse"
    return survey_id.lower()


def runtimes_of(fmt: str, source: dict, category: str, kind: str) -> list[str]:
    if kind in ("runtime", "repo", "note"):
        return []
    if fmt == "gguf":
        return ["llama.cpp", "ollama", "lm-studio"]
    if fmt == "mlx":
        return ["mlx-lm"]
    if fmt == "nvfp4":
        return ["tensorrt-llm"]
    if category in ("image-gen", "video-gen"):
        return ["comfyui"]
    if category == "music":
        return ["diffusers"]
    if category == "speech":
        return ["transformers"]
    if source["type"] == "ollama":
        return ["ollama"]
    if fmt == "safetensors":
        return ["transformers", "vllm"]
    return []


def item_id(survey_id: str, source: dict, quant: str | None) -> str:
    if source["type"] == "hf":
        base = f"hf:{source['repo']}"
        # Disambiguate two rows that share a repo (different include sets).
        if "#" in survey_id and quant:
            return f"{base}:{quant}"
        if "#" in survey_id:
            return f"{base}:{survey_id.split('#', 1)[1]}"
        return base
    if source["type"] == "ollama":
        return f"ollama:{source['tag']}"
    if source["type"] == "inventory-note":
        return f"note:{survey_id}"
    if source["type"] == "pip":
        return "pip:wheelhouse"
    if source.get("git") or source.get("releases"):
        suffix = ""
        if "#" in survey_id:
            suffix = ":" + survey_id.split("#", 1)[1]
        repo = None
        if source.get("git"):
            url = source["git"][0]["url"]
            parts = url.rstrip("/").split("/")
            repo = f"{parts[-2]}/{parts[-1].removesuffix('.git')}"
        elif source.get("releases"):
            repo = source["releases"][0]["repo"]
        return f"git:{repo}{suffix}"
    raise SystemExit(f"no id for {survey_id}")


def smallest_gb(survey_id: str, note: str) -> float | None:
    """Smallest realistic resident size when the note gives one."""
    if survey_id == "moonshotai/Kimi-K3.1-Pro":
        return 1500.0  # Q4 is still ~1.5 TB
    if survey_id == "deepseek-ai/DeepSeek-V4.1-Flash-1017":
        return 335.0
    if "UD-Q4_K_XL GGUF is 467 GB" in note:
        return 467.0
    if "UD-IQ4_XS GGUF is 157 GB" in note:
        return 157.0
    if "UD-Q4_K_XL GGUF is 266 GB" in note:
        return 266.0
    if "UD-Q4_K_XL GGUF 249 GB" in note:
        return 249.0
    if "Ollama q4_K_M is 120 GB" in note:
        return 120.0
    if "Ollama q4_K_M is 80 GB" in note:
        return 80.0
    return None


def selects(item: dict, preset: str, ram: int | None, ceiling: int | None, practical: bool) -> bool:
    if item["cloud_proxy"] or item["kind"] == "note":
        return False
    if preset == "unlimited":
        return True
    if not item["recommended"]:
        return False
    if item["kind"] != "model":
        return True
    assert ceiling is not None and ram is not None
    if item["memory_gb"]["min"] <= ceiling:
        return True
    t1_master = item["tier"] == "T1" and item["role"] == "master"
    if t1_master:
        return True  # masters kept; the drop path is a planner option, not the stored preset
    if practical and item["bytes"] <= ram * 2 * 1_000_000_000:
        return True
    return False


def kiwix_tools_item() -> dict:
    """Pinned kiwix-tools archives. Sizes are Content-Length on 2026-12-16."""
    files = [
        ("kiwix-tools_linux-x86_64-3.8.2.tar.gz", 21661067),
        ("kiwix-tools_linux-aarch64-3.8.2.tar.gz", 20507463),
        ("kiwix-tools_macos-arm64-3.8.2.tar.gz", 10283222),
        ("kiwix-tools_macos-x86_64-3.8.2.tar.gz", 10817537),
        ("kiwix-tools_win-x86_64-3.8.1.zip", 18301924),
    ]
    base = "https://download.kiwix.org/release/kiwix-tools/"
    return {
        "id": "http:kiwix.org/kiwix-tools",
        "name": "kiwix-tools 3.8.2 (kiwix-serve, kiwix-manage)",
        "family": "kiwix-tools",
        "kind": "runtime",
        "category": "runtime",
        "tier": "RT",
        "recommended": False,
        "held": 0,
        "source": {
            "type": "http",
            "gated": False,
            "dest": "kiwix-tools",
            "files": [
                {
                    "url": base + name,
                    "filename": name,
                    "bytes": size,
                    "md5_url": base + name + ".md5",
                }
                for name, size in files
            ],
        },
        "format": "binary",
        "quant": None,
        "role": "runtime",
        "bytes": sum(size for _, size in files),
        "bytes_estimated": False,
        "params": {"total_b": None, "active_b": None, "moe": False},
        "memory_gb": {"min": 0.08, "comfortable": 0.1},
        "runtimes": [],
        "license": {"id": "gpl-3.0-or-later", "review": False},
        "presets": [],
        "alternatives": [],
        "notes": (
            "Linux x86_64 and aarch64, macOS arm64 and x86_64, all 3.8.2, from download.kiwix.org. "
            "Windows x86_64 is 3.8.1; the 3.8.2 directory has no Windows archive (checked 2026-12-16). "
            "GitHub release 3.8.2 has no binaries. Extract the archive for this machine under "
            "runtimes/bin/kiwix-tools, then ia verify --baseline. ia kiwix serves ZIMs from knowledge/ "
            "on 127.0.0.1. Queued only when you ask; it is not in the practical model selection."
        ),
        "cloud_proxy": False,
        "ollama_cloud_proxy": False,
        "checked": "2026-12-16",
        "survey_id": "kiwix.org/kiwix-tools",
    }


def main() -> None:
    rows = json.loads(SOURCE.read_text())
    if len(rows) != 132:
        raise SystemExit(f"expected 132 survey rows, found {len(rows)}")
    items = []
    for row in rows:
        source = parse_source(row.get("cmd") or "")
        note = row.get("note") or ""
        low = note.lower()
        source["gated"] = "gated" in low
        category = CATEGORIES[row["cat"]]
        kind = infer_kind(category, row["tier"], source)
        quant = find_quant(row["name"], source) if kind == "model" else None
        fmt = infer_format(row["name"], source, quant, category)
        role = infer_role(row["name"], fmt, row["tier"], kind, quant)
        gb = float(row["gb"])
        memory = {
            "min": gb,
            "comfortable": round(gb * 1.2, 2),
        }
        small = smallest_gb(row["id"], note)
        if small is not None:
            memory["smallest_gb"] = small
        item = {
            "id": item_id(row["id"], source, quant),
            "name": row["name"],
            "family": family_of(row["id"], source, row["name"]),
            "kind": kind,
            "category": category,
            "tier": row["tier"],
            "recommended": bool(row["df"]),
            "held": int(row["have"]),
            "source": source,
            "format": fmt,
            "quant": quant,
            "role": role,
            "bytes": int(round(gb * 1_000_000_000)),
            "bytes_estimated": "estimate" in low,
            "params": params_of(row["name"]),
            "memory_gb": memory,
            "runtimes": runtimes_of(fmt, source, category, kind),
            "license": license_of(row["name"], note, source.get("repo")),
            "presets": [],
            "alternatives": [],
            "notes": note,
            "cloud_proxy": False,
            "ollama_cloud_proxy": ("cloud proxy" in low) or ("cloud only" in low) or ("ollama cloud" in low),
            "checked": CHECKED,
            "survey_id": row["id"],
        }
        items.append(item)

    ids = [i["id"] for i in items]
    dupes = {i for i in ids if ids.count(i) > 1}
    if dupes:
        raise SystemExit(f"duplicate ids: {dupes}")

    by_family: dict[str, list[str]] = {}
    for item in items:
        by_family.setdefault(item["family"], []).append(item["id"])
    for item in items:
        item["alternatives"] = [i for i in by_family[item["family"]] if i != item["id"]]
        chosen = []
        for preset, ram, ceiling, practical in PRESETS:
            if selects(item, preset, ram, ceiling, practical):
                chosen.append(preset)
        item["presets"] = chosen

    # Not part of the 132-row December survey. download.kiwix.org publishes the
    # binaries; the GitHub release has none. Kept off the practical presets so
    # the 1.81 TB selection stays the survey total. Queue the id to download it.
    if not any(i["id"] == "http:kiwix.org/kiwix-tools" for i in items):
        items.append(kiwix_tools_item())
        for preset, ram, ceiling, practical in PRESETS:
            item = items[-1]
            if selects(item, preset, ram, ceiling, practical) and preset not in item["presets"]:
                item["presets"].append(preset)

    selected = [i for i in items if "128gb" in i["presets"]]
    total = sum(i["bytes"] for i in selected)
    catalog = {
        "schema": "ia.catalog/1",
        "version": "2026-12-11",
        "title": "December 2026 open-weights catalog",
        "items": items,
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(catalog, indent=2) + "\n")
    print(f"wrote {len(items)} items to {OUTPUT}")
    print(f"128gb practical items {len(selected)} bytes {total} TB {total/1e12:.4f}")
    gated = [i["id"] for i in items if i["source"].get("gated")]
    review = [i["id"] for i in items if i["license"]["review"]]
    cloud = [i["id"] for i in items if i["ollama_cloud_proxy"]]
    masters = [i["id"] for i in items if i["role"] == "master" and i["tier"] == "T1"]
    print("gated", len(gated))
    for g in gated:
        print("  ", g)
    print("license review", len(review))
    for g in review:
        print("  ", g)
    print("ollama cloud warning", cloud)
    print("T1 masters", len(masters))
    for m in masters:
        print("  ", m)


if __name__ == "__main__":
    main()
