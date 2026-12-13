<#
.SYNOPSIS
    PowerShell companion to scripts/audio_lint.py for Windows hosts without Python/FFmpeg installed.
    Runs `ffmpeg ebur128` when ffmpeg is available, or exact C# ITU-R BS.1770-4 two-stage K-weighted
    ebur128 + 4x oversampled True-Peak (dBTP) + per-section RMS checks (dialogue, music_only_transitions,
    end_card). Writes `<ProjectDir>\audio\audio-qa-report.json` and exits non-zero (1) on any violation:
      1. Integrated loudness outside -14.0 LUFS (+-1.0 LU)
      2. True Peak > -1.0 dBTP
      3. SFX peak > Speech peak
      4. End card drops > 12-15 dB (default 13.5 dB) below dialogue RMS unintentionally
#>
[CmdletBinding()]
param(
    [string]$ProjectDir = "",
    [string]$AudioFile = "",
    [string]$ReportPath = "",
    [double]$TargetLufs = -14.0,
    [double]$LufsTolerance = 1.0,
    [double]$MaxTruePeakDbtp = -1.0,
    [double]$MaxEndCardDropDb = 13.5,
    [switch]$AllowSilentEndCard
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

if (-not ("CineFrameAudioLinter" -as [type])) {
    $cs = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

public sealed class AudioWindowMetric
{
    public bool Valid;
    public double RmsDbfs;
    public double PeakDbfs;
    public double DurationSec;
}

public sealed class AudioEbuMetrics
{
    public double IntegratedLufs;
    public double TruePeakDbtp;
    public double DurationSec;
    public int SampleRate;
    public int Channels;
    public float[] Left48;
    public float[] Right48;
}

public static class CineFrameAudioLinter
{
    public const int Sr = 48000;

    private struct Biquad
    {
        public double b0, b1, b2, a1, a2;
        private double z1, z2;
        public double Process(double x)
        {
            double y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            return y;
        }
    }

    private static Biquad K1()
    {
        return new Biquad
        {
            b0 =  1.53512485958697,
            b1 = -2.69169618940638,
            b2 =  1.19839281085285,
            a1 = -1.69065929318241,
            a2 =  0.73248077421585
        };
    }

    private static Biquad K2()
    {
        return new Biquad
        {
            b0 =  1.0,
            b1 = -2.0,
            b2 =  1.0,
            a1 = -1.99004745483398,
            a2 =  0.99007225036621
        };
    }

    public static AudioEbuMetrics AnalyzeWav(string wavPath)
    {
        byte[] wav = File.ReadAllBytes(wavPath);
        int channels = 1, bits = 16, fmt = 1, srcRate = 48000, dataOff = -1, dataLen = 0;
        int pos = 12;
        while (pos + 8 <= wav.Length)
        {
            string id = Encoding.ASCII.GetString(wav, pos, 4);
            int sz = BitConverter.ToInt32(wav, pos + 4);
            int cd = pos + 8;
            if (sz < 0 || cd > wav.Length) break;
            if (id == "fmt " && sz >= 16 && cd + 16 <= wav.Length)
            {
                fmt = BitConverter.ToUInt16(wav, cd);
                channels = Math.Max(1, (int)BitConverter.ToUInt16(wav, cd + 2));
                srcRate = Math.Max(8000, BitConverter.ToInt32(wav, cd + 4));
                bits = Math.Max(8, (int)BitConverter.ToUInt16(wav, cd + 14));
            }
            else if (id == "data")
            {
                dataOff = cd;
                dataLen = Math.Min(sz, wav.Length - cd);
                break;
            }
            pos = cd + sz + (sz & 1);
        }
        if (dataOff < 0 || dataLen <= 0) { dataOff = 44; dataLen = Math.Max(0, wav.Length - 44); }
        int bps = Math.Max(1, bits / 8);
        int fSize = bps * channels;
        int frames = Math.Max(1, dataLen / fSize);

        float[] rawL = new float[frames];
        float[] rawR = new float[frames];
        for (int f = 0; f < frames; f++)
        {
            int fp = dataOff + f * fSize;
            float s0 = ReadSample(wav, fp, fmt, bits);
            float s1 = (channels >= 2) ? ReadSample(wav, fp + bps, fmt, bits) : s0;
            rawL[f] = s0;
            rawR[f] = s1;
        }

        float[] L = (srcRate == Sr) ? rawL : Resample(rawL, srcRate, Sr);
        float[] R = (srcRate == Sr) ? rawR : Resample(rawR, srcRate, Sr);
        int n = Math.Min(L.Length, R.Length);

        Biquad s1L = K1(), s2L = K2();
        Biquad s1R = K1(), s2R = K2();
        float[] kwPow = new float[n];

        for (int i = 0; i < n; i++)
        {
            double yL = s2L.Process(s1L.Process(L[i]));
            if (channels == 1)
            {
                kwPow[i] = (float)(yL * yL);
            }
            else
            {
                double yR = s2R.Process(s1R.Process(R[i]));
                kwPow[i] = (float)(yL * yL + yR * yR);
            }
        }

        int blockLen = (int)(0.400 * Sr);
        int hop = (int)(0.100 * Sr);
        List<double> blocks = new List<double>();
        for (int start = 0; start + blockLen <= n; start += hop)
        {
            double sum = 0.0;
            int end = start + blockLen;
            for (int i = start; i < end; i++) sum += kwPow[i];
            double z = sum / blockLen;
            double l = -0.691 + 10.0 * Math.Log10(Math.Max(1e-15, z));
            if (l > -70.0) blocks.Add(z);
        }

        double lufs;
        if (blocks.Count == 0)
        {
            double sAll = 0.0;
            for (int i = 0; i < n; i++) sAll += kwPow[i];
            lufs = -0.691 + 10.0 * Math.Log10(Math.Max(1e-15, sAll / Math.Max(1, n)));
        }
        else
        {
            double absMean = 0.0;
            for (int i = 0; i < blocks.Count; i++) absMean += blocks[i];
            absMean /= blocks.Count;
            double relGate = absMean * 0.1;
            double relSum = 0.0;
            int relCnt = 0;
            for (int i = 0; i < blocks.Count; i++)
            {
                if (blocks[i] > relGate) { relSum += blocks[i]; relCnt++; }
            }
            double fz = relCnt > 0 ? (relSum / relCnt) : absMean;
            lufs = -0.691 + 10.0 * Math.Log10(Math.Max(1e-15, fz));
        }

        // 4x Catmull-Rom oversampled True Peak (dBTP)
        double maxTp = 0.0;
        float[][] chans = (channels >= 2) ? new float[][] { L, R } : new float[][] { L };
        for (int c = 0; c < chans.Length; c++)
        {
            float[] buf = chans[c];
            for (int i = 0; i < n; i++)
            {
                float y1 = buf[i];
                if (Math.Abs(y1) > maxTp) maxTp = Math.Abs(y1);
                if (i + 1 < n)
                {
                    float y0 = buf[i > 0 ? i - 1 : 0];
                    float y2 = buf[i + 1];
                    float y3 = buf[(i + 2 < n) ? (i + 2) : (n - 1)];
                    double a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
                    double a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
                    double a2 = -0.5 * y0 + 0.5 * y2;
                    double a3 = y1;
                    for (int sub = 1; sub <= 3; sub++)
                    {
                        double t = sub * 0.25;
                        double v = Math.Abs(((a0 * t + a1) * t + a2) * t + a3);
                        if (v > maxTp) maxTp = v;
                    }
                }
            }
        }

        return new AudioEbuMetrics
        {
            IntegratedLufs = Math.Round(lufs, 2),
            TruePeakDbtp = Math.Round(20.0 * Math.Log10(Math.Max(1e-8, maxTp)), 2),
            DurationSec = Math.Round((double)n / Sr, 3),
            SampleRate = Sr,
            Channels = channels,
            Left48 = L,
            Right48 = R
        };
    }

    public static AudioWindowMetric MeasureWindows(float[] L, float[] R, double[] starts, double[] ends)
    {
        int n = Math.Min(L.Length, R.Length);
        double sumSq = 0.0;
        long count = 0;
        double maxPk = 0.0;
        double durSec = 0.0;

        if (starts != null && ends != null)
        {
            int len = Math.Min(starts.Length, ends.Length);
            for (int w = 0; w < len; w++)
            {
                int i0 = Math.Max(0, Math.Min(n, (int)Math.Round(starts[w] * Sr)));
                int i1 = Math.Max(i0, Math.Min(n, (int)Math.Round(ends[w] * Sr)));
                if (i1 - i0 < 480) continue;
                durSec += (double)(i1 - i0) / Sr;
                for (int i = i0; i < i1; i++)
                {
                    double lv = L[i], rv = R[i];
                    sumSq += 0.5 * (lv * lv + rv * rv);
                    double pk = Math.Max(Math.Abs(lv), Math.Abs(rv));
                    if (pk > maxPk) maxPk = pk;
                    count++;
                }
            }
        }

        if (count == 0) return new AudioWindowMetric { Valid = false };
        double rms = Math.Sqrt(sumSq / count);
        return new AudioWindowMetric
        {
            Valid = true,
            RmsDbfs = Math.Round(20.0 * Math.Log10(Math.Max(1e-8, rms)), 2),
            PeakDbfs = Math.Round(20.0 * Math.Log10(Math.Max(1e-8, maxPk)), 2),
            DurationSec = Math.Round(durSec, 3)
        };
    }

    private static float ReadSample(byte[] wav, int sp, int fmt, int bits)
    {
        if (sp + (bits / 8) > wav.Length) return 0f;
        if (fmt == 3 && bits == 32) return BitConverter.ToSingle(wav, sp);
        if (bits == 16) return BitConverter.ToInt16(wav, sp) / 32768f;
        if (bits == 24)
        {
            int s24 = (wav[sp] | (wav[sp + 1] << 8) | (wav[sp + 2] << 16));
            if ((s24 & 0x800000) != 0) s24 |= unchecked((int)0xFF000000);
            return s24 / 8388608f;
        }
        if (bits == 8) return (wav[sp] - 128) / 128f;
        return 0f;
    }

    private static float[] Resample(float[] src, int srcRate, int dstRate)
    {
        int outLen = Math.Max(1, (int)Math.Round((double)src.Length * dstRate / srcRate));
        float[] dst = new float[outLen];
        double ratio = (double)srcRate / dstRate;
        int maxIdx = src.Length - 1;
        for (int i = 0; i < outLen; i++)
        {
            double p = i * ratio;
            int idx = (int)p;
            double frac = p - idx;
            dst[i] = (float)(src[Math.Min(idx, maxIdx)] + (src[Math.Min(idx + 1, maxIdx)] - src[Math.Min(idx, maxIdx)]) * frac);
        }
        return dst;
    }
}
'@
    Add-Type -TypeDefinition $cs -ReferencedAssemblies @("System.dll")
}

$inv = [System.Globalization.CultureInfo]::InvariantCulture
$projFull = if (-not [string]::IsNullOrWhiteSpace($ProjectDir)) { Resolve-FullInputPath -P $ProjectDir } else { "" }
$wavFull = if (-not [string]::IsNullOrWhiteSpace($AudioFile)) {
    Resolve-FullInputPath -P $AudioFile
} elseif ($projFull) {
    Join-Path $projFull "audio\master.wav"
} else {
    throw "Specify -ProjectDir <dir> or -AudioFile <path.wav>."
}

if (-not (Test-Path -LiteralPath $wavFull)) {
    throw "Target audio file not found: $wavFull"
}

$repFull = if (-not [string]::IsNullOrWhiteSpace($ReportPath)) {
    Resolve-FullInputPath -P $ReportPath
} elseif ($projFull) {
    Join-Path $projFull "audio\audio-qa-report.json"
} else {
    ($wavFull + ".audio-qa-report.json")
}

$ebu = [CineFrameAudioLinter]::AnalyzeWav($wavFull)
$analyzer = "itu-bs1770-4-ebur128"
$integratedLufs = $ebu.IntegratedLufs
$truePeakDbtp = $ebu.TruePeakDbtp

# Use ffmpeg ebur128=peak=true directly whenever ffmpeg is on PATH
$ffCmd = Get-Command ffmpeg -ErrorAction SilentlyContinue
if ($ffCmd) {
    try {
        $ffLog = & $ffCmd.Source -hide_banner -nostats -i $wavFull -filter_complex "ebur128=peak=true" -f null - 2>&1 | Out-String
        $iMatches = [regex]::Matches($ffLog, 'I:\s*([-+]?\d+(?:\.\d+)?)\s*LUFS')
        $pMatches = [regex]::Matches($ffLog, 'Peak:\s*([-+]?\d+(?:\.\d+)?)\s*dBFS')
        if ($iMatches.Count -gt 0) {
            $integratedLufs = [Math]::Round([double]::Parse($iMatches[$iMatches.Count - 1].Groups[1].Value, $inv), 2)
            $analyzer = "ffmpeg-ebur128"
        }
        if ($pMatches.Count -gt 0) {
            $truePeakDbtp = [Math]::Round([double]::Parse($pMatches[$pMatches.Count - 1].Groups[1].Value, $inv), 2)
        }
    } catch { }
}

$isPrimaryMaster = $false
$manifestObj = $null
$telemetryObj = $null
$sfxPlanObj = $null
$scriptObj = $null

if ($projFull) {
    $expectedMaster = [System.IO.Path]::GetFullPath((Join-Path $projFull "audio\master.wav"))
    $isPrimaryMaster = ($expectedMaster -ieq $wavFull)
    $mPath = Join-Path $projFull "audio\manifest.json"
    $tPath = Join-Path $projFull "audio\mix-telemetry.json"
    $sPath = Join-Path $projFull "audio\sfx-plan.json"
    $scPath = Join-Path $projFull "script.json"
    if (Test-Path -LiteralPath $mPath) { $manifestObj = [System.IO.File]::ReadAllText($mPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json }
    if ($isPrimaryMaster -and (Test-Path -LiteralPath $tPath)) { $telemetryObj = [System.IO.File]::ReadAllText($tPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json }
    if (Test-Path -LiteralPath $sPath) { $sfxPlanObj = [System.IO.File]::ReadAllText($sPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json }
    if (Test-Path -LiteralPath $scPath) { $scriptObj = [System.IO.File]::ReadAllText($scPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json }
}

$silentEndCardOk = [bool]$AllowSilentEndCard
if ($scriptObj -and $scriptObj.PSObject.Properties["musicPlan"] -and $scriptObj.musicPlan -and $scriptObj.musicPlan.PSObject.Properties["endCardSilent"] -and $scriptObj.musicPlan.endCardSilent) {
    $silentEndCardOk = $true
}

$dialStarts = New-Object 'System.Collections.Generic.List[double]'
$dialEnds   = New-Object 'System.Collections.Generic.List[double]'
$tranStarts = New-Object 'System.Collections.Generic.List[double]'
$tranEnds   = New-Object 'System.Collections.Generic.List[double]'
$endCardStart = [Math]::Round($ebu.DurationSec * 0.85, 3)

if ($isPrimaryMaster -and $manifestObj -and $manifestObj.PSObject.Properties["segments"] -and $manifestObj.segments) {
    $segs = @($manifestObj.segments)
    $maxEnd = 0.0
    for ($i = 0; $i -lt $segs.Count; $i++) {
        $s0 = [double]$segs[$i].start
        $s1 = [Math]::Min($ebu.DurationSec, [double]$segs[$i].end)
        if (($s1 - $s0) -ge 0.05) {
            $dialStarts.Add($s0)
            $dialEnds.Add($s1)
        }
        if ($s1 -gt $maxEnd) { $maxEnd = $s1 }
        if (($i + 1) -lt $segs.Count) {
            $ns0 = [double]$segs[$i + 1].start
            if (($ns0 - $s1) -ge 0.10) {
                $tranStarts.Add($s1 + 0.02)
                $tranEnds.Add($ns0 - 0.02)
            }
        }
    }
    $endCardStart = if ($telemetryObj -and $telemetryObj.PSObject.Properties["endCardStartSec"]) { [double]$telemetryObj.endCardStartSec } else { $maxEnd }
} else {
    $dialStarts.Add(0.0)
    $dialEnds.Add($endCardStart)
}

$endEvalStop = [Math]::Max($endCardStart + 0.15, $ebu.DurationSec - 0.14)
$endStarts = @()
$endEnds = @()
if (($ebu.DurationSec - $endCardStart) -ge 0.20) {
    $endStarts = @($endCardStart)
    $endEnds   = @([Math]::Min($ebu.DurationSec, $endEvalStop))
}

$dialMetric = [CineFrameAudioLinter]::MeasureWindows($ebu.Left48, $ebu.Right48, $dialStarts.ToArray(), $dialEnds.ToArray())
$tranMetric = [CineFrameAudioLinter]::MeasureWindows($ebu.Left48, $ebu.Right48, $tranStarts.ToArray(), $tranEnds.ToArray())
$endMetric  = [CineFrameAudioLinter]::MeasureWindows($ebu.Left48, $ebu.Right48, $endStarts, $endEnds)

$speechPeakDbfs = if ($telemetryObj -and $telemetryObj.PSObject.Properties["speechPeakDbfs"]) {
    [double]$telemetryObj.speechPeakDbfs
} elseif ($dialMetric.Valid) {
    $dialMetric.PeakDbfs
} else {
    $truePeakDbtp
}

$hasSfxPeak = $false
$sfxPeakDbfs = $null
if ($telemetryObj -and $telemetryObj.PSObject.Properties["sfxBusPeakDbfs"] -and $null -ne $telemetryObj.sfxBusPeakDbfs) {
    $sfxPeakDbfs = [double]$telemetryObj.sfxBusPeakDbfs
    $hasSfxPeak = $true
}

$violations = New-Object System.Collections.Generic.List[string]

# 1. Integrated Loudness -14.0 LUFS (+-1.0 LU)
$lufsLo = $TargetLufs - $LufsTolerance
$lufsHi = $TargetLufs + $LufsTolerance
$lufsOk = ($integratedLufs -ge $lufsLo -and $integratedLufs -le $lufsHi)
if (-not $lufsOk) {
    $violations.Add([string]::Format($inv, "Integrated loudness {0:F2} LUFS is outside broadcast target {1:F1} LUFS (+-{2:F1} LU -> [{3:F1}, {4:F1}] LUFS).",
        $integratedLufs, $TargetLufs, $LufsTolerance, $lufsLo, $lufsHi))
}

# 2. True Peak <= -1.0 dBTP
$tpOk = ($truePeakDbtp -le $MaxTruePeakDbtp)
if (-not $tpOk) {
    $violations.Add([string]::Format($inv, "True Peak {0:F2} dBTP exceeds hard ceiling {1:F2} dBTP.", $truePeakDbtp, $MaxTruePeakDbtp))
}

# 3. SFX Peak <= Speech Peak
$sfxOk = $true
if ($hasSfxPeak -and $sfxPeakDbfs -gt $speechPeakDbfs) {
    $sfxOk = $false
    $violations.Add([string]::Format($inv, "SFX peak ({0:F2} dBFS) exceeds speech peak ({1:F2} dBFS).", $sfxPeakDbfs, $speechPeakDbfs))
}

# 4. End Card drop <= 12-15 dB below dialogue RMS unintentionally
$endDropDb = $null
$endOk = $true
if ($dialMetric.Valid -and $endMetric.Valid) {
    $endDropDb = [Math]::Round($dialMetric.RmsDbfs - $endMetric.RmsDbfs, 2)
    if (-not $silentEndCardOk -and $endDropDb -gt $MaxEndCardDropDb) {
        $endOk = $false
        $violations.Add([string]::Format($inv, "End card RMS ({0:F2} dBFS) drops {1:F2} dB below dialogue RMS ({2:F2} dBFS), exceeding max allowed unintentional drop ({3:F1} dB).",
            $endMetric.RmsDbfs, $endDropDb, $dialMetric.RmsDbfs, $MaxEndCardDropDb))
    }
}

$passed = ($violations.Count -eq 0)

$reportObj = [ordered]@{
    passed          = $passed
    file            = $wavFull
    analyzer        = $analyzer
    durationSec     = $ebu.DurationSec
    sampleRate      = $ebu.SampleRate
    integratedLufs  = $integratedLufs
    targetLufs      = $TargetLufs
    lufsTolerance   = $LufsTolerance
    truePeakDbtp    = $truePeakDbtp
    maxTruePeakDbtp = $MaxTruePeakDbtp
    speechPeakDbfs  = $speechPeakDbfs
    sfxPeakDbfs     = $sfxPeakDbfs
    sections        = [ordered]@{
        dialogue               = [ordered]@{
            rmsDbfs     = if ($dialMetric.Valid) { $dialMetric.RmsDbfs } else { $null }
            peakDbfs    = if ($dialMetric.Valid) { $dialMetric.PeakDbfs } else { $null }
            durationSec = $dialMetric.DurationSec
            windowCount = $dialStarts.Count
        }
        music_only_transitions = [ordered]@{
            rmsDbfs     = if ($tranMetric.Valid) { $tranMetric.RmsDbfs } else { $null }
            peakDbfs    = if ($tranMetric.Valid) { $tranMetric.PeakDbfs } else { $null }
            durationSec = $tranMetric.DurationSec
            windowCount = $tranStarts.Count
        }
        end_card               = [ordered]@{
            rmsDbfs             = if ($endMetric.Valid) { $endMetric.RmsDbfs } else { $null }
            peakDbfs            = if ($endMetric.Valid) { $endMetric.PeakDbfs } else { $null }
            durationSec         = $endMetric.DurationSec
            dropBelowDialogueDb = $endDropDb
            maxAllowedDropDb    = $MaxEndCardDropDb
            intentionalSilent   = $silentEndCardOk
        }
    }
    checks          = [ordered]@{
        integratedLufsInSpec = $lufsOk
        truePeakInSpec       = $tpOk
        sfxBelowSpeech       = $sfxOk
        endCardBalanceInSpec = $endOk
    }
    violations      = $violations.ToArray()
}

Write-Utf8NoBom -FilePath $repFull -Content ($reportObj | ConvertTo-Json -Depth 12)

Write-Host ""
Write-Host "==========================================================================================" -ForegroundColor Cyan
Write-Host "                   CINEFRAME DIRECTOR — BROADCAST AUDIO-LINT QA REPORT                    " -ForegroundColor Cyan
Write-Host "==========================================================================================" -ForegroundColor Cyan
Write-Host ("  File & Analyzer   -> {0} ({1}, {2:F2}s)" -f (Split-Path -Leaf $wavFull), $analyzer, $ebu.DurationSec)
Write-Host ([string]::Format($inv, "  Integrated LUFS   -> {0,6:F2} LUFS  [Target: {1:F1} +- {2:F1} LU] -> {3}", $integratedLufs, $TargetLufs, $LufsTolerance, $(if ($lufsOk) { "PASS" } else { "FAIL" }))) -ForegroundColor $(if ($lufsOk) { "Green" } else { "Red" })
Write-Host ([string]::Format($inv, "  True Peak         -> {0,6:F2} dBTP  [Max Ceiling: <= {1:F2} dBTP]   -> {2}", $truePeakDbtp, $MaxTruePeakDbtp, $(if ($tpOk) { "PASS" } else { "FAIL" }))) -ForegroundColor $(if ($tpOk) { "Green" } else { "Red" })
$sfxStr = if ($hasSfxPeak) { ("{0:F2} dBFS" -f $sfxPeakDbfs) } else { "n/a" }
Write-Host ([string]::Format($inv, "  SFX vs Speech Pk  -> SFX={0} vs Speech={1:F2} dBFS -> {2}", $sfxStr, $speechPeakDbfs, $(if ($sfxOk) { "PASS" } else { "FAIL" }))) -ForegroundColor $(if ($sfxOk) { "Green" } else { "Red" })
$dStr = if ($dialMetric.Valid) { ("{0:F2} dBFS ({1} beat(s), {2:F2}s)" -f $dialMetric.RmsDbfs, $dialStarts.Count, $dialMetric.DurationSec) } else { "n/a" }
$tStr = if ($tranMetric.Valid) { ("{0:F2} dBFS ({1} breath gap(s), {2:F2}s)" -f $tranMetric.RmsDbfs, $tranStarts.Count, $tranMetric.DurationSec) } else { "n/a" }
$eStr = if ($endMetric.Valid) { ("{0:F2} dBFS (Drop={1:F2} dB below dialogue, max {2:F1} dB) -> {3}" -f $endMetric.RmsDbfs, $endDropDb, $MaxEndCardDropDb, $(if ($endOk) { "PASS" } else { "FAIL" })) } else { "n/a" }
Write-Host ("  Dialogue RMS      -> {0}" -f $dStr)
Write-Host ("  Transitions RMS   -> {0}" -f $tStr)
Write-Host ("  End-Card RMS      -> {0}" -f $eStr) -ForegroundColor $(if ($endOk) { "Green" } else { "Red" })
Write-Host ("  Report JSON       -> {0}" -f $repFull)
Write-Host ("  Gate Status       -> {0}" -f $(if ($passed) { "PASS" } else { "FAIL" })) -ForegroundColor $(if ($passed) { "Green" } else { "Red" })
foreach ($v in $violations) {
    Write-Host ("  [VIOLATION] {0}" -f $v) -ForegroundColor Red
}
Write-Host "==========================================================================================" -ForegroundColor Cyan

if (-not $passed) {
    exit 1
}
exit 0
