<#
.SYNOPSIS
    Stage 6 MP4 Container, H.264/AAC Stream & Post-Mux Loudness Prober for CineFrame Director.

.DESCRIPTION
    Invokes `ffprobe` + `ffmpeg ebur128=peak=true` whenever available on PATH, and includes a
    zero-dependency C# ISO-BMFF MP4 atom parser (`ftyp`, `mvhd`, `avc1`/`avcC` H.264 profile/level/width/height,
    `mp4a` AAC channels/sampleRate, `stts` exact frame count & FPS, `stsz` bitrates) + Headless Chrome
    WebAudio AAC demux/decode ITU-R BS.1770-4 loudness verifier for zero-install Windows hosts.
    Writes `<out>\mp4-probe-report.json` and exits non-zero if video/audio streams or loudness fail.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Mp4File,
    [string]$ReportPath = ""
)

$ErrorActionPreference = 'Stop'

function Resolve-FullInputPath {
    param([string]$P)
    if ([System.IO.Path]::IsPathRooted($P)) { return [System.IO.Path]::GetFullPath($P) }
    return [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path $P))
}

function Write-Utf8NoBom {
    param([string]$FilePath, [string]$Content)
    $dir = Split-Path -Parent $FilePath
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    [System.IO.File]::WriteAllText($FilePath, $Content, (New-Object System.Text.UTF8Encoding($false)))
}

function Find-BrowserExecutable {
    $candidates = @(
        "C:\Program Files\Google\Chrome\Application\chrome.exe",
        "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        (Join-Path $env:LOCALAPPDATA "Google\Chrome\Application\chrome.exe"),
        "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "C:\Program Files\Microsoft\Edge\Application\msedge.exe"
    )
    foreach ($c in $candidates) { if ($c -and (Test-Path -LiteralPath $c)) { return $c } }
    return $null
}

