# Stage 2 Reference — Natural Voice, Hybrid SFX, Section Music & `-14 LUFS` Audio-Lint

Load this manual **only during Stage 2**. Audio timing is synthesized, force-aligned, mixed, and broadcast-linted *before* final rendering so every camera cut, 3D cutaway, kinetic caption, and physical SFX transient locks to exact frame boundaries.

---

## 1. Pluggable Natural TTS, Prosody Chaining & Pacing Telemetry

> **Deprecation Rule:** Never use Chatterbox (unmaintained/retired since August 2026) and never rely on plain Whisper word timestamps (`100–300ms` drift).

CineFrame isolates voice synthesis behind `-Provider` (`scripts/generate-voiceover.ps1`) / `--provider` (`scripts/tts_align_whisperx.py`) while outputting the unified `audio/voiceover.wav` + `audio/manifest.json` contract:

Provider ID | Tier & Capabilities | Prosody & Alignment Source
:--- | :--- | :---
`kokoro` *(default local)* | **Free Local Draft & Indie Master:** **Kokoro-82M** ONNX (`am_adam`, `bm_fable`, `bm_george`, `af_heart`). | Zero API key. Pair with **WhisperX** (`wav2vec2` forced alignment) or calibrated syllable-acoustic bounds.
`elevenlabs` | **Production Cloud Expressiveness:** ElevenLabs `/v1/text-to-speech/{voice_id}/with-timestamps`. | Set `ELEVENLABS_API_KEY`. Passes adjacent beats via **`previous_text` & `next_text` prosody chaining** + native `0ms`-drift timestamps.
`fish` | **Production Cloud Expressiveness:** Fish Audio (`api.fish.audio/v1/tts`). | Set `FISH_API_KEY`. Prosody context + **WhisperX** forced phoneme alignment.
`sapi` | **Zero-Network Offline Fallback:** Windows `.NET` / OneCore Speech + broadcast EQ chain. | Built into Windows; hardware PCM `SpeakProgress` word offsets.

