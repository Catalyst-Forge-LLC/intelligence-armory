# Downloads

| Command | Writes to `release/` | Runs on |
| --- | --- | --- |
| `pnpm package:windows` | `Intelligence-Armory-Setup-<version>.exe` | Any system with NSIS 3 |
| `pnpm package:linux` | `…-linux-x64.deb` and `…-linux-x64.tar.gz` | Linux with `dpkg-deb` |
| `pnpm package:mac [arm64\|x64]` | `…-mac-apple.dmg` or `…-mac-intel.dmg` | A Mac |

Each holds its own Node, one bundled program file and the built pages, from `scripts/package-app.mjs`. `scripts/smoke-app.mjs` starts a finished app on a clean home folder and checks that it works.

## Publishing

1. Raise the version in the root `package.json`, the four workspace ones, and `packages/core/src/version.ts`. A test checks that they match.
2. Optional: on GitHub, open **Actions**, choose **Release**, and press **Run workflow**. It builds and tests everything and publishes nothing. The files are at the bottom of the run.
3. Push a tag such as `v1.0.3`. The same workflow builds everything and drafts a release.
4. Try the files, then publish the draft.
5. `pnpm ship` for the site. Its download buttons follow the version, so publish the release first.

## Signing the Mac app

Without an Apple Developer account the app has only a local signature, and macOS makes people approve it in System Settings. With an account:

1. Create a **Developer ID Application** certificate and install it on the Mac that builds.
2. Save a notary login once: `xcrun notarytool store-credentials armory`.
3. Build with `MAC_SIGN_IDENTITY="Developer ID Application: … (TEAMID)" MAC_NOTARY_PROFILE=armory pnpm package:mac`.

To do that on GitHub, the certificate and login go in repository secrets, with a step that adds them to the runner's keychain before the build. That path has not been run yet. Then take the approval steps off the install page.
