#!/usr/bin/env bash
# Installs CineFrame Director as a 100% self-contained global Antigravity skill on macOS / Linux devices.
set -euo pipefail

BUNDLE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMP_EXTRACT=""
cleanup() { [[ -n "${TEMP_EXTRACT}" && -d "${TEMP_EXTRACT}" ]] && rm -rf "${TEMP_EXTRACT}"; }
trap cleanup EXIT

# Auto-extract cineframe-director-portable.zip if running from a shallow repo clone where engine/ is zipped
if [[ ! -d "${BUNDLE_ROOT}/engine" ]]; then
  ZIP_CAND=""
  [[ -f "${BUNDLE_ROOT}/cineframe-director-portable.zip" ]] && ZIP_CAND="${BUNDLE_ROOT}/cineframe-director-portable.zip"
  [[ -z "${ZIP_CAND}" && -f "${BUNDLE_ROOT}/dist/cineframe-director-portable.zip" ]] && ZIP_CAND="${BUNDLE_ROOT}/dist/cineframe-director-portable.zip"
  if [[ -n "${ZIP_CAND}" ]]; then
    TEMP_EXTRACT="$(mktemp -d)"
    python3 -m zipfile -e "${ZIP_CAND}" "${TEMP_EXTRACT}"
    [[ -d "${TEMP_EXTRACT}/cineframe-director/engine" ]] && BUNDLE_ROOT="${TEMP_EXTRACT}/cineframe-director"
  fi
fi

if [[ -f "${BUNDLE_ROOT}/.agents/skills/cineframe-director/SKILL.md" ]]; then
  SKILL_SRC="${BUNDLE_ROOT}/.agents/skills/cineframe-director"
elif [[ -f "${BUNDLE_ROOT}/SKILL.md" ]]; then
  SKILL_SRC="${BUNDLE_ROOT}"
else
  echo "Error: Could not find SKILL.md in ${BUNDLE_ROOT}" >&2
  exit 1
fi

TARGET_DIR="${HOME}/.gemini/config/skills/cineframe-director"

if [[ "${1:-}" == "--uninstall" ]]; then
  rm -rf "${TARGET_DIR}"
  echo "[CineFrame] Removed global skill from ${TARGET_DIR}"
  exit 0
fi

rm -rf "${TARGET_DIR}"
mkdir -p "${TARGET_DIR}"

cp "${SKILL_SRC}/SKILL.md" "${TARGET_DIR}/SKILL.md"
cp -R "${SKILL_SRC}/references" "${TARGET_DIR}/references"
cp -R "${BUNDLE_ROOT}/engine" "${TARGET_DIR}/engine"
cp -R "${BUNDLE_ROOT}/scripts" "${TARGET_DIR}/scripts"
cp -R "${BUNDLE_ROOT}/vendor" "${TARGET_DIR}/vendor"
[[ -f "${BUNDLE_ROOT}/LICENSE" ]] && cp "${BUNDLE_ROOT}/LICENSE" "${TARGET_DIR}/LICENSE"
printf "%s" "${TARGET_DIR}" > "${TARGET_DIR}/repo-root.txt"

echo "[CineFrame Director] Installed self-contained global skill to: ${TARGET_DIR}"
