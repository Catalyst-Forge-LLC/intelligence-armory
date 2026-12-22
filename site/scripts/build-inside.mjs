/**
 * Writes pages/inside.md from the app's own catalogs, so the page lists what
 * people can really download, at its real size. Not checked in: every build
 * makes it again.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(site, '..');
const { transformSync } = createRequire(join(repo, 'package.json'))('esbuild');
const read = (file) => readFileSync(join(repo, file), 'utf8');
/** The same words the app uses. */
const { packPurpose, programPurpose, shortName } = await import(
	`data:text/javascript;base64,${Buffer.from(transformSync(read('apps/web/src/lib/purpose.ts'), { loader: 'ts', format: 'esm' }).code).toString('base64')}`
);
const packs = JSON.parse(read('packages/core/data/packs.json')).items;
const catalog = JSON.parse(read('packages/core/data/catalog.json')).items;

const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '’');
function bytes(value) {
	if (value >= 999.5e9) return `${(value / 1e12).toFixed(1)} TB`;
	if (value >= 9.95e9) return `${Math.round(value / 1e9)} GB`;
	if (value >= 1e9) return `${(value / 1e9).toFixed(1)} GB`;
	return `${Math.max(1, Math.round(value / 1e6))} MB`;
}
/** Said better here than the app's one line for a whole family of books. */
const SAID = {
	'zim:gutenberg_en_lcc_pr_ps_q': ['Project Gutenberg, a selection', 'English and American literature, and science.'],
	'zim:gutenberg_en_all': ['Project Gutenberg, all of it', 'Every English book it has.'],
	'dump:gutenberg-main': ['Project Gutenberg, the originals', 'The main collection, as its own files.'],
	'zim:wikibooks_en_all_nopic': ['Wikibooks', 'Open textbooks and manuals.'],
	'zim:wikisource_en_all_nopic': ['Wikisource', 'Old books, speeches and documents.'],
	'zim:wikiquote_en_all_nopic': ['Wikiquote', 'Who said what, and where.'],
	'zim:wikiversity_en_all_nopic': ['Wikiversity', 'Courses and lessons.'],
	'zim:appropedia': ['Appropedia', 'How to build and make things with less.'],
	'zim:energypedia': ['energypedia', 'Power, cooking and light without a grid.'],
	'zim:lowtech_solar': ['Low-tech Magazine', 'Simple technology that lasts.'],
	'zim:mdwiki_en_all_maxi': ['mdwiki', 'Clinical reference, with pictures. It does not replace a doctor.'],
	'zim:medlineplus': ['MedlinePlus', 'Health topics in plain words. It does not replace a doctor.'],
	'zim:wikipedia_en_medicine_nopic': ['Wikipedia Medicine', 'Every medical article. It does not replace a doctor.'],
	'zim:stackexchange_math': ['Mathematics Stack Exchange', 'Math questions, worked through.'],
	'zim:stackexchange_electronics': ['Electrical Engineering Stack Exchange', 'Circuits, wiring and repair.'],
	'zim:stackexchange_stats': ['Cross Validated', 'Statistics questions and answers.'],
	'zim:stackexchange_other': ['Other Stack Exchange', 'More than 170 more sites: gardening, home repair, cooking, cars, ham radio.'],
	'pmtiles:protomaps-world-z8': ['World map', 'Countries, cities and main roads.'],
	'pmtiles:protomaps-world-z10': ['World map, closer', 'Towns and smaller roads.'],
	'pmtiles:protomaps-planet': ['World map, full detail', 'Every street, everywhere.'],
	'dataset:osmnames-housenumbers': ['House numbers', 'Finds an address on the map.'],
	'dump:osm-planet': ['OpenStreetMap, the originals', 'The data every map here is made from.'],
};
const row = (name, note, amount) => `<li><b>${esc(name)}</b>${note ? `<span>${esc(note)}</span>` : ''}<i>${esc(amount)}</i></li>`;
const fold = (title, rows) => `<details class="fold"><summary>${esc(title)} (${rows.length})</summary>${list(rows)}</details>`;
const list = (rows) => `<ul class="stock">${rows.join('')}</ul>`;

// Library
const TIERS = ['K0', 'K1', 'K2', 'K3'];
const SIZES = [
	{ id: 'pocket', name: 'Pocket', about: 'Fits a 64 GB stick. Enough to look most things up.' },
	{ id: 'practical', name: 'Practical', about: 'For working and learning with no internet for a good while.' },
	{ id: 'deep', name: 'Deep', about: 'Whole libraries, with the pictures.' },
	{ id: 'archive', name: 'Archive', about: 'For keeping the big public collections themselves.' },
];
const CODE = /devdocs|mdn|python|sqlite|rust|postgres|mankier|archlinux|owasp|openwrt|tldr|zeal|stackoverflow|superuser|askubuntu|serverfault|_unix|_dba|go-src|^git:/;
const groupOf = (item) => (item.kind === 'pmtiles' || /osm/.test(item.id) ? 'Maps' : item.kind === 'dataset' ? 'Text for training models' : CODE.test(item.id) ? 'For programmers' : 'To read and look things up');
const GROUPS = ['To read and look things up', 'Maps', 'For programmers', 'Text for training models'];

