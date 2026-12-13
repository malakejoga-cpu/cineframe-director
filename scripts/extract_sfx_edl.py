#!/usr/bin/env python3
"""
CineFrame Director — Scene SFX Edit Decision List (EDL) Extractor (`extract_sfx_edl.py`)
Scans `<project>/scenes/0N_*.html` for:
  1. HTML elements with `data-sfx-intent`, `data-sfx-start`, `data-sfx-dur` (and `data-sfx-event`, `data-sfx-gain`, `data-sfx-pan`)
  2. JavaScript `cue()`-derived markers (`stage.markSfx({...})`)
  3. Reconciles optional `script.json -> sfxCues` tied to visible events
Resolves every `cue(phrase, offset)` against `audio/manifest.json`, maps intents against `assets/sfx/catalog.json`
(procedural strictly for `ui_tick`/`hud_lock`; local WAV catalog first for `impact`, `riser`, `whoosh_subtle`, `ambience`,
with optional ElevenLabs Sound Generation cache fallback for missing assets), enforces visible-event ties,
and writes `<project>/audio/sfx-plan.json`.
"""
from __future__ import annotations
import argparse
import html.parser
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path
from typing import Optional


def tokenize_phrase(text: str) -> list[str]:
    cleaned = (text or "").lower()
    cleaned = re.sub(r"[\u2018\u2019']", "'", cleaned)
    cleaned = re.sub(r"[\u2013\u2014-]", " ", cleaned)
    cleaned = re.sub(r"[^a-z0-9'\s%]", " ", cleaned).strip()
    return [t for t in cleaned.split() if t]


def build_flat_words(words: list[dict]) -> list[dict]:
    flat = []
    for i, w in enumerate(words):
        raw = str(w.get("word") or w.get("text") or "").strip()
        if not raw:
            continue
        ws = float(w.get("start", 0.0))
        we = float(w.get("end", ws + 0.22))
        subs = tokenize_phrase(raw)
        if len(subs) <= 1:
            flat.append({"token": subs[0] if subs else raw.lower(), "start": ws, "end": max(ws + 0.02, we)})
        else:
            span = max(0.04, we - ws)
            step = span / len(subs)
            for idx, st in enumerate(subs):
                flat.append({"token": st, "start": ws + idx * step, "end": ws + (idx + 1) * step})
    return flat


def resolve_cue_phrase(phrase: str, offset_sec: float, use_end: bool, local_words: list[dict], seg_dur: float) -> float:
    q = (phrase or "").strip()
    if not q or q == "@start":
        return max(0.0, min(seg_dur, 0.0 + offset_sec))
    if q == "@end":
        return max(0.0, min(seg_dur, seg_dur + offset_sec))

    flat = build_flat_words(local_words)
    q_tokens = tokenize_phrase(q)
    if not q_tokens or not flat:
        return max(0.0, min(seg_dur, offset_sec))

    for i in range(0, len(flat) - len(q_tokens) + 1):
        if all(flat[i + k]["token"] == q_tokens[k] for k in range(len(q_tokens))):
            base = flat[i + len(q_tokens) - 1]["end"] if use_end else flat[i]["start"]
            return round(max(0.0, min(seg_dur, base + offset_sec)), 3)

    # Prefix fallback
    for i in range(0, len(flat) - len(q_tokens) + 1):
        if all(
            flat[i + k]["token"].startswith(q_tokens[k]) or q_tokens[k].startswith(flat[i + k]["token"])
            for k in range(len(q_tokens))
        ):
            base = flat[i + len(q_tokens) - 1]["end"] if use_end else flat[i]["start"]
            return round(max(0.0, min(seg_dur, base + offset_sec)), 3)

    return round(max(0.0, min(seg_dur, offset_sec)), 3)


CUE_CALL_RE = re.compile(
    r"""(?:stage\.)?cue(?P<end>\.end|End)?\s*\(\s*['"](?P<phrase>[^'"]+)['"]\s*(?:,\s*(?P<offset>[-+]?\d*\.?\d+))?\s*\)"""
)


