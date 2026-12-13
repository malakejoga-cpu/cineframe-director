#!/usr/bin/env python3
"""
CineFrame Director — Release Portable ZIP Builder & Workspace Sync
Packages the unpacked root source directories (SKILL.md, references/, engine/,
scripts/, vendor/, LICENSE, README.md, install-global-skill.*) into a clean,
self-contained cineframe-director-portable.zip release archive and keeps
.agents/skills/cineframe-director/ synchronized for workspace auto-discovery.
"""
import argparse
import shutil
import urllib.request
import zipfile
from pathlib import Path

VENDOR_URLS = {
    "three.min.js": "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js",
    "gsap.min.js": "https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js",
    "mp4-muxer.min.js": "https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.min.js",
}

INCLUDE_ROOT_FILES = [
    "SKILL.md",
    "LICENSE",
    "README.md",
    "install-global-skill.ps1",
    "install-global-skill.sh",
]

INCLUDE_DIRS = [
    "references",
    "engine",
    "scripts",
    "vendor",
    "assets",
]


def ensure_vendor(repo_root: Path, fetch_missing: bool = False) -> None:
    vendor_dir = repo_root / "vendor"
    vendor_dir.mkdir(parents=True, exist_ok=True)
    for name, url in VENDOR_URLS.items():
        target = vendor_dir / name
        if not target.exists():
            if not fetch_missing:
                raise FileNotFoundError(
                    f"Missing vendor/{name}. Pass --fetch-vendor to download minimal runtime deps."
                )
            print(f"[Vendor] Downloading {name} from {url} ...")
            urllib.request.urlretrieve(url, str(target))


def sync_workspace_agent_skill(repo_root: Path) -> None:
    ws_skill_dir = repo_root / ".agents" / "skills" / "cineframe-director"
    ws_skill_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(repo_root / "SKILL.md", ws_skill_dir / "SKILL.md")
    ws_refs = ws_skill_dir / "references"
    if ws_refs.exists():
        shutil.rmtree(ws_refs)
    shutil.copytree(repo_root / "references", ws_refs)


def build_zip(repo_root: Path, output_zip: Path) -> int:
    output_zip.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with zipfile.ZipFile(output_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for fname in INCLUDE_ROOT_FILES:
            src = repo_root / fname
            if not src.exists():
                raise FileNotFoundError(f"Required root file missing: {src}")
            zf.write(src, f"cineframe-director/{fname}")
            count += 1

        for dname in INCLUDE_DIRS:
            dpath = repo_root / dname
            if not dpath.is_dir():
                raise FileNotFoundError(f"Required directory missing: {dpath}")
            for item in sorted(dpath.rglob("*")):
                if item.is_file() and "__pycache__" not in item.parts and not item.name.endswith(".pyc"):
                    rel = item.relative_to(repo_root).as_posix()
                    zf.write(item, f"cineframe-director/{rel}")
                    count += 1
    return count


def main() -> None:
    parser = argparse.ArgumentParser(description="Build cineframe-director-portable.zip from unpacked repo files")
    parser.add_argument("--output", default="", help="Custom output zip path (default: <repo>/cineframe-director-portable.zip)")
    parser.add_argument("--fetch-vendor", action="store_true", help="Download missing vendor/*.min.js libraries")
    parser.add_argument("--no-dist-copy", action="store_true", help="Skip updating dist/cineframe-director-portable.zip")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    ensure_vendor(repo_root, fetch_missing=args.fetch_vendor)
    sync_workspace_agent_skill(repo_root)

    out_zip = Path(args.output).resolve() if args.output else (repo_root / "cineframe-director-portable.zip")
    file_count = build_zip(repo_root, out_zip)

    if not args.no_dist_copy:
        dist_zip = repo_root / "dist" / "cineframe-director-portable.zip"
        if dist_zip.resolve() != out_zip.resolve():
            dist_zip.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(out_zip, dist_zip)

    size_kb = out_zip.stat().st_size / 1024.0
    print(f"[CineFrame Packager] Built {out_zip} ({size_kb:.1f} KB, {file_count} files)")


if __name__ == "__main__":
    main()
