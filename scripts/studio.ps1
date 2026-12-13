<#
.SYNOPSIS
    Interactive local CineFrame Director Studio server for live timeline scrubbing, shot inspection, and preview.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$ProjectDir,
    [int]$Port = 8788,
    [switch]$NoOpen
)

$ErrorActionPreference = 'Stop'

if (-not ("CineFrame.Bridge.StudioHttpServer" -as [type])) {
    $qaScript = Join-Path $PSScriptRoot "capture-qa-frames.ps1"
    $qaText = [System.IO.File]::ReadAllText($qaScript, [System.Text.Encoding]::UTF8)
    if ($qaText -match '(?s)\$bridgeSource\s*=\s*@''(.*?)''@') {
        Add-Type -TypeDefinition $Matches[1] -ReferencedAssemblies @("System.dll", "System.Core.dll")
    } else {
        throw "Could not extract StudioHttpServer C# definition from capture-qa-frames.ps1"
    }
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
$ProjectDir = if ([System.IO.Path]::IsPathRooted($ProjectDir)) {
    [System.IO.Path]::GetFullPath($ProjectDir)
} else {
    [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path $ProjectDir))
}

$server = New-Object CineFrame.Bridge.StudioHttpServer($Port, $ProjectDir, $RepoRoot)
$studioUrl = "http://127.0.0.1:$Port/index.html"

Write-Host "==================================================================" -ForegroundColor Cyan
Write-Host "  CINEFRAME DIRECTOR STUDIO LIVE                                  " -ForegroundColor Cyan
Write-Host "  Studio URL : $studioUrl" -ForegroundColor Green
Write-Host "  Project    : $ProjectDir" -ForegroundColor Gray
Write-Host "  Transport  : $($server.Transport) (Press Ctrl+C to stop)" -ForegroundColor DarkGray
Write-Host "==================================================================" -ForegroundColor Cyan

if (-not $NoOpen) {
    Start-Process $studioUrl | Out-Null
}

try {
    while ($true) {
        $req = $server.TryGetNextApiRequest(1000)
        if ($null -ne $req) {
            $req.RespondJson(200, '{"ok":true,"studio":true}')
        }
    }
} finally {
    $server.Dispose()
}
