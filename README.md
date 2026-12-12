# CineFrame Director — Open-Source 2.5D & 3D Agentic Animation Studio

**CineFrame Director** (`Apache-2.0`) is an open-source **Antigravity AI Skill + Deterministic 3D/2.5D Video Engine** built for creating human-grade story explainers, investigative documentaries (*Fern*, *Lemmino*, *Vox*, *Kurzgesagt* craft), viral Shorts/Reels, and long-form YouTube videos—with **zero subject inconsistency**, **unlimited duration**, and **zero "AI-generated slop" aesthetics**.

## Rendered Studio Showcases (100% Code-Driven Three.js + HyperFrames + GSAP)

| kurz-cel Preset — Black Hole Formation | ern-noir Preset — Subsea Fiber & Shark EMF |
| :---: | :---: |
| ![Black Hole Formation](./preview-black-hole.png) | ![Subsea Cable Cutaway](./preview-subsea-cable.png) |

---

## Install on Any Device in 10 Seconds (Antigravity Global Skill)

1. Download **[cineframe-director-portable.zip](./cineframe-director-portable.zip)** from this repository (336 KB self-contained bundle with SKILL.md, all 5 stage manuals, engine/, scripts/, and endor/ Three.js + GSAP + Mp4Muxer offline).
2. Extract and drop the **cineframe-director** folder into your global Antigravity skills directory:
   - **Windows:** `C:\Users\<YourUsername>\.gemini\config\skills\cineframe-director` *(or run `powershell -NoProfile -ExecutionPolicy Bypass -File .\install-global-skill.ps1`)*
   - **macOS / Linux:** `~/.gemini/config/skills/cineframe-director` *(or run `bash ./install-global-skill.sh`)*

---
---

## Architectural Highlights

1. **HyperFrames Per-Scene Sub-Compositions (`scenes/01_*.html`):**
   - Every narrative beat in `audio/manifest.json` maps to an isolated sub-composition (`data-composition-src="scenes/01_hook.html"`) stitched by root `index.html` (`data-composition-id="main"`, `window.__timelines["main"]`, `hf-seek`).
   - When the Visual QA Critic flags Scene 3, the agent patches **only** `scenes/03_*.html`—preventing context bloat and regressions in passing scenes.
2. **Deterministic Three.js Physics & State (`hf-seek` Safe):**
   - Enforces pure analytical math `f(t)` for cameras/shaders/articulated rigs **plus** `CineFrame.bakeSimulation(...)` (pre-baking stateful particle/physics simulations headlessly at fixed `1/60s` into `frames[]` on init and reading `frames[currentFrame]` on out-of-order `hf-seek` jumps).
3. **Locked Subject & Style Bible (`bible.json` + Actor Registry):**
   - Three studio presets (`fern-noir`, `kurz-cel`, `vox-editorial`) and parametric Three.js actor rigs (`engine/cineframe-actors.js`) keep geometry, proportions, materials, and lighting 100% consistent from Shot 1 to Shot 100.
4. **Pluggable TTS + WhisperX Forced Phoneme Alignment:**
   - **Kokoro-82M** for fast, free local voice synthesis (with zero-network Windows Broadcast Speech fallback) and pluggable production APIs (**ElevenLabs `/with-timestamps`** and **Fish Audio**).
   - Uses **WhisperX** (`faster-whisper` + `wav2vec2` forced phoneme alignment) or native TTS phoneme boundaries (`< 15ms` accuracy)—never retired Chatterbox or drifting plain-Whisper timestamps.
5. **Broadcast Audio Mixing & SFX Bus (`-14 LUFS` Spec):**
   - Normalizes narration to **`-14.0 LUFS`** (`-1.5 dBTP`), auto-ducks ambient score beds by **`-18 to -24 dB`** (`-20 dB` default) on voice activity, and hard-caps procedural stereo SFX peaks at **`-10 dB` relative to speech**.
6. **Registry-First 2D Motion Graphics & Unlimited Streamed MP4 Render:**
   - Leverages `/hyperframes-registry` (`npx hyperframes catalog`) and built-in `CineFrameRegistry` blocks (`engine/cineframe-registry.js`) for 3D-projected leader-line callouts, kinetic stats, data charts, citations, and word-synced captions.
   - Streams H.264 + AAC MP4 chunks directly to disk via WebCodecs + `Mp4Muxer.StreamTarget` (works out of the box on Windows with Chrome + PowerShell, and remains compatible with `npx hyperframes render`).

---

## Staged Orchestrator & Progressive Disclosure

To eliminate instruction drift, `.agents/skills/cineframe-director/SKILL.md` (~90 lines) acts strictly as a **6-stage state machine** loading only the active stage's reference manual:

Stage | Loaded Reference Manual | Deterministic Tool / Output
:--- | :--- | :---
**Stage 1** | `references/01-research-bible.md` | `search_web` -> `research.md`, `script.json`, `bible.json`
**Stage 2** | `references/02-audio-manifest.md` | `scripts/generate-voiceover.ps1` (`tts_align_whisperx.py`) + `scripts/mix-soundtrack.ps1` (`mix_audio_ffmpeg.py`) -> `audio/master.wav` & `manifest.json`
**Stage 3** | `references/03-three-deterministic.md` | `scenes/01_*.html` .. `0N_*.html` + master `index.html` (`CineFrame.bakeSimulation`)
**Stage 4** | `references/04-gsap-hud-registry.md` | `CineFrameRegistry` / `/hyperframes-registry` HUD blocks + word-synced captions
**Stage 5** | `references/05-anti-slop-rubric.md` | `scripts/capture-qa-frames.ps1` (`-Scene` single-scene patch loop) + 7-Dimension Multimodal Vision Rubric (`>= 8.5/10`)
**Stage 6** | Master Export & Studio Delivery | `scripts/render-mp4.ps1` -> `out/final.mp4` + `scripts/studio.ps1` (`?captions=off` for **CaptionSpark Studio**)

---

## Quick Start Commands (Windows Zero-Install)

```powershell
# 1. Generate narration + forced word timestamps (Kokoro-82M / Broadcast fallback)
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\generate-voiceover.ps1 -ProjectDir .\examples\subsea-cable-explainer

# 2. Mix -14 LUFS narration + -20 dB VAD-ducked score + -10 dB capped procedural SFX
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\mix-soundtrack.ps1 -ProjectDir .\examples\subsea-cable-explainer

# 3. Run Director Visual QA across all scenes (or pass -Scene "scenes/03_mechanism.html")
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\capture-qa-frames.ps1 -ProjectDir .\examples\subsea-cable-explainer

# 4. Render 1080p H.264 + AAC Master MP4
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\render-mp4.ps1 -ProjectDir .\examples\subsea-cable-explainer -Fps 30

# 5. Launch Interactive CineFrame Director Studio in Chrome
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\studio.ps1 -ProjectDir .\examples\subsea-cable-explainer -Port 8788
```

To install `cineframe-director` globally across all Antigravity workspaces on your machine:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-global-skill.ps1
```

---

## License

Licensed under the **Apache License 2.0** ([LICENSE](./LICENSE)).
