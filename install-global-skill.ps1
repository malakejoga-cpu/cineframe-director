<#
.SYNOPSIS
    Installs CineFrame Director as a 100% self-contained global Antigravity skill on any Windows device.

.DESCRIPTION
    Installs directly from the unpacked repository directories (SKILL.md, references/, engine/, scripts/,
    vendor/, LICENSE) into `$env:USERPROFILE\.gemini\config\skills\cineframe-director`, while preserving
    automatic .NET ZipFile fallback to cineframe-director-portable.zip and writing repo-root.txt.

.PARAMETER Uninstall
    Removes the global skill from `$env:USERPROFILE\.gemini\config\skills\cineframe-director`.
#>
[CmdletBinding()]
param(
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'

$BundleRoot = Split-Path -Parent $MyInvocation.MyCommand.Definition
$TempExtractDir = $null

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

# Fallback: if unpacked directories are absent, auto-unpack cineframe-director-portable.zip via .NET ZipFile
Add-Type -AssemblyName System.IO.Compression.FileSystem
if (-not (Test-Path -LiteralPath (Join-Path $BundleRoot 'engine'))) {
    $zipCand = $null
    if (Test-Path -LiteralPath (Join-Path $BundleRoot 'cineframe-director-portable.zip')) {
        $zipCand = Join-Path $BundleRoot 'cineframe-director-portable.zip'
    } elseif (Test-Path -LiteralPath (Join-Path $BundleRoot 'dist\cineframe-director-portable.zip')) {
        $zipCand = Join-Path $BundleRoot 'dist\cineframe-director-portable.zip'
    }
    if ($zipCand) {
        $TempExtractDir = Join-Path $env:TEMP ("cineframe_install_" + [Guid]::NewGuid().ToString("N"))
        [System.IO.Compression.ZipFile]::ExtractToDirectory($zipCand, $TempExtractDir)
        if (Test-Path -LiteralPath (Join-Path $TempExtractDir 'cineframe-director\engine')) {
            $BundleRoot = Join-Path $TempExtractDir 'cineframe-director'
        }
    }
}

# Resolve SKILL.md and references/ preferring unpacked root layout, with .agents/skills/ fallback
$SkillMdPath = Join-Path $BundleRoot 'SKILL.md'
if (-not (Test-Path -LiteralPath $SkillMdPath)) {
    $SkillMdPath = Join-Path $BundleRoot '.agents\skills\cineframe-director\SKILL.md'
}
if (-not (Test-Path -LiteralPath $SkillMdPath)) {
    throw "Could not locate SKILL.md in '$BundleRoot'."
}

$RefsDir = Join-Path $BundleRoot 'references'
if (-not (Test-Path -LiteralPath $RefsDir)) {
    $RefsDir = Join-Path $BundleRoot '.agents\skills\cineframe-director\references'
}
if (-not (Test-Path -LiteralPath $RefsDir)) {
    throw "Could not locate references/ directory in '$BundleRoot'."
}

New-Item -ItemType Directory -Path $GlobalSkillsRoot -Force | Out-Null
if (Test-Path -LiteralPath $TargetDir) {
    Remove-Item -LiteralPath $TargetDir -Recurse -Force
}
New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null

# 1. Copy unpacked SKILL.md and references/
Copy-Item -LiteralPath $SkillMdPath -Destination (Join-Path $TargetDir 'SKILL.md') -Force
Copy-Item -LiteralPath $RefsDir -Destination (Join-Path $TargetDir 'references') -Recurse -Force

# 2. Copy unpacked engine/, scripts/, vendor/, assets/, and LICENSE
foreach ($folder in @('engine', 'scripts', 'vendor')) {
    $srcFolder = Join-Path $BundleRoot $folder
    if (-not (Test-Path -LiteralPath $srcFolder)) {
        throw "Required runtime folder missing from repository/bundle: $srcFolder"
    }
    Copy-Item -LiteralPath $srcFolder -Destination (Join-Path $TargetDir $folder) -Recurse -Force
}
$assetsFolder = Join-Path $BundleRoot 'assets'
if (Test-Path -LiteralPath $assetsFolder) {
    Copy-Item -LiteralPath $assetsFolder -Destination (Join-Path $TargetDir 'assets') -Recurse -Force
}

$licPath = Join-Path $BundleRoot 'LICENSE'
if (Test-Path -LiteralPath $licPath) {
    Copy-Item -LiteralPath $licPath -Destination (Join-Path $TargetDir 'LICENSE') -Force
}

# Preserve repo-root.txt contract pointing to the self-contained installed skill folder
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $TargetDir 'repo-root.txt'), $TargetDir, $utf8NoBom)

$totalBytes = (Get-ChildItem -LiteralPath $TargetDir -Recurse -File | Measure-Object -Property Length -Sum).Sum
Write-Host ""
Write-Host "[CineFrame Director — Global Self-Contained Install Complete]" -ForegroundColor Green
Write-Host ("  Installed To : {0}" -f $TargetDir)
Write-Host ("  Bundle Size  : {0:N2} MB (Unpacked SKILL.md + references + engine + scripts + vendor)" -f ($totalBytes / 1MB))
Write-Host "  Status       : Active across all Antigravity workspaces on this device!" -ForegroundColor Cyan

if ($TempExtractDir -and (Test-Path -LiteralPath $TempExtractDir)) {
    Remove-Item -LiteralPath $TempExtractDir -Recurse -Force -ErrorAction SilentlyContinue
}
