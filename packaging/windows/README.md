# Windows download

```bash
pnpm package:windows
```

This writes `release/Intelligence-Armory-Setup-<version>.exe` and its `.sha256`. The version comes from the root `package.json`. It runs on Windows, macOS, or Linux, and needs [NSIS 3](https://nsis.sourceforge.io) for the last step (`apt install nsis`, `brew install makensis`, or the Windows installer).

The app folder holds its own `node.exe`, one bundled program file, and the built pages. Node and the `sqlite-vec` library come from the npm registry and are checked against pinned checksums in `scripts/package-app.mjs`.

The installer is per-user and asks for no administrator. Uninstalling removes the app and leaves every armory alone.

## Signing

The file is not signed, so Windows SmartScreen warns the first people who open it. To sign it, get a code-signing certificate and sign both `Intelligence Armory.exe`, before the installer is built, and the finished Setup file.
