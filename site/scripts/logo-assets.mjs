/**
 * Derive favicon, apple-touch, and Open Graph images from site/static/logo.png.
 * The master is part of the repo. A production build fails if it is missing
 * so the site never ships the developer placeholder.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const siteDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const staticDir = join(siteDir, 'static');
const logoPath = join(staticDir, 'logo.png');
const aboutPath = join(siteDir, 'pages', 'about.md');

const withLogo = `<!-- hero-logo:start -->
<figure class="value-proof hero-mark"><img src="/logo.png?v=428bbdb2" alt="" width="320" height="320" /></figure>
<!-- hero-logo:end -->`;

function syncHero() {
	const page = readFileSync(aboutPath, 'utf8');
	const updated = page.replace(/<!-- hero-logo:start -->[\s\S]*?<!-- hero-logo:end -->/, withLogo);
	if (updated !== page) writeFileSync(aboutPath, updated);
}

const bg = { r: 0x12, g: 0x11, b: 0x0e, alpha: 1 };

if (!existsSync(logoPath)) {
	console.error('logo: site/static/logo.png is required. Add the 1024px PNG and run site:build again.');
	process.exit(1);
}

syncHero();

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
await sharp(logoPath).webp({ lossless: true }).toFile(join(staticDir, 'logo.webp'));

const mark = await sharp(logoPath)
	.resize(520, 520, { fit: 'contain', background: bg })
	.png()
	.toBuffer();

await sharp({
	create: { width: 1200, height: 630, channels: 4, background: bg }
})
	.composite([{ input: mark, gravity: 'centre' }])
	.png()
	.toFile(join(staticDir, 'og.png'));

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

console.log('logo: wrote favicon, apple-touch, and og from site/static/logo.png');
