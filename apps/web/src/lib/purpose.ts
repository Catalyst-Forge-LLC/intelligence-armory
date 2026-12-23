/** What a file is good for, in a sentence. The Inventory panel shows this before size or license. */

const MODEL: Record<string, string> = {
  "general-llm": "Ask it questions, draft with it, or talk a problem through.",
  "frontier-llm": "A very large model for the hardest questions, if the computer can hold it.",
  coding: "Writes, explains and fixes code without a connection.",
  compact: "A small model that starts quickly and fits modest machines.",
  speech: "Works with voices: turns speech into text, or text into speech.",
  "vision-ocr": "Reads pictures, scans and pages.",
  embeddings: "Finds passages by meaning. Search can use it.",
  "image-gen": "Makes and edits pictures.",
  "video-gen": "Makes short video.",
  music: "Makes music and sound.",
  "go-bag": "Small enough to carry on a stick.",
  uncensored: "A general model with its built-in refusals removed.",
  runtime: "Runs the models you keep.",
  "source-repo": "Source code, kept so you can build it yourself.",
};

export function modelPurpose(item: { category?: string; role?: string; quant?: string | null } | null | undefined): string {
  if (!item) return "On this computer and ready to use with the network off.";
  const base = MODEL[item.category ?? ""] ?? "On this computer and ready to use with the network off.";
  return item.role === "master" && item.quant === "BF16" ? `${base} This is the full original, so you can make smaller copies later.` : base;
}

const PACK: Array<[RegExp, string]> = [
  [/vikidia/, "A small encyclopedia written for ages 8 to 13."],
  [/phet/, "Science and math to try for yourself, on the screen."],
  [/wikipedia_simple/, "Wikipedia in plain words and short sentences, with pictures."],
  [/bookdash/, "Picture books for young children."],
  [/crashcourse/, "Short video lessons in science, history and more, for teenagers."],
  [/khanacademy/, "Video lessons from early math to college. It doesn’t keep track of progress."],
  [/wikipedia_en_all_mini/, "The opening of every English Wikipedia article."],
  [/wikipedia_en_all_nopic/, "Every English Wikipedia article, without the pictures."],
  [/wikipedia_en_all_maxi/, "Every English Wikipedia article, with pictures."],
  [/nhs_medicines/, "What common medicines are for and how to take them. British names, so paracetamol is acetaminophen."],
  [/wikipedia_en_medicine|medline|mdwiki/, "Medical reference to look things up in. It does not replace a doctor."],
  [/wikivet/, "Veterinary reference for pets and farm animals. It does not replace a vet."],
  [/stackexchange_pets/, "Everyday questions about pets, answered by other owners."],
  [/wikivoyage/, "Travel guides for places all over the world."],
  [/ready_gov/, "What to do before, during and after an emergency."],
  [/ifixit/, "Step-by-step repair guides."],
  [/zimgit_food/, "Guides to preparing and keeping food."],
  [/usda_canning/, "How to can food at home, from the US Department of Agriculture."],
  [/zimgit_disaster/, "Guides for the days after a disaster."],
  [/zimgit_water/, "How to find, clean and store water."],
  [/lowtech|appropedia|energypedia/, "How to build and power things with less."],
  [/survivor_library/, "Older books on trades, farming and making things by hand."],
  [/stackoverflow/, "Years of programming questions and answers."],
  [/stackexchange/, "Questions and answers from people who know the subject."],
  [/gutenberg/, "Books from Project Gutenberg."],
  [/wiktionary/, "The full English Wiktionary."],
  [/libretexts/, "College textbooks."],
  [/wiki(books|source|quote|versity)/, "One of Wikipedia's sister libraries."],
  [/ted_all/, "TED talks on every topic."],
  [/osmnames/, "Place names, so map search works offline."],
  [/region-/, "Street maps for a place you chose."],
  [/devdocs|mdn|python|sqlite-doc|rust-docs|postgresql-docs|mankier|archlinux|owasp|openwrt|tldr|zeal/, "Documentation for programmers, on hand without a connection."],
];

const KIND: Record<string, string> = {
  zim: "Read it and search it with the network off.",
  dataset: "Text for training or testing models.",
  "git-mirror": "The full source code and its history.",
  pmtiles: "A map you can open with no connection.",
  "doc-bundle": "Official documentation.",
  docset: "Documentation for programmers.",
  dump: "A complete raw copy, to rebuild from.",
};

export function packPurpose(item: { id: string; kind: string }): string {
  return PACK.find(([pattern]) => pattern.test(item.id))?.[1] ?? KIND[item.kind] ?? "Read it with the network off.";
}

const PROGRAM: Array<[RegExp, string]> = [
  [/PrismML.*llama\.cpp/, "A llama.cpp build for ternary models"],
  [/llama\.cpp:bin/, "Runs almost any model on almost any computer"],
  [/ollama:bin/, "Runs models by name"],
  [/ComfyUI/, "Makes pictures and video"],
  [/stable-diffusion/, "Makes pictures on modest hardware"],
  [/whisper/, "Turns speech into text"],
  [/unsloth:app/, "Chat and training on the desktop"],
  [/vllm/, "Serves large models quickly"],
  [/sglang/, "Serves one model to many people"],
  [/ktransformers/, "Runs models larger than the graphics card"],
  [/kiwix/, "Reads and searches the library"],
  [/wheelhouse/, "Python packages, installed with no connection"],
  [/huggingface_hub/, "Tools for loading and converting models"],
];

export function programPurpose(item: { id: string; kind: string }): string {
  return PROGRAM.find(([pattern]) => pattern.test(item.id))?.[1] ?? (item.kind === "repo" || item.id.endsWith(":src") ? "Source code, to build it yourself" : "Runs the models you keep");
}

/** Catalog names carry file details. Plates show the short form, and lists keep the full one. */
export function shortName(name: string): string {
  const short = name
    .replace(/\s*\((?:BF16|FP8|FP16) (?:master|original)\)/i, " original")
    .replace(/\s*\([^)]*(?:safetensors|Ollama|Windows|macOS|kiwix-serve|phone build|input|pinned)[^)]*\)/gi, "")
    .replace(/\s*\+\s*(?:mmproj|MTP|Q8_0)\b/gi, "")
    .replace(/\bGGUF\b/g, "")
    .replace(/\b(?:UD-)?I?Q(\d)(?:_K)?(?:_[A-Z0-9]+)?\b/g, "Q$1")
    .replace(/-it\b/, "")
    .replace(/-A[\d.]+B\b/g, "")
    .replace(/ release b\d+ binaries| installers\b| source \+ .*$/g, "")
    .replace(/, (?:official HTML(?: zip)?|full site|English subject libraries|all English docsets)$/, "")
    .replace(/^Stack Exchange, other English sites$/, "Other Stack Exchange")
    .replace(/ \+ faster-whisper sources$/, "")
    .replace(/, LCC classes .*$/, " selection")
    .replace(/^Protomaps world, zoom 0.\d+$/, "World map")
    .replace(/^Protomaps planet basemap$/, "World map, full detail")
    .replace(/^OSMNames, top 100k places$/, "Place names")
    .replace(/^OSMNames planet gazetteer$/, "Place names, every one")
    .replace(/ \((?:zimgit|WikiMed-style)\)/, "")
    .replace(/ EN\b/, "")
    .replace(/, (?:with|no) images$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return short || name;
}
