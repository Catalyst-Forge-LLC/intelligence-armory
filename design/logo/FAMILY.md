# Catalyst Forge logo family, and the Armory rack

The flat favicon glyphs (BugSweeper’s chevron, UXcalibur’s `blade.svg`, the first Armory rack) are a separate, smaller system. The logos on [catalystforge.com/tools](https://catalystforge.com/tools) and each tool’s `logo.png` are rendered objects.

## What the rendered logos share

Downloaded December 2026 from the tool sites and from `catalystforge.com/media/projects/`.

- **Rendering.** 3D product render. A soft key from the upper left, specular highlights on metal and glass, and a soft contact shadow. Materials are specific: brushed and polished steel, brass, oak, glass, fur. ForgeTrail’s anvil, Finetuna’s chrome fish, LocalHelm’s wheel, Smell Check’s bottle, DocuPuncture’s needles, and ollanet’s llama are all in this treatment.
- **Composition.** One literal object, centered, filling the frame. A second idea is built into the object when it appears at all: circuits along the tuna, nodes behind the llama, sparks off the anvil. The name is not inside the object, except ForgeTrail, which sets a wordmark under the render.
- **Framing.** A square master, usually 720–1024 px. The field is empty or white (LocalHelm 720, Smell Check 1024, DocuPuncture 1024, ollanet 1024) or solid black (ForgeTrail 768, HaulOut 768, GUI4CLI 886). Finetuna is a wide black banner, 1774×887. IngotVault is the rounded app-icon tile, 320 px. UXcalibur’s social card stays flat. BugSweeper has no rendered hero, only the flat favicon.
- **Palette.** The object’s own materials, plus one warm accent: brass, an orange spark, orange nodes. The field is black or empty.
- **File.** 8-bit PNG. RGBA when the background is transparent, RGB when it is black. Favicons are separate 48–64 px PNGs. The sites do not ship a WebP master. Armory’s master is a 1024 PNG plus a WebP of the same image, because both were asked for.

## Variations

1. **Cutout** (`01-cutout.png`). Oak and steel rack, three metal billets, white field. This is the LocalHelm / DocuPuncture product shot. The white field does not sit on the dark app.
2. **Forged** (`02-forged.png`). The one in use. Black field, machined rack, brass center billet, a few forge sparks. Same black-field metal render as ForgeTrail and Finetuna, without a wordmark baked in.
3. **Tile** (`03-tile.png`). Rounded steel badge, like IngotVault, with the rack inside. The weights get small once the frame takes the square.

The flat 16-grid rack remains `favicon.svg`, linked after the PNG icons, as the scalable fallback.
