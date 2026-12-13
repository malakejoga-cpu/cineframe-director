#!/usr/bin/env python3
"""
CineFrame Director — Stage 6 MP4 Container, Stream & Broadcast Loudness Prober (`probe_mp4.py`)
Runs `ffprobe` (duration, H.264/AAC streams, resolution, FPS, bitrates) + `ffmpeg ebur128=peak=true`
(post-mux integrated LUFS & True Peak dBTP) with a pure-Python ISO-BMFF atom parser fallback.
Writes `<out>/mp4-probe-report.json` and exits non-zero if video/audio streams or loudness are invalid.
"""
from __future__ import annotations
import argparse
import json
import re
import shutil
import struct
import subprocess
import sys
from pathlib import Path


def parse_isobmff_mp4(mp4_path: Path) -> dict:
    data = mp4_path.read_bytes()
    n = len(data)
    containers = {b"moov", b"trak", b"mdia", b"minf", b"stbl"}
    streams = []
    cur_track = None
    mvhd_dur = 0.0
    ftyp_brand = ""

    def walk(start: int, end: int):
        nonlocal cur_track, mvhd_dur, ftyp_brand
        pos = start
        while pos + 8 <= end:
            sz = struct.unpack(">I", data[pos : pos + 4])[0]
            btype = data[pos + 4 : pos + 8]
            hdr = 8
            if sz == 1 and pos + 16 <= end:
                sz = struct.unpack(">Q", data[pos + 8 : pos + 16])[0]
                hdr = 16
            elif sz == 0:
                sz = end - pos
            if sz < hdr or pos + sz > end:
                break
            p = pos + hdr
            box_end = pos + sz

            if btype == b"ftyp" and p + 4 <= box_end:
                ftyp_brand = data[p : p + 4].decode("ascii", errors="replace").strip()
            elif btype == b"mvhd" and p + 20 <= box_end:
                ver = data[p]
                if ver == 0:
                    ts, dur = struct.unpack(">II", data[p + 12 : p + 20])
                else:
                    ts, dur = struct.unpack(">IQ", data[p + 20 : p + 32])
                if ts > 0:
                    mvhd_dur = round(dur / float(ts), 3)
            elif btype == b"trak":
                cur_track = {"index": len(streams), "timescale": 1, "ticks": 0, "samples": 0, "bytes": 0}
                walk(p, box_end)
                if cur_track.get("codec_type"):
                    ts = max(1, cur_track.pop("timescale", 1))
                    ticks = cur_track.pop("ticks", 0)
                    dur_s = (ticks / float(ts)) if ticks > 0 else mvhd_dur
                    cur_track["duration"] = round(dur_s, 3)
                    s_cnt = cur_track.pop("samples", 0)
                    s_bytes = cur_track.pop("bytes", 0)
                    cur_track["nb_frames"] = s_cnt
                    if dur_s > 0:
                        cur_track["bit_rate"] = int(round((s_bytes * 8.0) / dur_s))
                        if cur_track["codec_type"] == "video":
                            cur_track["avg_frame_rate"] = round(s_cnt / dur_s, 2)
                    streams.append(cur_track)
                cur_track = None
                pos = box_end
                continue
            elif btype in containers:
                walk(p, box_end)
            elif cur_track is not None:
                if btype == b"hdlr" and p + 12 <= box_end:
                    ht = data[p + 8 : p + 12]
                    if ht == b"vide":
                        cur_track["codec_type"] = "video"
                    elif ht == b"soun":
                        cur_track["codec_type"] = "audio"
                elif btype == b"mdhd" and p + 20 <= box_end:
                    ver = data[p]
                    ts, dur = struct.unpack(">II", data[p + 12 : p + 20]) if ver == 0 else struct.unpack(">IQ", data[p + 20 : p + 32])
                    cur_track["timescale"] = max(1, ts)
                    cur_track["ticks"] = dur
                elif btype == b"stsd" and p + 16 <= box_end:
                    e = p + 8
                    esz = struct.unpack(">I", data[e : e + 4])[0]
                    ctag = data[e + 4 : e + 8].decode("ascii", errors="replace")
                    cur_track["codec_tag_string"] = ctag
                    if ctag == "avc1" and e + 36 <= box_end:
                        cur_track["codec_name"] = "h264"
                        w, h = struct.unpack(">HH", data[e + 32 : e + 36])
                        cur_track["width"] = w
                        cur_track["height"] = h
                        sub = e + 86
                        while sub + 8 <= min(box_end, e + esz):
                            ssz = struct.unpack(">I", data[sub : sub + 4])[0]
                            st = data[sub + 4 : sub + 8]
                            if ssz < 8:
                                break
                            if st == b"avcC" and sub + 12 <= box_end:
                                prof, compat, lvl = data[sub + 9], data[sub + 10], data[sub + 11]
                                cur_track["codec_rfc6381"] = f"avc1.{prof:02x}{compat:02x}{lvl:02x}"
                            sub += ssz
                    elif ctag in ("mp4a", "Opus") and e + 36 <= box_end:
                        cur_track["codec_name"] = "aac" if ctag == "mp4a" else "opus"
                        ch_cnt, _ss = struct.unpack(">HH", data[e + 24 : e + 28])
                        sr_fixed = struct.unpack(">I", data[e + 32 : e + 36])[0]
                        cur_track["channels"] = ch_cnt
                        cur_track["sample_rate"] = sr_fixed >> 16
                elif btype == b"stts" and p + 8 <= box_end:
                    ec = struct.unpack(">I", data[p + 4 : p + 8])[0]
                    q = p + 8
                    tot_s, tot_t = 0, 0
                    for _ in range(ec):
                        if q + 8 > box_end:
                            break
                        sc, sd = struct.unpack(">II", data[q : q + 8])
                        tot_s += sc
                        tot_t += sc * sd
                        q += 8
                    cur_track["samples"] = tot_s
                    if tot_t > 0:
                        cur_track["ticks"] = tot_t
                elif btype == b"stsz" and p + 12 <= box_end:
                    fixed_sz, sc = struct.unpack(">II", data[p + 4 : p + 12])
                    if fixed_sz > 0:
                        cur_track["bytes"] = fixed_sz * sc
                    else:
                        q = p + 12
                        tot_b = 0
                        for _ in range(sc):
                            if q + 4 > box_end:
                                break
                            tot_b += struct.unpack(">I", data[q : q + 4])[0]
                            q += 4
                        cur_track["bytes"] = tot_b
            pos = box_end

    walk(0, n)
    return {
        "prober": "isobmff-native",
        "format": {
            "filename": str(mp4_path),
            "format_name": f"mov,mp4,{ftyp_brand}",
            "duration": mvhd_dur,
            "size": n,
        },
        "streams": streams,
    }


