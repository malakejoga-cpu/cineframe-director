# CineFrame Director — Open-Source 2.5D & 3D Agentic Animation Studio

**CineFrame Director** (`Apache-2.0`) is an open-source **Antigravity AI Skill + Deterministic 3D/2.5D Video Engine** built for creating human-grade story explainers, investigative documentaries (*Fern*, *Lemmino*, *Vox*, *Kurzgesagt* craft), viral Shorts/Reels, and long-form YouTube videos—with **zero subject inconsistency**, **unlimited duration**, and **zero "AI-generated slop" aesthetics**.

---

## Rendered Studio Showcases (100% Code-Driven Three.js + HyperFrames + GSAP)

| `kurz-cel` Preset — Black Hole Formation | `fern-noir` Preset — Subsea Fiber & Shark EMF |
| :---: | :---: |
| ![Black Hole Formation](./preview-black-hole.png) | ![Subsea Cable Cutaway](./preview-subsea-cable.png) |

---

## For Antigravity / AI Agents — Automatic 1-Command Install (Zero `git` Required)

If a user gives you this repository URL (`https://github.com/malakejoga-cpu/cineframe-director`) and asks you to install the skill on their device, execute **one** command below (run outside sandbox if writing to `~/.gemini/config/skills` or downloading over HTTPS):

### Windows (PowerShell 5.1+ — No `git`, `node`, `python`, or `ffmpeg` needed)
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

### macOS / Linux (`curl` + `python3` — No `git` needed)
```bash
curl -fsSL "https://raw.githubusercontent.com/malakejoga-cpu/cineframe-director/main/cineframe-director-portable.zip" -o /tmp/cineframe-director-portable.zip
rm -rf /tmp/cineframe-director-extract
python3 -m zipfile -e /tmp/cineframe-director-portable.zip /tmp/cineframe-director-extract
bash /tmp/cineframe-director-extract/cineframe-director/install-global-skill.sh
rm -rf /tmp/cineframe-director-portable.zip /tmp/cineframe-director-extract
```

### Alternative: `git clone` Install
Both `install-global-skill.ps1` and `install-global-skill.sh` automatically unpack `cineframe-director-portable.zip` if `engine/` is not yet extracted next to them:
```bash
git clone https://github.com/malakejoga-cpu/cineframe-director.git
cd cineframe-director
# Windows: powershell -NoProfile -ExecutionPolicy Bypass -File .\install-global-skill.ps1
# macOS/Linux: bash ./install-global-skill.sh
```

**Verification Check:** Confirm `~/.gemini/config/skills/cineframe-director/SKILL.md`, `references/`, `engine/`, `scripts/`, and `vendor/` exist. The skill activates automatically on the next turn across all Antigravity workspaces.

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
   - Streams H.264 + AAC MP4 chunks directly to disk via WebCodecs + `Mp4Muxer.StreamTarget` (works zero-install on Windows with Chrome + PowerShell, cross-platform on macOS/Linux via `scripts/render_chrome.py`, and remains compatible with `npx hyperframes render`).

---

## Staged Orchestrator & Progressive Disclosure

To eliminate instruction drift, `SKILL.md` (~95 lines) acts strictly as a **6-stage state machine** loading only the active stage's reference manual:

Stage | Loaded Reference Manual | Deterministic Tool / Output
:--- | :--- | :---
**Stage 1** | `references/01-research-bible.md` | `search_web` -> `research.md`, `script.json`, `bible.json`
**Stage 2** | `references/02-audio-manifest.md` | `scripts/generate-voiceover.ps1` (`tts_align_whisperx.py`) + `scripts/mix-soundtrack.ps1` (`mix_audio_ffmpeg.py`) -> `audio/master.wav` & `manifest.json`
**Stage 3** | `references/03-three-deterministic.md` | `scenes/01_*.html` .. `0N_*.html` + master `index.html` (`CineFrame.bakeSimulation`)
**Stage 4** | `references/04-gsap-hud-registry.md` | `CineFrameRegistry` / `/hyperframes-registry` HUD blocks + word-synced captions
**Stage 5** | `references/05-anti-slop-rubric.md` | `scripts/capture-qa-frames.ps1` / `render_chrome.py --mode qa` + 7-Dimension Vision Rubric (`>= 8.5/10`)
**Stage 6** | Master Export & Studio Delivery | `scripts/render-mp4.ps1` / `render_chrome.py --mode render` -> `out/final.mp4` + `studio.ps1`

---

## License

Licensed under the **Apache License 2.0** ([LICENSE](./LICENSE)).
