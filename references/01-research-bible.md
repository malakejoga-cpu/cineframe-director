# Stage 1 Reference — Fact-Checked Research, Viral Script & Locked Bible

Load this manual **only during Stage 1**. Every CineFrame production begins with verified journalism (`research.md`), retention-engineered narration (`script.json`), and a locked visual identity (`bible.json`).

---

## 1. Fact-Check First Protocol (`research.md`)

Run `search_web` before writing narration. Record every factual claim in `<project>/research.md` with four mandatory fields:

Field | Requirement | Concrete Example
:--- | :--- | :---
**Claim** | Falsifiable statement | 99% of intercontinental internet data travels through seabed cables, not satellites.
**Verified Metrics** | Exact numbers, dates, depths, voltages | ~99% global traffic; optical repeaters every 80–100 km; HVDC copper sleeve; 1985 Canary Islands trial.
**Primary Source** | Named institution, archive, or paper | International Cable Protection Committee (ICPC); TeleGeography Submarine Cable Map.
**Visual Proof** | Physical 3D/HUD action proving the claim | 3D globe contrasting sparse orbital satellites with glowing transoceanic seabed trunk splines.

---

## 2. Anti-AI-Slop Copywriting Laws

### Banned Slop Openers & Fillers (Zero Tolerance)
- **Never open with:** *"In today's video"*, *"Have you ever wondered"*, *"Imagine a world"*, *"Picture this"*, *"Welcome back"*.
- **Never use LLM clichés:** *"Let's dive in"*, *"Delve into"*, *"Testament to"*, *"Game-changer"*, *"Fast forward to today"*, *"Buckle up"*.
- **Never close with:** *"Don't forget to like and subscribe!"* (triggers immediate final-5-second viewer drop-off).

### Retention Curve Blueprint
- **`0.0s – 3.0s` (Paradox Hook):** Open *in media res* by breaking a viewer assumption with a hard number or physical anomaly in the first 8–12 words. Motion starts at `t = 0.0s` (zero fade-from-black).
- **`3.0s – 8.0s` (Forensic Incident / Stakes):** Anchor the hook in a real historical failure, discovery, or physical risk.
- **`8.0s – 75%` (Escalating Mechanism + Open Loops):** Reveal *how* and *why* physically via cutaways and force visualizations. For long-form (`3m–30m`), plant an unresolved causal pivot every `60–90s` (*"Kevlar stopped the bites—yet seventy percent of cuts kept happening anyway."*).
- **`75% – 100%` (Counter-Intuitive Payoff):** Resolve the mechanism and zoom out to a statistical twist or systemic insight.

### Phonetic Cleanliness for TTS & Forced Alignment
- Write `segments[].text` for the **ear** (`"nineteen eighty-five"`, `"ninety-nine percent"`, `"four thousand meters"`), while keeping HUD callouts compact for the **eye** (`1985`, `99%`, `4,000m`).
- Keep sentences crisp (**10–22 words**) and target **12–30 words per segment** (`4.5s – 10s`), mapping each segment cleanly to one isolated sub-composition file (`scenes/01_*.html`).

---

## 3. Studio Style Presets & Subject Lock (`bible.json`)

Lock one preset in `<project>/bible.json` so all isolated scene sub-compositions share identical hex tokens, fog, lenses, and parametric 3D actor rigs:

Preset | Lineage | Lighting & Material Rule
:--- | :--- | :---
`fern-noir` | *Fern* / *Lemmino* 3D Forensics | `#060b14` abyssal slate + `FogExp2(0.024)`, warm `#fff1d6` key + `#22d3ee` cyan rim + `#1e3a8a` fill, matte PBR (`MeshStandardMaterial`, roughness `0.45–0.80`).
`kurz-cel` | *Kurzgesagt* 2.5D Vector World | `#0f1026` cosmic indigo, 4-step quantized `MeshToonMaterial` gradientMap, bold `#22d3ee` / `#facc15` / `#fb7185` color-blocked silhouettes, Z-parallax planes.
`vox-editorial` | *Vox* / *NYT* Tactile Journalism | `#141413` dark war-room (or `#f4f1ea` archival paper), reference grid floor, extruded 3D map slabs & animated route tubes, `#f97316` editorial highlights + primary source badges.

### `script.json` & `bible.json` Contracts

`script.json`:
```json
{
  "title": "Why Sharks Attack the Internet's Deepest Cables",
  "fps": 30,
  "width": 1920,
  "height": 1080,
  "stylePreset": "fern-noir",
  "ttsProvider": "auto",
  "voice": "am_adam",
  "segments": [
    {
      "id": "shot-01-hook",
      "sceneFile": "scenes/01_hook.html",
      "text": "Ninety-nine percent of international internet traffic never touches a satellite. It races across the pitch-black ocean floor.",
      "shotGrammar": {
        "lensMm": 24,
        "shotType": "wide-establishing",
        "cameraMove": "pushIn",
        "fitPadding": 0.22
      }
    }
  ],
  "sfxCues": [
    { "atSegment": "shot-01-hook", "offset": 0.00, "type": "sub-boom", "gain": 0.85, "pan": 0.00 },
    { "atSegment": "shot-01-hook", "offset": 0.45, "type": "hud-tick", "gain": 0.50, "pan": -0.25 }
  ]
}
```

`bible.json` must list every recurring 3D subject under `lockedActors` (`instanceName`, `actorType`, `role`) mapped to `engine/cineframe-actors.js` or a shared project `actors.js` loaded by every `scenes/0X_*.html` sub-composition, and MUST lock **fonts**, **cross-scene camera continuity**, and **post-graded `calibratedRgb` color anchors**:

```json
{
  "projectId": "subsea-cable-explainer",
  "stylePreset": "fern-noir",
  "resolution": { "width": 1920, "height": 1080, "fps": 30 },
  "fonts": {
    "display": "Bahnschrift",
    "sans": "Segoe UI",
    "mono": "Consolas"
  },
  "cameraContinuity": {
    "defaultLensMm": 35,
    "defaultFov": 32.27,
    "fovRange": [14, 52],
    "exposure": 1.18,
    "toneMapping": "ACESFilmic",
    "kelvinKey": 5400,
    "kelvinFill": 7800,
    "near": 0.1,
    "far": 650,
    "horizonRatio": 0.46,
    "horizonTolerance": 0.22,
    "maxRollDeg": 3.0
  },
  "palette": {
    "background": "#060b14",
    "fog": "#060b14",
    "keyLight": "#fff1d6",
    "rimLight": "#22d3ee",
    "fillLight": "#1e3a8a",
    "accentPrimary": "#22d3ee",
    "accentWarning": "#f59e0b",
    "textPrimary": "#f8fafc"
  },
  "calibratedRgb": {
    "tolerance": 24,
    "anchors": {
      "abyssBackground": {
        "sourceHex": "#060b14",
        "rgb": [5, 9, 17],
        "sampleNormalized": [0.50, 0.04],
        "role": "Post-FogExp2 + ACESFilmic + HUD vignette upper-frame abyssal background anchor"
      },
      "cyanOpticalAccent": {
        "sourceHex": "#22d3ee",
        "rgb": [42, 208, 236],
        "role": "Primary optical trunk & HUD border cyan after ACES tone-mapping"
      }
    }
  },
  "lockedActors": [
    {
      "id": "heroMechanism",
      "actor": "mechanicalCutawayRig",
      "role": "Articulated cutaway turbine & piston rig (y=0 normalized)",
      "options": { "scale": 1.0 }
    },
    {
      "id": "leadEngineer",
      "actor": "character3d",
      "role": "Recurring lead forensic narrator (option-driven makeCharacter3D)",
      "options": {
        "build": "athletic",
        "outfit": "engineer",
        "palette": { "primary": "#1d4ed8", "accent": "#22d3ee", "visor": true }
      }
    }
  ],
  "shotPlan": [
    {
      "segmentId": "shot-01-hook",
      "lensMm": 50,
      "shotType": "medium-cutaway",
      "cameraMove": "pushIn",
      "fitPadding": 0.22
    }
  ]
}
```

### Mandatory Per-Beat Shot-Grammar & Turnaround Rig-Sheet Laws
0. **Per-Beat Shot Grammar (`lensMm`, `shotType`, `cameraMove`, `fitPadding`):** Every beat in `script.json` (`segments[].shotGrammar`) and/or `bible.json` (`shotPlan[]`) MUST declare:
   - `lensMm`: Physical cinema focal length (`24`, `35`, `50`, or `85`).
   - `shotType`: Framing scale (`wide-establishing`, `medium-track`, `two-shot`, `forensic-macro`, etc.).
   - `cameraMove`: Named `CineFrameCamera` deterministic `f(t)` primitive (`establishing`, `pushIn`, `pullBack`, `orbitReveal`, `dollyTrack`, `macroCutaway`, or `rackFocus`).
   - `fitPadding`: Perspective frustum auto-framing clearance (`0.16` – `0.30`) passed to `CineFrameCamera.fitSubject(box3, fitPadding)` so hero subjects are never cropped or tiny in `16:9` or `9:16`.
   Every custom hero prop, mechanism (`createMechanicalRig`), or character (`makeCharacter3D`) listed in `lockedActors` MUST pass the 4-panel **Turnaround Rig Sheet Gate** (`render_rig_sheet.py` / `render-rig-sheet.ps1` / `--mode rig-sheet`) before Stage 3 scene assembly.

### Hard Font, Camera & Color Continuity Laws
1. **Hard Font-Load Assertion (`fonts` / `fontFaces`):** During scene boot, `CineFrame` awaits `document.fonts.ready` and asserts every family declared in `bible.fonts` via `document.fonts.check(...)` + glyph-fallback verification, throwing a hard error instead of silently degrading to a generic browser font. Optional custom `.woff2`/`.ttf` files can be registered via `"fontFaces": [{ "family": "...", "src": "url(/assets/font.woff2)" }]`.
2. **Shared `cameraContinuity` Lock:** `CineFrame` and `CineFrameCamera` apply `defaultLensMm`, `defaultFov`, `fovRange`, `exposure`, `toneMapping` (`ACESFilmic` | `Neutral` | `Reinhard` | `Cineon` | `Linear`), Planckian Kelvin lighting temperatures (`kelvinKey`, `kelvinFill`), `near`/`far`, `horizonRatio`, and `maxRollDeg` identically across every `scenes/0X_*.html` sub-composition so brightness, colour temperature, perspective, and horizon stability never shift across cuts.
3. **Post-Lighting `calibratedRgb` Anchors:** Raw hex colors shift under Three.js directional lighting, `FogExp2`, `ACESFilmicToneMapping`, and 2D HUD `film-grade` vignettes. Record `calibratedRgb.anchors` sampled *after* Three.js lighting/fog/grading (`stage.sampleCalibratedRgb(nx, ny)` / `stage.auditCalibratedRgb()`) so colors match across all sub-compositions.
