---
name: cineframe-director
description: >-
  Directs, scripts, choreographs, critiques, and renders broadcast-grade 2.5D and
  3D animated story explainers, investigative documentaries (Fern, Kurzgesagt,
  Vox studio quality), viral Shorts/Reels, and long-form YouTube videos using
  HyperFrames sub-compositions, deterministic Three.js, GSAP/Registry HUD blocks,
  pluggable TTS + WhisperX forced alignment, -14 LUFS broadcast mixing, and
  anti-slop Visual QA. Activate whenever asked to create, direct, critique, or
  upgrade an animated video or story explainer.
---

# CineFrame Director — Staged Animation Studio Orchestrator

CineFrame Director operates as a **strict 6-stage state machine**. Load **only** the reference manual assigned to your active stage to prevent instruction drift.

Resolve `<repo>` dynamically (never hardcode a user-specific desktop path):
1. **Self-contained global install (`~/.gemini/config/skills/cineframe-director/`):** If `./scripts` and `./engine` exist in the same folder as this `SKILL.md`, `<repo>` is **this skill directory itself**.
2. **Source repository workspace mode (`.agents/skills/cineframe-director/`):** Otherwise, `<repo>` is three directories up from this `SKILL.md` (or the path in `repo-root.txt` if present).

---

## 6 Non-Negotiable Studio Laws

1. **Deterministic Physics & State (`hf-seek` Safe):** HyperFrames seeks frames in arbitrary order (e.g., frame `140` then frame `12`). Every Three.js transform/shader MUST use either **(a) pure math `f(t)`** or **(b) pre-baked simulation cache** (`CineFrame.bakeSimulation` stepped headlessly at fixed `1/60s` on init, reading `frames[currentFrame]` inside `hf-seek`). Never use `delta` accumulators, live physics ticks, `Math.random()`, or `setTimeout`.
2. **Per-Scene Sub-Compositions:** Never put multiple scenes into one monolithic `index.html`. Map every beat in `audio/manifest.json` to an isolated sub-composition (`scenes/01_hook.html`, `scenes/02_mechanism.html`, ...) stitched by the root `index.html` (`data-composition-src`).
3. **Pluggable TTS + Forced Alignment Only:** Use **Kokoro-82M** for fast free local drafts (or Broadcast SAPI fallback offline) and pluggable cloud APIs (**ElevenLabs `/with-timestamps`** or **Fish Audio**) for production renders. Never use retired Chatterbox, and never rely on plain Whisper word timestamps—use **WhisperX** (`faster-whisper` + `wav2vec2` forced alignment) or native TTS phoneme boundaries (`< 15ms` drift).
4. **Broadcast Audio Mixing & SFX Bus:** Normalize narration to **`-14 LUFS`** (`-1.5 dBTP`), auto-duck ambient score beds by **`-18 to -24 dB`** on voice activity, and hard-cap SFX peaks at **`-10 dB` relative to speech**.
5. **Registry Blocks Before Custom 2D Code:** Check HyperFrames' `/hyperframes-registry` (`npx hyperframes catalog` / `npx hyperframes add <block>`) and `CineFrameRegistry` (`engine/cineframe-registry.js`) before hand-coding charts, maps, titles, captions, or transitions.
6. **Mandatory Single-Scene Visual QA Gate:** Never render `final.mp4` until every scene passes `capture-qa-frames.ps1` + multimodal `read_file` PNG inspection (`>= 8.5/10` mean, zero dimension `< 8/10`). When Scene `N` fails QA, patch **only** `scenes/0N_*.html`.

---

## Staged Production State Machine

### Stage 1 — Fact Research, Retention Script & Locked Bible
- **Load Manual:** **[01-research-bible.md](./references/01-research-bible.md)**
- **Actions:**
  1. Run `search_web` to verify all facts, metrics, and primary citations -> write `<project>/research.md`.
  2. Author `<project>/script.json` (0–3s paradox hook, 3-second visual delta cadence, phonetic numbers, `sfxCues`).
  3. Lock `<project>/bible.json` (`stylePreset`: `fern-noir` | `kurz-cel` | `vox-editorial`, hex palette, virtual lenses, `lockedActors`).