/** What a size holds. A larger edition takes the place of the smaller one. */
function chosen(tier) {
	const all = packs.filter((item) => TIERS.indexOf(item.tier) <= tier);
	const replaced = new Set(all.map((item) => item.supersedes).filter(Boolean));
	return all.filter((item) => !replaced.has(item.id));
}
const library = SIZES.map((size, tier) => {
	const now = chosen(tier);
	const before = new Set(tier === 0 ? [] : chosen(tier - 1).map((item) => item.id));
	const fresh = now.filter((item) => !before.has(item.id));
	const total = now.reduce((sum, item) => sum + item.bytes, 0);
	const blocks = GROUPS.flatMap((group) => {
		const items = fresh.filter((item) => groupOf(item) === group);
		if (items.length === 0) return [];
		const technical = group === 'For programmers' || group === 'Text for training models';
		const rows = items.map((item) => row(SAID[item.id]?.[0] ?? shortName(item.name), technical ? '' : (SAID[item.id]?.[1] ?? packPurpose(item)), bytes(item.bytes)));
		return technical ? [fold(group, rows)] : [`<p class="sub">${group}</p>`, list(rows)];
	});
	return { ...size, total, html: `<h3 id="${size.id}">${size.name}, ${bytes(total)}</h3>\n<p>${size.about}${tier === 0 ? '' : ` Everything in ${SIZES[tier - 1].name}, plus:`}</p>\n${blocks.join('\n')}` };
});

// Models
const JOBS = [
	['Ask and write', ['general-llm', 'compact']],
	['Write code', ['coding']],
	['Read pictures, scans and pages', ['vision-ocr']],
	['Hear and speak', ['speech']],
	['Make pictures', ['image-gen']],
	['Make video', ['video-gen']],
	['Make music', ['music']],
	['Small enough for a stick', ['go-bag']],
	['For very large computers', ['frontier-llm']],
];
function modelName(item) {
	const plain = shortName(item.name).replace(/\s*\([^)]*\)/g, '').replace(/\s+(?:UD-)?I?Q\d.*$/, '').replace(/\s*\+.*$/, '').replace(/\s+(?:MLX|ternary|original).*$/, '').replace(/:/, '-').trim();
	return plain;
}
const models = JOBS.map(([title, categories]) => {
	const families = new Map();
	for (const item of catalog) {
		if (!categories.includes(item.category) || item.kind !== 'model' || item.role === 'note') continue;
		const held = families.get(item.family);
		// The copy that needs the least is the one most people would run.
		if (!held || item.bytes < held.bytes) families.set(item.family, item);
	}
	const items = [...families.values()].sort((a, b) => a.bytes - b.bytes);
	const rows = items.map((item) => row(modelName(item), `Wants about ${item.memory_gb.comfortable >= 999 ? `${(item.memory_gb.comfortable / 1000).toFixed(1)} TB` : `${Math.ceil(item.memory_gb.comfortable)} GB`} of memory`, bytes(item.bytes)));
	return title.startsWith('For very large') ? fold(title, rows) : `<h3>${title}</h3>\n${list(rows)}`;
});

// Apps
const seen = new Set();
const apps = catalog.filter((item) => item.category === 'runtime' && !/Source code/.test(programPurpose(item))).flatMap((item) => {
	const name = shortName(item.name).replace(/\s+(?:source|sources|fork|release|installers|\+|\().*$/i, '').replace(/^Offline Python wheelhouse.*/, 'Python packages').replace(/^Hugging Face stack$/, 'Hugging Face tools');
	if (seen.has(name)) return [];
	seen.add(name);
	return [row(name, programPurpose(item), bytes(item.bytes))];
});

const page = `---
title: What’s inside
description: Every model, book, map and app you can keep in Intelligence Armory, with its size.
order: 2
---

<div class="ia-inside">
<p>Nothing here comes with the app. You choose what to keep, and it downloads once. In the app, <b>Pack</b> chooses for you, and <b>Planner</b> lets you pick one by one.</p>
<nav class="jump" aria-label="On this page"><a href="#models">Models</a><a href="#library">Library</a><a href="#maps">Maps</a><a href="#apps">Apps</a><a href="#tools">Your own tools</a><a href="#papers">Your papers</a></nav>

<h2 id="models">Models</h2>
<p>A model is what answers you, writes with you, or reads and hears for you. Bigger ones know more and want a bigger computer. <b>Pack</b> looks at yours and picks one that suits it. The size shown is the smallest copy of each.</p>
${models.join('\n')}

<h2 id="library">Library</h2>
<p>Four sizes, and each one includes the one before it. Sizes are what you’d download. When a size brings a bigger edition of a book, it takes the place of the smaller one.</p>
<nav class="jump" aria-label="Library sizes">${library.map((size) => `<a href="#${size.id}">${size.name}, ${bytes(size.total)}</a>`).join('')}</nav>
${library.map((size) => size.html).join('\n')}

<h2 id="maps">Maps</h2>
<p>Pocket has a map of the world and the names of the largest places. Practical gets closer and can find streets. For every street where you live or travel, add that place by name, from a single state to a whole country.</p>
<p>You can look around and search for a place with no connection. <a href="/docs/maps">How the maps work</a></p>

<h2 id="apps">Apps</h2>
<p>Models and books need programs to open them. The app fetches the ones it uses by itself. These others are here to keep too, in case their websites aren’t.</p>
${list(apps)}

<h2 id="tools">Your own tools</h2>
<p>Already use Open WebUI, LM Studio or another app that works with local models? Point it at the armory and it can use the models and look things up in the books. If you have Ollama, its models show up in <b>Ask</b> without any setup.</p>
<p><a href="/docs/run">Connect your own tools</a></p>

<h2 id="papers">Your papers</h2>
<p>The one part nobody else can pack for you: prescriptions, insurance, vet records, the car title, who to call. They stay on your drive, and only the computer they’re on can open them through the app. <a href="/docs/papers">How papers work</a></p>

<p class="get"><a class="btn yellow" href="/install">Get Intelligence Armory</a></p>
</div>
`;
writeFileSync(join(site, 'pages', 'inside.md'), page);
console.log(`inside: ${catalog.length} catalog entries, ${packs.length} packs, ${library.map((size) => `${size.name} ${size.total}`).join(', ')}`);