def parse_sfx_start_expr(expr: str, local_words: list[dict], seg_dur: float) -> float:
    s = str(expr if expr is not None else "0").strip()
    if not s:
        return 0.0
    try:
        return round(max(0.0, min(seg_dur, float(s))), 3)
    except ValueError:
        pass

    m = CUE_CALL_RE.search(s)
    if m:
        use_end = bool(m.group("end"))
        phrase = m.group("phrase")
        offset = float(m.group("offset")) if m.group("offset") else 0.0
        return resolve_cue_phrase(phrase, offset, use_end, local_words, seg_dur)

    # Bare spoken phrase (e.g. data-sfx-start="races across")
    return resolve_cue_phrase(s, 0.0, False, local_words, seg_dur)


class SceneSfxHtmlParser(html.parser.HTMLParser):
    def __init__(self):
        super().__init__()
        self.segment_id = None
        self.dom_markers = []

    def handle_starttag(self, tag, attrs):
        ad = {k.lower(): v for k, v in attrs if k}
        if ad.get("id") == "stage" and ad.get("data-composition-id"):
            self.segment_id = ad["data-composition-id"].strip()
        if "data-sfx-intent" in ad:
            self.dom_markers.append({
                "tag": tag,
                "id": ad.get("id", ""),
                "intent": (ad.get("data-sfx-intent") or "").strip(),
                "start_expr": (ad.get("data-sfx-start") or "0").strip(),
                "dur": ad.get("data-sfx-dur"),
                "gain": ad.get("data-sfx-gain"),
                "pan": ad.get("data-sfx-pan"),
                "variant": ad.get("data-sfx-file") or ad.get("data-sfx-id"),
                "prompt": ad.get("data-sfx-prompt"),
                "visual_event": (
                    ad.get("data-sfx-event")
                    or ad.get("data-label")
                    or ad.get("title")
                    or ad.get("id")
                    or ""
                ).strip(),
            })


JS_MARK_SFX_RE = re.compile(r"""(?:stage|CineFrame)\.markSfx\s*\(\s*\{(?P<body>[^\}]+)\}\s*\)""", re.DOTALL)


def extract_js_sfx_markers(html_text: str) -> list[dict]:
    found = []
    for m in JS_MARK_SFX_RE.finditer(html_text):
        body = m.group("body")
        intent_m = re.search(r"""intent\s*:\s*['"]([^'"]+)['"]""", body)
        if not intent_m:
            continue
        event_m = re.search(r"""(?:event|visualEvent)\s*:\s*['"]([^'"]+)['"]""", body)
        dur_m = re.search(r"""(?:dur|duration)\s*:\s*([-+]?\d*\.?\d+)""", body)
        gain_m = re.search(r"""gain\s*:\s*([-+]?\d*\.?\d+)""", body)
        pan_m = re.search(r"""pan\s*:\s*([-+]?\d*\.?\d+)""", body)

        start_expr = "0"
        cue_m = CUE_CALL_RE.search(body)
        if cue_m:
            start_expr = cue_m.group(0)
        else:
            num_m = re.search(r"""start\s*:\s*([-+]?\d*\.?\d+)""", body)
            if num_m:
                start_expr = num_m.group(1)

        found.append({
            "intent": intent_m.group(1).strip(),
            "start_expr": start_expr,
            "dur": dur_m.group(1) if dur_m else None,
            "gain": gain_m.group(1) if gain_m else None,
            "pan": pan_m.group(1) if pan_m else None,
            "variant": None,
            "prompt": None,
            "visual_event": event_m.group(1).strip() if event_m else "JS markSfx visual beat",
        })
    return found


