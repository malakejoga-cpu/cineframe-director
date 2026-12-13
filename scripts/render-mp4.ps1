<#
.SYNOPSIS
    Deterministic WebCodecs + Mp4Muxer.StreamTarget 1080p MP4 renderer for CineFrame Director.

.DESCRIPTION
    Mounts <ProjectDir> alongside <RepoRoot>\vendor and <RepoRoot>\engine on a dynamic localhost port,
    launches isolated headless Chrome WebGL2 + WebCodecs at ?mode=render&fps=<Fps>, streams random-access
    H.264 + AAC MP4 atoms directly to disk via FileStream (flat low RAM for unlimited video duration),
    and verifies the finalized MP4 container header.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$ProjectDir,
    [string]$OutputFile = "",
    [int]$Fps = 30,
    [switch]$NoCaptions,
    [string]$Scene = "",
    [string]$Aspect = ""
)

$ErrorActionPreference = 'Stop'

# Ensure StudioHttpServer C# bridge is compiled (reuse from capture-qa-frames.ps1 if not yet loaded)
if (-not ("CineFrame.Bridge.StudioHttpServer" -as [type])) {
    $qaScript = Join-Path $PSScriptRoot "capture-qa-frames.ps1"
    $qaText = [System.IO.File]::ReadAllText($qaScript, [System.Text.Encoding]::UTF8)
    if ($qaText -match '(?s)\$bridgeSource\s*=\s*@''(.*?)''@') {
        Add-Type -TypeDefinition $Matches[1] -ReferencedAssemblies @("System.dll", "System.Core.dll")
    } else {
        throw "Could not extract StudioHttpServer C# definition from capture-qa-frames.ps1"
    }
}

function Resolve-FullPath {
    param([string]$InputPath)
    if ([System.IO.Path]::IsPathRooted($InputPath)) {
        return [System.IO.Path]::GetFullPath($InputPath)
    }
    return [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path $InputPath))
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

$RepoRoot = Split-Path -Parent $PSScriptRoot
$ProjectDir = Resolve-FullPath -InputPath $ProjectDir
if ([string]::IsNullOrWhiteSpace($OutputFile)) {
    $OutputFile = Join-Path $ProjectDir "out\final.mp4"
} else {
    $OutputFile = Resolve-FullPath -InputPath $OutputFile
}

