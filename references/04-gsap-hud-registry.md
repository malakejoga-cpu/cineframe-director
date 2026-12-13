# Stage 4 Reference — HyperFrames Registry Blocks, GSAP Choreography & 3D HUD Layer

Load this manual **only during Stage 4**. Never ask the agent to hand-code complex 2D charts, maps, lower-thirds, transitions, or grain shaders from scratch when a tested registry block exists.

---

## 1. Registry-First Rule (`/hyperframes-registry` + `CineFrameRegistry`)

### Option A — HyperFrames Official Registry (~450 Blocks, Node CLI)
When authoring with the HyperFrames CLI (`npx hyperframes`), query and add blocks directly from `hyperframes-registry`:
```bash
npx hyperframes catalog                    # Browse ~450 ready-made blocks & components
npx hyperframes add data-chart             # Animated bar/line/area data visualizations
npx hyperframes add world-map              # Geospatial map & location callout sub-compositions
npx hyperframes add captions               # Word-synced kinetic subtitle blocks
npx hyperframes add shimmer-sweep          # Title & transition polish components
```
Embed standalone registry blocks as sub-compositions (`data-composition-src="compositions/data-chart.html"`).

### Option B — Built-In Zero-Install `CineFrameRegistry` (`engine/cineframe-registry.js`)
For zero-install deterministic rendering on top of 3D WebGL scenes, invoke `CineFrameRegistry` blocks inside `stage.onHud(function (hud, t, stage) { ... })` instead of raw `<canvas>` path math.

> **Phrase-Anchored Timing Law (`engine/cineframe-cue.js`):** Always bind `start` and `end` of HUD blocks and GSAP tweens to `stage.cue(phrase, offsetSec)` or `stage.cueRange(startPhrase, endPhrase)` rather than hardcoded seconds so typography locks onto the exact spoken word!

Registry Block ID | Purpose | Phrase-Anchored Invocation Signature
:--- | :--- | :---
`chapter-bar` | Top documentary progress rail, chapter tag, lens/timecode readout | `CineFrameRegistry.render('chapter-bar', { number: 1, title: 'THE 99% BACKBONE', start: 0, end: stage.duration })`
`hero-stat-card` | Scroll-stopping kinetic metric + eyebrow + subtitle | `CineFrameRegistry.render('hero-stat-card', { x: 112, y: 152, eyebrow: 'GLOBAL TRAFFIC', stat: '99%', label: 'SUBSEA FIBER TRUNKS', start: stage.cue('Ninety-nine percent'), end: stage.duration - 0.15 })`
`tracked-3d-callout` | 3D world-projected reticle + 45° leader-line + telemetry card | `CineFrameRegistry.render('tracked-3d-callout', { target: actor.anchors.snout, dx: 190, dy: -110, tag: 'BIO-SENSOR', title: 'AMPULLAE OF LORENZINI', metric: '5 nV/cm SENSITIVITY', start: stage.cue('snout sensors', -0.2), end: stage.duration - 0.12 })`
`comparison-bars` | Multi-row animated horizontal data comparison chart | `CineFrameRegistry.render('comparison-bars', { x: 1080, y: 190, w: 710, title: 'GLOBAL CABLE FAULT CAUSES', rows: [{ label: 'ANCHORS & FISHING', value: 70, suffix: '%', color: '#ef4444' }, { label: 'SHARK & FISH BITES', value: 0.8, suffix: '%', color: '#22d3ee' }], start: stage.cue('below one percent', -0.25), end: stage.duration - 0.1 })`
`telemetry-gauge` | Live horizontal/segmented voltage, depth, or packet meter | `CineFrameRegistry.render('telemetry-gauge', { x: 112, y: 690, label: 'HVDC COPPER LINE', value: 10.2, max: 12, unit: 'kV DC', start: stage.cue('High-voltage copper'), end: stage.cue.end('electromagnetic field', 0.8) })`
`source-citation` | Vox/NYT journalistic authority pill | `CineFrameRegistry.render('source-citation', { source: 'ICPC / TELEGEOGRAPHY FAULT ARCHIVE', position: 'top-right', start: stage.cue('international internet'), end: stage.duration - 0.15 })`
`shutter-transition` | Clean 6-frame editorial wipe / flash-cut accent across scene edges | `CineFrameRegistry.render('shutter-transition', { duration: stage.duration, enter: true, exit: true })`
`film-grade` | Radial atmospheric vignette + viewfinder ticks + deterministic grain | `CineFrameRegistry.render('film-grade', { vignette: 0.42, grainAlpha: 0.24 })`
`viral-captions` | 3–4 word force-aligned subtitle strip with active-word pill pop | Handled automatically by `CineFrame` from `audio/manifest.json` (respects `?captions=off`)

---

## 2. GSAP Paused Timeline Choreography & Font-Load Rules

1. **Always Paused:** `const tl = gsap.timeline({ paused: true });` registered on `window.__timelines[compId] = tl;`.
2. **Use `fromTo()` Anchored to `stage.cue(...)` / `stage.cueRange(...)`:** Under non-monotonic `hf-seek` jumps, `const span = stage.cueRange('touches a satellite', 'pitch-black'); tl.fromTo(state, { peel: 0 }, { peel: 1, duration: span.duration, ease: 'power3.inOut' }, span.start);` guarantees exact state restoration when seeking backward from `t = 4.0s` to `t = 0.2s` while staying synced to speech.
3. **Staggered Micro-Choreography:** Offset multi-row charts, callout lines, and text badges by `0.08s – 0.14s` (`3–5 frames`) with `expo.out` or damped spring curves—never fade everything in linearly at the exact same frame.
4. **Hard Font-Load Assertion (`bible.json`):** `CineFrame` awaits `document.fonts.ready` and asserts every font declared in `bible.fonts` via `document.fonts.check(...)` before rendering frame `0`, throwing an error rather than allowing silent system-font fallback.

---

## 3. Mandatory Safe Zones & Anti-Overlap Rules

Format | Allowed HUD & Title Region | Reserved Caption Strip | Keep 100% Clear (Platform Chrome)
:--- | :--- | :--- | :---
**`16:9` (`1920x1080`)** | `x: 96..1824`, `y: 58..820` | `x: 260..1660`, `y: 855..1010` | Outer `5%` overscan; bottom-right timestamp (`x > 1720, y > 975`)
**`9:16` (`1080x1920`)** | `x: 72..865`, `y: 230..1230` | `x: 84..960`, `y: 1270..1480` | Top `220px`; right icon rail (`x > 875`); bottom `410px`

- Never display more than **2 simultaneous 3D callouts + 1 top header/citation** on a single frame.
- When `?captions=off` is appended to the render URL, `viral-captions` is suppressed cleanly so the exported MP4 can be styled in the user's **CaptionSpark Studio (`viral-auto-caption` skill)** without double subtitles.
