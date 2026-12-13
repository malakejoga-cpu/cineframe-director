#!/usr/bin/env python3
"""
CineFrame Director — Hard Broadcast Audio Loudness & Section Balance Linter (`audio_lint.py`)
Runs `ffmpeg ebur128` (with exact ITU-R BS.1770-4 48kHz K-weighting + 4x True-Peak fallback)
and per-section RMS checks (`dialogue`, `music_only_transitions`, `end_card`).
Writes `<project>/audio/audio-qa-report.json` and exits non-zero (1) if ANY hard rule fails:
  1. Integrated loudness outside `-14.0 LUFS (±1.0 LU)` -> must be within `[-15.0, -13.0] LUFS`
  2. True Peak exceeds `-1.0 dBTP`
  3. SFX peaks exceed speech peak
  4. End card drops more than `12-15 dB` (default `13.5 dB`) below dialogue RMS unintentionally
"""
from __future__ import annotations
import argparse
import array
import json
import math
import re
import shutil
import subprocess
import sys
import wave
from pathlib import Path
from typing import Optional


def read_wav_channels_48k(path: Path) -> tuple[list[float], list[float], int, int]:
    with wave.open(str(path), "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        sr = wf.getframerate()
        n = wf.getnframes()
        raw = wf.readframes(n)

    if sw == 2:
        pcm = array.array("h")
        pcm.frombytes(raw)
        if sys.byteorder != "little":
            pcm.byteswap()
        scale = 1.0 / 32768.0
        vals = [x * scale for x in pcm]
    elif sw == 1:
        vals = [((b - 128) / 128.0) for b in raw]
    else:
        raise ValueError(f"Unsupported WAV sample width {sw} bytes in {path}")

    if ch == 1:
        left = vals
        right = list(vals)
    else:
        left = [vals[i] for i in range(0, len(vals), ch)]
        right = [vals[i + 1] for i in range(0, len(vals), ch)]

    if sr != 48000 and len(left) > 1:
        out_len = max(1, int(round(len(left) * 48000.0 / float(sr))))
        ratio = float(sr) / 48000.0
        max_i = len(left) - 1
        nl, nr = [0.0] * out_len, [0.0] * out_len
        for i in range(out_len):
            p = i * ratio
            idx = int(p)
            frac = p - idx
            nl[i] = left[min(idx, max_i)] + (left[min(idx + 1, max_i)] - left[min(idx, max_i)]) * frac
            nr[i] = right[min(idx, max_i)] + (right[min(idx + 1, max_i)] - right[min(idx, max_i)]) * frac
        return nl, nr, 48000, ch

    return left, right, 48000, ch


def run_ffmpeg_ebur128(wav_path: Path) -> Optional[dict]:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return None
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-nostats",
        "-i",
        str(wav_path),
        "-filter_complex",
        "ebur128=peak=true",
        "-f",
        "null",
        "-",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    log = (res.stderr or "") + "\n" + (res.stdout or "")
    # Parse final Summary block from ffmpeg ebur128
    i_matches = re.findall(r"I:\s*([-+]?\d+(?:\.\d+)?)\s*LUFS", log)
    lra_matches = re.findall(r"LRA:\s*([-+]?\d+(?:\.\d+)?)\s*LU", log)
    tp_matches = re.findall(r"Peak:\s*([-+]?\d+(?:\.\d+)?)\s*dBFS", log)
    if not i_matches:
        return None
    return {
        "analyzer": "ffmpeg-ebur128",
        "integrated_lufs": round(float(i_matches[-1]), 2),
        "lra_lu": round(float(lra_matches[-1]), 2) if lra_matches else 0.0,
        "true_peak_dbtp": round(float(tp_matches[-1]), 2) if tp_matches else None,
    }


def _biquad_filter(samples: list[float], b0: float, b1: float, b2: float, a1: float, a2: float) -> list[float]:
    out = [0.0] * len(samples)
    z1, z2 = 0.0, 0.0
    for i, x in enumerate(samples):
        y = b0 * x + z1
        z1 = b1 * x - a1 * y + z2
        z2 = b2 * x - a2 * y
        out[i] = y
    return out


def measure_itu_bs1770_ebur128(left: list[float], right: list[float], orig_channels: int = 2) -> tuple[float, float]:
    """
    Official ITU-R BS.1770-4 / EBU R128 48kHz K-weighted integrated loudness + 4x oversampled True Peak (dBTP).
    """
    n = min(len(left), len(right))
    if n < 1024:
        return -70.0, -120.0

    # Stage 1 pre-filter & Stage 2 RLB filter (ITU-R BS.1770-4 Table 1 @ 48000 Hz)
    s1_l = _biquad_filter(left, 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585)
    kw_l = _biquad_filter(s1_l, 1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621)

    if orig_channels == 1:
        power = [kw_l[i] * kw_l[i] for i in range(n)]
    else:
        s1_r = _biquad_filter(right, 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585)
        kw_r = _biquad_filter(s1_r, 1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621)
        power = [kw_l[i] * kw_l[i] + kw_r[i] * kw_r[i] for i in range(n)]

    block_len = int(0.400 * 48000)
    hop = int(0.100 * 48000)
    blocks = []
    for start in range(0, n - block_len + 1, hop):
        z = sum(power[start : start + block_len]) / float(block_len)
        l_j = -0.691 + 10.0 * math.log10(max(1e-15, z))
        if l_j > -70.0:
            blocks.append(z)

    if not blocks:
        z_all = sum(power) / float(n)
        lufs = -0.691 + 10.0 * math.log10(max(1e-15, z_all))
    else:
        abs_mean = sum(blocks) / float(len(blocks))
        rel_gate = abs_mean * 0.1
        gated = [z for z in blocks if z > rel_gate]
        final_z = (sum(gated) / float(len(gated))) if gated else abs_mean
        lufs = -0.691 + 10.0 * math.log10(max(1e-15, final_z))

    # 4x Catmull-Rom oversampled True Peak (dBTP)
    max_tp = 0.0
    for ch_buf in (left, right) if orig_channels > 1 else (left,):
        ln = len(ch_buf)
        for i in range(ln):
            y1 = ch_buf[i]
            if abs(y1) > max_tp:
                max_tp = abs(y1)
            if i + 1 < ln:
                y0 = ch_buf[i - 1] if i > 0 else ch_buf[0]
                y2 = ch_buf[i + 1]
                y3 = ch_buf[i + 2] if (i + 2) < ln else ch_buf[ln - 1]
                a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3
                a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3
                a2 = -0.5 * y0 + 0.5 * y2
                a3 = y1
                for t in (0.25, 0.50, 0.75):
                    val = abs(((a0 * t + a1) * t + a2) * t + a3)
                    if val > max_tp:
                        max_tp = val

    tp_dbtp = 20.0 * math.log10(max(1e-8, max_tp))
    return round(lufs, 2), round(tp_dbtp, 2)


def measure_windows_rms_and_peak_dbfs(left: list[float], right: list[float], windows: list[tuple[float, float]]) -> tuple[Optional[float], Optional[float], float]:
    n = min(len(left), len(right))
    sum_sq = 0.0
    count = 0
    max_pk = 0.0
    total_sec = 0.0
    for w0, w1 in windows:
        i0 = max(0, min(n, int(round(w0 * 48000.0))))
        i1 = max(i0, min(n, int(round(w1 * 48000.0))))
        if i1 - i0 < 480:
            continue
        total_sec += (i1 - i0) / 48000.0
        for i in range(i0, i1):
            l_v, r_v = left[i], right[i]
            sum_sq += 0.5 * (l_v * l_v + r_v * r_v)
            pk = max(abs(l_v), abs(r_v))
            if pk > max_pk:
                max_pk = pk
            count += 1

    if count == 0:
        return None, None, 0.0
    rms = math.sqrt(sum_sq / float(count))
    rms_db = round(20.0 * math.log10(max(1e-8, rms)), 2)
    pk_db = round(20.0 * math.log10(max(1e-8, max_pk)), 2)
    return rms_db, pk_db, round(total_sec, 3)


def main():
    parser = argparse.ArgumentParser(description="CineFrame Hard Broadcast Audio Loudness & Section Balance Gate")
    parser.add_argument("--project", default="", help="CineFrame project directory")
    parser.add_argument("--file", default="", help="Explicit WAV file to lint (defaults to <project>/audio/master.wav)")
    parser.add_argument("--report", default="", help="Output JSON report path (defaults to <project>/audio/audio-qa-report.json)")
    parser.add_argument("--target-lufs", type=float, default=-14.0)
    parser.add_argument("--lufs-tolerance", type=float, default=1.0, help="Allowed +- LU tolerance around -14.0 LUFS")
    parser.add_argument("--max-true-peak", type=float, default=-1.0, help="Hard True-Peak ceiling in dBTP (default -1.0)")
    parser.add_argument("--max-endcard-drop-db", type=float, default=13.5, help="Max allowed unintentional end-card drop below dialogue RMS (12-15 dB rule)")
    parser.add_argument("--allow-silent-endcard", action="store_true", help="Permit intentional silent end card")
    args = parser.parse_args()

    proj = Path(args.project).resolve() if args.project else None
    if args.file:
        wav_path = Path(args.file).resolve()
    elif proj:
        wav_path = proj / "audio" / "master.wav"
    else:
        sys.exit("Provide --project <dir> or --file <path.wav>.")

    if not wav_path.exists():
        sys.exit(f"[AudioLint Error] Target WAV not found: {wav_path}")

    report_path = (
        Path(args.report).resolve()
        if args.report
        else ((proj / "audio" / "audio-qa-report.json") if proj else wav_path.with_suffix(".audio-qa-report.json"))
    )

    left, right, sr, orig_ch = read_wav_channels_48k(wav_path)
    total_dur = round(len(left) / float(sr), 3)

    ff_ebur = run_ffmpeg_ebur128(wav_path)
    nat_lufs, nat_tp = measure_itu_bs1770_ebur128(left, right, orig_ch)
    if ff_ebur is not None:
        analyzer = ff_ebur["analyzer"]
        integrated_lufs = ff_ebur["integrated_lufs"]
        true_peak_dbtp = ff_ebur["true_peak_dbtp"] if ff_ebur["true_peak_dbtp"] is not None else nat_tp
    else:
        analyzer = "itu-bs1770-4-native"
        integrated_lufs = nat_lufs
        true_peak_dbtp = nat_tp

    manifest = {}
    telemetry = {}
    sfx_plan = {}
    script_data = {}
    is_primary_project_master = False
    if proj:
        is_primary_project_master = (wav_path.resolve() == (proj / "audio" / "master.wav").resolve())
        mp = proj / "audio" / "manifest.json"
        tp = proj / "audio" / "mix-telemetry.json"
        sp = proj / "audio" / "sfx-plan.json"
        scp = proj / "script.json"
        if mp.exists():
            manifest = json.loads(mp.read_text(encoding="utf-8"))
        if tp.exists() and is_primary_project_master:
            telemetry = json.loads(tp.read_text(encoding="utf-8"))
        if sp.exists():
            sfx_plan = json.loads(sp.read_text(encoding="utf-8"))
        if scp.exists():
            script_data = json.loads(scp.read_text(encoding="utf-8"))

    music_plan = script_data.get("musicPlan") or {}
    allow_silent_endcard = bool(args.allow_silent_endcard or music_plan.get("endCardSilent"))

    segments = manifest.get("segments") if is_primary_project_master else None
    dialogue_windows = []
    transition_windows = []
    if segments:
        for idx, seg in enumerate(segments):
            s0 = float(seg.get("start", 0.0))
            s1 = min(total_dur, float(seg.get("end", s0)))
            if s1 - s0 >= 0.05:
                dialogue_windows.append((s0, s1))
            if idx + 1 < len(segments):
                ns0 = float(segments[idx + 1].get("start", s1))
                if ns0 - s1 >= 0.10:
                    transition_windows.append((s1 + 0.02, ns0 - 0.02))
        end_card_start = float(telemetry.get("endCardStartSec") or max(s[1] for s in dialogue_windows))
    else:
        # Standalone WAV file fallback windows
        end_card_start = round(total_dur * 0.85, 3)
        dialogue_windows = [(0.0, end_card_start)]

    # Exclude final 140ms cosine anti-click tip when measuring end-card body RMS
    end_card_eval_end = max(end_card_start + 0.15, total_dur - 0.14)
    end_card_windows = [(end_card_start, min(total_dur, end_card_eval_end))] if (total_dur - end_card_start) >= 0.20 else []

    dial_rms, dial_pk, dial_dur = measure_windows_rms_and_peak_dbfs(left, right, dialogue_windows)
    trans_rms, trans_pk, trans_dur = measure_windows_rms_and_peak_dbfs(left, right, transition_windows)
    end_rms, end_pk, end_dur = measure_windows_rms_and_peak_dbfs(left, right, end_card_windows)

    # SFX vs Speech peak verification
    speech_peak_dbfs = float(telemetry["speechPeakDbfs"]) if "speechPeakDbfs" in telemetry else (dial_pk if dial_pk is not None else true_peak_dbtp)
    sfx_peak_dbfs = float(telemetry["sfxBusPeakDbfs"]) if "sfxBusPeakDbfs" in telemetry else None
    if sfx_peak_dbfs is None and sfx_plan.get("cues") and is_primary_project_master:
        # Measure non-dialogue SFX peaks directly on waveform
        non_dial_sfx_wins = []
        for c in sfx_plan["cues"]:
            ct = float(c.get("visualContactSec", 0.0))
            in_dial = any((w0 <= ct <= w1) for w0, w1 in dialogue_windows)
            if not in_dial:
                non_dial_sfx_wins.append((max(0.0, ct - 0.04), min(total_dur, ct + 0.25)))
        if non_dial_sfx_wins:
            _sr, sfx_pk, _sd = measure_windows_rms_and_peak_dbfs(left, right, non_dial_sfx_wins)
            sfx_peak_dbfs = sfx_pk

    violations = []

    # Check 1: Integrated Loudness -14.0 LUFS (+-1.0 LU)
    lufs_min = args.target_lufs - args.lufs_tolerance
    lufs_max = args.target_lufs + args.lufs_tolerance
    lufs_ok = lufs_min <= integrated_lufs <= lufs_max
    if not lufs_ok:
        violations.append(
            f"Integrated loudness {integrated_lufs:.2f} LUFS is outside broadcast target "
            f"{args.target_lufs:.1f} LUFS (±{args.lufs_tolerance:.1f} LU -> [{lufs_min:.1f}, {lufs_max:.1f}] LUFS)."
        )

    # Check 2: True Peak <= -1.0 dBTP
    tp_ok = true_peak_dbtp <= args.max_true_peak
    if not tp_ok:
        violations.append(
            f"True Peak {true_peak_dbtp:.2f} dBTP exceeds hard ceiling {args.max_true_peak:.2f} dBTP."
        )

    # Check 3: SFX peaks <= speech peak
    sfx_ok = True
    if sfx_peak_dbfs is not None and speech_peak_dbfs is not None:
        if sfx_peak_dbfs > speech_peak_dbfs:
            sfx_ok = False
            violations.append(
                f"SFX peak ({sfx_peak_dbfs:.2f} dBFS) exceeds speech peak ({speech_peak_dbfs:.2f} dBFS)."
            )

    # Check 4: End card drop <= 12-15 dB below dialogue RMS (unless intentional)
    end_card_drop_db = None
    end_card_ok = True
    if dial_rms is not None and end_rms is not None:
        end_card_drop_db = round(dial_rms - end_rms, 2)
        if not allow_silent_endcard and end_card_drop_db > args.max_endcard_drop_db:
            end_card_ok = False
            violations.append(
                f"End card RMS ({end_rms:.2f} dBFS) drops {end_card_drop_db:.2f} dB below dialogue RMS "
                f"({dial_rms:.2f} dBFS), exceeding max allowed unintentional drop ({args.max_endcard_drop_db:.1f} dB)."
            )

    passed = len(violations) == 0
    report = {
        "passed": passed,
        "file": str(wav_path),
        "analyzer": analyzer,
        "durationSec": total_dur,
        "sampleRate": sr,
        "integratedLufs": integrated_lufs,
        "targetLufs": args.target_lufs,
        "lufsTolerance": args.lufs_tolerance,
        "truePeakDbtp": true_peak_dbtp,
        "maxTruePeakDbtp": args.max_true_peak,
        "speechPeakDbfs": speech_peak_dbfs,
        "sfxPeakDbfs": sfx_peak_dbfs,
        "sections": {
            "dialogue": {"rmsDbfs": dial_rms, "peakDbfs": dial_pk, "durationSec": dial_dur, "windowCount": len(dialogue_windows)},
            "music_only_transitions": {"rmsDbfs": trans_rms, "peakDbfs": trans_pk, "durationSec": trans_dur, "windowCount": len(transition_windows)},
            "end_card": {
                "rmsDbfs": end_rms,
                "peakDbfs": end_pk,
                "durationSec": end_dur,
                "dropBelowDialogueDb": end_card_drop_db,
                "maxAllowedDropDb": args.max_endcard_drop_db,
                "intentionalSilent": allow_silent_endcard,
            },
        },
        "checks": {
            "integratedLufsInSpec": lufs_ok,
            "truePeakInSpec": tp_ok,
            "sfxBelowSpeech": sfx_ok,
            "endCardBalanceInSpec": end_card_ok,
        },
        "violations": violations,
    }

    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")

    status_tag = "PASS" if passed else "FAIL"
    print("\n==========================================================================================")
    print("                   CINEFRAME DIRECTOR — BROADCAST AUDIO-LINT QA REPORT                    ")
    print("==========================================================================================")
    print(f"  File & Analyzer   -> {wav_path.name} ({analyzer}, {total_dur:.2f}s)")
    print(f"  Integrated LUFS   -> {integrated_lufs:6.2f} LUFS  [Target: {args.target_lufs:.1f} ± {args.lufs_tolerance:.1f} LU] -> {'PASS' if lufs_ok else 'FAIL'}")
    print(f"  True Peak         -> {true_peak_dbtp:6.2f} dBTP  [Max Ceiling: <= {args.max_true_peak:.2f} dBTP]   -> {'PASS' if tp_ok else 'FAIL'}")
    print(f"  SFX vs Speech Pk  -> SFX={str(sfx_peak_dbfs)+' dBFS' if sfx_peak_dbfs is not None else 'n/a'} vs Speech={speech_peak_dbfs:.2f} dBFS -> {'PASS' if sfx_ok else 'FAIL'}")
    print(f"  Dialogue RMS      -> {dial_rms if dial_rms is not None else 'n/a'} dBFS ({len(dialogue_windows)} beat(s), {dial_dur:.2f}s)")
    print(f"  Transitions RMS   -> {trans_rms if trans_rms is not None else 'n/a'} dBFS ({len(transition_windows)} gap(s), {trans_dur:.2f}s)")
    print(f"  End-Card RMS      -> {end_rms if end_rms is not None else 'n/a'} dBFS (Drop={end_card_drop_db} dB, max {args.max_endcard_drop_db:.1f} dB) -> {'PASS' if end_card_ok else 'FAIL'}")
    print(f"  Report JSON       -> {report_path}")
    print(f"  Gate Status       -> {status_tag}")
    if violations:
        for v in violations:
            print(f"  [VIOLATION] {v}", file=sys.stderr)
    print("==========================================================================================")

    if not passed:
        sys.exit(1)


if __name__ == "__main__":
    main()
