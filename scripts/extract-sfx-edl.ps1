<#
.SYNOPSIS
    PowerShell companion to scripts/extract_sfx_edl.py for Windows hosts without Python.
    Scans <ProjectDir>\scenes\0N_*.html for `data-sfx-intent`, `data-sfx-start`, `data-sfx-dur`,
    and `cue()`-derived SFX markers, resolves timestamps against audio\manifest.json + assets\sfx\catalog.json,
    verifies visible-event ties, and writes <ProjectDir>\audio\sfx-plan.json.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$ProjectDir,
    [switch]$StrictVisibleEvents
)

$ErrorActionPreference = 'Stop'

function Resolve-FullProjectPath {
    param([string]$InputPath)
    if ([System.IO.Path]::IsPathRooted($InputPath)) { return [System.IO.Path]::GetFullPath($InputPath) }
    return [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path $InputPath))
}

function Write-Utf8NoBom {
    param([string]$FilePath, [string]$Content)
    $dir = Split-Path -Parent $FilePath
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    [System.IO.File]::WriteAllText($FilePath, $Content, (New-Object System.Text.UTF8Encoding($false)))
}

function Tokenize-CuePhrase {
    param([string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return @() }
    $clean = $Text.ToLowerInvariant() -replace '[\u2018\u2019'']', "'" -replace '[\u2013\u2014-]', ' ' -replace '[^a-z0-9''\s%]', ' '
    return @($clean.Trim() -split '\s+' | Where-Object { $_.Length -gt 0 })
}

function Build-FlatLocalWords {
    param([object[]]$Words)
    $flat = New-Object System.Collections.Generic.List[object]
    foreach ($w in @($Words)) {
        if ($null -eq $w) { continue }
        $raw = ([string]$w.word).Trim()
        if (-not $raw) { continue }
        $ws = [double]$w.start
        $we = [double]$w.end
        $subs = Tokenize-CuePhrase -Text $raw
        if ($subs.Count -le 1) {
            $tok = if ($subs.Count -eq 1) { $subs[0] } else { $raw.ToLowerInvariant() }
            $flat.Add([PSCustomObject]@{ token = $tok; start = $ws; end = [Math]::Max($ws + 0.02, $we) })
        } else {
            $span = [Math]::Max(0.04, $we - $ws)
            $step = $span / $subs.Count
            for ($s = 0; $s -lt $subs.Count; $s++) {
                $flat.Add([PSCustomObject]@{
                    token = $subs[$s]
                    start = $ws + ($s * $step)
                    end   = $ws + (($s + 1) * $step)
                })
            }
        }
    }
    return $flat.ToArray()
}

function Resolve-SpokenCueTime {
    param([string]$Phrase, [double]$OffsetSec, [bool]$UseEnd, [object[]]$LocalWords, [double]$SegDur)
    $q = ("" + $Phrase).Trim()
    if (-not $q -or $q -eq "@start") { return [Math]::Round([Math]::Max(0.0, [Math]::Min($SegDur, $OffsetSec)), 3) }
    if ($q -eq "@end") { return [Math]::Round([Math]::Max(0.0, [Math]::Min($SegDur, $SegDur + $OffsetSec)), 3) }

    $flat = Build-FlatLocalWords -Words $LocalWords
    $qTokens = Tokenize-CuePhrase -Text $q
    if ($qTokens.Count -eq 0 -or $flat.Count -eq 0) {
        return [Math]::Round([Math]::Max(0.0, [Math]::Min($SegDur, $OffsetSec)), 3)
    }

    for ($i = 0; $i -le ($flat.Count - $qTokens.Count); $i++) {
        $match = $true
        for ($k = 0; $k -lt $qTokens.Count; $k++) {
            if ($flat[$i + $k].token -ne $qTokens[$k]) { $match = $false; break }
        }
        if ($match) {
            $base = if ($UseEnd) { [double]$flat[$i + $qTokens.Count - 1].end } else { [double]$flat[$i].start }
            return [Math]::Round([Math]::Max(0.0, [Math]::Min($SegDur, $base + $OffsetSec)), 3)
        }
    }

    for ($i = 0; $i -le ($flat.Count - $qTokens.Count); $i++) {
        $match = $true
        for ($k = 0; $k -lt $qTokens.Count; $k++) {
            $ft = [string]$flat[$i + $k].token
            $qt = [string]$qTokens[$k]
            if (-not ($ft.StartsWith($qt) -or $qt.StartsWith($ft))) { $match = $false; break }
        }
        if ($match) {
            $base = if ($UseEnd) { [double]$flat[$i + $qTokens.Count - 1].end } else { [double]$flat[$i].start }
            return [Math]::Round([Math]::Max(0.0, [Math]::Min($SegDur, $base + $OffsetSec)), 3)
        }
    }

    return [Math]::Round([Math]::Max(0.0, [Math]::Min($SegDur, $OffsetSec)), 3)
}

function Parse-SfxStartExpression {
    param([string]$Expr, [object[]]$LocalWords, [double]$SegDur)
    $inv = [System.Globalization.CultureInfo]::InvariantCulture
    $s = ("" + $Expr).Trim()
    if (-not $s) { return 0.0 }
    $numVal = 0.0
    if ([double]::TryParse($s, [System.Globalization.NumberStyles]::Float, $inv, [ref]$numVal)) {
        return [Math]::Round([Math]::Max(0.0, [Math]::Min($SegDur, $numVal)), 3)
    }
    $cueRx = [regex]'(?:stage\.)?cue(?<end>\.end|End)?\s*\(\s*[''"](?<phrase>[^''"]+)[''"]\s*(?:,\s*(?<offset>[-+]?\d*\.?\d+))?\s*\)'
    $m = $cueRx.Match($s)
    if ($m.Success) {
        $useEnd = $m.Groups["end"].Success -and $m.Groups["end"].Value.Length -gt 0
        $phrase = $m.Groups["phrase"].Value
        $off = 0.0
        if ($m.Groups["offset"].Success -and $m.Groups["offset"].Value.Length -gt 0) {
            [void][double]::TryParse($m.Groups["offset"].Value, [System.Globalization.NumberStyles]::Float, $inv, [ref]$off)
        }
        return Resolve-SpokenCueTime -Phrase $phrase -OffsetSec $off -UseEnd $useEnd -LocalWords $LocalWords -SegDur $SegDur
    }
    return Resolve-SpokenCueTime -Phrase $s -OffsetSec 0.0 -UseEnd $false -LocalWords $LocalWords -SegDur $SegDur
}

function Get-HtmlAttr {
    param([string]$TagText, [string]$AttrName)
    $rx = [regex]("(?i)\b" + [regex]::Escape($AttrName) + "\s*=\s*(?:`"([^`"]*)`"|'([^']*)')")
    $m = $rx.Match($TagText)
    if (-not $m.Success) { return $null }
    if ($m.Groups[1].Success) { return $m.Groups[1].Value }
    return $m.Groups[2].Value
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
$ProjectDir = Resolve-FullProjectPath -InputPath $ProjectDir
$audioDir = Join-Path $ProjectDir "audio"
New-Item -ItemType Directory -Path $audioDir -Force | Out-Null

$catalogPath = Join-Path $RepoRoot "assets\sfx\catalog.json"
$catalog = if (Test-Path -LiteralPath $catalogPath) {
    [System.IO.File]::ReadAllText($catalogPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
} else {
    [PSCustomObject]@{ sonicFamily = "cineframe-crystalline-d-minor"; attackThresholdRelDbfs = -30.0; aliases = [PSCustomObject]@{}; intents = [PSCustomObject]@{} }
}

$manifestPath = Join-Path $audioDir "manifest.json"
$manifest = if (Test-Path -LiteralPath $manifestPath) {
    [System.IO.File]::ReadAllText($manifestPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
} else {
    [PSCustomObject]@{ segments = @(); words = @(); duration = 30.0 }
}

$scriptPath = Join-Path $ProjectDir "script.json"
$scriptObj = if (Test-Path -LiteralPath $scriptPath) {
    [System.IO.File]::ReadAllText($scriptPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
} else {
    [PSCustomObject]@{}
}

$fps = 30
if ($scriptObj.PSObject.Properties["fps"] -and $scriptObj.fps) { $fps = [int]$scriptObj.fps }

$segments = @($manifest.segments)
$allWords = @($manifest.words)
$totalDur = if ($manifest.PSObject.Properties["totalDuration"] -and $manifest.totalDuration) { [double]$manifest.totalDuration } elseif ($manifest.PSObject.Properties["duration"]) { [double]$manifest.duration } else { 30.0 }

$segWindows = @{}
for ($i = 0; $i -lt $segments.Count; $i++) {
    $seg = $segments[$i]
    $sid = [string]$seg.id
    $winStart = if ($i -eq 0) { 0.0 } else { [double]$seg.start }
    $winEnd = if (($i + 1) -lt $segments.Count) { [double]$segments[$i + 1].start } else { [Math]::Max([double]$seg.end + 0.5, $totalDur) }
    $lw = New-Object System.Collections.Generic.List[object]
    foreach ($w in $allWords) {
        if ($null -eq $w) { continue }
        $ws = [double]$w.start
        $we = [double]$w.end
        if ([string]$w.segmentId -eq $sid -or ($ws -ge ($winStart - 0.05) -and $we -le ($winEnd + 0.05))) {
            $lw.Add([PSCustomObject]@{
                word  = [string]$w.word
                start = [Math]::Max(0.0, $ws - $winStart)
                end   = [Math]::Max(0.05, $we - $winStart)
            })
        }
    }
    $segWindows[$sid] = [PSCustomObject]@{
        winStart   = $winStart
        segStart   = [double]$seg.start
        duration   = [Math]::Max(0.5, $winEnd - $winStart)
        localWords = $lw.ToArray()
    }
}

$inv = [System.Globalization.CultureInfo]::InvariantCulture
$scenesDir = Join-Path $ProjectDir "scenes"
$sceneFiles = if (Test-Path -LiteralPath $scenesDir) { @(Get-ChildItem -LiteralPath $scenesDir -Filter "*.html" -File | Sort-Object Name) } else { @() }

$extracted = New-Object System.Collections.Generic.List[object]
$warnings = New-Object System.Collections.Generic.List[string]

function Resolve-CanonicalIntent {
    param([string]$Raw)
    $key = ("" + $Raw).Trim().ToLowerInvariant()
    if ($catalog.PSObject.Properties["aliases"] -and $catalog.aliases.PSObject.Properties[$key]) {
        return [string]$catalog.aliases.$key
    }
    return $key
}

for ($sfi = 0; $sfi -lt $sceneFiles.Count; $sfi++) {
    $sf = $sceneFiles[$sfi]
    $html = [System.IO.File]::ReadAllText($sf.FullName, [System.Text.Encoding]::UTF8)

    $segId = $null
    $stageMatch = [regex]::Match($html, '(?is)<div[^>]*\bid\s*=\s*["'']stage["''][^>]*>')
    if ($stageMatch.Success) {
        $segId = Get-HtmlAttr -TagText $stageMatch.Value -AttrName "data-composition-id"
    }
    if (-not $segId) {
        $jsSeg = [regex]::Match($html, 'segmentId\s*:\s*[''"]([^''"]+)[''"]')
        if ($jsSeg.Success) { $segId = $jsSeg.Groups[1].Value }
    }
    if (-not $segId) {
        $segId = if ($sfi -lt $segments.Count) { [string]$segments[$sfi].id } else { ("shot-{0:D2}" -f ($sfi + 1)) }
    }

    $winInfo = if ($segWindows.ContainsKey($segId)) {
        $segWindows[$segId]
    } else {
        [PSCustomObject]@{ winStart = 0.0; segStart = 0.0; duration = 6.0; localWords = @() }
    }

    # 1. Extract HTML tags carrying data-sfx-intent
    $tagMatches = [regex]::Matches($html, '(?is)<[a-z0-9:-]+[^>]*\bdata-sfx-intent\s*=\s*["''][^"'']+["''][^>]*>')
    foreach ($tm in $tagMatches) {
        $tagTxt = $tm.Value
        $rawIntent = Get-HtmlAttr -TagText $tagTxt -AttrName "data-sfx-intent"
        if ([string]::IsNullOrWhiteSpace($rawIntent)) { continue }
        $canon = Resolve-CanonicalIntent -Raw $rawIntent
        $spec = if ($catalog.intents.PSObject.Properties[$canon]) { $catalog.intents.$canon } else { $null }

        $startExpr = Get-HtmlAttr -TagText $tagTxt -AttrName "data-sfx-start"
        if ($null -eq $startExpr) { $startExpr = "0" }
        $localT = Parse-SfxStartExpression -Expr $startExpr -LocalWords $winInfo.localWords -SegDur $winInfo.duration
        $globalT = [Math]::Round([Math]::Max(0.0, $winInfo.winStart + $localT), 3)

        $durAttr = Get-HtmlAttr -TagText $tagTxt -AttrName "data-sfx-dur"
        $durVal = if ($durAttr) { [double]::Parse($durAttr, $inv) } elseif ($spec -and $spec.PSObject.Properties["defaultDurationSec"]) { [double]$spec.defaultDurationSec } else { 0.60 }

        $gainAttr = Get-HtmlAttr -TagText $tagTxt -AttrName "data-sfx-gain"
        $gainVal = if ($gainAttr) { [double]::Parse($gainAttr, $inv) } elseif ($spec -and $spec.PSObject.Properties["defaultGain"]) { [double]$spec.defaultGain } else { 0.60 }

        $panAttr = Get-HtmlAttr -TagText $tagTxt -AttrName "data-sfx-pan"
        $panVal = if ($panAttr) { [double]::Parse($panAttr, $inv) } else { 0.0 }

        $visEvent = Get-HtmlAttr -TagText $tagTxt -AttrName "data-sfx-event"
        if (-not $visEvent) { $visEvent = Get-HtmlAttr -TagText $tagTxt -AttrName "data-label" }
        if (-not $visEvent) { $visEvent = Get-HtmlAttr -TagText $tagTxt -AttrName "id" }
        if ([string]::IsNullOrWhiteSpace($visEvent)) {
            $warn = "SFX '$rawIntent' in $($sf.Name) @ $($localT)s lacks data-sfx-event visible tie."
            $warnings.Add($warn)
            if ($StrictVisibleEvents) { throw $warn }
            $visEvent = "$($sf.BaseName) visual beat"
        }

        $routing = if ($spec -and $spec.PSObject.Properties["routing"]) { [string]$spec.routing } else { "catalog" }
        $assetFull = $null
        if ($routing -eq "catalog" -and $spec -and $spec.PSObject.Properties["file"]) {
            $cand = Join-Path $RepoRoot (([string]$spec.file) -replace '/', '\')
            if (Test-Path -LiteralPath $cand) { $assetFull = [System.IO.Path]::GetFullPath($cand) }
        }

        $bedAuto = if ($spec -and $spec.PSObject.Properties["bedAutomationDb"]) { [double]$spec.bedAutomationDb } else { 0.0 }
        $preDip  = if ($spec -and $spec.PSObject.Properties["preRevealDipDb"]) { [double]$spec.preRevealDipDb } else { 0.0 }

        $extracted.Add([PSCustomObject]@{
            sceneFile          = "scenes/$($sf.Name)"
            segmentId          = $segId
            intent             = $canon
            rawIntent          = $rawIntent.Trim().ToLowerInvariant()
            routing            = $routing
            assetPath          = $assetFull
            localStartSec      = [double]$localT
            visualContactSec   = [double]$globalT
            visualContactFrame = [int][Math]::Round($globalT * $fps)
            durationSec        = [Math]::Round($durVal, 3)
            gain               = [Math]::Round($gainVal, 3)
            pan                = [Math]::Round($panVal, 3)
            visualEvent        = $visEvent.Trim()
            startExpr          = $startExpr
            bedAutomationDb    = $bedAuto
            preRevealDipDb     = $preDip
        })
    }

    # 2. Extract JS stage.markSfx({ ... }) markers
    $jsMatches = [regex]::Matches($html, '(?s)(?:stage|CineFrame)\.markSfx\s*\(\s*\{(?<body>[^\}]+)\}\s*\)')
    foreach ($jm in $jsMatches) {
        $b = $jm.Groups["body"].Value
        $im = [regex]::Match($b, 'intent\s*:\s*[''"]([^''"]+)[''"]')
        if (-not $im.Success) { continue }
        $rawIntent = $im.Groups[1].Value
        $canon = Resolve-CanonicalIntent -Raw $rawIntent
        $spec = if ($catalog.intents.PSObject.Properties[$canon]) { $catalog.intents.$canon } else { $null }

        $startExpr = "0"
        $cm = [regex]::Match($b, '(?:stage\.)?cue(?:\.end|End)?\s*\(\s*[''"][^''"]+[''"]\s*(?:,\s*[-+]?\d*\.?\d+)?\s*\)')
        if ($cm.Success) {
            $startExpr = $cm.Value
        } else {
            $nm = [regex]::Match($b, 'start\s*:\s*([-+]?\d*\.?\d+)')
            if ($nm.Success) { $startExpr = $nm.Groups[1].Value }
        }
        $localT = Parse-SfxStartExpression -Expr $startExpr -LocalWords $winInfo.localWords -SegDur $winInfo.duration
        $globalT = [Math]::Round([Math]::Max(0.0, $winInfo.winStart + $localT), 3)

        $dm = [regex]::Match($b, '(?:dur|duration)\s*:\s*([-+]?\d*\.?\d+)')
        $durVal = if ($dm.Success) { [double]::Parse($dm.Groups[1].Value, $inv) } elseif ($spec -and $spec.PSObject.Properties["defaultDurationSec"]) { [double]$spec.defaultDurationSec } else { 0.60 }

        $gm = [regex]::Match($b, 'gain\s*:\s*([-+]?\d*\.?\d+)')
        $gainVal = if ($gm.Success) { [double]::Parse($gm.Groups[1].Value, $inv) } elseif ($spec -and $spec.PSObject.Properties["defaultGain"]) { [double]$spec.defaultGain } else { 0.60 }

        $pm = [regex]::Match($b, 'pan\s*:\s*([-+]?\d*\.?\d+)')
        $panVal = if ($pm.Success) { [double]::Parse($pm.Groups[1].Value, $inv) } else { 0.0 }

        $em = [regex]::Match($b, '(?:event|visualEvent)\s*:\s*[''"]([^''"]+)[''"]')
        $visEvent = if ($em.Success) { $em.Groups[1].Value } else { "$($sf.BaseName) markSfx beat" }

        $routing = if ($spec -and $spec.PSObject.Properties["routing"]) { [string]$spec.routing } else { "catalog" }
        $assetFull = $null
        if ($routing -eq "catalog" -and $spec -and $spec.PSObject.Properties["file"]) {
            $cand = Join-Path $RepoRoot (([string]$spec.file) -replace '/', '\')
            if (Test-Path -LiteralPath $cand) { $assetFull = [System.IO.Path]::GetFullPath($cand) }
        }

        $extracted.Add([PSCustomObject]@{
            sceneFile          = "scenes/$($sf.Name)"
            segmentId          = $segId
            intent             = $canon
            rawIntent          = $rawIntent.Trim().ToLowerInvariant()
            routing            = $routing
            assetPath          = $assetFull
            localStartSec      = [double]$localT
            visualContactSec   = [double]$globalT
            visualContactFrame = [int][Math]::Round($globalT * $fps)
            durationSec        = [Math]::Round($durVal, 3)
            gain               = [Math]::Round($gainVal, 3)
            pan                = [Math]::Round($panVal, 3)
            visualEvent        = $visEvent.Trim()
            startExpr          = $startExpr
            bedAutomationDb    = if ($spec -and $spec.PSObject.Properties["bedAutomationDb"]) { [double]$spec.bedAutomationDb } else { 0.0 }
            preRevealDipDb     = if ($spec -and $spec.PSObject.Properties["preRevealDipDb"]) { [double]$spec.preRevealDipDb } else { 0.0 }
        })
    }
}

# Fallback to script.json -> sfxCues if scene HTMLs have not yet declared data-sfx-* tags
if ($extracted.Count -eq 0 -and $scriptObj.PSObject.Properties["sfxCues"] -and $scriptObj.sfxCues) {
    foreach ($rc in @($scriptObj.sfxCues)) {
        if ($null -eq $rc) { continue }
        $rawIntent = if ($rc.PSObject.Properties["intent"]) { [string]$rc.intent } elseif ($rc.PSObject.Properties["type"]) { [string]$rc.type } else { "" }
        if ([string]::IsNullOrWhiteSpace($rawIntent)) { continue }
        $canon = Resolve-CanonicalIntent -Raw $rawIntent
        $spec = if ($catalog.intents.PSObject.Properties[$canon]) { $catalog.intents.$canon } else { $null }
        $segId = if ($rc.PSObject.Properties["atSegment"] -and $rc.atSegment) { [string]$rc.atSegment } elseif ($segments.Count -gt 0) { [string]$segments[0].id } else { "shot-01" }
        $winInfo = if ($segWindows.ContainsKey($segId)) { $segWindows[$segId] } else { [PSCustomObject]@{ winStart = 0.0; segStart = 0.0; duration = 6.0; localWords = @() } }
        $off = if ($rc.PSObject.Properties["offset"] -and $null -ne $rc.offset) { [double]$rc.offset } else { 0.0 }

        $globalT = 0.0
        $localT = 0.0
        if ($rc.PSObject.Properties["phrase"] -and $rc.phrase) {
            $localT = Resolve-SpokenCueTime -Phrase ([string]$rc.phrase) -OffsetSec $off -UseEnd $false -LocalWords $winInfo.localWords -SegDur $winInfo.duration
            $globalT = [Math]::Round($winInfo.winStart + $localT, 3)
        } elseif ($rc.PSObject.Properties["time"] -and $null -ne $rc.time) {
            $globalT = [Math]::Round([Math]::Max(0.0, [double]$rc.time + $off), 3)
            $localT = [Math]::Round([Math]::Max(0.0, $globalT - $winInfo.winStart), 3)
        } else {
            $globalT = [Math]::Round([Math]::Max(0.0, $winInfo.segStart + $off), 3)
            $localT = [Math]::Round([Math]::Max(0.0, $globalT - $winInfo.winStart), 3)
        }

        $visEvent = if ($rc.PSObject.Properties["visualEvent"] -and $rc.visualEvent) { [string]$rc.visualEvent } else { "$segId`:$canon visual beat" }
        $routing = if ($spec -and $spec.PSObject.Properties["routing"]) { [string]$spec.routing } else { "catalog" }
        $assetFull = $null
        if ($routing -eq "catalog" -and $spec -and $spec.PSObject.Properties["file"]) {
            $cand = Join-Path $RepoRoot (([string]$spec.file) -replace '/', '\')
            if (Test-Path -LiteralPath $cand) { $assetFull = [System.IO.Path]::GetFullPath($cand) }
        }

        $extracted.Add([PSCustomObject]@{
            sceneFile          = "script.json#$segId"
            segmentId          = $segId
            intent             = $canon
            rawIntent          = $rawIntent.Trim().ToLowerInvariant()
            routing            = $routing
            assetPath          = $assetFull
            localStartSec      = [double]$localT
            visualContactSec   = [double]$globalT
            visualContactFrame = [int][Math]::Round($globalT * $fps)
            durationSec        = [Math]::Round($(if ($rc.PSObject.Properties["duration"]) { [double]$rc.duration } elseif ($spec) { [double]$spec.defaultDurationSec } else { 0.60 }), 3)
            gain               = [Math]::Round($(if ($rc.PSObject.Properties["gain"]) { [double]$rc.gain } elseif ($spec) { [double]$spec.defaultGain } else { 0.60 }), 3)
            pan                = [Math]::Round($(if ($rc.PSObject.Properties["pan"]) { [double]$rc.pan } else { 0.0 }), 3)
            visualEvent        = $visEvent
            startExpr          = "offset:$off"
            bedAutomationDb    = if ($spec -and $spec.PSObject.Properties["bedAutomationDb"]) { [double]$spec.bedAutomationDb } else { 0.0 }
            preRevealDipDb     = if ($spec -and $spec.PSObject.Properties["preRevealDipDb"]) { [double]$spec.preRevealDipDb } else { 0.0 }
        })
    }
}

$sorted = @($extracted.ToArray() | Sort-Object visualContactSec, intent)
$cuesOut = New-Object System.Collections.Generic.List[object]
for ($idx = 0; $idx -lt $sorted.Count; $idx++) {
    $c = $sorted[$idx]
    $cuesOut.Add([ordered]@{
        index              = ($idx + 1)
        sceneFile          = $c.sceneFile
        segmentId          = $c.segmentId
        intent             = $c.intent
        rawIntent          = $c.rawIntent
        routing            = $c.routing
        assetPath          = $c.assetPath
        localStartSec      = $c.localStartSec
        visualContactSec   = $c.visualContactSec
        visualContactFrame = $c.visualContactFrame
        durationSec        = $c.durationSec
        gain               = $c.gain
        pan                = $c.pan
        visualEvent        = $c.visualEvent
        startExpr          = $c.startExpr
        bedAutomationDb    = $c.bedAutomationDb
        preRevealDipDb     = $c.preRevealDipDb
    })
}

$planOrdered = [ordered]@{
    schemaVersion          = "1.0.0"
    fps                    = $fps
    sonicFamily            = [string]$catalog.sonicFamily
    attackThresholdRelDbfs = -30.0
    totalCues              = $cuesOut.Count
    warnings               = $warnings.ToArray()
    cues                   = $cuesOut.ToArray()
}

$planPath = Join-Path $audioDir "sfx-plan.json"
Write-Utf8NoBom -FilePath $planPath -Content ($planOrdered | ConvertTo-Json -Depth 12)

Write-Host ("[CineFrame SFX EDL] Extracted {0} visible-event SFX cues -> {1}" -f $cuesOut.Count, $planPath) -ForegroundColor Green
foreach ($c in $cuesOut) {
    $srcTag = if ($c.routing -eq "procedural") { "PROCEDURAL ($($catalog.sonicFamily))" } elseif ($c.assetPath) { "CATALOG ($(Split-Path -Leaf $c.assetPath))" } else { "CATALOG (missing)" }
    Write-Host ([string]::Format($inv, "  [#{0:D2}] t={1,6:F3}s (f={2:D4}) | {3,-13} | {4,-38} | Event: {5}",
        $c.index, $c.visualContactSec, $c.visualContactFrame, $c.intent, $srcTag, $c.visualEvent)) -ForegroundColor Cyan
}
