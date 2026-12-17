/**
 * Derive favicon, apple-touch, and Open Graph images from site/static/logo.png.
 * A missing master is not an error: the committed fallback icons stay put.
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
<figure class="value-proof hero-mark"><img src="/logo.png" alt="" width="320" height="320" /></figure>
<!-- hero-logo:end -->`;

const withoutLogo = `<!-- hero-logo:start -->
<figure class="value-proof hero-mark is-missing"><figcaption class="hero-missing"><p class="placeholder-kicker">Logo not in place</p><p>Put the picture at <code>site/static/logo.png</code> and rebuild. The build makes the small icons and the share image from that file.</p></figcaption></figure>
<!-- hero-logo:end -->`;

function syncHero(present) {
	const next = present ? withLogo : withoutLogo;
	const page = readFileSync(aboutPath, 'utf8');
	const updated = page.replace(/<!-- hero-logo:start -->[\s\S]*?<!-- hero-logo:end -->/, next);
	if (updated !== page) writeFileSync(aboutPath, updated);
}

const bg = { r: 0x12, g: 0x11, b: 0x0e, alpha: 1 };

if (!existsSync(logoPath)) {
	syncHero(false);
	console.log('logo: site/static/logo.png is absent; leaving the fallback icons');
	process.exit(0);
}

syncHero(true);

async function square(size, file) {
	await sharp(logoPath)
		.resize(size, size, { fit: 'contain', background: bg })
		.png()
		.toFile(file);
}

await square(32, join(staticDir, 'favicon.png'));
await square(180, join(staticDir, 'apple-touch-icon.png'));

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
