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
		'A free, open-source local app for an archive you can run: models, the programs that launch them, Wikipedia, books, and maps. Start a model, search the books, and use Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client. Windows, macOS, and Linux.',
	tagline: 'Models, books, and maps. Yours when the network is not.',
	lede: 'A local archive of AI models, books, and maps. Run the models and search the books on this computer. Size it to the drive you have, from a 32 GB stick to an 8 TB disk.',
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
