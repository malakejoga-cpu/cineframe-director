# Stage 5 Reference — Temporal Motion QA, Mute Test, Fresh Critic & Single-Scene Patch Loop

Load this manual **only during Stage 5**. **Stage 5 is a hard gate:** never render `out/final.mp4` until automated telemetry + `hf-seek` determinism (`out/qa-report.json`), temporal motion contact strips (`out/qa-strips/*.png`), the **Mute Test**, and the **Fresh-Context Adversarial Critic** all pass.

---

## 1. Running Temporal Motion QA (`scripts/capture-qa-frames.ps1` / `render_chrome.py --mode qa`)

`--mode qa` automatically runs **four** coordinated checks in one pass:
1. **Hard Font-Load Assertion (`hard_bible_font_load_assertion`):** Verifies every `bible.json` font loaded via `document.fonts.ready` + `document.fonts.check(...)` with zero silent system-font fallback.
2. **Inline `hf-seek` Determinism (`hf_seek_sequential_vs_jump_determinism`):** Steps sample frames `0 -> 1 -> ... -> N` sequentially and compares all `1920x1080` pixels against wild out-of-order `hf-seek` jumps (`0` pixel diff target).
3. **Per-Scene `ENTRY / HOLD / EXIT` Consecutive-Frame Contact Strips (`out/qa-strips/scene-XX-<id>-entry-hold-exit.png`):** Renders consecutive frame pairs `(f, f+1)` at scene entry, mid-hold, and exit (`3x2` sheet) and measures consecutive-frame pixel motion delta so frozen scenes or strobe glitches fail immediately.
4. **Cut-Boundary Contact Strips (`±1.0s`, `out/qa-strips/cut-XX-<from>-to-<to>-pm1s.png`):** Samples `[-1.00s, -0.35s, -1f, +0f, +0.35s, +1.00s]` across every scene/shot cut to verify cross-cut exposure, palette, and layout continuity.

### Full Stitched Timeline Temporal QA
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/capture-qa-frames.ps1" -ProjectDir "<project>"
# Cross-platform Python CLI:
python3 "<repo>/scripts/render_chrome.py" --project "<project>" --mode qa
```

### Targeted Single-Scene Sub-Composition Re-Verify (Fast Patch Loop)
When Scene 3 fails QA, **edit ONLY `scenes/03_*.html`** and re-audit that scene in isolation without risking regressions in Scenes 1, 2, or 4:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/capture-qa-frames.ps1" -ProjectDir "<project>" -Scene "scenes/03_mechanism.html"
```

---

## 2. Gate 1 — Turnaround Rig Sheet (`out/rig-sheets/rig-sheet-report.json`) & Quantitative Assertion Report (`out/qa-report.json`)

1. **Pre-Scene Turnaround Rig Sheet Gate (`render-rig-sheet.ps1` / `render_rig_sheet.py`):**
   Every custom hero prop, `createMechanicalRig` assembly, or `makeCharacter3D` character in `bible.json -> lockedActors` MUST have a passing 4-panel turnaround sheet (`out/rig-sheets/rig-*.png`) confirming `groundedAtY0 == true` (`baseY ~= 0.000m`) and `allPanelsUnclipped == true` (`0` clipped corners across Front, 3/4, Side, and Exploded/Action + IK panels).
2. **Scene & Master Timeline QA (`out/qa-report.json`):**
   Every entry in `out/qa-report.json -> entries[]` logs its exact **`path`**, **`timestamp`**, named **`assertion`**, and **`passed`** boolean. Confirm:
   - `passed == true` and `hfSeekDeterminismPassed == true` (`0` non-deterministic drift).
   - `hudOverlaps == 0`, `safeZoneViolations == 0`, **`clippedHeroCorners == 0`** (`CineFrameCamera.auditSubjectFraming`), `cameraStagnancyWarnings == 0`, `offscreenAnchors == 0`, `consoleErrors == 0`.
   - Every `temporal_scene_entry_hold_exit_consecutive_motion` and `temporal_cut_boundary_pm1s_continuity` strip entry reports `passed: true`.

---

## 3. Gate 2 — 8-Dimension Multimodal Vision Rubric (Including Mandatory Mute Test)

Inspect **every contact strip** in `<project>/out/qa-strips/*.png` and hero frame in `<project>/out/qa-frames/*.png` via `read_file` and score **1 to 10**:

1. **Composition & Silhouette Clarity (`1–10`):** Unmistakable hero focal subject on rule-of-thirds or deliberate symmetry; clear foreground/midground/background depth separation; zero awkward border crops.
2. **Lighting Contrast & Material Craft (`1–10`):** Strong key-to-fill sculpture; crisp rim backlight carving dark 3D forms out of fog; tactile PBR or quantized cel shading (zero flat `MeshBasicMaterial` plastic).
3. **Cross-Scene Continuity (`1–10`):** Locked actors, `cameraContinuity` (FOV, exposure, ACES tone-mapping, horizon ratio), and post-graded `calibratedRgb` colors match seamlessly across `cut-*-pm1s.png` strips.
4. **Temporal Motion & 3-Second Visual Delta (`1–10`):** `ENTRY / HOLD / EXIT` consecutive-frame strips confirm smooth camera/subject motion (`f -> f+1`) and a distinct visual progression between Entry, Hold, and Exit.
5. **Registry HUD & Typography Hierarchy (`1–10`):** Verified `bible.json` fonts, crisp `CineFrameRegistry` cards/charts, 45° leader-lines terminating on the named 3D anchor without crossing the hero focal subject.
6. **Phrase-Anchored Audio-Visual Word Lock (`1–10`):** Cuts, 3D cutaways, and HUD pops bind via `stage.cue(...)` to exact spoken phrases in `audio/manifest.json`.
7. **Mute Test — Visual Self-Sufficiency (`1–10`):** **Mentally mute the narration and cover the bottom caption strip** while inspecting `scene-*-entry-hold-exit.png`. A viewer watching on mute MUST still grasp the scene's core physical mechanism, scale contrast, or causal action purely from 3D visual storytelling, motion choreography, and concise diagram labels (`< 8/10` if the visuals are just a generic spinning prop waiting for voiceover to explain everything!).
8. **Anti-Slop Studio Polish (`1–10`):** Looks crafted by a human boutique studio (*Fern*, *Kurzgesagt*, *Vox*)—pre-baked 60Hz particulates, intentional negative space, subtle film grain & vignette.

### Hard Pass Formula
- **Zero** failed assertions in `out/qa-report.json` and `audio/audio-qa-report.json`.
- **Every individual dimension `>= 8.0 / 10`** (including **Mute Test `>= 8.0 / 10`**) on every scene.
- **Overall 8-dimension mean `>= 8.5 / 10`**.

---

## 4. Gate 3 — Fresh-Context Adversarial Critic Pass (Before Stage 6 Export)

To defeat author confirmation bias on multi-scene projects, spawn a **fresh-context read-only critic subagent** (`invoke_subagent` with `research`) using this exact brief before running Stage 6 MP4 export:

```markdown
Role: Adversarial Broadcast Animation Critic (Fresh Context)
Task: Audit the CineFrame project at `<project>` before final MP4 mastering. Do NOT be polite—hunt for visual slop, mute-test ambiguity, cross-cut jumps, and audio mix flaws.

1. Read `<project>/out/qa-report.json`, `<project>/audio/audio-qa-report.json`, `<project>/audio/sfx-plan.json`, and `<project>/audio/manifest.json`.
2. Visually inspect EVERY temporal strip in `<project>/out/qa-strips/*.png` and frame in `<project>/out/qa-frames/*.png` using `read_file`.
3. Evaluate the Mute Test on each scene strip: if audio were muted and captions hidden, is the physical mechanism unmistakable?
4. Output:
   - Score table across all 8 Vision Rubric dimensions per scene (`1-10`).
   - **Top 5 Ranked Visual/Audio Fixes** (highest retention/clarity impact first). Every item MUST cite:
     (a) Exact timecode (`t = X.XXXs` or `[start..end]`),
     (b) Exact contact-strip or frame path (`out/qa-strips/...`),
     (c) Exact `audio/audio-qa-report.json` or `manifest.json` metric (`integratedLufs`, `truePeakDbtp`, `sfxPeakDbfs` vs `speechPeakDbfs`, `end_card.dropBelowDialogueDb`, `syllables_per_second`), and
     (d) Exact single-scene file (`scenes/0N_*.html` or `script.json`) and parameter to patch.
   - Verdict: `APPROVED FOR STAGE 6` (only if all dimensions >= 8.0, mean >= 8.5, and 0 QA/audio-lint violations) or `PATCH REQUIRED`.
```

---

## 5. Defect-to-Single-Scene Fix Table

Observed Defect in Temporal Strip / Critic Pass | Surgical Patch Inside `scenes/0N_*.html` ONLY
:--- | :---
Hero prop or exploded cutaway clips screen border (`clippedHeroCorners > 0`) | Frame via `stage.setChoreography([{ subject: heroRig, fitPadding: 0.24, lensMm: 50, type: 'pushIn' }])` (`CineFrameCamera.fitSubject`).
Fails **Mute Test** (prop spins without showing *how* it works) | Add `rig.explode(progress)` + `rig.setCutaway(progress)` (`tl.fromTo` or `stage.cueRange`), directional particle flow, or `tracked-3d-callout`.
Exposure or horizon jumps in `cut-XX-*-pm1s.png` | Remove ad-hoc scene light/exposure overrides; inherit `bible.json -> cameraContinuity` & match `calibratedRgb` anchors.
`ENTRY == HOLD == EXIT` in `scene-XX-*-entry-hold-exit.png` | Add lens cut (`stage.setShots`), dolly push, or `CineFrame.bakeSimulation` state progression tied to `stage.cue(...)`.
Leader-line crosses over hero focal subject | Flip `dx` sign (`+190 -> -190`) on `tracked-3d-callout` into open negative space.
`hf-seek` determinism diff `> 0` pixels | Replace any `+=` stateful mutation in `onUpdate` with pure math `f(t)` or `CineFrame.bakeSimulation(...)`.
