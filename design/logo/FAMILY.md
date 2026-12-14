# Catalyst Forge mark language, and the Armory rack

Studied from the public Catalyst Forge tool sites and the Catalyst-Forge-LLC repos (December 2026). Evergreener is not in the public org or on [catalystforge.com/tools](https://catalystforge.com/tools). The family below is taken from the tools that are: BugSweeper, UXcalibur, Taskwatch, TemperPass, DocuPuncture, Gap Last, JJM, IngotVault, ClaimCheck, Smell Check, and the parent Catalyst Forge anvil.

## Shared language

The marketing PNGs (ollanet’s llama, ForgeTrail’s anvil render) are illustrations. The marks that actually ship as favicons and header logos are a tighter system:

- **Flat.** Two inks plus brass. No gradients, no shadows, no gloss. Light and dark are swaps of ink and paper, not a second illustration.
- **Few shapes.** A plate or a single object, built from rects and short strokes. BugSweeper’s header mark is a 32-grid rounded square (`rx` 4, stroke 1.7, `currentColor`) plus one brass gesture and one 3.3px square. UXcalibur’s `blade.svg` is a sword of thick strokes (`#173647`) with two brass grip lines (`#ecaa56`) and a paper fuller (`#fcfbf6`).
- **Stroke weight.** About 1.7 on a 32 grid, or a filled mass of 2 or more units on a 16 grid. Thinner than that disappears at favicon size. Joins are miter or square, not soft clip-art outlines.
- **Palette.** Warm near-black (`#12161c`, `#14120f`, `#1c1914`, `#173647`), paper (`#f4efe6`, `#fcfbf6`, `#e8edf4`), and one brass (`#d7a15a` on BugSweeper, `#ecaa56` on UXcalibur, `#e0b15a` in this app). Brass is the accent, not the whole drawing.
- **The square node.** BugSweeper puts a small square on the gesture. It is the point of judgment, not a dot and not a brain.
- **Wordmark beside the mark.** The icon does not contain the letters. The product name sits to the right in the UI sans, with a quieter second line (BugSweeper: “BugSweeper” / “local two-stage skeptic”; UXcalibur: “UXcalibur” and a tagline). Initials inside a box are the weak pattern this replaces.

## Three directions

1. **Rack** (`01-rack.svg`). Billets of different heights in a stand, brass square on the one you keep. First drawn inside the BugSweeper plate. The plate plus five shapes crowded the 16px favicon, so the final mark drops the extra frame and snaps to a 16-unit grid.
2. **Shield** (`02-shield.svg`). A flat shield with the same brass square for a boss. It reads at 16px, and it also reads as a home plate. IngotVault already owns the vault.
3. **Rail** (`03-rail.svg`). Three nodes on a bar, the middle one brass. At 16px the nodes and the bar close up into a dumbbell. That is the gym-weight pun, and it is the wrong kind of weight.

## The mark we kept

A rack: two posts and a shelf, three billets of different heights (the archive is not one size), and a brass square on the tallest (the weight this machine keeps). Cream `#f4efe6` and brass `#e0b15a` on `#14120f` for dark; ink `#1c1914` and brass `#8c6a32` (the app’s `--brass-dim`) on `#f3efe6` for light. The square is 2×2 on the 16 grid, so it is still there at 16px. The wordmark is Inter SemiBold, set beside the mark, not inside it.
