# Stage 3 Reference — Deterministic Three.js, Pre-Baked Physics Cache & Per-Scene Sub-Compositions

Load this manual **only during Stage 3**. It prevents the two biggest failure modes in code-driven 3D video: **non-monotonic seek explosions** and **monolithic multi-scene rewrite regressions**.

---

## 1. The "Deterministic Physics & State" Law (`hf-seek` Safe)

HyperFrames and CineFrame's QA/WebCodecs renderers seek frames **one by one and in arbitrary order** (e.g., jumping to frame `140`, then back to frame `12`). Standard Three.js patterns using `clock.getDelta()`, `position.x += velocity * dt`, or live Cannon/Rapier physics ticks will jitter or explode on out-of-order seeks.

Every 3D animation in Layer 2 MUST use **strictly one of these two modes**:

### Mode A — Pure Analytical Math `f(t)` Bound to `stage.cue(...)`
Never hardcode magic timestamp numbers that drift whenever narration is re-synthesized. Bind every 3D beat, cutaway peel, and lens cut to spoken phrases from `audio/manifest.json` via `stage.cue(phrase, offsetSec)` and `stage.cueRange(startPhrase, endPhrase)` (`engine/cineframe-cue.js`):
```javascript
// GOOD: Phrase-anchored pure function of t — frame 140 -> frame 12 is 100% bit-identical
const peelRange = stage.cueRange('copper lines', 'electromagnetic field');
stage.onUpdate(function (t) {
  shark.parts.tailMid.rotation.y = Math.sin(t * 5.2) * 0.28;
  const peel = CineFrame.smoothstep(peelRange.start, peelRange.end, t);
  cable.parts.armorCutaway.position.x = -2.4 * peel;
});
```

### Mode B — Pre-Baked Simulation Cache (`CineFrame.bakeSimulation`)
Whenever you need stateful physics—rigid-body recoil, spring-damper chains, debris shockwaves, underwater tether sway, or advected particle turbulence—**bake the simulation headlessly at fixed `dt = 1 / 60`s for `N` frames into a lightweight cache array on scene init**, then read `cache.sample(t)` (`frames[currentFrame]`) inside the `hf-seek` / `onUpdate(t)` callback:

```javascript
// Pre-bake 60Hz deterministic simulation once during setup()
const debrisSim = CineFrame.bakeSimulation({
  duration: sceneDuration,
  fps: 60,
  seed: 4201,
  init: function (rng) {
    // Return mutable simulation state (only mutated during headless bake!)
    const particles = [];
    for (let i = 0; i < 48; i++) {
      particles.push({
        x: (rng() - 0.5) * 0.4,
        y: 0.2 + rng() * 0.3,
        z: (rng() - 0.5) * 0.4,
        vx: (rng() - 0.5) * 3.2,
        vy: 1.8 + rng() * 2.6,
        vz: (rng() - 0.5) * 3.2
      });
    }
    return { particles };
  },
  step: function (state, dt, stepTime, rng) {
    // Fixed dt = 1/60s physics integration (gravity + quadratic water drag + floor bounce)
    for (const p of state.particles) {
      p.vy -= 4.8 * dt;
      p.vx *= (1 - 1.9 * dt);
      p.vy *= (1 - 1.9 * dt);
      p.vz *= (1 - 1.9 * dt);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.y < -0.45) { p.y = -0.45; p.vy *= -0.35; }
    }
  },
  snapshot: function (state) {
    // Store compact Float32Array snapshot for frames[frameIndex]
    const snap = new Float32Array(state.particles.length * 3);
    for (let i = 0; i < state.particles.length; i++) {
      snap[i * 3]     = state.particles[i].x;
      snap[i * 3 + 1] = state.particles[i].y;
      snap[i * 3 + 2] = state.particles[i].z;
    }
    return snap;
  }
});

// Inside onUpdate(localTime): O(1) lookup from frames[currentFrame] (interpolated)!
stage.onUpdate(function (t) {
  const positions = debrisSim.sampleFloat32(t); // Exact deterministic state at any t!
  debrisGeometry.attributes.position.array.set(positions);
  debrisGeometry.attributes.position.needsUpdate = true;
});
```