### Natural Narration & Boundary Rules (Mandatory)
1. **Prosody Chaining Across Cuts:** When synthesizing beat `i` with ElevenLabs (or context-aware providers), always pass `segments[i-1].text` as `previous_text` and `segments[i+1].text` as `next_text` so vocal pitch and cadence flow naturally across scene cuts.
2. **Per-Beat `syllables_per_second` Telemetry (Zero Speed-Stretching):** Every segment in `audio/manifest.json` logs `syllable_count`, `syllables_per_second`, and `pacing_flag` (`optimal`: `2.8–6.2 syl/s`, `dragging`: `< 2.8`, `rushed`: `> 6.2`). Rewrite rushed/dragging copy rather than time-stretching audio.
3. **Inter-Beat Breath / Reveal Air (`300–600ms` Default):** Insert `300–600ms` (default `420ms`, configurable via `-InterBeatAirMs` / `--breath-ms`, `script.json -> interBeatAirMs`, or per-segment `breathAfterMs`) so reveals land with editorial weight.
4. **Hard `30ms` Segment Boundary Fades:** Apply `30ms` fade-in and fade-out (`afade=t=in:st=0:d=0.03,afade=t=out:st={dur-0.03}:d=0.03`) to every stitched segment to eliminate splice clicks/pops.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/generate-voiceover.ps1" -ProjectDir "<project>" -Provider auto -InterBeatAirMs 420
# Python + WhisperX / ElevenLabs CLI:
python "<repo>/scripts/tts_align_whisperx.py" --project "<project>" --provider kokoro --aligner whisperx --breath-ms 420
```

---

## 2. Hybrid SFX Pipeline, Visible-Event EDL & Transient Attack Alignment

### The Hybrid SFX Routing Law (`assets/sfx/catalog.json`)
- **Procedural Synth ONLY for Cohesive Micro-UI (`ui_tick`, `hud_lock`):** Use deterministic procedural synthesis strictly for small HUD telemetry ticks and reticle lock-ons sharing **one cohesive sonic family** (`cineframe-crystalline-d-minor`).
- **Catalog-First for Physical Foley (`impact`, `riser`, `whoosh_subtle`, `ambience`):** Pull physical impacts, tension risers, lens whooshes, and room ambiences from `<repo>/assets/sfx/catalog.json` (`assets/sfx/<intent>/*.wav`) **first**. Fall back to ElevenLabs Sound Generation (`/v1/sound-generation`) **only** for missing cues, caching the generated WAV directly into `assets/sfx/<intent>/` for reuse.
- **Every SFX Must Tie to a Visible Event:** Never scatter random background foley. Declare SFX cues on visible scene elements in `scenes/0N_*.html` using `data-sfx-intent`, `data-sfx-start` (seconds or `cue('spoken phrase', offset)`), `data-sfx-dur`, and `data-sfx-event`:

```html
<!-- Inside scenes/01_hook.html: tied directly to visible 3D / HUD actions -->
<div class="cf-sfx-marker" data-sfx-intent="ui_tick" data-sfx-start="cue('Ninety-nine percent')" data-sfx-dur="0.06" data-sfx-event="Hero 99% stat card pop"></div>
<div class="cf-sfx-marker" data-sfx-intent="whoosh_subtle" data-sfx-start="cue('It races across', -0.18)" data-sfx-dur="0.58" data-sfx-event="50mm Atlantic trunk camera dive"></div>
<div class="cf-sfx-marker" data-sfx-intent="impact" data-sfx-start="cue('pitch-black ocean floor')" data-sfx-dur="1.25" data-sfx-event="Abyssal trunk reveal slam"></div>
```

Extract the frame-accurate SFX Edit Decision List (`audio/sfx-plan.json`) across all `scenes/0N_*.html`:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/extract-sfx-edl.ps1" -ProjectDir "<project>"
# Cross-platform Python CLI:
python "<repo>/scripts/extract_sfx_edl.py" --project "<project>"
```

### Automatic `-30 dBFS` Transient Attack-Offset Alignment
Pre-recorded impacts and whooshes often have `40–150ms` of soft air wind-up before their physical transient, making naive timestamp placement feel late. Both `scripts/mix_audio_ffmpeg.py` and `scripts/mix-soundtrack.ps1` measure each SFX WAV's **`attack_sec`** (first sample exceeding **`-30 dBFS` relative to the clip's peak**) and shift placement backward by `attack_sec` (`placed_time = visual_contact_time - attack_sec`) so the transient hits on the **exact visual contact frame**.

---

## 3. Section-Aware Music, Bed Automation & Hard `audio_lint` Gate

Bus / Check | Hard Broadcast Specification
:--- | :---
**1. Narration Foreground** | Integrated program loudness **`-14.0 LUFS` (`±1.0 LU` tolerance)**, true-peak ceiling **`<= -1.0 dBTP`**.
**2. Reactive Music Bed** | Act-timed score plan (`script.json -> musicPlan`, optional BPM beat-grid alignment) + **`-18 to -24 dB` VAD speech ducking** + **cue-intent automation**: **`-3 to -6 dB` pre-reveal dips** before transitions/stings, carving under `riser`/`impact` hits, and smooth end-card swells/ramp-outs.
**3. SFX Bus Cap** | Hard-capped at **`-10 dB` relative to speech peak**; SFX peaks may NEVER exceed speech.
**4. Per-Section Balance** | `audio_lint` audits RMS across **`dialogue`**, **`music_only_transitions`** (inter-beat breath air), and **`end_card`**, failing if the end card drops **`> 12–15 dB` below dialogue** unintentionally.

### Running Stage 2B + Automatic Broadcast `audio_lint` Gate
Both mixers automatically invoke the broadcast audio linter at the end of Stage 2 and write `<project>/audio/audio-qa-report.json`:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<repo>/scripts/mix-soundtrack.ps1" -ProjectDir "<project>"
# Or via Python + FFmpeg filtergraph & ebur128:
python "<repo>/scripts/mix_audio_ffmpeg.py" --project "<project>"
python "<repo>/scripts/audio_lint.py" --project "<project>"
```