$targetRelHtml = "index.html"
if (-not [string]::IsNullOrWhiteSpace($Scene)) {
    $targetRelHtml = ($Scene.Trim() -replace '\\', '/').TrimStart('/')
}
$targetDisk = Join-Path $ProjectDir ($targetRelHtml -replace '/', '\')
if (-not (Test-Path -LiteralPath $targetDisk)) {
    throw "Target composition HTML not found at: $targetDisk"
}

$browserExe = Find-BrowserExecutable
if (-not $browserExe) {
    throw "Google Chrome or Microsoft Edge is required for WebCodecs MP4 rendering."
}

$outParent = Split-Path -Parent $OutputFile
if (-not (Test-Path -LiteralPath $outParent)) {
    New-Item -ItemType Directory -Path $outParent -Force | Out-Null
}
if (Test-Path -LiteralPath $OutputFile) {
    Remove-Item -LiteralPath $OutputFile -Force
}

$winW = 1920
$winH = 1080
$bibleJsonPath = Join-Path $ProjectDir "bible.json"
if (Test-Path -LiteralPath $bibleJsonPath) {
    try {
        $bObj = [System.IO.File]::ReadAllText($bibleJsonPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        if ($bObj.PSObject.Properties["resolution"] -and $bObj.resolution) {
            if ($bObj.resolution.PSObject.Properties["width"] -and [int]$bObj.resolution.width -ge 120) { $winW = [int]$bObj.resolution.width }
            if ($bObj.resolution.PSObject.Properties["height"] -and [int]$bObj.resolution.height -ge 120) { $winH = [int]$bObj.resolution.height }
        }
    } catch { }
}
$scriptJsonPath = Join-Path $ProjectDir "script.json"
if (Test-Path -LiteralPath $scriptJsonPath) {
    try {
        $sObj = [System.IO.File]::ReadAllText($scriptJsonPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        if ($sObj.PSObject.Properties["width"] -and [int]$sObj.width -gt 0) { $winW = [int]$sObj.width }
        if ($sObj.PSObject.Properties["height"] -and [int]$sObj.height -gt 0) { $winH = [int]$sObj.height }
    } catch { }
}
if ($Aspect -match '^(9:16|vertical|shorts|portrait)$') {
    $winW = 1080
    $winH = 1920
} elseif ($Aspect -match '^(16:9|landscape|horizontal)$') {
    $winW = 1920
    $winH = 1080
} elseif ($Aspect -match '^(\d+)x(\d+)$') {
    $winW = [int]$Matches[1]
    $winH = [int]$Matches[2]
}

$port = [CineFrame.Bridge.StudioHttpServer]::PickFreePort()
$server = New-Object CineFrame.Bridge.StudioHttpServer($port, $ProjectDir, $RepoRoot)
$tempProfile = Join-Path $env:TEMP ("cineframe_render_" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tempProfile -Force | Out-Null

$capFlag = if ($NoCaptions) { "off" } else { "on" }
$sep = if ($targetRelHtml -match '\?') { "&" } else { "?" }
$aspectParam = if ([string]::IsNullOrWhiteSpace($Aspect)) { "" } else { "&aspect=" + [Uri]::EscapeDataString($Aspect.Trim()) }
$renderUrl = "http://127.0.0.1:$port/$targetRelHtml$($sep)mode=render&fps=$Fps&captions=$capFlag$aspectParam"

$chromeArgs = @(
    "--headless=new",
    "--user-data-dir=`"$tempProfile`"",
    "--no-sandbox",
    "--no-first-run",
    "--no-default-browser-check",
    "--mute-audio",
    "--window-size=$winW,$winH",
    "--enable-webgl",
    "--ignore-gpu-blocklist",
    "--use-angle=default",
    "--disable-background-timer-throttling",
    $renderUrl
)

$fileStream = New-Object System.IO.FileStream($OutputFile, [System.IO.FileMode]::Create, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::Read)
$proc = $null
$renderDone = $false
$fatalError = $null
$totalChunks = 0
$finalInfo = $null

Write-Host ("[Render] Starting deterministic WebCodecs MP4 render ({0}x{1} @ {2} fps, Captions: {3})..." -f $winW, $winH, $Fps, $capFlag) -ForegroundColor Cyan

try {
    $proc = Start-Process -FilePath $browserExe -ArgumentList $chromeArgs -PassThru
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $lastActivitySec = 0.0

    while (($sw.Elapsed.TotalSeconds - $lastActivitySec) -lt 120.0) {
        $req = $server.TryGetNextApiRequest(300)
        if ($null -ne $req) {
            $lastActivitySec = $sw.Elapsed.TotalSeconds
            $apiPath = $req.Path.ToLowerInvariant()

            if ($req.Method -eq "POST" -and $apiPath -eq "/api/render-chunk") {
                $posStr = "0"
                if ($req.Query.ContainsKey("position")) { $posStr = $req.Query["position"] }
                $pos = [long]0
                [void][long]::TryParse($posStr, [ref]$pos)
                if ($req.Body -and $req.Body.Length -gt 0) {
                    $fileStream.Seek($pos, [System.IO.SeekOrigin]::Begin) | Out-Null
                    $fileStream.Write($req.Body, 0, $req.Body.Length)
                    $totalChunks++
                }
                $req.RespondJson(200, '{"ok":true}')
            } elseif ($req.Method -eq "POST" -and $apiPath -eq "/api/render-progress") {
                try {
                    $p = $req.GetBodyUtf8() | ConvertFrom-Json
                    Write-Host ("  [Progress] Frame {0,4}/{1,4} ({2,5:F1}%) | t={3:F2}s / {4:F2}s" -f $p.frame, $p.totalFrames, [double]$p.percent, [double]$p.time, [double]$p.duration) -ForegroundColor DarkCyan
                } catch { }
                $req.RespondJson(200, '{"ok":true}')
            } elseif ($req.Method -eq "POST" -and $apiPath -eq "/api/render-complete") {
                $finalInfo = $req.GetBodyUtf8() | ConvertFrom-Json
                $fileStream.Flush()
                $renderDone = $true
                $req.RespondJson(200, '{"ok":true}')
                break
            } elseif ($req.Method -eq "POST" -and $apiPath -eq "/api/render-error") {
                $errBody = $req.GetBodyUtf8()
                try {
                    $eObj = $errBody | ConvertFrom-Json
                    $fatalError = [string]$eObj.error
                } catch {
                    $fatalError = $errBody
                }
                $req.RespondJson(200, '{"ok":true}')
                break
            } else {
                $req.RespondJson(404, '{"error":"Unknown render endpoint"}')
            }
        } elseif ($proc -and $proc.HasExited -and -not $renderDone -and -not $fatalError) {
            Start-Sleep -Milliseconds 300
            if (-not $renderDone) {
                $fatalError = "Headless browser exited early (code $($proc.ExitCode)) before /api/render-complete."
                break
            }
        }
    }

    if (-not $renderDone -and -not $fatalError) {
        $fatalError = "Render timed out after 120s of inactivity."
    }
} finally {
    $fileStream.Dispose()
    $server.Dispose()
    if ($proc -and -not $proc.HasExited) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 250
    if (Test-Path -LiteralPath $tempProfile) {
        Remove-Item -LiteralPath $tempProfile -Recurse -Force -ErrorAction SilentlyContinue
    }
}

if ($fatalError) {
    Write-Host "[RENDER ERROR] $fatalError" -ForegroundColor Red
    exit 1
}

# Verify valid ISO BMFF / MP4 'ftyp' atom & non-trivial file size
$outItem = Get-Item -LiteralPath $OutputFile
if ($outItem.Length -lt 10000) {
    Write-Host "[RENDER ERROR] Output MP4 is unexpectedly small ($($outItem.Length) bytes)." -ForegroundColor Red
    exit 1
}
$hdrBytes = New-Object byte[] 12
$verifyFs = [System.IO.File]::OpenRead($OutputFile)
try {
    [void]$verifyFs.Read($hdrBytes, 0, 12)
} finally {
    $verifyFs.Dispose()
}
$boxType = [System.Text.Encoding]::ASCII.GetString($hdrBytes, 4, 4)
if ($boxType -ne "ftyp") {
    Write-Host "[RENDER ERROR] Output file header is '$boxType' instead of valid MP4 'ftyp'." -ForegroundColor Red
    exit 1
}

Write-Host ""
Write-Host "[CineFrame MP4 Master Render Complete]" -ForegroundColor Green
Write-Host ("  Output MP4 : {0}" -f $OutputFile)
Write-Host ("  File Size  : {0:N2} MB ({1} streamed chunks, valid 'ftyp' container)" -f ($outItem.Length / 1MB), $totalChunks)
if ($finalInfo) {
    Write-Host ("  Timeline   : {0} frames ({1:F2}s @ {2} fps)" -f $finalInfo.frames, [double]$finalInfo.duration, $Fps)
}
exit 0