- **Exit Gate:** Every claim in `script.json` is cited in `research.md`; zero banned AI-slop phrases.

### Stage 2 — Pluggable TTS, Forced Alignment & `-14 LUFS` Ducked Mix
- **Load Manual:** **[02-audio-manifest.md](./references/02-audio-manifest.md)**
- **Actions:**
  1. Synthesize narration + forced word alignment (`voiceover.wav`, `manifest.json`, `captions.srt`):
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/generate-voiceover.ps1" -ProjectDir "<project>" -Provider auto
     ```
     *(Or run `python "<repo>/scripts/tts_align_whisperx.py" --project "<project>"` when Python + WhisperX are active; supports `-Provider kokoro|elevenlabs|fish|sapi`.)*
  2. Render the `-14 LUFS` broadcast master with `-20 dB` VAD score ducking and `-10 dB` SFX peak cap (`audio/master.wav`):
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/mix-soundtrack.ps1" -ProjectDir "<project>"
     ```
     *(Or `python "<repo>/scripts/mix_audio_ffmpeg.py" --project "<project>"` when FFmpeg CLI is preferred.)*
- **Exit Gate:** Read `<project>/audio/manifest.json` and confirm monotonic word/segment timestamps + `master.wav`.

### Stage 3 — Isolated Per-Scene 3D Sub-Compositions
- **Load Manual:** **[03-three-deterministic.md](./references/03-three-deterministic.md)**
- **Actions:**
  1. Create one self-contained HyperFrames sub-composition per segment: `<project>/scenes/01_<id>.html`, `02_<id>.html`, etc., using locked actors from `bible.json`, pure math `f(t)`, and `CineFrame.bakeSimulation(...)` for any particle/physics motion.
  2. Create the lightweight master timeline stitcher `<project>/index.html` (`data-composition-id="main"`) mounting each scene via `data-composition-src` at its exact `manifest.json` `[start, end]` window.

### Stage 4 — Registry Blocks, GSAP Motion Graphics & 3D HUD Layer
- **Load Manual:** **[04-gsap-hud-registry.md](./references/04-gsap-hud-registry.md)**
- **Actions:**
  1. Attach `/hyperframes-registry` / `CineFrameRegistry` blocks (charts, citations, chapter bars, kinetic titles, transitions) and 3D-projected leader-line callouts inside each scene's safe zones.
  2. Bind word-synced viral captions from `manifest.json` (preserving `?captions=off` for optional `viral-auto-caption` CaptionSpark Studio post-styling).

### Stage 5 — Anti-Slop Visual QA & Targeted Single-Scene Patch Loop
- **Load Manual:** **[05-anti-slop-rubric.md](./references/05-anti-slop-rubric.md)**
- **Actions:**
  1. Capture deterministic 1080p PNG snapshots + layout telemetry across every scene:
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/capture-qa-frames.ps1" -ProjectDir "<project>"
     ```
     *(Pass `-Scene "scenes/03_mechanism.html"` to re-verify a single patched scene in isolation. On macOS/Linux, run `python3 "<repo>/scripts/render_chrome.py" --project "<project>" --mode qa`.)*
  2. Verify `0` errors in `<project>/out/qa-report.json` AND inspect every PNG in `<project>/out/qa-frames/` via `read_file` against the 7-Dimension Rubric.
- **Exit Gate:** Mean score `>= 8.5/10`, zero dimension `< 8.0/10`, zero HUD overlaps or safe-zone breaches.

### Stage 6 — Master Streamed MP4 Render & Studio Delivery
- **Actions:**
  1. Render deterministic H.264 + AAC MP4 (`Mp4Muxer.StreamTarget` disk chunk streaming, unlimited duration):
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/render-mp4.ps1" -ProjectDir "<project>" -OutputFile "<project>\out\final.mp4" -Fps 30
     ```
     *(On macOS/Linux: `python3 "<repo>/scripts/render_chrome.py" --project "<project>" --mode render --fps 30`.)*
  2. Optional live Director Studio server (`BypassSandbox: true` if user opens in Chrome):
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/studio.ps1" -ProjectDir "<project>" -Port 8788
     ```
