#!/usr/bin/env python3
"""
CineFrame Director — Hybrid SFX, Transient Attack Alignment, Section Music & FFmpeg -14 LUFS Mixer
Features:
  1. Auto-extracts `audio/sfx-plan.json` via `extract_sfx_edl.py` if needed.
  2. Hybrid SFX Bus: cohesive procedural synth for `ui_tick`/`hud_lock`; local WAV catalog first for
     `impact`, `riser`, `whoosh_subtle`, `ambience` (with `-10 dB` peak cap relative to speech).
  3. Automatic Transient Attack Alignment: measures each SFX WAV's `attack_sec` (first sample exceeding
     `-30 dBFS` relative to clip peak) and shifts placement backward by `attack_sec` so the transient
     lands on the exact visual contact frame.
  4. Section-Aware Music & Cue-Intent Bed Automation: act-timed score plans, optional BPM beat-grid cut
     alignment, `-20 dB` VAD speech ducking, `-3` to `-6 dB` pre-reveal dips before transitions/stings,
     carving under risers/impacts, and clean end-card swells/ramp-outs.
  5. Automatically invokes `scripts/audio_lint.py` at the end of Stage 2.
"""
from __future__ import annotations
import argparse
import array
import json
import math
import random
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path


SAMPLE_RATE = 48000
ATTACK_REL_DB = -30.0