def maybe_generate_elevenlabs_sfx(prompt: str, duration_sec: float, dest_wav: Path, api_key: str) -> bool:
    if not api_key:
        return False
    url = "https://api.elevenlabs.io/v1/sound-generation"
    payload = json.dumps({
        "text": prompt,
        "duration_seconds": max(0.5, min(10.0, round(duration_sec, 2))),
        "prompt_influence": 0.45,
    }).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        headers={"xi-api-key": api_key, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            audio_bytes = resp.read()
        dest_wav.parent.mkdir(parents=True, exist_ok=True)
        ffmpeg_bin = shutil.which("ffmpeg")
        if ffmpeg_bin:
            tmp_mp3 = dest_wav.with_suffix(".mp3")
            tmp_mp3.write_bytes(audio_bytes)
            subprocess.run(
                [ffmpeg_bin, "-hide_banner", "-loglevel", "error", "-y", "-i", str(tmp_mp3), "-ar", "48000", "-ac", "2", str(dest_wav)],
                check=True,
            )
            tmp_mp3.unlink(missing_ok=True)
            return dest_wav.exists()
    except Exception as exc:
        print(f"  [ElevenLabs SFX Fallback Warning] {exc}", file=sys.stderr)
    return False


def main():
    parser = argparse.ArgumentParser(description="Extract visible-event SFX EDL from scenes/0N_*.html into audio/sfx-plan.json")
    parser.add_argument("--project", required=True, help="Path to CineFrame project folder")
    parser.add_argument("--strict-visible-events", action="store_true", help="Fail if any SFX cue lacks a visible-event description")
    parser.add_argument("--fetch-missing-sfx", action="store_true", help="Generate missing catalog SFX via ElevenLabs and cache into assets/sfx/")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    project_dir = Path(args.project).resolve()
    audio_dir = project_dir / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)

    catalog_path = repo_root / "assets" / "sfx" / "catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8")) if catalog_path.exists() else {"aliases": {}, "intents": {}}
    aliases = catalog.get("aliases", {})
    intents_map = catalog.get("intents", {})

    manifest_path = audio_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {"segments": [], "words": []}
    script_path = project_dir / "script.json"
    script_data = json.loads(script_path.read_text(encoding="utf-8")) if script_path.exists() else {}

    fps = int(script_data.get("fps") or manifest.get("fps") or 30)
    segments = manifest.get("segments", [])
    all_words = manifest.get("words", [])
    total_dur = float(manifest.get("totalDuration") or manifest.get("duration") or 30.0)

    seg_windows = {}
    for idx, seg in enumerate(segments):
        sid = seg["id"]
        win_start = 0.0 if idx == 0 else float(seg["start"])
        win_end = float(segments[idx + 1]["start"]) if (idx + 1 < len(segments)) else max(float(seg["end"]) + 0.5, total_dur)
        local_words = []
        for w in all_words:
            ws = float(w.get("start", 0.0))
            we = float(w.get("end", ws + 0.1))
            if w.get("segmentId") == sid or (ws >= win_start - 0.05 and we <= win_end + 0.05):
                local_words.append({
                    "word": w.get("word", ""),
                    "start": max(0.0, ws - win_start),
                    "end": max(0.05, we - win_start),
                })
        seg_windows[sid] = {
            "index": idx,
            "win_start": win_start,
            "win_end": win_end,
            "seg_start": float(seg["start"]),
            "duration": max(0.5, win_end - win_start),
            "local_words": local_words,
        }

    scenes_dir = project_dir / "scenes"
    scene_files = sorted(scenes_dir.glob("*.html")) if scenes_dir.exists() else []
    extracted_cues = []
    orphan_warnings = []

    for sf_idx, sf in enumerate(scene_files):
        html_text = sf.read_text(encoding="utf-8")
        hp = SceneSfxHtmlParser()
        hp.feed(html_text)
        seg_id = hp.segment_id
        if not seg_id:
            m_seg = re.search(r"""segmentId\s*:\s*['"]([^'"]+)['"]""", html_text)
            seg_id = m_seg.group(1) if m_seg else (segments[sf_idx]["id"] if sf_idx < len(segments) else f"shot-{sf_idx+1:02d}")

        win_info = seg_windows.get(seg_id, {
            "win_start": segments[sf_idx]["start"] if sf_idx < len(segments) else 0.0,
            "duration": 6.0,
            "local_words": [],
        })

        markers = hp.dom_markers + extract_js_sfx_markers(html_text)
        for mk in markers:
            raw_intent = mk["intent"].lower()
            canon_intent = aliases.get(raw_intent, raw_intent)
            spec = intents_map.get(canon_intent, {
                "routing": "catalog",
                "defaultGain": 0.60,
                "defaultDurationSec": 0.80,
                "bedAutomationDb": 0.0,
                "preRevealDipDb": 0.0,
            })

            local_t = parse_sfx_start_expr(mk["start_expr"], win_info["local_words"], win_info["duration"])
            global_t = round(max(0.0, win_info["win_start"] + local_t), 3)
            dur = float(mk["dur"]) if mk.get("dur") is not None else float(spec.get("defaultDurationSec", 0.6))
            gain = float(mk["gain"]) if mk.get("gain") is not None else float(spec.get("defaultGain", 0.6))
            pan = float(mk["pan"]) if mk.get("pan") is not None else 0.0
            vis_event = mk.get("visual_event") or ""

            if not vis_event:
                msg = f"SFX '{raw_intent}' in {sf.name} @ {local_t}s has no visible-event attribute (data-sfx-event/id)!"
                orphan_warnings.append(msg)
                if args.strict_visible_events:
                    sys.exit(f"[CineFrame SFX Error] {msg}")
                vis_event = f"{sf.stem} visual beat"

            routing = spec.get("routing", "catalog")
            asset_rel = mk.get("variant") or spec.get("file")
            resolved_asset = None
            if routing == "catalog":
                cand = (repo_root / asset_rel) if asset_rel else None
                if cand and cand.exists():
                    resolved_asset = str(cand.resolve())
                else:
                    slug = re.sub(r"[^a-z0-9_]+", "_", canon_intent)
                    cache_target = repo_root / "assets" / "sfx" / canon_intent / f"{slug}_el_cached.wav"
                    prompt = mk.get("prompt") or spec.get("elevenlabsPrompt") or f"Documentary cinematic {canon_intent} sound effect"
                    if cache_target.exists():
                        resolved_asset = str(cache_target.resolve())
                        routing = "elevenlabs_cached"
                    elif args.fetch_missing_sfx and maybe_generate_elevenlabs_sfx(prompt, dur, cache_target, os.environ.get("ELEVENLABS_API_KEY", "")):
                        resolved_asset = str(cache_target.resolve())
                        routing = "elevenlabs_cached"
                    elif spec.get("fallbackFile") and (repo_root / spec["fallbackFile"]).exists():
                        resolved_asset = str((repo_root / spec["fallbackFile"]).resolve())

            extracted_cues.append({
                "sceneFile": f"scenes/{sf.name}",
                "segmentId": seg_id,
                "intent": canon_intent,
                "rawIntent": raw_intent,
                "routing": routing,
                "assetPath": resolved_asset,
                "localStartSec": local_t,
                "visualContactSec": global_t,
                "visualContactFrame": int(round(global_t * fps)),
                "durationSec": round(dur, 3),
                "gain": round(gain, 3),
                "pan": round(pan, 3),
                "visualEvent": vis_event,
                "startExpr": mk["start_expr"],
                "bedAutomationDb": float(spec.get("bedAutomationDb", 0.0)),
                "preRevealDipDb": float(spec.get("preRevealDipDb", 0.0)),
            })

    # If zero HTML markers were declared yet, fall back to script.json -> sfxCues (requiring/annotating visible events)
    if not extracted_cues and script_data.get("sfxCues"):
        for raw_cue in script_data["sfxCues"]:
            raw_intent = str(raw_cue.get("type") or raw_cue.get("intent") or "").strip().lower()
            if not raw_intent:
                continue
            canon_intent = aliases.get(raw_intent, raw_intent)
            spec = intents_map.get(canon_intent, {"routing": "catalog", "defaultGain": 0.60, "defaultDurationSec": 0.60})
            seg_id = str(raw_cue.get("atSegment") or (segments[0]["id"] if segments else "shot-01"))
            win_info = seg_windows.get(seg_id, {"win_start": 0.0, "seg_start": 0.0, "duration": 6.0, "local_words": []})

            if raw_cue.get("phrase"):
                local_t = resolve_cue_phrase(str(raw_cue["phrase"]), float(raw_cue.get("offset", 0.0)), False, win_info["local_words"], win_info["duration"])
                global_t = round(win_info["win_start"] + local_t, 3)
            elif raw_cue.get("time") is not None:
                global_t = round(max(0.0, float(raw_cue["time"]) + float(raw_cue.get("offset", 0.0))), 3)
                local_t = round(max(0.0, global_t - win_info["win_start"]), 3)
            else:
                base_s = win_info.get("seg_start", win_info["win_start"])
                global_t = round(max(0.0, base_s + float(raw_cue.get("offset", 0.0))), 3)
                local_t = round(max(0.0, global_t - win_info["win_start"]), 3)

            vis_event = str(raw_cue.get("visualEvent") or raw_cue.get("event") or "").strip()
            if not vis_event:
                if args.strict_visible_events:
                    sys.exit(f"[CineFrame SFX Error] script.json sfxCue '{raw_intent}' at {seg_id} lacks visualEvent.")
                vis_event = f"{seg_id}:{canon_intent} visual beat"

            routing = spec.get("routing", "catalog")
            asset_rel = spec.get("file")
            resolved_asset = str((repo_root / asset_rel).resolve()) if (routing == "catalog" and asset_rel and (repo_root / asset_rel).exists()) else None

            extracted_cues.append({
                "sceneFile": f"script.json#{seg_id}",
                "segmentId": seg_id,
                "intent": canon_intent,
                "rawIntent": raw_intent,
                "routing": routing,
                "assetPath": resolved_asset,
                "localStartSec": local_t,
                "visualContactSec": global_t,
                "visualContactFrame": int(round(global_t * fps)),
                "durationSec": round(float(raw_cue.get("duration", spec.get("defaultDurationSec", 0.6))), 3),
                "gain": round(float(raw_cue.get("gain", spec.get("defaultGain", 0.6))), 3),
                "pan": round(float(raw_cue.get("pan", 0.0)), 3),
                "visualEvent": vis_event,
                "startExpr": raw_cue.get("phrase") or f"offset:{raw_cue.get('offset', 0.0)}",
                "bedAutomationDb": float(spec.get("bedAutomationDb", 0.0)),
                "preRevealDipDb": float(spec.get("preRevealDipDb", 0.0)),
            })

    extracted_cues.sort(key=lambda c: (c["visualContactSec"], c["intent"]))
    for idx, c in enumerate(extracted_cues, start=1):
        c["index"] = idx

    plan = {
        "schemaVersion": "1.0.0",
        "fps": fps,
        "sonicFamily": catalog.get("sonicFamily", "cineframe-crystalline-d-minor"),
        "attackThresholdRelDbfs": float(catalog.get("attackThresholdRelDbfs", -30.0)),
        "totalCues": len(extracted_cues),
        "warnings": orphan_warnings,
        "cues": extracted_cues,
    }

    plan_path = audio_dir / "sfx-plan.json"
    plan_path.write_text(json.dumps(plan, indent=2), encoding="utf-8")
    print(f"[CineFrame SFX EDL] Extracted {len(extracted_cues)} visible-event SFX cues -> {plan_path}")
    for c in extracted_cues:
        src_tag = "PROCEDURAL" if c["routing"] == "procedural" else f"CATALOG({Path(c['assetPath']).name if c['assetPath'] else 'missing'})"
        print(f"  [#{c['index']:02d}] t={c['visualContactSec']:6.3f}s (f={c['visualContactFrame']:04d}) | {c['intent']:13s} | {src_tag:36s} | Event: {c['visualEvent']}")


if __name__ == "__main__":
    main()
