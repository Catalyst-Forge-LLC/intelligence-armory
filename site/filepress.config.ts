import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defineFilepressConfig } from 'getfilepress';

const github = 'https://github.com/Catalyst-Forge-LLC/intelligence-armory';

function repoRoot(start: string): string {
	let dir = start;
	for (let i = 0; i < 12; i += 1) {
		if (existsSync(join(dir, 'site', 'filepress.config.ts'))) return dir;
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return start;
}

// FilePress runs this file from its own package, so cwd is not site/.
const hasLogo = existsSync(join(repoRoot(process.cwd()), 'site', 'static', 'logo.png'));

export default defineFilepressConfig({
	title: 'Intelligence Armory',
	description:
		'A local archive of models, the programs that run them, and a reference library with maps. You choose where it lives.',
	tagline: 'Models, books, and maps. Yours when the network is not.',
	lede: 'A local archive of models, books, and maps. You choose where it lives. The plan keeps what fits.',
	url: 'https://intelligencearmory.com',
	author: 'Catalyst Forge LLC',
	// Omitted logo defaults to /logo.png and the build expects the file.
	// Null keeps a text masthead until site/static/logo.png is added.
	logo: hasLogo ? '/logo.png?v=428bbdb2' : null,
	ogImage: hasLogo ? '/og.png?v=428bbdb2' : undefined,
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
