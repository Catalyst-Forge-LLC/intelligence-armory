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


def go_bag_item(
    repo: str,
    filename: str,
    revision: str,
    sha256: str,
    size: int,
    name: str,
    params: float,
    memory: float,
    quant: str,
    license_id: str,
    review: bool,
    notes: str,
    embedding: bool = False,
) -> dict:
    return {
        "id": f"hf:{repo}",
        "name": name,
        "family": repo.split("/")[-1].replace("-GGUF", "").lower(),
        "kind": "model",
        "category": "go-bag",
        "tier": "T2",
        "recommended": False,
        "held": 0,
        "source": {
            "type": "hf",
            "repo": repo,
            "revision": revision,
            "include": [filename],
            "exclude": [],
            "gated": False,
            "sha256": sha256,
        },
        "format": "gguf",
        "quant": quant,
        "role": "run-copy",
        "bytes": size,
        "bytes_estimated": False,
        "params": {"total_b": params, "active_b": params, "moe": False},
        "memory_gb": {"min": memory, "comfortable": round(memory * 1.25, 2)},
        "runtimes": ["llama.cpp"],
        "license": {"id": license_id, "review": review},
        "presets": [],
        "alternatives": [],
        "notes": ("Embedding. " if embedding else "") + notes,
        "cloud_proxy": False,
        "ollama_cloud_proxy": False,
        "checked": "2026-12-16",
        "survey_id": f"go-bag:{repo}",
    }


def go_bag_items() -> list[dict]:
    """Small chat GGUFs for a live USB. File sizes and sha256 are Hugging Face LFS oids."""
    return [
        go_bag_item(
            "Qwen/Qwen3-0.6B-GGUF",
            "Qwen3-0.6B-Q8_0.gguf",
            "23749fefcc72300e3a2ad315e1317431b06b590a",
            "9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031",
            639446688,
            "Qwen3 0.6B Q8_0",
            0.6,
            1.0,
            "Q8_0",
            "apache-2.0",
            False,
            "Official Qwen GGUF. This repo publishes Q8_0 for the 0.6B, not a Q4. Apache-2.0, redistribution allowed.",
        ),
        go_bag_item(
            "unsloth/SmolLM2-1.7B-Instruct-GGUF",
            "SmolLM2-1.7B-Instruct-Q4_K_M.gguf",
            "e933f1cdf73cc87cb67915bf5dd6ea81d36080ca",
            "61b6f90dd515fd3bffbd0f6ba716e87555dde77d9b0573a562c2c5e62afc4909",
            1055609504,
            "SmolLM2 1.7B Instruct Q4_K_M",
            1.7,
            1.6,
            "Q4_K_M",
            "apache-2.0",
            False,
            "Unsloth GGUF of HuggingFaceTB SmolLM2-1.7B-Instruct. Apache-2.0, redistribution allowed.",
        ),
        go_bag_item(
            "unsloth/gemma-3-1b-it-GGUF",
            "gemma-3-1b-it-Q4_K_M.gguf",
            "f0b45be0aac41bd6a100a4b5734cad5f67255bfb",
            "8270790f3ab69fdfe860b7b64008d9a19986d8df7e407bb018184caa08798ebd",
            806058272,
            "Gemma 3 1B Instruct Q4_K_M",
            1.0,
            1.2,
            "Q4_K_M",
            "gemma",
            True,
            "Unsloth GGUF. Gemma Terms of Use allow redistribution and restrict some uses.",
        ),
        go_bag_item(
            "unsloth/Llama-3.2-1B-Instruct-GGUF",
            "Llama-3.2-1B-Instruct-Q4_K_M.gguf",
            "b69aef112e9f895e6f98d7ae0949f72ff09aa401",
            "3f5a22426976ab26cfe84dba63c1d08391717abb1af893e10f1b2968d862dcc1",
            807694368,
            "Llama 3.2 1B Instruct Q4_K_M",
            1.0,
            1.2,
            "Q4_K_M",
            "llama3.2",
            True,
            "Unsloth GGUF. The Llama 3.2 Community License allows redistribution only with that license and its acceptable-use policy.",
        ),
        go_bag_item(
            "unsloth/Phi-4-mini-instruct-GGUF",
            "Phi-4-mini-instruct-Q4_K_M.gguf",
            "78eb92a46fc37e6b524df991ed9aca9bc6aa7b80",
            "88c00229914083cd112853aab84ed51b87bdf6b9ce42f532d8c85c7c63b1730a",
            2491874272,
            "Phi-4-mini Instruct Q4_K_M",
            3.8,
            3.2,
            "Q4_K_M",
            "mit",
            False,
            "Unsloth GGUF of Microsoft Phi-4-mini-instruct. MIT, redistribution allowed.",
        ),
        go_bag_item(
            "Qwen/Qwen3-4B-GGUF",
            "Qwen3-4B-Q4_K_M.gguf",
            "bc640142c66e1fdd12af0bd68f40445458f3869b",
            "7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5",
            2497280256,
            "Qwen3 4B Q4_K_M",
            4.0,
            3.2,
            "Q4_K_M",
            "apache-2.0",
            False,
            "Official Qwen GGUF. Apache-2.0, redistribution allowed.",
        ),
        go_bag_item(
            "bartowski/Qwen2.5-7B-Instruct-GGUF",
            "Qwen2.5-7B-Instruct-IQ4_XS.gguf",
            "8911e8a47f92bac19d6f5c64a2e2095bd2f7d031",
            "5695bf4927ce4a1548abb0f818da42c5ba5bf4b8578fed3d60a68d01ac48d698",
            4218473152,
            "Qwen2.5 7B Instruct IQ4_XS",
            7.0,
            5.2,
            "IQ4_XS",
            "apache-2.0",
            False,
            "Bartowski GGUF. Q4_K_M is 4,683,074,240 bytes, past the ISO 9660 single-file limit, so the go-bag pins IQ4_XS (4-bit, 4,218,473,152 bytes). Apache-2.0, redistribution allowed.",
        ),
        go_bag_item(
            "Qwen/Qwen3-Embedding-0.6B-GGUF",
            "Qwen3-Embedding-0.6B-Q8_0.gguf",
            "370f27d7550e0def9b39c1f16d3fbaa13aa67728",
            "06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439",
            639150592,
            "Qwen3 Embedding 0.6B Q8_0",
            0.6,
            1.0,
            "Q8_0",
            "apache-2.0",
            False,
            "Official Qwen embedding GGUF for a later local search index. Apache-2.0, redistribution allowed.",
            embedding=True,
        ),
    ]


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

    # Go-bag GGUFs for ia usb. recommended is false, so they stay out of the
    # 128 GB practical plan. Sizes and sha256 are the Hugging Face LFS oids
    # read on 2026-12-16. Each file is under 4 GiB so a Mint ISO can hold it.
    for extra in go_bag_items():
        if any(i["id"] == extra["id"] for i in items):
            continue
        items.append(extra)
        for preset, ram, ceiling, practical in PRESETS:
            if selects(extra, preset, ram, ceiling, practical) and preset not in extra["presets"]:
                extra["presets"].append(preset)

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
