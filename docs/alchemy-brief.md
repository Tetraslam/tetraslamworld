# brief — /alchemy

## the product
an interactive falling-sand, fluid dynamics, thermodynamics, electricity, optics, and living-ecology laboratory at `tetraslam.world/alchemy`, compiled from one zero-`unsafe` blood engine to webassembly (<200 kb gzipped) and a 240+ fps native harness. visitors come to pour matter, fire lasers through prisms, strike lightning arcs, watch chemistry and living ecosystems unfold, inspect physical fields through six scientific lenses, and share deterministic seeded replays.

## the feeling
tactile, luminous, unhurried. it should feel like an antique-yet-modern optical and chemical bench laid onto tetraslam.world's botanical paper — quiet around the edges so the live 512×320 vessel is unmistakably alive at the center.

## direction
a deliberate blend of **illustrated serif** (tetraslam.world's paper-and-ink host shell), **native material** (the live simulation vessel leads immediately from frame zero, never gated behind a modal or marketing pitch), and **braun / museum specimen instrument** (tactile detent dials, etched hairline scales, numbered specimen swatches, tabular monospace readouts, zero generic dark-devtool chrome).

references and principles taken (zero signature moves copied):
- **tetraslam.world** (`/`, `/rob`, `/pixels`): warm white paper (`#fff` / `#f7f7f2`) and nocturnal slate (`#171e20` / `#20292b`), botanical green (`--rose`) and terracotta (`--rose-deep`) accents, georgia serif headings, iosevka tabular monospace readouts, restrained horizontal rules.
- **braun et55 / teenage engineering tp-7 & field instruments**: every control earns its footprint; rotary detents and physical state switches communicate value by angle and tactile feedback instead of floating tooltips or cluttered sliders.
- **ernst haeckel / natural history specimen plates & ghostty's native medium**: the live physics vessel sits inside a clean specimen border as the undeniable hero; materials read like cataloged mineral and botanical specimens with crisp swatch chips and live microscopic telemetry under the cursor.

## primary sources
- `tetraslam.world/src/app/paper.css`, `themes.css`, `rob/rob.module.css`, `pixels/page.tsx`: semantic CSS variables, light/dark token parity, single-line editorial header, zero layout shift.
- `tetrastack/directions/native-material.md`: live artifact immediately running above the fold on arrival.
- `tetrastack/directions/braun-functionalism.md`: calm off-white/slate surfaces, single signal accent, zero redundant labels.
- `tetrastack/directions/museum-archive.md`: specimen catalog indexing, calm tabular telemetry, specimen legend under cursor.
- `tetrastack/taste.md` (`@kitlangton/knobs` / tactile instruments): physical rotary dials with pointer-drag + wheel + arrow-key precision and audible/visual detents.

## identity
- **palette**: inherits `tetraslam.world`'s exact semantic tokens in both light and dark themes (`--background`, `--surface`, `--foreground`, `--muted-foreground`, `--rose`, `--rose-deep`, `--border`, `--hairline`). terracotta (`--rose-deep`) marks the active tool, active lens, and live recording/energy state; botanical green (`--rose`) marks settled controls and living ecology telemetry. inside the simulation vessel, a deep archival darkroom slate (`#121719` in dark, `#191e1d` in light — or warm mineral stone vignette) gives lasers, caustics, blackbody fire, prism dispersion, and glowing fireflies museum-grade contrast in both themes without breaking the paper page around it.
- **type**: georgia serif for the page title, scene titles, and specimen descriptions; `--font-iosevka` monospace with `font-variant-numeric: tabular-nums` for temperature (K / °C), pressure, voltage, FPS, tick counter, seed, and material IDs.
- **shape**: crisp `2px` (`--radius`) corners, `1px solid var(--border)` hairlines, recessed vessel frame with subtle inner shadow, compact instrument strip directly attached below/beside the canvas so the viewport never feels cramped.
- **texture and shaders**: pure WebGL2 presentation of the Blood WASM RGBA framebuffer with optional subtle optical bloom & crisp pixel-perfect scaling (`nearest` with high-DPI framing, zero blurry bilinear smear). zero decorative animations outside the vessel.
- **motion**: simulation runs at locked 60–120 FPS; UI transitions use tetraslam.world's `--settle` curve (`180ms–240ms`), reduced-motion disables UI transitions and respects user pause/step control.
- **voice**: `voices/discord.md` / tetraslam.world lowercase personal voice — concise, direct, honest, zero marketing superlatives, zero emojis.

## hierarchy
1. **first (hero)**: the live 512×320 simulation vessel running *alchemist's crucible* immediately on arrival, flanked by a quiet top bar (scene selector, play/pause/step, lens selector, audio toggle, fps/tick readout) and live cursor probe (material, temp, pressure, voltage, light).
2. **second (tactile bench)**: directly beneath/beside the vessel — tactile detent dials (brush radius, sim rate, ambient temp, sun intensity), tool selector (pour, spray, erase, heat, cool, arc, vortex), and the 120-material specimen tray grouped by 10 physical families with instant `/` search and keyboard number/letter bindings.
3. **recedes (on demand)**: deterministic replay & shareable URL controls, verification/engine specs disclosure (WASM size, Blood zero-`unsafe` stats, `std.Tape` & `pkg/verify` badges, keyboard shortcuts sheet).

## not parc
closest existing route on this site is `/pixels`. three concrete differences:
1. `/pixels` is a quiet 32×32 shared static mosaic with 10 flat pigments; `/alchemy` is a full-bleed 512×320 real-time multi-physics vessel running 120 interacting materials compiled from pure Blood WASM.
2. `/alchemy` introduces tactile physical bench instruments (rotary detent dials, six scientific optical/thermal/electrical lenses, live microscopic cursor probe, procedural WebAudio foley) calibrated to Braun/specimen clarity while staying 100% inside `tetraslam.world`'s paper-and-ink token system.
3. `/alchemy` pairs live experimentation with deterministic seeded replay, 12 curated alchemical scenes, and verifiable Blood invariants — functioning simultaneously as a toy, a scientific instrument, and a language-engineering showcase.