---

## 2. Per-Scene Sub-Compositions Architecture

Never build an 8-scene video inside one giant `index.html`. Split every segment in `audio/manifest.json` into its own isolated HyperFrames sub-composition under `scenes/`:

```text
<project>/
├── index.html                 # Master Stitcher Timeline (data-composition-id="main")
├── bible.json                 # Shared locked palette, preset, lenses & actor list
├── audio/
│   ├── manifest.json          # Force-aligned segment & word timestamps
│   └── master.wav             # -14 LUFS broadcast mix
└── scenes/
    ├── 01_hook.html           # Isolated sub-composition (local t = 0 .. seg0.duration)
    ├── 02_discovery.html      # Isolated sub-composition (local t = 0 .. seg1.duration)
    ├── 03_mechanism.html      # Isolated sub-composition (local t = 0 .. seg2.duration)
    └── 04_payoff.html         # Isolated sub-composition (local t = 0 .. seg3.duration)
```

### How Each `scenes/0X_*.html` Works
- Loads `<script src="/engine/cineframe-camera.js"></script>` and `<script src="/engine/cineframe-cue.js"></script>` alongside `cineframe-core.js`, `cineframe-actors.js`, `cineframe-hud.js`, and `cineframe-registry.js` (`CineFrame.boot` also auto-loads `cineframe-camera.js` & `cineframe-cue.js` if omitted).
- Declares `<div id="stage" data-composition-id="shot-01-hook" data-start="0" data-duration="5.40" data-width="1920" data-height="1080"></div>` (and adapts automatically to `1080x1920` when `?aspect=9:16` or `bible.resolution` specifies `9:16` Shorts).
- Boots `CineFrame.bootSubScene({ segmentId: 'shot-01-hook', preset: 'fern-noir', setup(stage, segment, manifest, bible) { ... } })`, which automatically loads `../bible.json`, enforces the **hard font-load assertion** (`await document.fonts.ready` + `document.fonts.check(...)`), applies `bible.cameraContinuity`, and attaches `stage.cue(phrase, offsetSec)` & `stage.cueRange(startPhrase, endPhrase)` in local scene seconds/frames.
- Can be opened directly in Chrome, audited in isolation (`capture-qa-frames.ps1 -ProjectDir <project> -Scene "scenes/03_mechanism.html"`), seek-verified (`check-hf-seek.ps1 -ProjectDir <project> -Scene "scenes/03_mechanism.html"`), and patched during Stage 5 QA **without touching any other scene file**.

### How Master `index.html` Stitches Sub-Compositions
Declare HyperFrames sub-composition slots inside `#stage` and boot `CineFrame.bootMasterTimeline(...)`:
```html
<div id="stage" data-composition-id="main" data-start="0" data-width="1920" data-height="1080">
  <div class="hf-subcomp" data-composition-id="shot-01-hook" data-composition-src="scenes/01_hook.html" data-segment-id="shot-01-hook" data-track-index="0"></div>
  <div class="hf-subcomp" data-composition-id="shot-02-discovery" data-composition-src="scenes/02_discovery.html" data-segment-id="shot-02-discovery" data-track-index="0"></div>
  <div class="hf-subcomp" data-composition-id="shot-03-mechanism" data-composition-src="scenes/03_mechanism.html" data-segment-id="shot-03-mechanism" data-track-index="0"></div>
  <div class="hf-subcomp" data-composition-id="shot-04-payoff" data-composition-src="scenes/04_payoff.html" data-segment-id="shot-04-payoff" data-track-index="0"></div>
</div>
```
`CineFrame.bootMasterTimeline` reads exact `[start, end]` bounds from `audio/manifest.json`, sets `data-start` and `data-duration` on each sub-composition, forwards `hf-seek` (`localTime = masterTime - seg.start`) to the active sub-composition iframe, composites its WebGL + HUD canvases with master transitions & captions, and renders the stitched timeline seamlessly via WebCodecs `StreamTarget` or `npx hyperframes render`.

