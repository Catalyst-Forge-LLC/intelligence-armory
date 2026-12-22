/**
 * Point every download button at the installer for the version in the root package.json.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const siteDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(siteDir, '..', 'package.json'), 'utf8'));
const link = /\/releases\/download\/v[\d.]+\/Intelligence-Armory-Setup-\d+\.\d+\.\d+\.exe/g;
const current = `/releases/download/v${version}/Intelligence-Armory-Setup-${version}.exe`;
let count = 0;

function walk(dir) {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) {
			walk(path);
			continue;
		}
		if (!/\.(html|json|js|xml)$/.test(name)) continue;
		const text = readFileSync(path, 'utf8');
		const next = text.replace(link, () => {
			count += 1;
			return current;
		});
		if (next !== text) writeFileSync(path, next);
	}
}

walk(join(siteDir, 'build'));
if (count === 0) throw new Error('No download link found in the built site.');
console.log(`download: ${count} links to ${version}`);