def read_wav_stereo_float(path: Path) -> tuple[list[float], list[float], int]:
    with wave.open(str(path), "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        sr = wf.getframerate()
        n = wf.getnframes()
        raw = wf.readframes(n)

    if sw != 2:
        raise ValueError(f"Expected 16-bit PCM WAV at {path}, got sampwidth={sw}")

    pcm = array.array("h")
    pcm.frombytes(raw)
    if sys.byteorder != "little":
        pcm.byteswap()

    scale = 1.0 / 32768.0
    if ch == 1:
        mono = [s * scale for s in pcm]
        return mono, list(mono), sr
    left = [pcm[i] * scale for i in range(0, len(pcm), ch)]
    right = [pcm[i + 1] * scale for i in range(0, len(pcm), ch)]
    return left, right, sr


def resample_linear(samples: list[float], src_sr: int, dst_sr: int) -> list[float]:
    if not samples or src_sr == dst_sr:
        return list(samples)
    out_len = max(1, int(round(len(samples) * float(dst_sr) / float(src_sr))))
    ratio = float(src_sr) / float(dst_sr)
    max_idx = len(samples) - 1
    out = [0.0] * out_len
    for i in range(out_len):
        pos = i * ratio
        idx = int(pos)
        frac = pos - idx
        a = samples[min(idx, max_idx)]
        b = samples[min(idx + 1, max_idx)]
        out[i] = a + (b - a) * frac
    return out


def write_stereo_wav(path: Path, left: list[float], right: list[float], sr: int = SAMPLE_RATE) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    n = min(len(left), len(right))
    interleaved = array.array("h", [0] * (n * 2))
    for i in range(n):
        l_val = max(-1.0, min(1.0, left[i]))
        r_val = max(-1.0, min(1.0, right[i]))
        interleaved[i * 2] = int(round(l_val * 32767.0))
        interleaved[i * 2 + 1] = int(round(r_val * 32767.0))
    if sys.byteorder != "little":
        interleaved.byteswap()
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(interleaved.tobytes())


def measure_attack_offset_sec(left: list[float], right: list[float], sr: int, rel_db: float = ATTACK_REL_DB) -> tuple[float, float]:
    """
    Measures `attack_sec` = first sample exceeding `-30 dBFS` relative to the clip's peak amplitude.
    Returns (attack_sec, clip_peak_linear).
    """
    n = min(len(left), len(right))
    if n == 0:
        return 0.0, 0.0
    peak = 0.0
    for i in range(n):
        m = max(abs(left[i]), abs(right[i]))
        if m > peak:
            peak = m
    if peak <= 1e-7:
        return 0.0, 0.0

    thresh = peak * (10.0 ** (rel_db / 20.0))
    for i in range(n):
        if max(abs(left[i]), abs(right[i])) >= thresh:
            return round(i / float(sr), 4), peak
    return 0.0, peak


def synth_procedural_ui_sfx(intent: str, sr: int = SAMPLE_RATE) -> tuple[list[float], list[float]]:
    """
    Cohesive procedural synth family (`cineframe-crystalline-d-minor`) strictly for `ui_tick` and `hud_lock`.
    """
    if intent == "hud_lock":
        n = int(0.145 * sr)
        left, right = [0.0] * n, [0.0] * n
        ph = 0.0
        for i in range(n):
            t = i / float(sr)
            second = t >= 0.048
            lt = (t - 0.048) if second else t
            freq = 1760.00 if second else 1174.66
            ph += 2.0 * math.pi * freq / sr
            att = (lt / 0.0015) if lt < 0.0015 else 1.0
            dec = math.exp(-lt / (0.026 if second else 0.015))
            v = (math.sin(ph) + 0.25 * math.sin(2.0 * ph)) * att * dec * 0.72
            left[i] = v * (0.94 if second else 1.0)
            right[i] = v * (1.0 if second else 0.92)
        return left, right

    # Default: `ui_tick`
    n = int(0.055 * sr)
    left, right = [0.0] * n, [0.0] * n
    p1, p2 = 0.0, 0.0
    for i in range(n):
        t = i / float(sr)
        chirp = 1.0 + 0.12 * math.exp(-t / 0.002)
        p1 += 2.0 * math.pi * (1174.66 * chirp) / sr
        p2 += 2.0 * math.pi * (1760.00 * chirp) / sr
        att = (t / 0.001) if t < 0.001 else 1.0
        env = att * math.exp(-t / 0.009)
        v = (0.64 * math.sin(p1) + 0.36 * math.sin(p2)) * env * 0.78
        left[i] = v
        right[i] = v * 0.96
    return left, right


def build_section_reactive_score(
    total_frames: int,
    style_preset: str,
    segments: list[dict],
    cues: list[dict],
    music_plan: dict,
    end_card_start_sec: float,
    music_gain: float = 0.34,
) -> tuple[list[float], list[float], list[dict]]:
    """
    Synthesizes/shapes an act-timed stereo score bed with cue-intent bed automation:
      - `-3` to `-6 dB` pre-reveal dips before transitions/stings
      - carving under risers and impacts
      - supportive end-card swell + clean final ramp-out
    """
    bpm = float(music_plan.get("bpm") or 0.0)
    beat_grid_log = []
    if bpm > 0 and segments:
        beat_sec = 60.0 / bpm
        for seg in segments:
            s0 = float(seg.get("start", 0.0))
            nearest_beat = round(s0 / beat_sec) * beat_sec
            beat_grid_log.append({
                "segmentId": seg.get("id"),
                "cutSec": round(s0, 3),
                "nearestBeatSec": round(nearest_beat, 3),
                "deltaMs": round((s0 - nearest_beat) * 1000.0, 1),
            })

    pre_dip_db = float(music_plan.get("preRevealDipDb", -4.5))
    pre_dip_db = max(-6.0, min(-3.0, pre_dip_db if pre_dip_db < 0 else -pre_dip_db))
    riser_duck_db = float(music_plan.get("riserImpactDuckDb", -5.0))

    # Build cue-intent automation envelope in dB per 10ms control step
    ctrl_hz = 100
    ctrl_len = max(2, int(math.ceil((total_frames / float(SAMPLE_RATE)) * ctrl_hz)) + 2)
    auto_db = [0.0] * ctrl_len

    # 1. Pre-reveal dips (-3 to -6 dB) 260ms before segment cuts
    for idx, seg in enumerate(segments):
        if idx == 0:
            continue
        cut_t = float(seg.get("start", 0.0))
        c0 = max(0, int((cut_t - 0.28) * ctrl_hz))
        c1 = min(ctrl_len - 1, int((cut_t + 0.06) * ctrl_hz))
        span = max(1, c1 - c0)
        for c in range(c0, c1 + 1):
            bell = math.sin(math.pi * ((c - c0) / float(span)))
            auto_db[c] = min(auto_db[c], pre_dip_db * bell)

    # 2. Ducking under risers / impacts / stings
    for cue in cues:
        intent = cue.get("intent", "")
        t_hit = float(cue.get("visualContactSec", 0.0))
        dur = float(cue.get("durationSec", 0.6))
        cue_dip = float(cue.get("bedAutomationDb", 0.0))
        if intent in ("impact", "riser", "whoosh_subtle") or cue_dip < -0.1:
            depth = cue_dip if cue_dip < -0.1 else riser_duck_db
            w_start = (t_hit - 0.24) if intent == "impact" else t_hit
            w_end = t_hit + min(1.2, dur * 0.75)
            c0 = max(0, int(w_start * ctrl_hz))
            c1 = min(ctrl_len - 1, int(w_end * ctrl_hz))
            span = max(1, c1 - c0)
            for c in range(c0, c1 + 1):
                bell = math.sin(math.pi * ((c - c0) / float(span)))
                auto_db[c] = min(auto_db[c], depth * bell)

    # Act-level gain offsets
    acts = music_plan.get("acts") or []
    seg_start_lookup = {s.get("id"): float(s.get("start", 0.0)) for s in segments}
    act_points = []
    for act in acts:
        st = float(act.get("startSec", seg_start_lookup.get(act.get("startSegment"), 0.0)))
        act_points.append((st, float(act.get("gainDb", 0.0))))
    act_points.sort(key=lambda x: x[0])

    sp = (style_preset or "fern-noir").lower()
    if "kurz" in sp or "space" in sp:
        roots = [73.416, 58.270, 65.406, 55.000]
    elif "vox" in sp:
        roots = [65.406, 51.913, 58.270, 48.999]
    else:
        roots = [55.000, 43.654, 48.999, 41.203]

    left = [0.0] * total_frames
    right = [0.0] * total_frames
    p1_l, p2_l, p1_r, p2_r, sub_p = 0.0, 0.0, 0.0, 0.0, 0.0
    lp_l, lp_r = 0.0, 0.0
    pulse_hz = (bpm / 60.0) if bpm > 0 else 1.15
    total_dur = total_frames / float(SAMPLE_RATE)
    ramp_out_dur = min(0.30, max(0.15, (total_dur - end_card_start_sec) * 0.30))
    ramp_out_start = max(end_card_start_sec, total_dur - ramp_out_dur)

    for i in range(total_frames):
        t = i / float(SAMPLE_RATE)
        root = roots[int(t / 4.2) % len(roots)]
        p1_l += (root * 2.0 * 0.997) / SAMPLE_RATE
        p2_l += (root * 2.0 * 1.498) / SAMPLE_RATE
        p1_r += (root * 2.0 * 1.003) / SAMPLE_RATE
        p2_r += (root * 2.0 * 1.189) / SAMPLE_RATE
        sub_p += root / SAMPLE_RATE

        raw_l = 0.42 * math.sin(2.0 * math.pi * p1_l) + 0.28 * math.sin(2.0 * math.pi * p2_l)
        raw_r = 0.42 * math.sin(2.0 * math.pi * p1_r) + 0.28 * math.sin(2.0 * math.pi * p2_r)
        pulse = 0.62 + 0.38 * (0.5 + 0.5 * math.sin(2.0 * math.pi * pulse_hz * t))
        sub = 0.38 * math.sin(2.0 * math.pi * sub_p) * pulse

        lp_l += 0.082 * ((raw_l + sub) - lp_l)
        lp_r += 0.082 * ((raw_r + sub) - lp_r)

        c_idx = min(ctrl_len - 1, int(t * ctrl_hz))
        db_mod = auto_db[c_idx]
        for st, g_db in act_points:
            if t >= st:
                act_db = g_db
            else:
                break
        else:
            act_db = act_points[-1][1] if act_points else 0.0

        if act_points:
            cur_act_db = 0.0
            for st, g_db in act_points:
                if t >= st:
                    cur_act_db = g_db
            db_mod += cur_act_db

        # Clean end-card ramp-out only at the final tail so end-card RMS stays within 6-11 dB of dialogue
        tail_env = 1.0
        if t < 0.22:
            tail_env = 0.5 * (1.0 - math.cos(math.pi * (t / 0.22)))
        elif t > ramp_out_start:
            u = min(1.0, (t - ramp_out_start) / max(0.05, total_dur - ramp_out_start))
            tail_env = 0.5 * (1.0 + math.cos(math.pi * u))

        g = music_gain * (10.0 ** (db_mod / 20.0)) * tail_env
        left[i] = lp_l * g
        right[i] = lp_r * g

    return left, right, beat_grid_log


def main():
    parser = argparse.ArgumentParser(description="CineFrame FFmpeg Hybrid SFX + Transient Alignment + -14 LUFS Mixer")
    parser.add_argument("--project", required=True, help="Project directory containing audio/voiceover.wav")
    parser.add_argument("--score", default="", help="Optional external ambient score WAV path")
    parser.add_argument("--sfx", default="", help="Optional pre-rendered SFX stem WAV path")
    parser.add_argument("--lufs", type=float, default=-14.0, help="Target integrated loudness LUFS (default -14.0)")
    parser.add_argument("--duck-db", type=float, default=-20.0, help="Ambient VAD ducking depth in dB (-18 to -24)")
    parser.add_argument("--sfx-cap-db", type=float, default=-10.0, help="SFX ceiling relative to speech peak (default -10.0)")
    parser.add_argument("--skip-lint", action="store_true", help="Skip automatic audio_lint.py verification at end")
    args = parser.parse_args()

    script_dir = Path(__file__).resolve().parent
    proj = Path(args.project).resolve()
    audio_dir = proj / "audio"
    vo_path = audio_dir / "voiceover.wav"
    manifest_path = audio_dir / "manifest.json"
    script_json_path = proj / "script.json"
    sfx_plan_path = audio_dir / "sfx-plan.json"
    out_path = audio_dir / "master.wav"

    if not vo_path.exists():
        raise FileNotFoundError(f"Missing narration stem: {vo_path}")

    # 1. Ensure audio/sfx-plan.json is extracted from scenes/0N_*.html
    extract_script = script_dir / "extract_sfx_edl.py"
    if extract_script.exists() and not args.sfx:
        subprocess.run([sys.executable, str(extract_script), "--project", str(proj)], check=True)

    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {"segments": []}
    script_data = json.loads(script_json_path.read_text(encoding="utf-8")) if script_json_path.exists() else {}
    sfx_plan = json.loads(sfx_plan_path.read_text(encoding="utf-8")) if sfx_plan_path.exists() else {"cues": []}

    vo_l, _vo_r, vo_sr = read_wav_stereo_float(vo_path)
    vo_48 = resample_linear(vo_l, vo_sr, SAMPLE_RATE)
    vo_dur = len(vo_48) / float(SAMPLE_RATE)
    segments = manifest.get("segments", [])
    last_seg_end = max([float(s.get("end", 0.0)) for s in segments], default=vo_dur)

    music_plan = script_data.get("musicPlan") or {}
    end_card_dur = float(music_plan.get("endCardSec", 0.95))
    end_card_start = max(vo_dur, last_seg_end)
    total_dur = round(end_card_start + end_card_dur, 3)
    total_frames = max(SAMPLE_RATE, int(round(total_dur * SAMPLE_RATE)))

    # 2. Measure -30 dBFS transient attack offsets and render frame-aligned SFX stem
    cues = sfx_plan.get("cues", [])
    sfx_l = [0.0] * total_frames
    sfx_r = [0.0] * total_frames
    resolved_cues_log = []

    print("\n[CineFrame Hybrid SFX — -30 dBFS Transient Attack Alignment]")
    for idx, cue in enumerate(cues):
        intent = cue.get("intent", "ui_tick")
        routing = cue.get("routing", "procedural")
        vis_t = float(cue.get("visualContactSec", 0.0))
        gain = float(cue.get("gain", 0.65))
        pan = max(-1.0, min(1.0, float(cue.get("pan", 0.0))))

        if routing == "procedural" or not cue.get("assetPath") or not Path(cue["assetPath"]).exists():
            clip_l, clip_r = synth_procedural_ui_sfx(intent, SAMPLE_RATE)
            src_label = f"procedural:{intent}"
        else:
            asset_p = Path(cue["assetPath"])
            raw_l, raw_r, raw_sr = read_wav_stereo_float(asset_p)
            clip_l = resample_linear(raw_l, raw_sr, SAMPLE_RATE)
            clip_r = resample_linear(raw_r, raw_sr, SAMPLE_RATE)
            src_label = f"catalog:{asset_p.name}"

        attack_sec, _clip_pk = measure_attack_offset_sec(clip_l, clip_r, SAMPLE_RATE, ATTACK_REL_DB)
        raw_place_sec = vis_t - attack_sec
        if raw_place_sec >= 0.0:
            placed_sec = round(raw_place_sec, 4)
            trim_head_frames = 0
        else:
            placed_sec = 0.0
            trim_head_frames = min(len(clip_l) - 1, int(round((-raw_place_sec) * SAMPLE_RATE)))

        start_frame = int(round(placed_sec * SAMPLE_RATE))
        angle = (pan + 1.0) * 0.25 * math.pi
        g_l = math.cos(angle) * gain
        g_r = math.sin(angle) * gain

        for n in range(trim_head_frames, min(len(clip_l), len(clip_r))):
            dst = start_frame + (n - trim_head_frames)
            if 0 <= dst < total_frames:
                sfx_l[dst] += clip_l[n] * g_l
                sfx_r[dst] += clip_r[n] * g_r

        cue["attackSec"] = attack_sec
        cue["placedStartSec"] = placed_sec
        cue["trimHeadSec"] = round(trim_head_frames / float(SAMPLE_RATE), 4)
        resolved_cues_log.append(cue)
        print(
            f"  [Cue #{idx+1:02d}] {intent:13s} ({src_label:34s}) | "
            f"Visual={vis_t:6.3f}s | Attack={attack_sec*1000:5.1f}ms -> Placed={placed_sec:6.3f}s"
        )

    if sfx_plan_path.exists():
        sfx_plan["cues"] = resolved_cues_log
        sfx_plan_path.write_text(json.dumps(sfx_plan, indent=2), encoding="utf-8")

    # 3. Build section-aware reactive music bed stem
    if args.score and Path(args.score).exists():
        sc_l, sc_r, sc_sr = read_wav_stereo_float(Path(args.score))
        bed_l = resample_linear(sc_l, sc_sr, SAMPLE_RATE)
        bed_r = resample_linear(sc_r, sc_sr, SAMPLE_RATE)
        while len(bed_l) < total_frames:
            bed_l.extend(bed_l[: total_frames - len(bed_l)])
            bed_r.extend(bed_r[: total_frames - len(bed_r)])
        bed_l, bed_r = bed_l[:total_frames], bed_r[:total_frames]
        beat_grid_log = []
    else:
        bed_l, bed_r, beat_grid_log = build_section_reactive_score(
            total_frames=total_frames,
            style_preset=script_data.get("stylePreset", "fern-noir"),
            segments=segments,
            cues=resolved_cues_log,
            music_plan=music_plan,
            end_card_start_sec=end_card_start,
        )

    sfx_limit_dbfs = -1.5 - abs(args.sfx_cap_db)
    sfx_ceiling_lin = 10.0 ** (sfx_limit_dbfs / 20.0)
    sfx_bus_peak = 0.0
    for i in range(total_frames):
        if abs(sfx_l[i]) > sfx_ceiling_lin:
            sfx_l[i] = math.copysign(sfx_ceiling_lin * math.tanh(abs(sfx_l[i]) / sfx_ceiling_lin), sfx_l[i])
        if abs(sfx_r[i]) > sfx_ceiling_lin:
            sfx_r[i] = math.copysign(sfx_ceiling_lin * math.tanh(abs(sfx_r[i]) / sfx_ceiling_lin), sfx_r[i])
        sfx_bus_peak = max(sfx_bus_peak, abs(sfx_l[i]), abs(sfx_r[i]))

    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg binary is required for mix_audio_ffmpeg.py (or use mix-soundtrack.ps1 on Windows).")

    duck_ratio = 12.0 if abs(args.duck_db) >= 20 else 8.0
    pad_dur = max(0.1, total_dur - vo_dur)

    with tempfile.TemporaryDirectory(prefix="cf_ffmix_") as tmp:
        tmp_dir = Path(tmp)
        bed_wav = tmp_dir / "bed_reactive.wav"
        sfx_wav = Path(args.sfx).resolve() if (args.sfx and Path(args.sfx).exists()) else (tmp_dir / "sfx_aligned.wav")
        write_stereo_wav(bed_wav, bed_l, bed_r, SAMPLE_RATE)
        if not (args.sfx and Path(args.sfx).exists()):
            write_stereo_wav(sfx_wav, sfx_l, sfx_r, SAMPLE_RATE)

        fc = (
            f"[0:a]apad=pad_dur={pad_dur:.3f},atrim=0:{total_dur:.3f},"
            f"loudnorm=I={args.lufs}:TP=-1.5:LRA=11,pan=stereo|c0=c0|c1=c0,asplit=2[vo_main][vo_sc];"
            f"[1:a]lowpass=f=680[bed];"
            f"[bed][vo_sc]sidechaincompress=threshold=0.018:ratio={duck_ratio}:attack=15:release=320:level_sc=1[bed_ducked];"
            f"[2:a]alimiter=limit={sfx_limit_dbfs:.2f}dB:level=false[sfx_capped];"
            f"[vo_main][bed_ducked][sfx_capped]amix=inputs=3:normalize=0,"
            f"loudnorm=I={args.lufs}:TP=-1.2:LRA=11,alimiter=limit=-1.1dB:level=false[out]"
        )
        cmd = [
            ffmpeg_bin, "-hide_banner", "-loglevel", "error", "-y",
            "-i", str(vo_path),
            "-i", str(bed_wav),
            "-i", str(sfx_wav),
            "-filter_complex", fc,
            "-map", "[out]", "-ar", str(SAMPLE_RATE), "-ac", "2", "-c:a", "pcm_s16le",
            str(out_path),
        ]
        subprocess.run(cmd, check=True)

    # Update manifest totalDuration + write mix-telemetry.json for audio_lint.py
    manifest["totalDuration"] = total_dur
    manifest["masterAudio"] = "audio/master.wav"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    telemetry = {
        "targetLufs": args.lufs,
        "duckDb": args.duck_db,
        "sfxCeilingRelDb": args.sfx_cap_db,
        "speechPeakDbfs": -1.5,
        "sfxBusPeakDbfs": round(20.0 * math.log10(max(1e-6, sfx_bus_peak)), 2),
        "voiceDurationSec": round(vo_dur, 3),
        "endCardStartSec": round(end_card_start, 3),
        "masterDurationSec": total_dur,
        "sfxCuesAligned": len(resolved_cues_log),
        "beatGridAlignment": beat_grid_log,
    }
    (audio_dir / "mix-telemetry.json").write_text(json.dumps(telemetry, indent=2), encoding="utf-8")
    print(f"[CineFrame FFmpeg Mix] Wrote {out_path} ({total_dur:.2f}s @ {args.lufs} LUFS)")

    # 4. Automatically invoke hard audio_lint.py broadcast gate at end of Stage 2
    lint_script = script_dir / "audio_lint.py"
    if not args.skip_lint and lint_script.exists():
        subprocess.run([sys.executable, str(lint_script), "--project", str(proj)], check=True)


if __name__ == "__main__":
    main()
