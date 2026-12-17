/**
 * Favicon sizes for the app, from apps/web/static/logo.png.
 * A missing file is not an error. The committed icons stay as they are.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const staticDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'static');
const logoPath = join(staticDir, 'logo.png');

if (!existsSync(logoPath)) {
	console.log('logo: apps/web/static/logo.png is absent; leaving the current icons');
	process.exit(0);
}

async function square(size, file) {
	await sharp(logoPath).resize(size, size, { fit: 'cover', position: 'centre' }).png().toFile(file);
}

await square(16, join(staticDir, 'favicon-16.png'));
await square(32, join(staticDir, 'favicon-32.png'));
await square(180, join(staticDir, 'apple-touch-icon.png'));
await square(512, join(staticDir, 'icon-512.png'));
await sharp(logoPath).webp({ lossless: true }).toFile(join(staticDir, 'logo.webp'));

const favicon32 = await sharp(logoPath).resize(32, 32, { fit: 'cover', position: 'centre' }).png().toBuffer();
const href = `data:image/png;base64,${favicon32.toString('base64')}`;
writeFileSync(
	join(staticDir, 'favicon.svg'),
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" role="img" aria-label="Intelligence Armory">
  <image href="${href}" width="32" height="32"/>
</svg>
`,
);

console.log('logo: wrote app favicons from apps/web/static/logo.png');
