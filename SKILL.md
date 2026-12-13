---
name: cineframe-director
description: >-
  Directs, scripts, choreographs, critiques, and renders broadcast-grade 2.5D and
  3D animated story explainers, investigative documentaries (Fern, Kurzgesagt,
  Vox studio quality), viral Shorts/Reels (9:16), and long-form YouTube videos (16:9)
  using HyperFrames sub-compositions, phrase-anchored cue() choreography, deterministic
  CineFrameCamera lenses/fitSubject/f(t) shots, articulated y=0 mechanical & character
  rigs with 4-panel turnaround QA sheets, GSAP/Registry HUD blocks, prosody-chained
  TTS + WhisperX alignment, hybrid SFX with -30 dBFS transient alignment, -14 LUFS
  audio-lint, and temporal contact-strip Visual QA. Activate whenever asked to create,
  direct, critique, or upgrade an animated video or story explainer.
---

# CineFrame Director — Staged Animation Studio Orchestrator

CineFrame Director operates as a **strict 6-stage state machine**. Load **only** the reference manual assigned to your active stage to prevent instruction drift.

Resolve `<repo>` dynamically (never hardcode a user-specific desktop path):
1. **Self-contained global install (`~/.gemini/config/skills/cineframe-director/`):** If `./scripts` and `./engine` exist in the same folder as this `SKILL.md`, `<repo>` is **this skill directory itself**.
2. **Source repository workspace mode (`.agents/skills/cineframe-director/`):** Otherwise, `<repo>` is three directories up from this `SKILL.md` (or the path in `repo-root.txt` if present).

---

## 6 Non-Negotiable Studio Laws

1. **Deterministic Physics, `cue()` Timing & Hard Font Assertions (`hf-seek` Safe):** HyperFrames seeks frames in arbitrary order. Every 3D/HUD beat MUST bind to spoken words via **`stage.cue(phrase, offsetSec)` / `stage.cueRange(...)`** (`engine/cineframe-cue.js`) and use strictly **(a) pure math `f(t)`** or **(b) pre-baked simulation cache** (`CineFrame.bakeSimulation` at fixed `1/60s`). Scene boot awaits `document.fonts.ready` and asserts all `bible.json` fonts via `document.fonts.check(...)` (hard throw—never silent fallback).
2. **Per-Scene Sub-Compositions, `CineFrameCamera` & Articulated Rigging (`16:9` & `9:16`):** Map every beat in `audio/manifest.json` to an isolated sub-composition (`scenes/01_hook.html`, `scenes/02_mechanism.html`, ...) with explicit shot-grammar specs (`lensMm` in `24/35/50/85mm`, `shotType`, `cameraMove` in `establishing|pushIn|pullBack|orbitReveal|dollyTrack|macroCutaway|rackFocus`, `fitPadding` auto-framed via `CineFrameCamera.fitSubject`), sharing `bible.json` `lockedActors`, `cameraContinuity` (`defaultLensMm`, exposure, ACES tone-mapping, `kelvinKey`/`kelvinFill`, horizon), and `calibratedRgb` anchors. Anchor all custom rigs (`createMechanicalRig`, option-driven `makeCharacter3D`) at `y = 0` and pass the 4-panel **Turnaround Rig Sheet Gate** (`render_rig_sheet.py` / `render-rig-sheet.ps1`) *before* Stage 3 scene assembly.
3. **Prosody-Chained TTS, Pacing Telemetry & Forced Alignment:** Use **Kokoro-82M** (or offline Broadcast SAPI) for local drafts and **ElevenLabs `/with-timestamps`** (passing adjacent beats as `previous_text` / `next_text`) or **Fish Audio + WhisperX** (`wav2vec2`) for production. Log `syllables_per_second` per beat (zero speed-stretching), insert `300–600ms` inter-beat breath/reveal air, and enforce `30ms` boundary fades (`afade=t=in:st=0:d=0.03,afade=t=out:st={dur-0.03}:d=0.03`).
4. **Library-First Hybrid SFX & `-30 dBFS` Transient Alignment:** Use procedural synth strictly for cohesive micro-UI (`ui_tick`, `hud_lock`), and pull physical `impact`, `riser`, `whoosh_subtle`, and `ambience` cues from `assets/sfx/catalog.json` first (ElevenLabs SFX cache fallback only if missing). Every SFX must tie to a visible event (`data-sfx-*` -> `audio/sfx-plan.json`) and shift backward by its `-30 dBFS` `attack_sec` to hit the exact visual contact frame.
5. **Cue-Intent Music Automation & Hard `-14 LUFS` `audio_lint` Gate:** Layer `-3` to `-6 dB` pre-reveal dips, riser/impact carving, and clean end-card swells/ramp-outs atop `-18` to `-24 dB` VAD speech ducking (`-10 dB` SFX cap rel speech). Every mix MUST pass `audio_lint.py` / `audio-lint.ps1` (`-14.0 LUFS ± 1.0 LU`, `<= -1.0 dBTP`, SFX `<=` speech, end-card drop `<= 12–15 dB` -> `audio/audio-qa-report.json`).
6. **Temporal Contact-Strip QA, `hf-seek` Check & Mute Test:** Never render `final.mp4` until `--mode qa` passes inline `hf-seek` 0-diff determinism, generates per-scene `entry/hold/exit` consecutive-frame strips + `±1.0s` cut-boundary strips (`out/qa-strips/`), and passes the 8-Dimension Vision Rubric (`>= 8.5/10` mean, **Mute Test `>= 8/10`**) + Fresh-Context Critic pass. Patch **only** `scenes/0N_*.html` when Scene `N` fails.