---

## 3. Unified Parametric & Mechanical Rigging (`engine/cineframe-actors.js`) + Turnaround Gate

### Normalized Unit-Space Rig Contract (`y = 0` Grounding)
Every actor, mechanism, or character in `engine/cineframe-actors.js` MUST obey three rules:
1. **Base / feet anchored at `y = 0`** in rest pose (`CineFrameActors.anchorBaseAtY0(rootGroup, assemblyGroup, scale)`).
2. **Uniform metre scale `s`** (`1.0` unit = `1.0` real-world metre) so real lenses (`24mm`–`85mm`) stage naturally.
3. **Hierarchical parent-child `THREE.Group` pivot nodes** so child joints inherit parent rotation/translation cleanly without world-matrix drift.

### A. Articulated Mechanical & Cutaway Rigs (`CineFrameActors.createMechanicalRig(partsSpec, opts)`)
Use `createMechanicalRig` for engines, valves, turbines, reactors, locks, and forensic hardware cutaways:
- **Hierarchical `f(t)` Joints:** Supports `'hinge'`, `'piston'`, `'gear'` (with exact `ratio` + `phase` tooth meshing via `buildGearMesh`), and `'spring'` (closed-form underdamped 2nd-order step response `CineFrameActors.springStep(t, startT, { freqHz, zeta })`—zero stateful velocity accumulators!).
- **Deterministic Vector Disassembly (`rig.explode(progress)`):** Smoothly separates internal sub-assemblies along per-part `explodeVector: [dx, dy, dz]` with optional `explodeDelay` stagger (`progress` in `[0..1]`).
- **Synchronized Cutaway Clipping Planes (`rig.setCutaway(progress)`):** Sweeps a local-to-world `THREE.Plane` across outer housing shells (`cutawayShell: true`) so viewers see internal moving pistons/gears clearly on mute.

### B. Option-Driven Modular Character Factory (`CineFrameActors.makeCharacter3D(options)`)
Never hand-code ad-hoc stick/capsule meshes per scene. Instantiate recurring characters from `bible.json -> lockedActors` using `makeCharacter3D({ build, outfit, palette, scale })`:
- **`build`:** `'slim'`, `'standard'`, `'athletic'`, `'heavy'`, `'compact'`
- **`outfit`:** `'casual'`, `'engineer'`, `'scientist'`, `'suit'`, `'hazmat'`
- **Declarative Pose & Motion API (`100%` stateless `f(t)`):**
  - `char.setPose('explaining' | 'pointing' | 'inspecting' | 'thinking' | poseMap)`
  - `char.applyIdle(t)` (deterministic breathing & head micro-life), `char.applyGesture(t, 'explain' | 'point')`, `char.applyWalkCycle(t, hz)`
  - `char.solveArmIK('R' | 'L', [tx, ty, tz], [px, py, pz])` — analytical law-of-cosines 2-bone arm IK to touch/point at exact 3D props!

