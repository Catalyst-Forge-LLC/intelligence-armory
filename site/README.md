# Intelligence Armory site

Public site for [Intelligence Armory](https://github.com/Catalyst-Forge-LLC/intelligence-armory), built with [FilePress](https://getfilepress.com) (`getfilepress` on npm). Same shape as the [ollanet](https://github.com/Catalyst-Forge-LLC/ollanet) site: FilePress pages, a Markdown docs mount, posts, and Cloudflare Pages config.

```bash
pnpm install
pnpm docs:build    # Markdown → docs/dist (sidebar shell)
pnpm dev           # docs build + FilePress preview
pnpm build         # → build/ (includes /docs mount)
```

From the repository root those are `pnpm site:dev` and `pnpm site:build`. Root `pnpm dev` is still the armory UI on ports 5173 and 7788. The armory workspace does not include this folder. `site/pnpm-workspace.yaml` makes `site/` its own workspace, so `pnpm install` here does not walk up into the armory and install getfilepress on the app.

Docs source: `docs/*.md` + `_nav.json`. FilePress mounts `docs/dist` at `/docs` via `paths` in `filepress.config.ts` (requires getfilepress **≥ 0.1.3**).

If [LocalSlip](https://www.npmjs.com/package/localslip) is installed, `pnpm dev` claims lease `intelligence-armory-site` on port **5231** (loopback). Do not pass `--port`.

Optional: edit `theme.css` next to `filepress.config.ts`.

`site/static/logo.png` is not in the tree. The home page keeps a marked placeholder until a realistic 3D hero exists. `design/logo/mark.png` is the rounded app-icon tile, not that file. The favicon is the flat rack.

## Deploy (Cloudflare Pages)

**Use one pipeline only.** Dual deploys overwrite each other. Nothing here deploys on push. The GitHub workflow only checks that `pnpm build` succeeds, which is what evergreener's CI does for its site.

```bash
pnpm ship
# = pnpm build && wrangler pages deploy build --project-name=intelligence-armory --branch main
```

From the app repository, `pnpm ship` and `pnpm site:deploy` run that same command.

### What the sibling sites do

| | ollanet | evergreener |
| --- | --- | --- |
| Host | Cloudflare Pages, static `build/` | Cloudflare Pages, static `build/` |
| Project name | `ollanet` | `evergreener` |
| Domain | [ollanet.dev](https://ollanet.dev), attached in the Cloudflare dashboard | [evergreener.dev](https://evergreener.dev), registered on Cloudflare |
| Pages project | Exists (the live site) | Not created yet, as of the evergreener `site/README.md` on 16 December 2026. Do not ship until it exists and the operator asks. |
| GitHub deploy workflow | None for the site. `publish.yml` is npm trusted publishing. | `ci.yml` runs `pnpm --dir site build`. It does not deploy. |

Git-connected Pages, if you choose that pipeline instead of `wrangler`:

| Setting | Value |
| --- | --- |
| Root directory | `site` |
| Build command | `pnpm install && pnpm build` |
| Output directory | `build` |
| Node | 20+ |

Pin `getfilepress` to a published `^0.1.3` or newer (a `link:` dependency will not resolve on Cloudflare Pages). This folder pins `^0.1.60`.

### What you need to do before this site is public

No domain is named in this repository, and Intelligence Armory is not on [catalystforge.com/tools](https://catalystforge.com/tools/). `url` in `filepress.config.ts` is the GitHub repository until you replace it.

1. Create a Cloudflare Pages project named `intelligence-armory` (or change `project-name` and `wrangler.jsonc` to the name you actually create).
2. Register the hostname you want and attach it to that project. ollanet uses `ollanet.dev`. evergreener uses `evergreener.dev`. This repo does not pick one for you.
3. Set `url` in `filepress.config.ts` to `https://` that hostname, then rebuild so canonical links match.
4. On a machine that has run `wrangler login`, run `pnpm site:deploy` from the repository root. Do not run it from CI, and do not run it until the project exists.

Add `site/static/logo.png` when the 3D hero is ready, and set `logo` to `/logo.png`.
