#!/usr/bin/env python3
"""
CineFrame Director — 4-Panel Turnaround & Articulated Rig Sheet QA Gate
(`scripts/render_rig_sheet.py`)

Renders a 1920x1080 4-panel contact sheet (01 Front 0°, 02 3/4 Hero 36°, 03 Side 90°,
04 Exploded/Cutaway or Action + 2-Bone Arm IK Pose) for any registered actor or custom
hero mechanism in `engine/cineframe-actors.js` (or `bible.json` `lockedActors`) BEFORE
Stage 3 scene assembly.

Asserts:
  1. Normalized unit-space grounding (`baseY ~= 0.000m`).
  2. Exact `CineFrameCamera.fitSubject` perspective frustum clearance (`0` clipped corners)
     across all 4 panels, including 85% `explode(progress)` disassembly and IK poses.

Usage:
  python3 scripts/render_rig_sheet.py --project examples/rigging-camera-test
  python3 scripts/render_rig_sheet.py --actors mechanicalCutawayRig,character3d --out out/rig-sheets
"""
import argparse
import base64
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import urllib.parse
from pathlib import Path


SYNTHETIC_RIG_HARNESS_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>CineFrame Rig Sheet QA Gate</title>
  <link rel="stylesheet" href="/engine/cineframe-studio.css" />
  <script src="/vendor/three.min.js"></script>
  <script src="/vendor/gsap.min.js"></script>
  <script src="/engine/cineframe-core.js"></script>
  <script src="/engine/cineframe-camera.js"></script>
  <script src="/engine/cineframe-hud.js"></script>
  <script src="/engine/cineframe-actors.js"></script>
</head>
<body>
  <div id="stage" data-composition-id="rig-sheet"></div>
  <script>CineFrame.boot({ bibleUrl: './bible.json', manifestUrl: '__skip__', duration: 4.0 });</script>
