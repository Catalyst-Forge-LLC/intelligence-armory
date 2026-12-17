/**
 * Copy the shared lockup into the site, then tag built HTML so the header uses it.
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const siteDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(siteDir, '..', 'design', 'brand', 'ia-lockup.js');
const dest = join(siteDir, 'static', 'ia-lockup.js');
mkdirSync(dirname(dest), { recursive: true });
copyFileSync(source, dest);

if (!process.argv.includes('--html')) process.exit(0);

const buildDir = join(siteDir, 'build');
const tag = '<script src="/ia-lockup.js" defer></script>';

function walk(dir) {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) {
			walk(path);
			continue;
		}
		if (!name.endsWith('.html')) continue;
		const html = readFileSync(path, 'utf8');
		if (html.includes('/ia-lockup.js') || !html.includes('</body>')) continue;
		writeFileSync(path, html.replace('</body>', `${tag}</body>`));
	}
}

walk(buildDir);
console.log('lockup: tagged site HTML');