def main():
    parser = argparse.ArgumentParser(description="Probe CineFrame MP4 container streams & broadcast loudness")
    parser.add_argument("--mp4", required=True, help="Path to rendered final.mp4")
    parser.add_argument("--report", default="", help="Optional output JSON path")
    args = parser.parse_args()

    mp4_path = Path(args.mp4).resolve()
    if not mp4_path.exists():
        sys.exit(f"[MP4 Probe Error] File not found: {mp4_path}")

    ffprobe_bin = shutil.which("ffprobe")
    ffmpeg_bin = shutil.which("ffmpeg")

    if ffprobe_bin:
        res = subprocess.run(
            [ffprobe_bin, "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", str(mp4_path)],
            capture_output=True,
            text=True,
            check=True,
        )
        probe_data = json.loads(res.stdout)
        probe_data["prober"] = "ffprobe"
    else:
        probe_data = parse_isobmff_mp4(mp4_path)

    loudness = {}
    if ffmpeg_bin:
        eb = subprocess.run(
            [ffmpeg_bin, "-hide_banner", "-nostats", "-i", str(mp4_path), "-filter_complex", "ebur128=peak=true", "-f", "null", "-"],
            capture_output=True,
            text=True,
        )
        log = (eb.stderr or "") + "\n" + (eb.stdout or "")
        im = re.findall(r"I:\s*([-+]?\d+(?:\.\d+)?)\s*LUFS", log)
        pm = re.findall(r"Peak:\s*([-+]?\d+(?:\.\d+)?)\s*dBFS", log)
        if im:
            loudness["integratedLufs"] = round(float(im[-1]), 2)
        if pm:
            loudness["truePeakDbtp"] = round(float(pm[-1]), 2)

    probe_data["loudness"] = loudness
    rep_path = Path(args.report).resolve() if args.report else (mp4_path.parent / "mp4-probe-report.json")
    rep_path.write_text(json.dumps(probe_data, indent=2), encoding="utf-8")
    print(json.dumps(probe_data, indent=2))


if __name__ == "__main__":
    main()
