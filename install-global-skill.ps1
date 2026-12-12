<#
.SYNOPSIS
    Installs CineFrame Director as a 100% self-contained global Antigravity skill on any Windows device.

.DESCRIPTION
    Bundles SKILL.md, references/, scripts/, engine/, vendor/ (Three.js, GSAP, Mp4Muxer), and LICENSE
    directly into `$env:USERPROFILE\.gemini\config\skills\cineframe-director` so the skill works across
    every workspace on any device with zero hardcoded user paths or external folder dependencies.

.PARAMETER Uninstall
    Removes the global skill from `$env:USERPROFILE\.gemini\config\skills\cineframe-director`.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\install-global-skill.ps1
#>
[CmdletBinding()]
param(
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'

$BundleRoot = Split-Path -Parent $MyInvocation.MyCommand.Definition
$TempExtractDir = $null

# If cloned from GitHub where runtime folders are inside cineframe-director-portable.zip, auto-unpack via .NET ZipFile (100% headless-agent safe, avoids Expand-Archive Write-Progress bug!)
Add-Type -AssemblyName System.IO.Compression.FileSystem
if (-not (Test-Path -LiteralPath (Join-Path $BundleRoot 'engine')) -and
    (Test-Path -LiteralPath (Join-Path $BundleRoot 'cineframe-director-portable.zip'))) {
    $TempExtractDir = Join-Path $env:TEMP ("cineframe_install_" + [Guid]::NewGuid().ToString("N"))
    [System.IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $BundleRoot 'cineframe-director-portable.zip'), $TempExtractDir)
    if (Test-Path -LiteralPath (Join-Path $TempExtractDir 'cineframe-director\engine')) {
        $BundleRoot = Join-Path $TempExtractDir 'cineframe-director'
    }
} elseif (-not (Test-Path -LiteralPath (Join-Path $BundleRoot 'engine')) -and
          (Test-Path -LiteralPath (Join-Path $BundleRoot 'dist\cineframe-director-portable.zip'))) {
    $TempExtractDir = Join-Path $env:TEMP ("cineframe_install_" + [Guid]::NewGuid().ToString("N"))
    [System.IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $BundleRoot 'dist\cineframe-director-portable.zip'), $TempExtractDir)
    if (Test-Path -LiteralPath (Join-Path $TempExtractDir 'cineframe-director\engine')) {
        $BundleRoot = Join-Path $TempExtractDir 'cineframe-director'
    }
}

# Support running either from the full git repo (.agents\skills\cineframe-director) or from an extracted portable zip root
$SkillSourceDir = Join-Path $BundleRoot '.agents\skills\cineframe-director'
if (-not (Test-Path -LiteralPath (Join-Path $SkillSourceDir 'SKILL.md'))) {
    if (Test-Path -LiteralPath (Join-Path $BundleRoot 'SKILL.md')) {
        $SkillSourceDir = $BundleRoot
    } else {
        throw "Could not locate SKILL.md in '$SkillSourceDir' or '$BundleRoot'."
    }
}

$GlobalSkillsRoot = Join-Path $env:USERPROFILE '.gemini\config\skills'
$TargetDir = Join-Path $GlobalSkillsRoot 'cineframe-director'

if ($Uninstall) {
    if (Test-Path -LiteralPath $TargetDir) {
        Remove-Item -LiteralPath $TargetDir -Recurse -Force
        Write-Host "[CineFrame] Uninstalled global skill from: $TargetDir" -ForegroundColor Yellow
    } else {
        Write-Host "[CineFrame] Global skill is not installed at: $TargetDir" -ForegroundColor DarkGray
    }
    exit 0
}

New-Item -ItemType Directory -Path $GlobalSkillsRoot -Force | Out-Null
if (Test-Path -LiteralPath $TargetDir) {
    Remove-Item -LiteralPath $TargetDir -Recurse -Force
}
New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null

# 1. Copy SKILL.md and stage-gated reference manuals
Copy-Item -LiteralPath (Join-Path $SkillSourceDir 'SKILL.md') -Destination (Join-Path $TargetDir 'SKILL.md') -Force
Copy-Item -LiteralPath (Join-Path $SkillSourceDir 'references') -Destination (Join-Path $TargetDir 'references') -Recurse -Force

# 2. Bundle engine/, scripts/, vendor/, and LICENSE directly inside the global skill so it is 100% portable!
foreach ($folder in @('engine', 'scripts', 'vendor')) {
    $srcFolder = Join-Path $BundleRoot $folder
    if (-not (Test-Path -LiteralPath $srcFolder)) {
        throw "Required runtime folder missing from bundle: $srcFolder"
    }
    Copy-Item -LiteralPath $srcFolder -Destination (Join-Path $TargetDir $folder) -Recurse -Force
}

$licPath = Join-Path $BundleRoot 'LICENSE'
if (Test-Path -LiteralPath $licPath) {
    Copy-Item -LiteralPath $licPath -Destination (Join-Path $TargetDir 'LICENSE') -Force
}

# Write self-contained repo-root.txt pointing to the installed skill directory itself
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $TargetDir 'repo-root.txt'), $TargetDir, $utf8NoBom)

$totalBytes = (Get-ChildItem -LiteralPath $TargetDir -Recurse -File | Measure-Object -Property Length -Sum).Sum
Write-Host ""
Write-Host "[CineFrame Director — Global Self-Contained Install Complete]" -ForegroundColor Green
Write-Host ("  Installed To : {0}" -f $TargetDir)
Write-Host ("  Bundle Size  : {0:N2} MB (SKILL.md + 5 manuals + engine + scripts + vendor)" -f ($totalBytes / 1MB))
Write-Host "  Status       : Active across all Antigravity workspaces on this device!" -ForegroundColor Cyan

if ($TempExtractDir -and (Test-Path -LiteralPath $TempExtractDir)) {
    Remove-Item -LiteralPath $TempExtractDir -Recurse -Force -ErrorAction SilentlyContinue
}