### C. Mandatory Pre-Stage-3 Turnaround Rig Sheet Gate (`render_rig_sheet.py` / `--mode rig-sheet`)
**Before** assembling Stage 3 `scenes/0N_*.html`, run the 4-panel turnaround & action sheet generator on every custom or `lockedActors` hero rig to verify `baseY ~= 0.000m` grounding and `0` clipped corners across **Front (`0°`)**, **3/4 Hero (`36°`)**, **Side (`90°`)**, and **Exploded (`85%`) / Action + IK Pose**:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/render-rig-sheet.ps1" -ProjectDir "<project>"
# Cross-platform Python CLI:
python3 "<repo>/scripts/render_rig_sheet.py" --project "<project>"
```
Inspect `<project>/out/rig-sheets/rig-*.png` via `read_file` before writing scene choreography.

---

## 4. Deterministic 3D Camera Choreography (`engine/cineframe-camera.js`)

Enforce a meaningful visual delta every **2.5–3.5 seconds** using **`CineFrameCamera`** (`stage.setChoreography([...])` and `stage.fitSubject(subjectOrBox3, fitPadding)`):

| Real Lens Preset | Narrative Role | `16:9` Vertical FOV (`36x20.25mm` gate) | `9:16` Vertical FOV (auto-adapted) |
| :--- | :--- | :--- | :--- |
| **`24mm` Wide** | Architectural & environmental establishing | `45.7°` | `56.6°` |
| **`35mm` Documentary** | Medium-wide human/mechanism tracking | `32.3°` | `40.6°` |
| **`50mm` Standard** | Natural two-subject & turnaround framing | `22.9°` | `29.1°` |
| **`85mm` Telephoto / Macro** | Forensic cutaway compression & internal detail | `13.6°` | `17.4°` |

> **Lighting Rule:** Never use `MeshBasicMaterial` on solid 3D actors. Always carve silhouettes out of dark backgrounds with a strong contrasting **rim light** (`135°–160°` behind subject) and lock Planckian key/fill colour temperatures (`kelvinKey`, `kelvinFill`) in `bible.json -> cameraContinuity`.

### Mathematical Auto-Framing (`fitSubject(box3, padding)`) & Named `f(t)` Shot Primitives
1. **Exact 8-Corner Frustum Auto-Framing:** `CineFrameCamera.fitSubject(actorOrBox3, fitPadding, stage)` solves exact perspective camera distance from `halfWidth = Math.tan(fovRad / 2) * (D - bz) * aspect` and `halfHeight = Math.tan(fovRad / 2) * (D - bz)` (with bottom caption clearance) so hero geometry is **never accidentally clipped or tiny** in either `16:9` (`1920x1080`) or `9:16` (`1080x1920`).
2. **7 Named Deterministic `f(t)` Shot Primitives:**
   `establishing`, `pushIn`, `pullBack`, `orbitReveal`, `dollyTrack`, `macroCutaway`, and `rackFocus` — each using cubic/exponential easing, a stateless 7-tap causal lag kernel for damped `lookAt` target tracking, and seeded breathing micro-drift (zero `Math.random()`):
   ```javascript
   const revealCut = stage.cue('internal rotor', -0.12);
   stage.setChoreography([
     {
       id: 's1-push',
       type: 'pushIn',          // cameraMove from script.json / bible.json shotPlan
       lensMm: 50,              // lensMm from shotGrammar
       subject: turbineRig,     // Auto-framed via fitSubject(box3, fitPadding) + audited in QA!
       fitPadding: 0.22,
       azimuthDeg: 26,
       elevationDeg: 16,
       start: 0,
       end: revealCut
     },
     {
       id: 's2-orbit',
       type: 'orbitReveal',
       lensMm: 35,
       subject: engineerChar,
       fitPadding: 0.24,
       fromAzimuthDeg: -24,
       toAzimuthDeg: 34,
       elevationDeg: 12,
       start: revealCut,
       end: stage.duration
     }
   ]);
   ```
3. **Cross-Scene `cameraContinuity` & `hf-seek` Determinism Check:**
   `CineFrame.bootSubScene` automatically locks `defaultLensMm`, `exposure`, `toneMapping`, `kelvinKey`/`kelvinFill`, `near`/`far`, and `maxRollDeg` from `bible.cameraContinuity`. Run `check-hf-seek.ps1` (or `render_chrome.py --mode seek-check`) in `16:9` (and `-Aspect "9:16"` when targeting Shorts) to verify `0` pixel diff between sequential playback and out-of-order `hf-seek` jumps.