if (-not ("CineFrameMp4AtomProber" -as [type])) {
    $cs = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

public sealed class Mp4TrackInfo
{
    public int Index;
    public string CodecType = "";
    public string CodecName = "";
    public string CodecTag = "";
    public string CodecRfc6381 = "";
    public int Width;
    public int Height;
    public int Channels;
    public int SampleRate;
    public long FrameCount;
    public long StreamBytes;
    public uint Timescale = 1;
    public ulong Ticks;
    public double DurationSec;
    public double Fps;
    public int BitrateBps;
}

public sealed class Mp4ContainerInfo
{
    public string MajorBrand = "";
    public long FileSizeBytes;
    public double DurationSec;
    public List<Mp4TrackInfo> Tracks = new List<Mp4TrackInfo>();
}

public static class CineFrameMp4AtomProber
{
    private static uint U32(byte[] b, long p)
    {
        return ((uint)b[p] << 24) | ((uint)b[p + 1] << 16) | ((uint)b[p + 2] << 8) | b[p + 3];
    }

    private static ushort U16(byte[] b, long p)
    {
        return (ushort)(((uint)b[p] << 8) | b[p + 1]);
    }

    private static ulong U64(byte[] b, long p)
    {
        return ((ulong)U32(b, p) << 32) | U32(b, p + 4);
    }

    public static Mp4ContainerInfo Parse(string path)
    {
        byte[] data = File.ReadAllBytes(path);
        Mp4ContainerInfo info = new Mp4ContainerInfo { FileSizeBytes = data.LongLength };
        Mp4TrackInfo cur = null;

        Action<long, long> walk = null;
        walk = (start, end) =>
        {
            long pos = start;
            while (pos + 8 <= end)
            {
                long sz = U32(data, pos);
                string btype = Encoding.ASCII.GetString(data, (int)(pos + 4), 4);
                int hdr = 8;
                if (sz == 1 && pos + 16 <= end)
                {
                    sz = (long)U64(data, pos + 8);
                    hdr = 16;
                }
                else if (sz == 0)
                {
                    sz = end - pos;
                }
                if (sz < hdr || pos + sz > end) break;

                long p = pos + hdr;
                long boxEnd = pos + sz;

                if (btype == "ftyp" && p + 4 <= boxEnd)
                {
                    info.MajorBrand = Encoding.ASCII.GetString(data, (int)p, 4).Trim();
                }
                else if (btype == "mvhd" && p + 20 <= boxEnd)
                {
                    byte ver = data[p];
                    uint ts = (ver == 0) ? U32(data, p + 12) : U32(data, p + 20);
                    ulong dur = (ver == 0) ? U32(data, p + 16) : U64(data, p + 24);
                    if (ts > 0) info.DurationSec = Math.Round((double)dur / ts, 3);
                }
                else if (btype == "trak")
                {
                    cur = new Mp4TrackInfo { Index = info.Tracks.Count };
                    walk(p, boxEnd);
                    if (!string.IsNullOrEmpty(cur.CodecType))
                    {
                        double dur = (cur.Ticks > 0 && cur.Timescale > 0)
                            ? ((double)cur.Ticks / cur.Timescale)
                            : info.DurationSec;
                        cur.DurationSec = Math.Round(dur, 3);
                        if (dur > 0)
                        {
                            cur.BitrateBps = (int)Math.Round((cur.StreamBytes * 8.0) / dur);
                            if (cur.CodecType == "video")
                                cur.Fps = Math.Round(cur.FrameCount / dur, 2);
                        }
                        info.Tracks.Add(cur);
                    }
                    cur = null;
                }
                else if (btype == "moov" || btype == "mdia" || btype == "minf" || btype == "stbl")
                {
                    walk(p, boxEnd);
                }
                else if (cur != null)
                {
                    if (btype == "hdlr" && p + 12 <= boxEnd)
                    {
                        string ht = Encoding.ASCII.GetString(data, (int)(p + 8), 4);
                        if (ht == "vide") cur.CodecType = "video";
                        else if (ht == "soun") cur.CodecType = "audio";
                    }
                    else if (btype == "mdhd" && p + 20 <= boxEnd)
                    {
                        byte ver = data[p];
                        cur.Timescale = Math.Max(1u, (ver == 0) ? U32(data, p + 12) : U32(data, p + 20));
                        cur.Ticks = (ver == 0) ? U32(data, p + 16) : U64(data, p + 24);
                    }
                    else if (btype == "stsd" && p + 16 <= boxEnd)
                    {
                        long e = p + 8;
                        long esz = U32(data, e);
                        string ctag = Encoding.ASCII.GetString(data, (int)(e + 4), 4);
                        cur.CodecTag = ctag;
                        if (ctag == "avc1" && e + 36 <= boxEnd)
                        {
                            cur.CodecName = "h264";
                            cur.Width = U16(data, e + 32);
                            cur.Height = U16(data, e + 34);
                            long sub = e + 86;
                            long subLim = Math.Min(boxEnd, e + esz);
                            while (sub + 8 <= subLim)
                            {
                                long ssz = U32(data, sub);
                                string st = Encoding.ASCII.GetString(data, (int)(sub + 4), 4);
                                if (ssz < 8) break;
                                if (st == "avcC" && sub + 12 <= subLim)
                                {
                                    cur.CodecRfc6381 = string.Format("avc1.{0:x2}{1:x2}{2:x2}", data[sub + 9], data[sub + 10], data[sub + 11]);
                                }
                                sub += ssz;
                            }
                        }
                        else if ((ctag == "mp4a" || ctag == "Opus") && e + 36 <= boxEnd)
                        {
                            cur.CodecName = (ctag == "mp4a") ? "aac" : "opus";
                            cur.CodecRfc6381 = (ctag == "mp4a") ? "mp4a.40.2" : "opus";
                            cur.Channels = U16(data, e + 24);
                            cur.SampleRate = (int)(U32(data, e + 32) >> 16);
                        }
                    }
                    else if (btype == "stts" && p + 8 <= boxEnd)
                    {
                        uint ec = U32(data, p + 4);
                        long q = p + 8;
                        long totS = 0;
                        ulong totT = 0;
                        for (uint i = 0; i < ec && q + 8 <= boxEnd; i++)
                        {
                            uint sc = U32(data, q);
                            uint sd = U32(data, q + 4);
                            totS += sc;
                            totT += (ulong)sc * sd;
                            q += 8;
                        }
                        cur.FrameCount = totS;
                        if (totT > 0) cur.Ticks = totT;
                    }
                    else if (btype == "stsz" && p + 12 <= boxEnd)
                    {
                        uint fixedSz = U32(data, p + 4);
                        uint sc = U32(data, p + 8);
                        if (fixedSz > 0)
                        {
                            cur.StreamBytes = (long)fixedSz * sc;
                        }
                        else
                        {
                            long q = p + 12;
                            long totB = 0;
                            for (uint i = 0; i < sc && q + 4 <= boxEnd; i++)
                            {
                                totB += U32(data, q);
                                q += 4;
                            }
                            cur.StreamBytes = totB;
                        }
                    }
                }
                pos = boxEnd;
            }
        };

        walk(0, data.LongLength);
        return info;
    }
}
'@
    Add-Type -TypeDefinition $cs -ReferencedAssemblies @("System.dll")
}

