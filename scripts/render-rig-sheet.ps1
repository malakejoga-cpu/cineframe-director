<#
.SYNOPSIS
    Automated 4-Panel Turnaround & Articulated Rig Sheet QA Gate for CineFrame Director.

.DESCRIPTION
    Renders a 1920x1080 4-panel contact sheet (01 Front 0°, 02 3/4 Hero 36°, 03 Side 90°,
    04 Exploded/Cutaway or Action + 2-Bone Arm IK Pose) for any registered actor or hero
    mechanism in `engine/cineframe-actors.js` (or `bible.json` `lockedActors`) BEFORE
    Stage 3 scene assembly.
    Works either against a project folder (even before `index.html` exists) or directly
    against `-Actors "mechanicalCutawayRig,character3d"`.
    Exits non-zero if any actor violates normalized `y = 0` grounding or clips frustum edges.
#>
[CmdletBinding()]
param(
    [string]$ProjectDir = "",
    [string]$Actors = "",
    [string]$Preset = "",
    [string]$OutDir = ""
)

$ErrorActionPreference = 'Stop'

function Resolve-FullPath {
    param([string]$InputPath)
    if ([System.IO.Path]::IsPathRooted($InputPath)) {
        return [System.IO.Path]::GetFullPath($InputPath)
    }
    return [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path $InputPath))
}

function Write-Utf8NoBom {
    param([string]$FilePath, [string]$Content)
    $dir = Split-Path -Parent $FilePath
    if ($dir -and -not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($FilePath, $Content, $utf8NoBom)
}

function Find-BrowserExecutable {
    $candidates = @(
        "C:\Program Files\Google\Chrome\Application\chrome.exe",
        "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        (Join-Path $env:LOCALAPPDATA "Google\Chrome\Application\chrome.exe"),
        "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "C:\Program Files\Microsoft\Edge\Application\msedge.exe"
    )
    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath $c)) { return $c }
    }
    return $null
}

function Remove-TempProfileSafely {
    param([string]$ProfilePath)
    if (-not $ProfilePath -or -not (Test-Path -LiteralPath $ProfilePath)) { return }
    for ($attempt = 0; $attempt -lt 6; $attempt++) {
        try {
            Remove-Item -LiteralPath $ProfilePath -Recurse -Force -ErrorAction Stop
            return
        } catch {
            Start-Sleep -Milliseconds 200
        }
    }
    Remove-Item -LiteralPath $ProfilePath -Recurse -Force -ErrorAction SilentlyContinue
}

