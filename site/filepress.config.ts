import { defineFilepressConfig } from 'getfilepress';

const github = 'https://github.com/Catalyst-Forge-LLC/intelligence-armory';

export default defineFilepressConfig({
	title: 'Intelligence Armory',
	description:
		'A local, offline-first archive of open-weights models, the runtimes that run them, and the knowledge packs that sit beside them. Sized to a drive, up to an 8 TB plan.',
	tagline: 'Find what matters. Then forge it.',
	lede: 'Models, runtimes, and knowledge packs on a drive you control',
	// No public domain is registered for this project. The canonical URL stays
	// the repository until a Cloudflare Pages hostname is attached. Do not invent one.
	url: github,
	author: 'Catalyst Forge LLC',
	// Header logo stays empty until site/static/logo.png is a realistic 3D
	// product render (one object, soft key, contact shadow), the same kind of
	// file ollanet keeps at site/static/logo.png. design/logo/mark.png is the
	// rounded app-icon tile. It is not that hero. The flat rack is the favicon.
	logo: null,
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
		{ label: 'See the rest of the Catalyst Forge shelf.', href: 'https://catalystforge.com/tools/' },
		{ label: 'GitHub', href: github, icon: 'github' },
		{ label: 'AppFacts', href: `${github}/blob/main/APP_FACTS.md` },
		{ label: 'ToolFacts', href: `${github}/blob/main/TOOL_FACTS.md` }
	],
	paths: [{ url: '/docs', dir: 'docs/dist' }]
});
