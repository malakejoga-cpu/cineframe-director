<#
.SYNOPSIS
    PowerShell companion to scripts/build-portable-zip.py for Windows hosts without Python installed.
    Syncs root SKILL.md + references/ to .agents/skills/cineframe-director/ and rebuilds cineframe-director-portable.zip.
#>
[CmdletBinding()]
param(
    [string]$OutputZip = "",
    [switch]$FetchVendor
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$RepoRoot = Split-Path -Parent $PSScriptRoot
$VendorDir = Join-Path $RepoRoot "vendor"
if (-not (Test-Path -LiteralPath $VendorDir)) {
    New-Item -ItemType Directory -Path $VendorDir -Force | Out-Null
}

$VendorUrls = [ordered]@{
    "three.min.js"     = "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js"
    "gsap.min.js"      = "https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"
    "mp4-muxer.min.js" = "https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.min.js"
}

foreach ($k in $VendorUrls.Keys) {
    $vp = Join-Path $VendorDir $k
    if (-not (Test-Path -LiteralPath $vp)) {
        if (-not $FetchVendor) {
            throw "Missing vendor\$k. Pass -FetchVendor to download minimal runtime dependencies."
        }
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $VendorUrls[$k] -OutFile $vp -UseBasicParsing
    }
}

# Sync root SKILL.md + references/ into .agents/skills/cineframe-director/
$WsSkillDir = Join-Path $RepoRoot ".agents\skills\cineframe-director"
New-Item -ItemType Directory -Path $WsSkillDir -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $RepoRoot "SKILL.md") -Destination (Join-Path $WsSkillDir "SKILL.md") -Force
$WsRefs = Join-Path $WsSkillDir "references"
if (Test-Path -LiteralPath $WsRefs) { Remove-Item -LiteralPath $WsRefs -Recurse -Force }
Copy-Item -LiteralPath (Join-Path $RepoRoot "references") -Destination $WsRefs -Recurse -Force

if ([string]::IsNullOrWhiteSpace($OutputZip)) {
    $OutputZip = Join-Path $RepoRoot "cineframe-director-portable.zip"
}

$TempStage = Join-Path $env:TEMP ("cineframe_pkg_" + [Guid]::NewGuid().ToString("N"))
$BundleStage = Join-Path $TempStage "cineframe-director"
New-Item -ItemType Directory -Path $BundleStage -Force | Out-Null

try {
    foreach ($rf in @("SKILL.md", "LICENSE", "README.md", "install-global-skill.ps1", "install-global-skill.sh")) {
        Copy-Item -LiteralPath (Join-Path $RepoRoot $rf) -Destination (Join-Path $BundleStage $rf) -Force
    }
    foreach ($rd in @("references", "engine", "scripts", "vendor", "assets")) {
        $srcDir = Join-Path $RepoRoot $rd
        if (Test-Path -LiteralPath $srcDir) {
            Copy-Item -LiteralPath $srcDir -Destination (Join-Path $BundleStage $rd) -Recurse -Force
        }
    }
    if (Test-Path -LiteralPath $OutputZip) { Remove-Item -LiteralPath $OutputZip -Force }
    # Write every ZIP entry with strict POSIX forward slashes ('/') so Windows .NET ZipFile,
    # macOS/Linux `unzip`, and `python3 -m zipfile -e` all extract subdirectories identically!
    $zipArchive = [System.IO.Compression.ZipFile]::Open($OutputZip, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        $allStagedFiles = Get-ChildItem -LiteralPath $BundleStage -Recurse -File | Sort-Object FullName
        foreach ($sf in $allStagedFiles) {
            $relInside = $sf.FullName.Substring($BundleStage.Length).TrimStart('\', '/') -replace '\\', '/'
            $posixEntryName = "cineframe-director/$relInside"
            [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $zipArchive,
                $sf.FullName,
                $posixEntryName,
                [System.IO.Compression.CompressionLevel]::Optimal
            )
        }
    } finally {
        $zipArchive.Dispose()
    }

    $DistZip = Join-Path $RepoRoot "dist\cineframe-director-portable.zip"
    New-Item -ItemType Directory -Path (Split-Path -Parent $DistZip) -Force | Out-Null
    if ([System.IO.Path]::GetFullPath($DistZip) -ne [System.IO.Path]::GetFullPath($OutputZip)) {
        Copy-Item -LiteralPath $OutputZip -Destination $DistZip -Force
    }

    $zInfo = Get-Item -LiteralPath $OutputZip
    Write-Host ("[CineFrame Packager] Built {0} ({1:N1} KB)" -f $zInfo.FullName, ($zInfo.Length / 1KB)) -ForegroundColor Green
} finally {
    if (Test-Path -LiteralPath $TempStage) {
        Remove-Item -LiteralPath $TempStage -Recurse -Force -ErrorAction SilentlyContinue
    }
}
