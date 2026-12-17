import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineFilepressConfig } from 'getfilepress';

const github = 'https://github.com/Catalyst-Forge-LLC/intelligence-armory';
const hasLogo = existsSync(fileURLToPath(new URL('./static/logo.png', import.meta.url)));

export default defineFilepressConfig({
	title: 'Intelligence Armory',
	description:
		'Store models, a reference library, and maps on a drive you name. Keep what fits. Leave the rest.',
	tagline: 'Keep models, reference, and maps on the drive.',
	lede: 'Models, a reference library, and maps. Sized to the drive.',
	url: 'https://intelligencearmory.com',
	author: 'Catalyst Forge LLC',
	// Omitted logo defaults to /logo.png and the build expects the file.
	// Null keeps a text masthead until site/static/logo.png is added.
	logo: hasLogo ? '/logo.png' : null,
	ogImage: hasLogo ? '/og.png' : undefined,
	homePage: 'about',
	topics: [
		{ label: 'Guides', tag: 'guides' },
		{ label: 'Release notes', tag: 'releases' }
	],
	nav: [
		{ label: 'Home', href: '/' },
		{ label: 'Docs', href: '/docs' },
		{ label: 'Posts', href: '/writing' },
		{ label: 'Install', href: '/install' },
		{ label: 'GitHub', href: github, icon: 'github' }
	],
	footerLinks: [
		{ label: 'GitHub', href: github, icon: 'github' },
		{ label: 'App facts', href: `${github}/blob/main/APP_FACTS.md` },
		{ label: 'Command facts', href: `${github}/blob/main/TOOL_FACTS.md` }
	],
	footerCredit: {
		preface: 'Built by',
		label: 'Catalyst Forge LLC',
		href: 'https://www.catalystforge.com'
	},
	paths: [{ url: '/docs', dir: 'docs/dist' }]
});
