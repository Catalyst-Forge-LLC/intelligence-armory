# Intelligence Armory site

Public site for [Intelligence Armory](https://github.com/Catalyst-Forge-LLC/intelligence-armory), built with [FilePress](https://getfilepress.com) (`getfilepress` on npm). Same shape as the [ollanet](https://github.com/Catalyst-Forge-LLC/ollanet) site: FilePress pages, a Markdown docs mount, posts, and Cloudflare Pages config.

```bash
pnpm install       # repository root; also installs this package
pnpm site:dev      # docs build + FilePress preview
pnpm site:build    # → site/build (includes /docs mount)
```

`site` is a workspace package. One `pnpm install` at the repository root installs FilePress and wrangler with the rest of the repo. Do not install inside `site/` and do not keep a lockfile here. Root `pnpm dev` is still the armory UI on ports 5173 and 7788. It does not start this site.

Docs source: `docs/*.md` + `_nav.json`. FilePress mounts `docs/dist` at `/docs` via `paths` in `filepress.config.ts` (requires getfilepress **≥ 0.1.3**).

If [LocalSlip](https://www.npmjs.com/package/localslip) is installed, `pnpm site:dev` claims lease `intelligence-armory-site` on port **5231** (loopback). Do not pass `--port`.

Optional: edit `theme.css` next to `filepress.config.ts`.

`site/static/logo.png` is the engraved mark. `pnpm site:build` reads it and writes `favicon.png`, `favicon.svg`, and `apple-touch-icon.png` beside it. `site/static/og.png` is a designed share card, checked in, and the build leaves it alone. `design/logo/armory-mark.svg` is the vector source.

## Deploy (Cloudflare Pages)

**Use one pipeline only.** Dual deploys overwrite each other. Nothing here deploys on push. The GitHub workflow only checks that `pnpm build` succeeds, which is what evergreener's CI does for its site.

```bash
pnpm ship
# = pnpm build && wrangler pages deploy build --project-name=intelligence-armory --branch main
```

The download buttons point to the installer for the version in the root `package.json`; the build fills that in. Publish the GitHub release before `pnpm ship`, or the buttons lead nowhere.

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
| Root directory | repository root |
| Build command | `pnpm install --frozen-lockfile && pnpm site:build` |
| Output directory | `site/build` |
| Node | 20+ |

Pin `getfilepress` to a published `^0.1.3` or newer (a `link:` dependency will not resolve on Cloudflare Pages). This folder pins `^0.1.60`.

The public site is [intelligencearmory.com](https://intelligencearmory.com). `url` in `filepress.config.ts` is that origin, which FilePress uses for the canonical link, Open Graph URL, and sitemap. Redeploy with `pnpm site:deploy` after a build when the Pages project should pick up a new `site/build`.

The mark belongs at `site/static/logo.png` (this site) and `apps/web/static/logo.png` (the app favicon source). The headers draw it as inline SVG. Dropping the file in and rebuilding is enough. Do not point `logo` at it by hand.
