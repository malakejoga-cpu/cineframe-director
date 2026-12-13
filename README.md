# CineFrame Director — Open-Source 2.5D & 3D Agentic Animation Studio

**CineFrame Director** (`Apache-2.0`) is an open-source **Antigravity AI Skill + Deterministic 3D/2.5D Video Engine** built for creating human-grade story explainers, investigative documentaries (*Fern*, *Lemmino*, *Vox*, *Kurzgesagt* craft), viral Shorts/Reels, and long-form YouTube videos—with **zero subject inconsistency**, **unlimited duration**, and **zero "AI-generated slop" aesthetics**.

---

## Rendered Studio Showcases (100% Code-Driven Three.js + HyperFrames + GSAP)

| `kurz-cel` Preset — Black Hole Formation | `fern-noir` Preset — Subsea Fiber & Shark EMF |
| :---: | :---: |
| ![Black Hole Formation](./preview-black-hole.png) | ![Subsea Cable Cutaway](./preview-subsea-cable.png) |

---

## Repository Layout (Unpacked Source + Portable Release Builder)

All skill manuals, runtime engine modules, hybrid SFX catalog assets, and cross-platform scripts live unpacked at the repository root for clean Git diffs:

- `SKILL.md` & `references/01..05.md` — 6-stage progressive-disclosure state machine & stage manuals (mirrored byte-for-byte to `.agents/skills/cineframe-director/`).
- `engine/` — `cineframe-core.js`, `cineframe-camera.js` (real `24/35/50/85mm` lenses, `fitSubject(box3, padding)`, deterministic `f(t)` shot primitives for `16:9` & `9:16`), `cineframe-cue.js` (`cue()` / `cueRange()`), `cineframe-actors.js` (`y = 0` normalized `createMechanicalRig` + `makeCharacter3D`), `cineframe-hud.js`, `cineframe-registry.js`, `cineframe-studio.css`.
- `assets/sfx/` — `catalog.json` + reusable 48 kHz WAV foley library organized by intent (`ui_tick`, `hud_lock`, `riser`, `impact`, `whoosh_subtle`, `ambience`).
- `scripts/` — Windows PowerShell (`.ps1`, zero-install via `.NET` + Headless Chrome) and cross-platform Python/FFmpeg (`.py`) tools, including `build-portable-zip.py` / `build-portable-zip.ps1`.
- `vendor/` — Minimal pinned runtime bundles (`three.min.js`, `gsap.min.js`, `mp4-muxer.min.js`).

---

## For Antigravity / AI Agents — Automatic 1-Command Install

### Option A: From Cloned / Unpacked Repository
```powershell
# Windows (PowerShell 5.1+ — installs directly from unpacked directories with zip fallback)
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-global-skill.ps1
```
```bash
# macOS / Linux
bash ./install-global-skill.sh
```

### Option B: Zero-`git` Portable Archive Install
```powershell
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = Join-Path $env:TEMP "cineframe-director-portable.zip"
$tmp = Join-Path $env:TEMP "cineframe-director-extract"
if (Test-Path $zip) { Remove-Item $zip -Force }
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
Invoke-WebRequest -Uri "https://raw.githubusercontent.com/malakejoga-cpu/cineframe-director/main/cineframe-director-portable.zip" -OutFile $zip -UseBasicParsing
[System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $tmp)
powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $tmp "cineframe-director\install-global-skill.ps1")
Remove-Item $zip, $tmp -Recurse -Force -ErrorAction SilentlyContinue
```

**Verification Check:** Confirm `~/.gemini/config/skills/cineframe-director/SKILL.md`, `references/`, `engine/`, `scripts/`, `assets/sfx/`, and `vendor/` exist.

---

## 6 Non-Negotiable Studio Laws

1. **Deterministic Physics, `cue()` Timing & Hard Font Assertions (`hf-seek` Safe):**
   - Bind 3D/camera/HUD choreography to spoken phrases in `audio/manifest.json` via `stage.cue(phrase, offsetSec)` and `stage.cueRange(startPhrase, endPhrase)` (`engine/cineframe-cue.js`).
   - Use strictly pure analytical math `f(t)` or `CineFrame.bakeSimulation(...)` (60 Hz headless cache read on `hf-seek`).
   - Scene boot awaits `document.fonts.ready` and asserts all required `bible.json` fonts via `document.fonts.check(...)` + anti-fallback verification, throwing an error instead of silently degrading to a generic font.