</body>
</html>
"""


def find_browser():
    candidates = [
        os.environ.get("CHROME_BIN", ""),
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        shutil.which("google-chrome") or "",
        shutil.which("google-chrome-stable") or "",
        shutil.which("chromium") or "",
        shutil.which("chromium-browser") or "",
        shutil.which("microsoft-edge") or "",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    ]
    for c in candidates:
        if c and Path(c).exists():
            return c
    raise RuntimeError("Google Chrome, Chromium, or Microsoft Edge not found.")


def pick_free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main():
    parser = argparse.ArgumentParser(description="CineFrame 4-Panel Turnaround & Rig Sheet QA Gate")
    parser.add_argument("--project", default="", help="Optional path to CineFrame project folder")
    parser.add_argument("--actors", default="", help="Comma-separated actor IDs (e.g. mechanicalCutawayRig,character3d)")
    parser.add_argument("--preset", default="", help="Aesthetic preset override (fern-noir, kurz-cel, vox-editorial)")
    parser.add_argument("--out", default="", help="Optional output directory for rig sheet PNGs and rig-sheet-report.json")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    project_dir = Path(args.project).resolve() if args.project else repo_root
    if args.out:
        rig_sheets_dir = Path(args.out).resolve()
    elif args.project:
        rig_sheets_dir = project_dir / "out" / "rig-sheets"
    else:
        rig_sheets_dir = repo_root / "out" / "rig-sheets"
    rig_sheets_dir.mkdir(parents=True, exist_ok=True)

    state = {"done": False, "error": None, "sheets": [], "report": None}
    done_event = threading.Event()

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt, *a):
            return

        def _send_json(self, code, obj):
            data = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            parsed = urllib.parse.urlparse(self.path)
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length) if length > 0 else b""
            path = parsed.path.lower()

            if path == "/api/rig-sheet":
                payload = json.loads(body.decode("utf-8"))
                fname = payload.get("fileName") or f"rig-{len(state['sheets'])+1:02d}.png"
                b64 = payload["pngBase64"].split(",")[-1]
                (rig_sheets_dir / fname).write_bytes(base64.b64decode(b64))
                meta = {k: v for k, v in payload.items() if k != "pngBase64"}
                state["sheets"].append(meta)
                status = "PASS" if meta.get("passed") else "FAIL"
                print(
                    f"  [Rig Sheet] {meta.get('label', meta.get('actorId'))} ({meta.get('actorId')}) -> {status} | "
                    f"baseY={meta.get('baseY'):.4f}m | dims={meta.get('dimensionsM')}m | "
                    f"unclipped={meta.get('allPanelsUnclipped')} -> {rig_sheets_dir / fname}"
                )
                self._send_json(200, {"ok": True})
            elif path == "/api/rig-sheet-complete":
                report = json.loads(body.decode("utf-8")) if body else {}
                (rig_sheets_dir / "rig-sheet-report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
                state["report"] = report
                self._send_json(200, {"ok": True})
                state["done"] = True
                done_event.set()
            elif path in ("/api/render-error", "/api/qa-error"):
                state["error"] = body.decode("utf-8", errors="replace")
                self._send_json(200, {"ok": True})
                done_event.set()
            else:
                self._send_json(404, {"error": "Not found"})

        def do_GET(self):
            url_path = urllib.parse.unquote(urllib.parse.urlparse(self.path).path)
            if url_path == "/__rig_sheet__.html":
                raw = SYNTHETIC_RIG_HARNESS_HTML.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(raw)
                return

            if url_path.startswith("/vendor/"):
                disk = repo_root / "vendor" / url_path[len("/vendor/"):]
            elif url_path.startswith("/engine/"):
                disk = repo_root / "engine" / url_path[len("/engine/"):]
            else:
                disk = project_dir / url_path.lstrip("/")

            if not disk.exists() or not disk.is_file():
                self.send_response(404)
                self.end_headers()
                return

            ext = disk.suffix.lower()
            mimes = {
                ".html": "text/html; charset=utf-8",
                ".js": "application/javascript; charset=utf-8",
                ".css": "text/css; charset=utf-8",
                ".json": "application/json; charset=utf-8",
                ".png": "image/png",
                ".woff2": "font/woff2",
                ".ttf": "font/ttf",
            }
            raw = disk.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", mimes.get(ext, "application/octet-stream"))
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

    port = pick_free_port()
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    browser = find_browser()
    profile_dir = tempfile.mkdtemp(prefix="cineframe_rigsheet_")
    q_parts = ["mode=rig-sheet"]
    if args.actors:
        q_parts.append(f"actors={urllib.parse.quote(args.actors)}")
    if args.preset:
        q_parts.append(f"preset={urllib.parse.quote(args.preset)}")
    url = f"http://127.0.0.1:{port}/__rig_sheet__.html?{'&'.join(q_parts)}"

    print(f"[RigSheet] Rendering 4-panel turnaround sheets on http://127.0.0.1:{port}/__rig_sheet__.html ...")
    proc = subprocess.Popen([
        browser,
        "--headless=new",
        f"--user-data-dir={profile_dir}",
        "--no-sandbox",
        "--no-first-run",
        "--mute-audio",
        "--window-size=1920,1080",
        "--enable-webgl",
        "--ignore-gpu-blocklist",
        url,
    ])
    try:
        done_event.wait(timeout=90)
    finally:
        httpd.shutdown()
        proc.terminate()
        shutil.rmtree(profile_dir, ignore_errors=True)

    if state["error"] or not state["done"]:
        sys.exit(f"[CineFrame RigSheet Error] {state['error'] or 'Timed out'}")
    report = state.get("report") or {}
    if not report.get("passed", False):
        sys.exit("[CineFrame RigSheet FAILED] One or more actors failed y=0 grounding or unclipped frustum check.")
    print(f"[CineFrame RigSheet PASS] {rig_sheets_dir / 'rig-sheet-report.json'} ({len(state['sheets'])} turnaround sheets)")


if __name__ == "__main__":
    main()