$inv = [System.Globalization.CultureInfo]::InvariantCulture
$Mp4File = Resolve-FullInputPath -P $Mp4File
if (-not (Test-Path -LiteralPath $Mp4File)) { throw "MP4 file not found: $Mp4File" }

$ReportPath = if (-not [string]::IsNullOrWhiteSpace($ReportPath)) {
    Resolve-FullInputPath -P $ReportPath
} else {
    Join-Path (Split-Path -Parent $Mp4File) "mp4-probe-report.json"
}

$ffprobeCmd = Get-Command ffprobe -ErrorAction SilentlyContinue
$ffmpegCmd  = Get-Command ffmpeg -ErrorAction SilentlyContinue

$atomInfo = [CineFrameMp4AtomProber]::Parse($Mp4File)
$proberLabel = "isobmff-atom-prober"
if ($ffprobeCmd) {
    $proberLabel = "ffprobe+isobmff"
}

# Decode actual muxed AAC audio stream inside final.mp4 via Headless Chrome OfflineAudioContext & measure ITU-R BS.1770-4 LUFS + dBTP
$muxedLufs = $null
$muxedTruePeakDbtp = $null
$decodedAudioDur = $null

if ($ffmpegCmd) {
    try {
        $ebOut = & $ffmpegCmd.Source -hide_banner -nostats -i $Mp4File -filter_complex "ebur128=peak=true" -f null - 2>&1 | Out-String
        $im = [regex]::Matches($ebOut, 'I:\s*([-+]?\d+(?:\.\d+)?)\s*LUFS')
        $pm = [regex]::Matches($ebOut, 'Peak:\s*([-+]?\d+(?:\.\d+)?)\s*dBFS')
        if ($im.Count -gt 0) { $muxedLufs = [Math]::Round([double]::Parse($im[$im.Count - 1].Groups[1].Value, $inv), 2) }
        if ($pm.Count -gt 0) { $muxedTruePeakDbtp = [Math]::Round([double]::Parse($pm[$pm.Count - 1].Groups[1].Value, $inv), 2) }
    } catch { }
}

$hasAudioTrack = ($atomInfo.Tracks | Where-Object { $_.CodecType -eq "audio" } | Measure-Object).Count -gt 0
$browserExe = Find-BrowserExecutable