2. **Per-Scene Sub-Compositions, `CineFrameCamera` & Articulated Rigging (`16:9` & `9:16`):**
   - Every narrative beat maps to an isolated HyperFrames sub-composition (`scenes/01_hook.html`, `scenes/02_mechanism.html`, ...) with explicit shot grammar (`lensMm`, `shotType`, `cameraMove`, `fitPadding`), framed mathematically via `CineFrameCamera.fitSubject(box3, padding)` across both `16:9` (`1920x1080`) and `9:16` (`1080x1920`).
   - `bible.json` enforces shared `lockedActors` (`createMechanicalRig` with `explode(progress)` / cutaway planes + option-driven `makeCharacter3D` with `setPose` & 2-bone arm IK), `cameraContinuity` (`defaultLensMm`, `exposure`, `toneMapping`, `kelvinKey`/`kelvinFill`, `horizonRatio`, `maxRollDeg`), and post-lighting `calibratedRgb` anchors, verified pre-render via 4-panel turnaround sheets (`render_rig_sheet.py` / `render-rig-sheet.ps1`).
3. **Prosody-Chained TTS, `syllables_per_second` Pacing & `30ms` Fades:**
   - Pluggable providers (`kokoro`, `elevenlabs`, `fish`, `sapi`) with `previous_text` / `next_text` prosody chaining across cuts, per-beat `syllables_per_second` telemetry (no speed-stretching), configurable `300–600ms` inter-beat breath/reveal air, and `30ms` segment boundary fades (`afade=t=in:st=0:d=0.03,afade=t=out:st={dur-0.03}:d=0.03`).
4. **Library-First Hybrid SFX & `-30 dBFS` Transient Attack Alignment:**
   - Procedural synthesis is restricted to one cohesive micro-UI family (`ui_tick`, `hud_lock`); physical `impact`, `riser`, `whoosh_subtle`, and `ambience` cues load from `assets/sfx/catalog.json` first (falling back to cached ElevenLabs SFX generation only when missing).
   - `extract_sfx_edl.py` / `extract-sfx-edl.ps1` extracts visible-event `data-sfx-*` markers into `audio/sfx-plan.json`, and mixers shift every SFX backward by its measured `-30 dBFS` `attack_sec` so transients hit on the exact visual contact frame.
5. **Cue-Intent Music Automation & Hard `-14 LUFS` `audio_lint` Gate:**
   - Act-timed music plans + optional BPM beat-grid alignment + `-3` to `-6 dB` pre-reveal dips, riser/impact carving, and supportive end-card swells/ramp-outs layered atop `-18` to `-24 dB` VAD ducking (`-10 dB` SFX cap rel speech).
   - `audio_lint.py` / `audio-lint.ps1` enforces `-14.0 LUFS (±1.0 LU)`, `<= -1.0 dBTP` True Peak, SFX `<=` speech peak, and end-card drop `<= 12–15 dB` below dialogue (`audio/audio-qa-report.json`).
6. **Temporal Contact-Strip QA, `hf-seek` Determinism & Mute Test:**
   - `--mode qa` runs inline font + `hf-seek` 0-diff determinism checks and generates per-scene `entry / hold / exit` consecutive-frame contact strips plus `±1.0s` cut-boundary strips (`out/qa-strips/`), recording exact `path`, `timestamp`, and named `assertion` entries in `out/qa-report.json`, followed by the 8-Dimension Vision Rubric (**Mute Test**) and Fresh-Context Adversarial Critic pass.

---

## 6-Stage Production State Machine

| Stage | Loaded Reference Manual | Deterministic Scripts & Outputs |
| :--- | :--- | :--- |
| **Stage 1** | `references/01-research-bible.md` | `search_web` -> `research.md`, `script.json`, `bible.json` (`fonts`, `cameraContinuity`, `calibratedRgb`) |
| **Stage 2** | `references/02-audio-manifest.md` | `generate-voiceover.ps1` (`tts_align_whisperx.py`) + `extract-sfx-edl.ps1` (`extract_sfx_edl.py`) + `mix-soundtrack.ps1` (`mix_audio_ffmpeg.py`) + `audio-lint.ps1` (`audio_lint.py`) -> `audio/master.wav`, `manifest.json`, `sfx-plan.json`, `audio-qa-report.json` |
| **Stage 3** | `references/03-three-deterministic.md` | `render-rig-sheet.ps1` (`render_rig_sheet.py`) -> `out/rig-sheets/rig-*.png`, then `scenes/01_*.html` .. `0N_*.html` (`CineFrameCamera`, `stage.cue()`, `createMechanicalRig`, `makeCharacter3D`) + master `index.html` |
| **Stage 4** | `references/04-gsap-hud-registry.md` | `CineFrameRegistry` / `/hyperframes-registry` blocks + paused GSAP `fromTo` + word-synced captions |
| **Stage 5** | `references/05-anti-slop-rubric.md` | `capture-qa-frames.ps1` (`render_chrome.py --mode qa`) + `check-hf-seek.ps1` -> `out/qa-strips/*.png`, `out/qa-report.json` + Mute Test & Fresh Critic |
| **Stage 6** | Master Export & Verification | `render-mp4.ps1` (`render_chrome.py --mode render`) -> `out/final.mp4` + `probe-mp4.ps1` (`probe_mp4.py` / `ffprobe`) + `studio.ps1` |

---

## License

Licensed under the **Apache License 2.0** ([LICENSE](./LICENSE)).
