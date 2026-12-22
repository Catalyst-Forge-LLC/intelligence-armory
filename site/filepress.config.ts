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
		'Keep AI models, the apps that run them, a library and maps on a drive you own. All of it works with the network off. Free and open source for Windows, macOS and Linux.',
	tagline: 'Be ready for the day the internet is not there.',
	lede: 'AI models, the apps that run them, a library and maps, on a drive you own.',
	url: 'https://intelligencearmory.com',
	author: 'Catalyst Forge LLC',
	// Omitted logo defaults to /logo.png and the build expects the file.
	// Null keeps a text masthead until site/static/logo.png is added.
	logo: hasLogo ? '/logo.png?v=case1' : null,
	ogImage: hasLogo ? '/og.png?v=case1' : undefined,
	homePage: 'about',
	topics: [
		{ label: 'Guides', tag: 'guides' },
		{ label: 'Release notes', tag: 'releases' }
	],
	nav: [
		{ label: 'Home', href: '/' },
		{ label: 'What’s inside', href: '/inside' },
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
		preface: 'Another fine free tool made by',
		label: 'Catalyst Forge',
		href: 'https://catalystforge.com/tools/'
	},
	paths: [{ url: '/docs', dir: 'docs/dist' }]
});