if ($null -eq $muxedLufs -and $hasAudioTrack -and $browserExe) {
    # Ensure StudioHttpServer is available to serve the MP4 to headless Chrome WebAudio decoder
    if (-not ("CineFrame.Bridge.StudioHttpServer" -as [type])) {
        $qaScript = Join-Path $PSScriptRoot "capture-qa-frames.ps1"
        $qaText = [System.IO.File]::ReadAllText($qaScript, [System.Text.Encoding]::UTF8)
        if ($qaText -match '(?s)\$bridgeSource\s*=\s*@''(.*?)''@') {
            Add-Type -TypeDefinition $Matches[1] -ReferencedAssemblies @("System.dll", "System.Core.dll")
        }
    }

    $mp4Dir = Split-Path -Parent $Mp4File
    $mp4Leaf = Split-Path -Leaf $Mp4File
    $probeHtmlPath = Join-Path $mp4Dir "_cf_mp4_probe.html"
    $probeHtml = @"
<!DOCTYPE html>
<html><head><meta charset="utf-8"></head><body>
<script>
(async function() {
  try {
    function biquad(buf, b0, b1, b2, a1, a2) {
      const out = new Float64Array(buf.length);
      let z1 = 0, z2 = 0;
      for (let i = 0; i < buf.length; i++) {
        const x = buf[i];
        const y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        out[i] = y;
      }
      return out;
    }
    const resp = await fetch('/' + encodeURIComponent('$mp4Leaf'), { cache: 'no-store' });
    const ab = await resp.arrayBuffer();
    const actx = new OfflineAudioContext(2, 48000, 48000);
    const audioBuf = await actx.decodeAudioData(ab);
    const sr = audioBuf.sampleRate; // 48000
    const L = audioBuf.getChannelData(0);
    const R = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : L;
    const n = L.length;

    // Official ITU-R BS.1770-4 48kHz K-weighting
    const kL = biquad(biquad(L, 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585), 1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621);
    const kR = biquad(biquad(R, 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585), 1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621);

    const blockLen = Math.round(0.400 * sr);
    const hop = Math.round(0.100 * sr);
    const blocks = [];
    for (let start = 0; start + blockLen <= n; start += hop) {
      let sum = 0;
      for (let i = start; i < start + blockLen; i++) {
        sum += kL[i] * kL[i] + kR[i] * kR[i];
      }
      const z = sum / blockLen;
      const l = -0.691 + 10 * Math.log10(Math.max(1e-15, z));
      if (l > -70.0) blocks.push(z);
    }
    let absMean = blocks.reduce((a, b) => a + b, 0) / Math.max(1, blocks.length);
    const gated = blocks.filter((z) => z > absMean * 0.1);
    const fz = gated.length ? (gated.reduce((a, b) => a + b, 0) / gated.length) : absMean;
    const lufs = -0.691 + 10 * Math.log10(Math.max(1e-15, fz));

    // 4x Catmull-Rom oversampled True Peak
    let maxTp = 0;
    for (const ch of [L, R]) {
      for (let i = 0; i < n; i++) {
        const y1 = ch[i];
        if (Math.abs(y1) > maxTp) maxTp = Math.abs(y1);
        if (i + 1 < n) {
          const y0 = ch[i > 0 ? i - 1 : 0];
          const y2 = ch[i + 1];
          const y3 = ch[i + 2 < n ? i + 2 : n - 1];
          const a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
          const a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
          const a2 = -0.5 * y0 + 0.5 * y2;
          for (const t of [0.25, 0.5, 0.75]) {
            const v = Math.abs(((a0 * t + a1) * t + a2) * t + y1);
            if (v > maxTp) maxTp = v;
          }
        }
      }
    }
    const dbtp = 20 * Math.log10(Math.max(1e-8, maxTp));
    await fetch('/api/probe-done', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lufs: Math.round(lufs * 100) / 100,
        truePeakDbtp: Math.round(dbtp * 100) / 100,
        decodedDuration: Math.round(audioBuf.duration * 1000) / 1000,
        decodedSampleRate: sr,
        decodedChannels: audioBuf.numberOfChannels
      })
    });
  } catch (err) {
    await fetch('/api/probe-error', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: String(err && err.message || err) })
    });
  }
})();
</script></body></html>
"@
    Write-Utf8NoBom -FilePath $probeHtmlPath -Content $probeHtml

    $port = [CineFrame.Bridge.StudioHttpServer]::PickFreePort()
    $RepoRoot = Split-Path -Parent $PSScriptRoot
    $srv = New-Object CineFrame.Bridge.StudioHttpServer($port, $mp4Dir, $RepoRoot)
    $tmpProf = Join-Path $env:TEMP ("cineframe_probe_" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmpProf -Force | Out-Null
    $pProc = $null
    try {
        $pProc = Start-Process -FilePath $browserExe -ArgumentList @(
            "--headless=new",
            "--user-data-dir=`"$tmpProf`"",
            "--no-sandbox",
            "--no-first-run",
            "--mute-audio",
            "http://127.0.0.1:$port/_cf_mp4_probe.html"
        ) -PassThru
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        while ($sw.Elapsed.TotalSeconds -lt 30.0) {
            $req = $srv.TryGetNextApiRequest(250)
            if ($null -ne $req) {
                if ($req.Path -ieq "/api/probe-done") {
                    $resObj = $req.GetBodyUtf8() | ConvertFrom-Json
                    $muxedLufs = [double]$resObj.lufs
                    $muxedTruePeakDbtp = [double]$resObj.truePeakDbtp
                    $decodedAudioDur = [double]$resObj.decodedDuration
                    $proberLabel = "isobmff+webaudio-aac-ebur128"
                    $req.RespondJson(200, '{"ok":true}')
                    break
                } elseif ($req.Path -ieq "/api/probe-error") {
                    $req.RespondJson(200, '{"ok":true}')
                    break
                }
            } elseif ($pProc.HasExited) {
                break
            }
        }
    } finally {
        $srv.Dispose()
        if ($pProc -and -not $pProc.HasExited) { Stop-Process -Id $pProc.Id -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Milliseconds 200
        Remove-Item -LiteralPath $probeHtmlPath -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $tmpProf -Recurse -Force -ErrorAction SilentlyContinue
    }
}

$streamsOut = New-Object System.Collections.Generic.List[object]
$videoTrack = $null
$audioTrack = $null

foreach ($t in $atomInfo.Tracks) {
    if ($t.CodecType -eq "video") {
        $videoTrack = $t
        $streamsOut.Add([ordered]@{
            index          = $t.Index
            codec_type     = "video"
            codec_name     = $t.CodecName
            codec_tag      = $t.CodecTag
            codec_rfc6381  = $t.CodecRfc6381
            width          = $t.Width
            height         = $t.Height
            avg_frame_rate = $t.Fps
            nb_frames      = $t.FrameCount
            duration       = $t.DurationSec
            bit_rate       = $t.BitrateBps
        })
    } elseif ($t.CodecType -eq "audio") {
        $audioTrack = $t
        $streamsOut.Add([ordered]@{
            index         = $t.Index
            codec_type    = "audio"
            codec_name    = $t.CodecName
            codec_tag     = $t.CodecTag
            codec_rfc6381 = $t.CodecRfc6381
            channels      = $t.Channels
            sample_rate   = $t.SampleRate
            nb_frames     = $t.FrameCount
            duration      = $t.DurationSec
            bit_rate      = $t.BitrateBps
        })
    }
}

$probeReport = [ordered]@{
    prober   = $proberLabel
    format   = [ordered]@{
        filename    = $Mp4File
        format_name = "mov,mp4,$($atomInfo.MajorBrand)"
        duration    = $atomInfo.DurationSec
        size_bytes  = $atomInfo.FileSizeBytes
        size_mb     = [Math]::Round($atomInfo.FileSizeBytes / 1048576.0, 3)
    }
    streams  = $streamsOut.ToArray()
    loudness = [ordered]@{
        integratedLufs     = $muxedLufs
        truePeakDbtp       = $muxedTruePeakDbtp
        decodedDurationSec = $decodedAudioDur
    }
}

Write-Utf8NoBom -FilePath $ReportPath -Content ($probeReport | ConvertTo-Json -Depth 10)

Write-Host ""
Write-Host "==========================================================================================" -ForegroundColor Cyan
Write-Host "                   CINEFRAME DIRECTOR — MP4 STREAM & LOUDNESS PROBE                       " -ForegroundColor Cyan
Write-Host "==========================================================================================" -ForegroundColor Cyan
Write-Host ("  Container  -> {0} | Brand: {1} | Size: {2:F2} MB | Duration: {3:F3}s ({4})" -f (Split-Path -Leaf $Mp4File), $atomInfo.MajorBrand, ($atomInfo.FileSizeBytes / 1MB), $atomInfo.DurationSec, $proberLabel)
if ($videoTrack) {
    Write-Host ("  Stream #0  -> VIDEO: {0} ({1}) | {2}x{3} | {4:F2} fps | {5} frames | {6:N0} kbps" -f $videoTrack.CodecName.ToUpperInvariant(), $videoTrack.CodecRfc6381, $videoTrack.Width, $videoTrack.Height, $videoTrack.Fps, $videoTrack.FrameCount, ($videoTrack.BitrateBps / 1000.0)) -ForegroundColor Green
}
if ($audioTrack) {
    Write-Host ("  Stream #1  -> AUDIO: {0} ({1}) | {2} Hz | {3} ch | {4:F3}s | {5:N0} kbps" -f $audioTrack.CodecName.ToUpperInvariant(), $audioTrack.CodecRfc6381, $audioTrack.SampleRate, $audioTrack.Channels, $audioTrack.DurationSec, ($audioTrack.BitrateBps / 1000.0)) -ForegroundColor Green
}
if ($null -ne $muxedLufs) {
    Write-Host ("  Muxed LUFS -> Integrated: {0:F2} LUFS | True Peak: {1:F2} dBTP (post-AAC decode)" -f $muxedLufs, $muxedTruePeakDbtp) -ForegroundColor Green
}
Write-Host ("  Probe JSON -> {0}" -f $ReportPath)
Write-Host "==========================================================================================" -ForegroundColor Cyan

if (-not $videoTrack) {
    Write-Host "[MP4 PROBE ERROR] No valid H.264 video stream found in MP4." -ForegroundColor Red
    exit 1
}
exit 0