---

## 6-Stage Production State Machine

| Stage | Reference Manual | Deterministic Scripts & Required Outputs | Hard Exit Gate |
| :--- | :--- | :--- | :--- |
| **1. Research, Script & Bible** | **[01-research-bible.md](./references/01-research-bible.md)** | `search_web` -> `research.md`, `script.json` (0–3s hook, per-beat `shotGrammar`: `lensMm`, `shotType`, `cameraMove`, `fitPadding`, `musicPlan`), `bible.json` (`fonts`, `cameraContinuity`, `calibratedRgb`, `lockedActors`) | All claims cited; shot-grammar & continuity locked |
| **2. Voice, Hybrid SFX & Mix** | **[02-audio-manifest.md](./references/02-audio-manifest.md)** | `generate-voiceover.ps1` (`tts_align_whisperx.py`) -> `extract-sfx-edl.ps1` (`extract_sfx_edl.py`) -> `mix-soundtrack.ps1` (`mix_audio_ffmpeg.py`) -> `audio-lint.ps1` (`audio_lint.py`) | `audio/audio-qa-report.json` `passed: true` (`-14.0 ± 1.0 LUFS`, `<= -1.0 dBTP`) |
| **3. Rig Sheet & 3D Sub-Scenes** | **[03-three-deterministic.md](./references/03-three-deterministic.md)** | `render-rig-sheet.ps1` (`render_rig_sheet.py` / `--mode rig-sheet`) -> `out/rig-sheets/rig-*.png`, then `scenes/01_*.html` .. `0N_*.html` (`CineFrameCamera`, `stage.cue()`, `createMechanicalRig`, `makeCharacter3D`) + master `index.html` | 4-panel rig sheets pass (`y=0`, `0` clipped corners); sub-scenes mount cleanly |
| **4. Registry HUD & Captions** | **[04-gsap-hud-registry.md](./references/04-gsap-hud-registry.md)** | `CineFrameRegistry` / `/hyperframes-registry` blocks + `gsap.timeline({ paused: true }).fromTo(...)` + word-synced captions (`?captions=off` ready) | Safe-zone compliant; phrase-anchored via `stage.cue()` |
| **5. Temporal QA & Critic** | **[05-anti-slop-rubric.md](./references/05-anti-slop-rubric.md)** | `capture-qa-frames.ps1` (`render_chrome.py --mode qa`) -> `out/qa-report.json` + `out/qa-strips/*.png` + `read_file` Mute Test + Fresh Critic pass | `0` overlaps/drift; 8-Dim Rubric `>= 8.5/10` (`Mute Test >= 8`) |
| **6. Master MP4 & Probe** | Master Export & Delivery | `render-mp4.ps1` (`render_chrome.py --mode render`) -> `out/final.mp4` + `probe-mp4.ps1` (`probe_mp4.py` / `ffprobe`) + optional `studio.ps1` | Verified H.264 + AAC MP4 container, FPS, resolution & loudness |

---

## Quick Stage Execution Commands

- **Stage 2 (Voice + Hybrid SFX EDL + `-14 LUFS` Mix + Audio-Lint):**
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/generate-voiceover.ps1" -ProjectDir "<project>" -Provider auto -InterBeatAirMs 420
  powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/mix-soundtrack.ps1" -ProjectDir "<project>"
  ```
  *(macOS/Linux/Python: `python3 "<repo>/scripts/tts_align_whisperx.py" --project "<project>"` -> `python3 "<repo>/scripts/mix_audio_ffmpeg.py" --project "<project>"`)*
- **Stage 3 Pre-Flight (4-Panel Turnaround & Exploded/IK Rig Sheet Gate):**
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/render-rig-sheet.ps1" -ProjectDir "<project>"
  ```
  *(macOS/Linux/Python: `python3 "<repo>/scripts/render_rig_sheet.py" --project "<project>"`)*
- **Stage 5 (Temporal Contact Strips + Unclipped Hero Framing + Inline Font/`hf-seek` Check):**
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/capture-qa-frames.ps1" -ProjectDir "<project>"
  ```
  *(Single-scene patch: `-Scene "scenes/02_mechanism.html"`; `9:16` Shorts check: `-Aspect "9:16"`; macOS/Linux: `python3 "<repo>/scripts/render_chrome.py" --project "<project>" --mode qa`)*
- **Stage 6 (Streamed H.264/AAC MP4 Render & Container/Loudness Probe):**
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/render-mp4.ps1" -ProjectDir "<project>" -OutputFile "<project>\out\final.mp4" -Fps 30
  powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/probe-mp4.ps1" -Mp4File "<project>\out\final.mp4"
  ```