if (-not ("CineFrame.Bridge.StudioHttpServer" -as [type])) {
    $qaScript = Join-Path $PSScriptRoot "capture-qa-frames.ps1"
    $qaText = [System.IO.File]::ReadAllText($qaScript, [System.Text.Encoding]::UTF8)
    if ($qaText -match '(?s)\$bridgeSource\s*=\s*@''(.*?)''@') {
        Add-Type -TypeDefinition $Matches[1] -ReferencedAssemblies @("System.dll", "System.Core.dll")
    } else {
        throw "Could not compile StudioHttpServer C# bridge from capture-qa-frames.ps1"
    }
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
$serveRoot = $RepoRoot
if (-not [string]::IsNullOrWhiteSpace($ProjectDir)) {
    $serveRoot = Resolve-FullPath -InputPath $ProjectDir
    if (-not (Test-Path -LiteralPath $serveRoot)) {
        New-Item -ItemType Directory -Path $serveRoot -Force | Out-Null
    }
}

if (-not [string]::IsNullOrWhiteSpace($OutDir)) {
    $rigSheetsDir = Resolve-FullPath -InputPath $OutDir
} elseif (-not [string]::IsNullOrWhiteSpace($ProjectDir)) {
    $rigSheetsDir = Join-Path $serveRoot "out\rig-sheets"
} else {
    $rigSheetsDir = Join-Path $RepoRoot "out\rig-sheets"
}
if (-not (Test-Path -LiteralPath $rigSheetsDir)) {
    New-Item -ItemType Directory -Path $rigSheetsDir -Force | Out-Null
}
$rigReportPath = Join-Path $rigSheetsDir "rig-sheet-report.json"

$browserExe = Find-BrowserExecutable
if (-not $browserExe) {
    throw "Google Chrome or Microsoft Edge was not found on this machine."
}

# Stage a temporary __rig_sheet__.html harness inside $serveRoot (cleaned up in finally) so pre-Stage-3 checks work immediately
$tempHarnessPath = Join-Path $serveRoot "__rig_sheet__.html"
$harnessHtml = @'
<!DOCTYPE html>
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
'@
Write-Utf8NoBom -FilePath $tempHarnessPath -Content $harnessHtml

$port = [CineFrame.Bridge.StudioHttpServer]::PickFreePort()
$server = New-Object CineFrame.Bridge.StudioHttpServer($port, $serveRoot, $RepoRoot)
$tempProfile = Join-Path $env:TEMP ("cineframe_rigsheet_" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tempProfile -Force | Out-Null

$qParts = New-Object System.Collections.Generic.List[string]
$qParts.Add("mode=rig-sheet")
if (-not [string]::IsNullOrWhiteSpace($Actors)) {
    $qParts.Add("actors=" + [Uri]::EscapeDataString($Actors.Trim()))
}
if (-not [string]::IsNullOrWhiteSpace($Preset)) {
    $qParts.Add("preset=" + [Uri]::EscapeDataString($Preset.Trim()))
}
$rigUrl = "http://127.0.0.1:$port/__rig_sheet__.html?" + ($qParts -join "&")

$chromeArgs = @(
    "--headless=new",
    "--user-data-dir=`"$tempProfile`"",
    "--no-sandbox",
    "--no-first-run",
    "--no-default-browser-check",
    "--mute-audio",
    "--window-size=1920,1080",
    "--enable-webgl",
    "--ignore-gpu-blocklist",
    "--use-angle=default",
    "--disable-background-timer-throttling",
    $rigUrl
)

$savedSheets = New-Object System.Collections.Generic.List[object]
$rigCompletePayload = $null
$fatalErrorMsg = $null
$proc = $null
$postExitDrainPolls = 0
$inv = [System.Globalization.CultureInfo]::InvariantCulture

Write-Host ("[RigSheet] Rendering 4-Panel Turnaround & Action Rig Sheets on http://127.0.0.1:{0} ..." -f $port) -ForegroundColor Cyan

try {
    $proc = Start-Process -FilePath $browserExe -ArgumentList $chromeArgs -PassThru
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $timeoutSec = 90.0

    while ($sw.Elapsed.TotalSeconds -lt $timeoutSec) {
        $req = $server.TryGetNextApiRequest(250)
        if ($null -ne $req) {
            $apiPath = $req.Path.ToLowerInvariant()
            if ($req.Method -eq "POST" -and $apiPath -eq "/api/rig-sheet") {
                $sheetObj = $req.GetBodyUtf8() | ConvertFrom-Json
                $fileName = if ($sheetObj.PSObject.Properties["fileName"] -and $sheetObj.fileName) { [string]$sheetObj.fileName } else { ("rig-{0:D2}.png" -f ($savedSheets.Count + 1)) }
                $b64 = [string]$sheetObj.pngBase64
                if ($b64 -match '^data:image/[^;]+;base64,') {
                    $b64 = $b64 -replace '^data:image/[^;]+;base64,', ''
                }
                $diskPng = Join-Path $rigSheetsDir $fileName
                [System.IO.File]::WriteAllBytes($diskPng, [Convert]::FromBase64String($b64))
                $savedSheets.Add($sheetObj)

                $dimsArr = @($sheetObj.dimensionsM)
                $dimStr = if ($dimsArr.Count -ge 3) { ("{0:F2}x{1:F2}x{2:F2}m" -f [double]$dimsArr[0], [double]$dimsArr[1], [double]$dimsArr[2]) } else { "n/a" }
                $ok = [bool]$sheetObj.passed
                Write-Host ([string]::Format($inv, "  [Rig {0:D2}] {1,-24} | Size: {2,-15} | BaseY: {3,7:F4}m | Unclipped: {4,-5} | {5} -> {6}",
                    $savedSheets.Count, [string]$sheetObj.label, $dimStr, [double]$sheetObj.baseY, [string]$sheetObj.allPanelsUnclipped, $(if ($ok) { "PASS" } else { "FAIL" }), $fileName)) -ForegroundColor $(if ($ok) { "Green" } else { "Red" })

                $req.RespondJson(200, '{"ok":true}')
            } elseif ($req.Method -eq "POST" -and $apiPath -eq "/api/rig-sheet-complete") {
                $rawBody = $req.GetBodyUtf8()
                $rigCompletePayload = $rawBody | ConvertFrom-Json
                Write-Utf8NoBom -FilePath $rigReportPath -Content $rawBody
                $req.RespondJson(200, '{"ok":true}')
                break
            } elseif ($req.Method -eq "POST" -and ($apiPath -eq "/api/render-error" -or $apiPath -eq "/api/qa-error")) {
                $errBody = $req.GetBodyUtf8()
                try {
                    $errObj = $errBody | ConvertFrom-Json
                    $fatalErrorMsg = [string]$errObj.error
                } catch {
                    $fatalErrorMsg = $errBody
                }
                $req.RespondJson(200, '{"ok":true}')
                break
            } else {
                $req.RespondJson(404, '{"error":"Unknown rig-sheet endpoint"}')
            }
        } elseif ($proc -and $proc.HasExited -and $null -eq $rigCompletePayload -and -not $fatalErrorMsg) {
            $postExitDrainPolls++
            if ($postExitDrainPolls -ge 2) {
                $fatalErrorMsg = "Headless browser exited prematurely (exit code $($proc.ExitCode)) before POST /api/rig-sheet-complete."
                break
            }
        }
    }

    if ($null -eq $rigCompletePayload -and -not $fatalErrorMsg) {
        $fatalErrorMsg = "Rig sheet generation timed out after $([int]$timeoutSec) seconds."
    }
} finally {
    $server.Dispose()
    if ($proc -and -not $proc.HasExited) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $tempHarnessPath) {
        Remove-Item -LiteralPath $tempHarnessPath -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 250
    Remove-TempProfileSafely -ProfilePath $tempProfile
}

if ($fatalErrorMsg) {
    Write-Host ""
    Write-Host "[RIG SHEET ERROR] $fatalErrorMsg" -ForegroundColor Red
    exit 1
}

$overallPassed = [bool]$rigCompletePayload.passed
Write-Host ""
Write-Host "==========================================================================================" -ForegroundColor Cyan
Write-Host "             CINEFRAME DIRECTOR — 4-PANEL TURNAROUND & RIG SHEET QA REPORT               " -ForegroundColor Cyan
Write-Host "==========================================================================================" -ForegroundColor Cyan
Write-Host ("  Rig Sheets Dir  -> {0}" -f $rigSheetsDir)
Write-Host ("  Rig Report JSON -> {0}" -f $rigReportPath)
Write-Host ("  Actors Audited  -> {0} | Gate Status: {1}" -f $savedSheets.Count, $(if ($overallPassed) { "PASS (GROUNDED y=0 & ZERO CLIPPED CORNERS)" } else { "FAIL" })) -ForegroundColor $(if ($overallPassed) { "Green" } else { "Red" })
Write-Host "==========================================================================================" -ForegroundColor Cyan

if (-not $overallPassed) {
    exit 1
}
exit 0
