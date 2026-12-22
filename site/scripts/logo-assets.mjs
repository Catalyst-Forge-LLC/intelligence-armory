/**
 * Derive favicon and apple-touch images from site/static/logo.png.
 * og.png is its own designed picture and is not generated here.
 * The master is part of the repo. A production build fails if it is missing
 * so the site never ships without its icon.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const siteDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const staticDir = join(siteDir, 'static');
const logoPath = join(staticDir, 'logo.png');

const bg = { r: 0x26, g: 0x2b, b: 0x30, alpha: 1 };

if (!existsSync(logoPath)) {
	console.error('logo: site/static/logo.png is required. Add the 1024px PNG and run site:build again.');
	process.exit(1);
}

async function square(size, file) {
	await sharp(logoPath)
		.resize(size, size, { fit: 'contain', background: bg })
		.png()
		.toFile(file);
}

await square(16, join(staticDir, 'favicon-16.png'));
await square(32, join(staticDir, 'favicon-32.png'));
await square(32, join(staticDir, 'favicon.png'));
await square(180, join(staticDir, 'apple-touch-icon.png'));
await square(512, join(staticDir, 'icon-512.png'));
await sharp(logoPath).webp({ quality: 92 }).toFile(join(staticDir, 'logo.webp'));

const favicon32 = await sharp(logoPath)
	.resize(32, 32, { fit: 'contain', background: bg })
	.png()
	.toBuffer();
const href = `data:image/png;base64,${favicon32.toString('base64')}`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" role="img" aria-label="Intelligence Armory">
  <image href="${href}" width="32" height="32"/>
</svg>
`;
writeFileSync(join(staticDir, 'favicon.svg'), svg);

console.log('logo: wrote favicon and apple-touch from site/static/logo.png');
