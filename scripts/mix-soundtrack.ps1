<#
.SYNOPSIS
    Hybrid SFX, -30 dBFS Transient Attack Alignment, Section-Aware Music & -14.0 LUFS Mastering Mixer for CineFrame Director.

.DESCRIPTION
    1. Extracts / reads <ProjectDir>\audio\sfx-plan.json (visible-event hybrid SFX EDL).
    2. Routes `ui_tick` & `hud_lock` to one cohesive procedural crystalline family, and loads physical
       `impact`, `riser`, `whoosh_subtle`, and `ambience` WAVs from `<RepoRoot>\assets\sfx\catalog.json`.
    3. Measures each SFX clip's `-30 dBFS` relative attack offset (`attack_sec`) and shifts placement
       backward by `attack_sec` so the transient lands on the exact visual contact frame.
    4. Applies act-timed music plans, optional BPM beat-grid cut logging, `-20 dB` VAD speech ducking,
       `-3` to `-6 dB` pre-reveal transition dips, carving under risers/impacts, and clean end-card swells/ramp-outs.
    5. Calibrates final master loudness to exact ITU-R BS.1770-4 `-14.0 LUFS` (`<= -1.15 dBTP` true peak),
       writes `<ProjectDir>\audio\master.wav` + `mix-telemetry.json`, and automatically invokes the hard
       `audio_lint` gate (`audio_lint.py` or `audio-lint.ps1`).
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$ProjectDir,
    [double]$TargetLufs = -14.0,
    [double]$DuckDb = -20.0,
    [double]$SfxCeilingRelDb = -10.0,
    [double]$MusicGain = 0.36,
    [double]$SfxGain = 0.76,
    [switch]$SkipLint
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

if (-not ("CineFrameHybridDspMixer" -as [type])) {
    $dspCode = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

public sealed class CineFrameHybridCue
{
    public string Intent;
    public string Routing;
    public string AssetPath;
    public double VisualContactSec;
    public double DurationSec;
    public double Gain;
    public double Pan;
    public double BedAutomationDb;
    public double PreRevealDipDb;
    public string VisualEvent;
    // Populated by mixer during -30 dBFS attack measurement:
    public double MeasuredAttackSec;
    public double PlacedStartSec;
    public double TrimHeadSec;
}

public sealed class CineFrameActSpec
{
    public double StartSec;
    public double GainDb;
    public double FilterHz;
}

public sealed class CineFrameHybridMixStats
{
    public double MasterIntegratedLufs;
    public double MasterTruePeakDbtp;
    public double VoiceLufs;
    public double SpeechPeakDbfs;
    public double SfxBusPeakDbfs;
    public double SfxCeilingDbfs;
    public double DuckAttenuationDb;
    public double VoiceDurationSec;
    public double EndCardStartSec;
    public double MasterDurationSec;
    public int SfxRenderedCount;
    public int SampleRate;
}

public static class CineFrameHybridDspMixer
{
    public const int SampleRate = 48000;

    // Official ITU-R BS.1770-4 48kHz K-weighting biquad filter stages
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

    private static Biquad CreateKStage1()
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

    private static Biquad CreateKStage2()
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

    public static double MeasureItuBs1770StereoLufs(float[] stereo, int totalFrames)
    {
        if (stereo == null || totalFrames < 1024) return -70.0;
        Biquad s1L = CreateKStage1(), s2L = CreateKStage2();
        Biquad s1R = CreateKStage1(), s2R = CreateKStage2();

        float[] kwPower = new float[totalFrames];
        for (int i = 0; i < totalFrames; i++)
        {
            double yL = s2L.Process(s1L.Process(stereo[i * 2]));
            double yR = s2R.Process(s1R.Process(stereo[i * 2 + 1]));
            kwPower[i] = (float)(yL * yL + yR * yR);
        }

        int blockLen = (int)(0.400 * SampleRate);
        int hop = (int)(0.100 * SampleRate);
        List<double> blocks = new List<double>();

        for (int start = 0; start + blockLen <= totalFrames; start += hop)
        {
            double sum = 0.0;
            int end = start + blockLen;
            for (int i = start; i < end; i++) sum += kwPower[i];
            double z = sum / blockLen;
            double l = -0.691 + 10.0 * Math.Log10(Math.Max(1e-15, z));
            if (l > -70.0) blocks.Add(z);
        }

        if (blocks.Count == 0)
        {
            double sumAll = 0.0;
            for (int i = 0; i < totalFrames; i++) sumAll += kwPower[i];
            return -0.691 + 10.0 * Math.Log10(Math.Max(1e-15, sumAll / totalFrames));
        }

        double absMean = 0.0;
        for (int i = 0; i < blocks.Count; i++) absMean += blocks[i];
        absMean /= blocks.Count;
        double relGateLin = absMean * 0.1; // -10 LU relative threshold

        double relSum = 0.0;
        int relCnt = 0;
        for (int i = 0; i < blocks.Count; i++)
        {
            if (blocks[i] > relGateLin) { relSum += blocks[i]; relCnt++; }
        }
        double finalZ = relCnt > 0 ? (relSum / relCnt) : absMean;
        return -0.691 + 10.0 * Math.Log10(Math.Max(1e-15, finalZ));
    }

    // 4x Catmull-Rom oversampled True-Peak detector (ITU-R BS.1770-4 dBTP)
    public static double MeasureTruePeakLinear(float[] stereo, int totalFrames)
    {
        double maxPeak = 0.0;
        for (int ch = 0; ch < 2; ch++)
        {
            for (int i = 0; i < totalFrames; i++)
            {
                float y1 = stereo[i * 2 + ch];
                double ay1 = Math.Abs(y1);
                if (ay1 > maxPeak) maxPeak = ay1;

                if (i + 1 < totalFrames)
                {
                    float y0 = stereo[(i > 0 ? i - 1 : 0) * 2 + ch];
                    float y2 = stereo[(i + 1) * 2 + ch];
                    float y3 = stereo[(i + 2 < totalFrames ? i + 2 : totalFrames - 1) * 2 + ch];

                    double a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
                    double a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
                    double a2 = -0.5 * y0 + 0.5 * y2;
                    double a3 = y1;

                    for (int sub = 1; sub <= 3; sub++)
                    {
                        double t = sub * 0.25;
                        double v = Math.Abs(((a0 * t + a1) * t + a2) * t + a3);
                        if (v > maxPeak) maxPeak = v;
                    }
                }
            }
        }
        return maxPeak;
    }

    private struct SvfLowpass
    {
        private double ic1eq, ic2eq;
        public float Process(float input, double cutoffHz, double q)
        {
            double fc = Math.Max(30.0, Math.Min(SampleRate * 0.45, cutoffHz));
            double g = Math.Tan(Math.PI * fc / SampleRate);
            double k = 1.0 / Math.Max(0.5, q);
            double a1 = 1.0 / (1.0 + g * (g + k));
            double a2 = g * a1;
            double a3 = g * a2;
            double v3 = input - ic2eq;
            double v1 = a1 * ic1eq + a2 * v3;
            double v2 = ic2eq + a2 * ic1eq + a3 * v3;
            ic1eq = 2.0 * v1 - ic1eq;
            ic2eq = 2.0 * v2 - ic2eq;
            return (float)v2;
        }
    }

    // Measures first sample exceeding -30 dBFS relative to clip peak
    private static double MeasureStereoClipAttackSec(float[] L, float[] R, int sr)
    {
        int n = Math.Min(L.Length, R.Length);
        if (n == 0) return 0.0;
        float peak = 0f;
        for (int i = 0; i < n; i++)
        {
            float m = Math.Max(Math.Abs(L[i]), Math.Abs(R[i]));
            if (m > peak) peak = m;
        }
        if (peak <= 1e-6f) return 0.0;
        float thresh = (float)(peak * Math.Pow(10.0, -30.0 / 20.0)); // -30 dBFS rel peak
        for (int i = 0; i < n; i++)
        {
            if (Math.Max(Math.Abs(L[i]), Math.Abs(R[i])) >= thresh)
            {
                return Math.Round((double)i / sr, 4);
            }
        }
        return 0.0;
    }

    // Cohesive procedural synth strictly for `ui_tick` and `hud_lock`
    private static void SynthProceduralUiClip(string intent, out float[] L, out float[] R)
    {
        if (string.Equals(intent, "hud_lock", StringComparison.OrdinalIgnoreCase))
        {
            int n = (int)(0.145 * SampleRate);
            L = new float[n]; R = new float[n];
            double p = 0.0;
            for (int i = 0; i < n; i++)
            {
                double t = (double)i / SampleRate;
                bool second = t >= 0.048;
                double lt = second ? (t - 0.048) : t;
                double freq = second ? 1760.00 : 1174.66;
                p += 2.0 * Math.PI * freq / SampleRate;
                double att = lt < 0.0015 ? (lt / 0.0015) : 1.0;
                double dec = Math.Exp(-lt / (second ? 0.026 : 0.015));
                float v = (float)((Math.Sin(p) + 0.25 * Math.Sin(2.0 * p)) * att * dec * 0.72);
                L[i] = second ? v * 0.94f : v;
                R[i] = second ? v : v * 0.92f;
            }
            return;
        }

        int len = (int)(0.055 * SampleRate);
        L = new float[len]; R = new float[len];
        double p1 = 0.0, p2 = 0.0;
        for (int i = 0; i < len; i++)
        {
            double t = (double)i / SampleRate;
            double chirp = 1.0 + 0.12 * Math.Exp(-t / 0.002);
            p1 += 2.0 * Math.PI * (1174.66 * chirp) / SampleRate;
            p2 += 2.0 * Math.PI * (1760.00 * chirp) / SampleRate;
            double att = t < 0.001 ? (t / 0.001) : 1.0;
            double env = att * Math.Exp(-t / 0.009);
            float v = (float)((0.64 * Math.Sin(p1) + 0.36 * Math.Sin(p2)) * env * 0.78);
            L[i] = v; R[i] = v * 0.96f;
        }
    }

    public static CineFrameHybridMixStats MixMasterSoundtrack(
        string voiceoverWavPath,
        string outputMasterWavPath,
        string stylePreset,
        double[] segmentStarts,
        double lastSegmentEndSec,
        double endCardDurSec,
        double bpm,
        double preRevealDipDb,
        CineFrameActSpec[] acts,
        double targetLufs,
        double duckDb,
        double sfxCeilingRelDb,
        double musicGain,
        double sfxMasterGain,
        CineFrameHybridCue[] cues)
    {
        byte[] voBytes = File.ReadAllBytes(voiceoverWavPath);
        int voRate;
        float[] voL, voR;
        ParseWavToStereoFloat(voBytes, out voL, out voR, out voRate);
        float[] voMonoRaw = new float[voL.Length];
        for (int i = 0; i < voL.Length; i++) voMonoRaw[i] = 0.5f * (voL[i] + voR[i]);
        float[] vo = (voRate == SampleRate) ? voMonoRaw : ResampleLinear(voMonoRaw, voRate, SampleRate);

        double speechPeakLin;
        double voiceLufs = CompressAndNormalizeSpeech(vo, targetLufs, -1.5, out speechPeakLin);

        double voDurSec = (double)vo.Length / SampleRate;
        double endCardStartSec = Math.Max(voDurSec, lastSegmentEndSec);
        double cleanEndCardSec = Math.Max(0.65, endCardDurSec);
        double totalDurSec = endCardStartSec + cleanEndCardSec;
        int totalFrames = Math.Max(SampleRate, (int)Math.Round(totalDurSec * SampleRate));

        float[] voPadded = new float[totalFrames];
        Array.Copy(vo, 0, voPadded, 0, Math.Min(vo.Length, totalFrames));

        float[] mix = new float[totalFrames * 2];
        for (int i = 0; i < totalFrames; i++)
        {
            float v = voPadded[i];
            mix[i * 2] = v;
            mix[i * 2 + 1] = v;
        }

        // 2. Section-Aware Music Bed + VAD Ducking + Cue-Intent Bed Automation (-3 to -6 dB pre-reveal dips + riser/impact carving + end-card swell)
        double clampedDuckDb = Math.Max(-30.0, Math.Min(-12.0, duckDb <= 0 ? duckDb : -duckDb));
        if (musicGain > 0.0001)
        {
            SynthesizeSectionReactiveScore(
                mix,
                voPadded,
                totalFrames,
                stylePreset ?? "fern-noir",
                musicGain,
                clampedDuckDb,
                bpm,
                preRevealDipDb,
                segmentStarts,
                cues,
                acts,
                endCardStartSec);
        }

        // 3. Hybrid SFX Bus + Automatic -30 dBFS Attack-Offset Alignment + Hard -10 dB Ceiling Rel Speech
        double relCapDb = sfxCeilingRelDb <= 0 ? sfxCeilingRelDb : -sfxCeilingRelDb;
        double sfxPeakCeilingLin = Math.Max(0.04, speechPeakLin * Math.Pow(10.0, relCapDb / 20.0));
        double sfxCeilingDbfs = 20.0 * Math.Log10(Math.Max(1e-6, sfxPeakCeilingLin));
        double actualSfxPeakLin = 0.0;
        int renderedCues = 0;

        if (cues != null && sfxMasterGain > 0.0001)
        {
            float[] sfxBus = new float[totalFrames * 2];
            for (int c = 0; c < cues.Length; c++)
            {
                CineFrameHybridCue cue = cues[c];
                if (cue == null || string.IsNullOrWhiteSpace(cue.Intent)) continue;

                float[] clipL, clipR;
                if (string.Equals(cue.Routing, "catalog", StringComparison.OrdinalIgnoreCase) &&
                    !string.IsNullOrWhiteSpace(cue.AssetPath) && File.Exists(cue.AssetPath))
                {
                    int cRate;
                    float[] rawL, rawR;
                    ParseWavToStereoFloat(File.ReadAllBytes(cue.AssetPath), out rawL, out rawR, out cRate);
                    clipL = (cRate == SampleRate) ? rawL : ResampleLinear(rawL, cRate, SampleRate);
                    clipR = (cRate == SampleRate) ? rawR : ResampleLinear(rawR, cRate, SampleRate);
                }
                else
                {
                    SynthProceduralUiClip(cue.Intent, out clipL, out clipR);
                }

                // Measure -30 dBFS attack offset relative to peak and shift placement backward by attack_sec
                double attackSec = MeasureStereoClipAttackSec(clipL, clipR, SampleRate);
                double rawPlaceSec = cue.VisualContactSec - attackSec;
                double placedSec;
                int trimHeadFrames;
                if (rawPlaceSec >= 0.0)
                {
                    placedSec = Math.Round(rawPlaceSec, 4);
                    trimHeadFrames = 0;
                }
                else
                {
                    placedSec = 0.0;
                    trimHeadFrames = Math.Min(Math.Max(0, clipL.Length - 1), (int)Math.Round((-rawPlaceSec) * SampleRate));
                }

                cue.MeasuredAttackSec = attackSec;
                cue.PlacedStartSec = placedSec;
                cue.TrimHeadSec = Math.Round((double)trimHeadFrames / SampleRate, 4);

                int startFrame = (int)Math.Round(placedSec * SampleRate);
                double effGain = sfxMasterGain * (cue.Gain > 0 ? cue.Gain : 0.65);
                double pan = Math.Max(-1.0, Math.Min(1.0, cue.Pan));
                double panAngle = (pan + 1.0) * 0.25 * Math.PI;
                float gL = (float)(Math.Cos(panAngle) * effGain * 1.4142);
                float gR = (float)(Math.Sin(panAngle) * effGain * 1.4142);

                int clipLen = Math.Min(clipL.Length, clipR.Length);
                for (int n = trimHeadFrames; n < clipLen; n++)
                {
                    int dst = startFrame + (n - trimHeadFrames);
                    if (dst >= 0 && dst < totalFrames)
                    {
                        sfxBus[dst * 2] += clipL[n] * gL;
                        sfxBus[dst * 2 + 1] += clipR[n] * gR;
                    }
                }
                renderedCues++;
            }

            actualSfxPeakLin = ApplyTruePeakBrickwallLimiter(sfxBus, totalFrames, sfxCeilingDbfs);
            int totalSamples = totalFrames * 2;
            for (int s = 0; s < totalSamples; s++)
            {
                mix[s] += sfxBus[s];
            }
        }

        // 4. Exact Post-Mix ITU-R BS.1770-4 Loudness Calibration to TargetLufs (-14.0 LUFS) + -1.20 dBTP True-Peak Limiter
        for (int pass = 0; pass < 2; pass++)
        {
            double curLufs = MeasureItuBs1770StereoLufs(mix, totalFrames);
            double trimDb = Math.Max(-12.0, Math.Min(12.0, targetLufs - curLufs));
            float trimLin = (float)Math.Pow(10.0, trimDb / 20.0);
            int tot = totalFrames * 2;
            for (int i = 0; i < tot; i++) mix[i] *= trimLin;
            ApplyTruePeakBrickwallLimiter(mix, totalFrames, -1.22);
        }

        WriteStereo16BitWav(outputMasterWavPath, mix, totalFrames, SampleRate);
        double finalLufs = MeasureItuBs1770StereoLufs(mix, totalFrames);
        double finalTpLin = MeasureTruePeakLinear(mix, totalFrames);

        return new CineFrameHybridMixStats
        {
            MasterIntegratedLufs = Math.Round(finalLufs, 2),
            MasterTruePeakDbtp = Math.Round(20.0 * Math.Log10(Math.Max(1e-6, finalTpLin)), 2),
            VoiceLufs = Math.Round(voiceLufs, 2),
            SpeechPeakDbfs = Math.Round(20.0 * Math.Log10(Math.Max(1e-6, speechPeakLin)), 2),
            SfxBusPeakDbfs = Math.Round(20.0 * Math.Log10(Math.Max(1e-6, actualSfxPeakLin)), 2),
            SfxCeilingDbfs = Math.Round(sfxCeilingDbfs, 2),
            DuckAttenuationDb = Math.Round(clampedDuckDb, 1),
            VoiceDurationSec = Math.Round(voDurSec, 3),
            EndCardStartSec = Math.Round(endCardStartSec, 3),
            MasterDurationSec = Math.Round((double)totalFrames / SampleRate, 3),
            SfxRenderedCount = renderedCues,
            SampleRate = SampleRate
        };
    }

    private static double CompressAndNormalizeSpeech(float[] mono, double targetLufs, double ceilingDbfs, out double finalPeak)
    {
        finalPeak = 0.25;
        if (mono == null || mono.Length == 0) return targetLufs;

        double threshDb = -20.0;
        double ratio = 3.2;
        double att = Math.Exp(-1.0 / (0.004 * SampleRate));
        double rel = Math.Exp(-1.0 / (0.085 * SampleRate));
        double envLin = 0.0;
        for (int i = 0; i < mono.Length; i++)
        {
            double a = Math.Abs(mono[i]);
            envLin = (a > envLin) ? (att * envLin + (1.0 - att) * a) : (rel * envLin + (1.0 - rel) * a);
            double envDb = 20.0 * Math.Log10(Math.Max(1e-6, envLin));
            if (envDb > threshDb)
            {
                double grDb = (envDb - threshDb) * (1.0 - 1.0 / ratio);
                mono[i] = (float)(mono[i] * Math.Pow(10.0, -grDb / 20.0));
            }
        }

        float[] stereoTmp = new float[mono.Length * 2];
        for (int i = 0; i < mono.Length; i++) { stereoTmp[i * 2] = mono[i]; stereoTmp[i * 2 + 1] = mono[i]; }
        double preLufs = MeasureItuBs1770StereoLufs(stereoTmp, mono.Length);
        double gainDb = Math.Max(-18.0, Math.Min(20.0, targetLufs - preLufs));
        double gainLin = Math.Pow(10.0, gainDb / 20.0);
        double ceilingLin = Math.Pow(10.0, ceilingDbfs / 20.0);

        double pk = 0.0;
        for (int i = 0; i < mono.Length; i++)
        {
            double s = mono[i] * gainLin;
            if (Math.Abs(s) > ceilingLin)
            {
                s = Math.Sign(s) * ceilingLin * Math.Tanh(Math.Abs(s) / ceilingLin);
            }
            mono[i] = (float)s;
            stereoTmp[i * 2] = (float)s;
            stereoTmp[i * 2 + 1] = (float)s;
            if (Math.Abs(s) > pk) pk = Math.Abs(s);
        }
        finalPeak = Math.Max(0.05, pk);
        return MeasureItuBs1770StereoLufs(stereoTmp, mono.Length);
    }

    private static void SynthesizeSectionReactiveScore(
        float[] mix,
        float[] vo,
        int totalFrames,
        string stylePreset,
        double musicGain,
        double duckDb,
        double bpm,
        double preRevealDipDb,
        double[] segmentStarts,
        CineFrameHybridCue[] cues,
        CineFrameActSpec[] acts,
        double endCardStartSec)
    {
        double[] chordRoots;
        string sp = stylePreset.ToLowerInvariant();
        if (sp.Contains("kurz") || sp.Contains("tech") || sp.Contains("space"))
            chordRoots = new double[] { 73.416, 58.270, 65.406, 55.000 };
        else if (sp.Contains("vox") || sp.Contains("warm") || sp.Contains("editorial"))
            chordRoots = new double[] { 65.406, 51.913, 58.270, 48.999 };
        else
            chordRoots = new double[] { 55.000, 43.654, 48.999, 41.203 };

        // 1. VAD sidechain speech ducking (-20 dB default, 35ms lookahead, 15ms attack, 320ms release)
        int lookahead = (int)(0.035 * SampleRate);
        double attackCoeff = Math.Exp(-1.0 / (0.015 * SampleRate));
        double releaseCoeff = Math.Exp(-1.0 / (0.320 * SampleRate));
        double duckFloor = Math.Pow(10.0, duckDb / 20.0);

        float[] sidechainGain = new float[totalFrames];
        double env = 0.0;
        for (int i = 0; i < totalFrames; i++)
        {
            double target = Math.Abs(vo[i]);
            int scanEnd = Math.Min(totalFrames, i + lookahead);
            for (int k = i; k < scanEnd; k += 48)
            {
                double a = Math.Abs(vo[k]);
                if (a > target) target = a;
            }
            double activity = Math.Max(0.0, Math.Min(1.0, (target - 0.016) / 0.11));
            env = (activity > env)
                ? (attackCoeff * env + (1.0 - attackCoeff) * activity)
                : (releaseCoeff * env + (1.0 - releaseCoeff) * activity);
            sidechainGain[i] = (float)(1.0 - env * (1.0 - duckFloor));
        }

        // 2. Cue-intent automation curve (100 Hz control grid): -3 to -6 dB pre-reveal dips + ducking under risers/impacts
        int ctrlHz = 100;
        double totalDurSec = (double)totalFrames / SampleRate;
        int ctrlLen = Math.Max(4, (int)Math.Ceiling(totalDurSec * ctrlHz) + 2);
        double[] cueAutoDb = new double[ctrlLen];
        double dipDb = Math.Max(-6.0, Math.Min(-3.0, preRevealDipDb < 0 ? preRevealDipDb : -4.5));

        if (segmentStarts != null)
        {
            for (int s = 1; s < segmentStarts.Length; s++)
            {
                double cutT = segmentStarts[s];
                int c0 = Math.Max(0, (int)((cutT - 0.26) * ctrlHz));
                int c1 = Math.Min(ctrlLen - 1, (int)((cutT + 0.06) * ctrlHz));
                int span = Math.Max(1, c1 - c0);
                for (int c = c0; c <= c1; c++)
                {
                    double bell = Math.Sin(Math.PI * ((double)(c - c0) / span));
                    cueAutoDb[c] = Math.Min(cueAutoDb[c], dipDb * bell);
                }
            }
        }

        if (cues != null)
        {
            for (int ci = 0; ci < cues.Length; ci++)
            {
                CineFrameHybridCue cue = cues[ci];
                if (cue == null) continue;
                string it = (cue.Intent ?? "").ToLowerInvariant();
                if (it == "impact" || it == "riser" || it == "whoosh_subtle" || cue.BedAutomationDb < -0.1)
                {
                    double depth = cue.BedAutomationDb < -0.1 ? cue.BedAutomationDb : -5.0;
                    double w0 = (it == "impact") ? (cue.VisualContactSec - 0.24) : cue.VisualContactSec;
                    double w1 = cue.VisualContactSec + Math.Min(1.20, Math.Max(0.25, cue.DurationSec * 0.75));
                    int c0 = Math.Max(0, (int)(w0 * ctrlHz));
                    int c1 = Math.Min(ctrlLen - 1, (int)(w1 * ctrlHz));
                    int span = Math.Max(1, c1 - c0);
                    for (int c = c0; c <= c1; c++)
                    {
                        double bell = Math.Sin(Math.PI * ((double)(c - c0) / span));
                        cueAutoDb[c] = Math.Min(cueAutoDb[c], depth * bell);
                    }
                }
            }
        }

        SvfLowpass lpfL = new SvfLowpass();
        SvfLowpass lpfR = new SvfLowpass();
        double[] detuneL = new double[] { 0.9948, 0.9985, 1.0022 };
        double[] detuneR = new double[] { 0.9962, 1.0015, 1.0052 };
        double[] intervals = new double[] { 1.0, 1.498307, 1.189207, 2.244924 };
        double[,] phasesL = new double[4, 3];
        double[,] phasesR = new double[4, 3];
        double subPhase = 0.0;
        double currentRoot = chordRoots[0];
        double pulseHz = bpm > 0 ? (bpm / 60.0) : 1.15;

        int fadeInFrames = Math.Min(totalFrames / 4, (int)(0.25 * SampleRate));
        double endCardSpan = Math.Max(0.4, totalDurSec - endCardStartSec);
        double rampOutDur = Math.Min(0.28, endCardSpan * 0.28);
        double rampOutStart = Math.Max(endCardStartSec, totalDurSec - rampOutDur);

        for (int i = 0; i < totalFrames; i++)
        {
            double t = (double)i / SampleRate;
            int chordIdx = ((int)(t / 4.4)) % chordRoots.Length;
            currentRoot += (chordRoots[chordIdx] - currentRoot) * (1.0 / (0.18 * SampleRate));

            double padL = 0.0, padR = 0.0;
            for (int iv = 0; iv < intervals.Length; iv++)
            {
                double baseFreq = currentRoot * 2.0 * intervals[iv];
                double ivWeight = (iv == 0) ? 0.36 : (iv == 1 ? 0.28 : (iv == 2 ? 0.21 : 0.15));
                for (int u = 0; u < 3; u++)
                {
                    phasesL[iv, u] += (baseFreq * detuneL[u]) / SampleRate;
                    if (phasesL[iv, u] >= 1.0) phasesL[iv, u] -= 1.0;
                    phasesR[iv, u] += (baseFreq * detuneR[u]) / SampleRate;
                    if (phasesR[iv, u] >= 1.0) phasesR[iv, u] -= 1.0;

                    double pL = phasesL[iv, u];
                    padL += (0.65 * (1.0 - 4.0 * Math.Abs(pL - 0.5)) + 0.35 * (2.0 * pL - 1.0)) * ivWeight * 0.333;
                    double pR = phasesR[iv, u];
                    padR += (0.65 * (1.0 - 4.0 * Math.Abs(pR - 0.5)) + 0.35 * (2.0 * pR - 1.0)) * ivWeight * 0.333;
                }
            }

            subPhase += currentRoot / SampleRate;
            if (subPhase >= 1.0) subPhase -= 1.0;
            double heartbeat = 0.58 + 0.42 * Math.Pow(0.5 + 0.5 * Math.Sin(2.0 * Math.PI * pulseHz * t - Math.PI * 0.5), 2.0);
            double subWave = (Math.Sin(2.0 * Math.PI * subPhase) + 0.24 * Math.Sin(4.0 * Math.PI * subPhase)) * 0.45 * heartbeat;

            double actGainDb = 0.0;
            double actCutoff = 650.0;
            if (acts != null && acts.Length > 0)
            {
                for (int ai = 0; ai < acts.Length; ai++)
                {
                    if (t >= acts[ai].StartSec)
                    {
                        actGainDb = acts[ai].GainDb;
                        if (acts[ai].FilterHz > 120.0) actCutoff = acts[ai].FilterHz;
                    }
                }
            }

            double filterCutoff = actCutoff + 55.0 * Math.Sin(2.0 * Math.PI * 0.09 * t);
            float scoreL = lpfL.Process((float)(padL + subWave), filterCutoff, 0.78);
            float scoreR = lpfR.Process((float)(padR + subWave), filterCutoff, 0.78);

            int cIdx = Math.Min(ctrlLen - 1, (int)(t * ctrlHz));
            double autoLin = Math.Pow(10.0, (cueAutoDb[cIdx] + actGainDb) / 20.0);

            float envEdge = 1.0f;
            if (i < fadeInFrames)
            {
                envEdge = (float)(0.5 * (1.0 - Math.Cos(Math.PI * i / Math.Max(1, fadeInFrames))));
            }
            else if (t > rampOutStart)
            {
                double u = Math.Min(1.0, (t - rampOutStart) / Math.Max(0.04, totalDurSec - rampOutStart));
                envEdge = (float)(0.5 * (1.0 + Math.Cos(Math.PI * u)));
            }

            // Supportive end-card musical swell (+3.5 dB post-dialogue bed lift before clean ramp-out so outro never drops >12 dB below speech)
            double endCardBoost = 1.0;
            if (t >= endCardStartSec)
            {
                double swellU = Math.Min(1.0, (t - endCardStartSec) / 0.22);
                endCardBoost = 1.0 + 0.55 * swellU;
            }

            float g = (float)(musicGain * sidechainGain[i] * autoLin * endCardBoost * envEdge);
            mix[i * 2] += scoreL * g;
            mix[i * 2 + 1] += scoreR * g;
        }
    }

    private static double ApplyTruePeakBrickwallLimiter(float[] stereo, int totalFrames, double ceilingDbtp)
    {
        float ceiling = (float)Math.Pow(10.0, ceilingDbtp / 20.0);
        int lookahead = (int)(0.004 * SampleRate);
        double attackCoeff = Math.Exp(-1.0 / (0.0008 * SampleRate));
        double releaseCoeff = Math.Exp(-1.0 / (0.070 * SampleRate));

        float[] framePeaks = new float[totalFrames];
        for (int i = 0; i < totalFrames; i++)
        {
            float l = Math.Abs(stereo[i * 2]);
            float r = Math.Abs(stereo[i * 2 + 1]);
            framePeaks[i] = l > r ? l : r;
        }

        double gainEnv = 1.0;
        for (int i = 0; i < totalFrames; i++)
        {
            float localMax = framePeaks[i];
            int stop = Math.Min(totalFrames, i + lookahead);
            for (int k = i + 1; k < stop; k += 4)
            {
                if (framePeaks[k] > localMax) localMax = framePeaks[k];
            }
            // Guard 6% extra headroom for 4x inter-sample true peaks
            double safeCeil = ceiling * 0.93;
            double needed = (localMax > safeCeil) ? (safeCeil / localMax) : 1.0;
            gainEnv = (needed < gainEnv)
                ? (attackCoeff * gainEnv + (1.0 - attackCoeff) * needed)
                : (releaseCoeff * gainEnv + (1.0 - releaseCoeff) * needed);

            float outL = (float)(stereo[i * 2] * gainEnv);
            float outR = (float)(stereo[i * 2 + 1] * gainEnv);
            if (Math.Abs(outL) > safeCeil) outL = (float)(safeCeil * Math.Tanh(outL / safeCeil));
            if (Math.Abs(outR) > safeCeil) outR = (float)(safeCeil * Math.Tanh(outR / safeCeil));
            stereo[i * 2] = Math.Max(-ceiling, Math.Min(ceiling, outL));
            stereo[i * 2 + 1] = Math.Max(-ceiling, Math.Min(ceiling, outR));
        }

        // Exact post-check against 4x oversampled inter-sample True Peak
        double tp = MeasureTruePeakLinear(stereo, totalFrames);
        if (tp > ceiling)
        {
            float trim = (float)((ceiling * 0.992) / tp);
            int tot = totalFrames * 2;
            for (int i = 0; i < tot; i++) stereo[i] *= trim;
            tp = MeasureTruePeakLinear(stereo, totalFrames);
        }
        return tp;
    }

    private static void ParseWavToStereoFloat(byte[] wav, out float[] L, out float[] R, out int sampleRate)
    {
        sampleRate = SampleRate;
        if (wav == null || wav.Length < 44)
        {
            L = new float[SampleRate]; R = new float[SampleRate];
            return;
        }
        int channels = 1, bitsPerSample = 16, audioFormat = 1, dataOffset = -1, dataSize = 0;
        int pos = 12;
        while (pos + 8 <= wav.Length)
        {
            string id = Encoding.ASCII.GetString(wav, pos, 4);
            int sz = BitConverter.ToInt32(wav, pos + 4);
            int cd = pos + 8;
            if (sz < 0 || cd > wav.Length) break;
            if (id == "fmt " && sz >= 16 && cd + 16 <= wav.Length)
            {
                audioFormat = BitConverter.ToUInt16(wav, cd);
                channels = Math.Max(1, (int)BitConverter.ToUInt16(wav, cd + 2));
                sampleRate = Math.Max(8000, BitConverter.ToInt32(wav, cd + 4));
                bitsPerSample = Math.Max(8, (int)BitConverter.ToUInt16(wav, cd + 14));
            }
            else if (id == "data")
            {
                dataOffset = cd;
                dataSize = Math.Min(sz, wav.Length - cd);
                break;
            }
            pos = cd + sz + (sz & 1);
        }
        if (dataOffset < 0 || dataSize <= 0) { dataOffset = 44; dataSize = Math.Max(0, wav.Length - 44); }
        int bps = Math.Max(1, bitsPerSample / 8);
        int frameSize = bps * channels;
        int frames = Math.Max(1, dataSize / frameSize);
        L = new float[frames];
        R = new float[frames];

        for (int f = 0; f < frames; f++)
        {
            int fp = dataOffset + f * frameSize;
            float s0 = ReadSample(wav, fp, audioFormat, bitsPerSample);
            float s1 = (channels >= 2) ? ReadSample(wav, fp + bps, audioFormat, bitsPerSample) : s0;
            L[f] = s0;
            R[f] = s1;
        }
    }

    private static float ReadSample(byte[] wav, int sp, int audioFormat, int bits)
    {
        if (sp + (bits / 8) > wav.Length) return 0f;
        if (audioFormat == 3 && bits == 32) return BitConverter.ToSingle(wav, sp);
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

    private static float[] ResampleLinear(float[] src, int srcRate, int dstRate)
    {
        if (src == null || src.Length == 0) return new float[1];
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

    private static void WriteStereo16BitWav(string path, float[] interleavedStereo, int totalFrames, int sampleRate)
    {
        string dir = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
        int dataBytes = totalFrames * 4;
        using (FileStream fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.Read))
        using (BinaryWriter bw = new BinaryWriter(fs))
        {
            bw.Write(Encoding.ASCII.GetBytes("RIFF"));
            bw.Write(36 + dataBytes);
            bw.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
            bw.Write(16);
            bw.Write((ushort)1);
            bw.Write((ushort)2);
            bw.Write(sampleRate);
            bw.Write(sampleRate * 4);
            bw.Write((ushort)4);
            bw.Write((ushort)16);
            bw.Write(Encoding.ASCII.GetBytes("data"));
            bw.Write(dataBytes);
            int totalSamples = totalFrames * 2;
            for (int i = 0; i < totalSamples; i++)
            {
                float c = Math.Max(-1f, Math.Min(1f, interleavedStereo[i]));
                bw.Write((short)Math.Round(c * 32767f));
            }
        }
    }
}
'@
    Add-Type -TypeDefinition $dspCode -ReferencedAssemblies @("System.dll", "System.Core.dll")
}

$inv = [System.Globalization.CultureInfo]::InvariantCulture
$ProjectDir = Resolve-FullProjectPath -InputPath $ProjectDir
$audioDir = Join-Path $ProjectDir "audio"
$voiceoverWavPath = Join-Path $audioDir "voiceover.wav"
$manifestJsonPath = Join-Path $audioDir "manifest.json"
$scriptJsonPath   = Join-Path $ProjectDir "script.json"
$sfxPlanPath      = Join-Path $audioDir "sfx-plan.json"
$masterWavPath    = Join-Path $audioDir "master.wav"
$telemetryPath    = Join-Path $audioDir "mix-telemetry.json"

if (-not (Test-Path -LiteralPath $voiceoverWavPath)) { throw "voiceover.wav not found at: $voiceoverWavPath" }
if (-not (Test-Path -LiteralPath $manifestJsonPath)) { throw "manifest.json not found at: $manifestJsonPath" }
if (-not (Test-Path -LiteralPath $scriptJsonPath))   { throw "script.json not found at: $scriptJsonPath" }

# 1. Extract visible-event SFX EDL (`audio/sfx-plan.json`) from scenes/0N_*.html
$extractPs1 = Join-Path $PSScriptRoot "extract-sfx-edl.ps1"
if (Test-Path -LiteralPath $extractPs1) {
    & powershell -NoProfile -ExecutionPolicy Bypass -File $extractPs1 -ProjectDir $ProjectDir
    if ($LASTEXITCODE -ne 0) { throw "extract-sfx-edl.ps1 failed with exit code $LASTEXITCODE" }
}

$manifestObj = [System.IO.File]::ReadAllText($manifestJsonPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$scriptObj   = [System.IO.File]::ReadAllText($scriptJsonPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$sfxPlanObj  = if (Test-Path -LiteralPath $sfxPlanPath) {
    [System.IO.File]::ReadAllText($sfxPlanPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
} else {
    [PSCustomObject]@{ cues = @() }
}

$stylePreset = if ($scriptObj.PSObject.Properties["stylePreset"] -and $scriptObj.stylePreset) { [string]$scriptObj.stylePreset } else { "fern-noir" }

$segStartsList = New-Object 'System.Collections.Generic.List[double]'
$segStartLookup = @{}
$lastSegEnd = 0.0
foreach ($seg in @($manifestObj.segments)) {
    if ($null -eq $seg) { continue }
    $s0 = [double]$seg.start
    $s1 = [double]$seg.end
    $segStartsList.Add($s0)
    $segStartLookup[[string]$seg.id] = $s0
    if ($s1 -gt $lastSegEnd) { $lastSegEnd = $s1 }
}

$musicPlan = if ($scriptObj.PSObject.Properties["musicPlan"] -and $scriptObj.musicPlan) { $scriptObj.musicPlan } else { [PSCustomObject]@{} }
$bpm = if ($musicPlan.PSObject.Properties["bpm"] -and $musicPlan.bpm) { [double]$musicPlan.bpm } else { 0.0 }
$endCardSec = if ($musicPlan.PSObject.Properties["endCardSec"] -and $musicPlan.endCardSec) { [double]$musicPlan.endCardSec } else { 0.95 }
$preRevealDipDb = if ($musicPlan.PSObject.Properties["preRevealDipDb"] -and $null -ne $musicPlan.preRevealDipDb) { [double]$musicPlan.preRevealDipDb } else { -4.5 }

$actList = New-Object 'System.Collections.Generic.List[CineFrameActSpec]'
if ($musicPlan.PSObject.Properties["acts"] -and $musicPlan.acts) {
    foreach ($a in @($musicPlan.acts)) {
        $as = New-Object CineFrameActSpec
        $as.StartSec = if ($a.PSObject.Properties["startSec"] -and $null -ne $a.startSec) { [double]$a.startSec } elseif ($a.PSObject.Properties["startSegment"] -and $segStartLookup.ContainsKey([string]$a.startSegment)) { [double]$segStartLookup[[string]$a.startSegment] } else { 0.0 }
        $as.GainDb   = if ($a.PSObject.Properties["gainDb"] -and $null -ne $a.gainDb) { [double]$a.gainDb } else { 0.0 }
        $as.FilterHz = if ($a.PSObject.Properties["filterHz"] -and $null -ne $a.filterHz) { [double]$a.filterHz } else { 650.0 }
        $actList.Add($as)
    }
}

$beatGridLog = New-Object System.Collections.Generic.List[object]
if ($bpm -gt 0.0 -and $segStartsList.Count -gt 0) {
    $beatPeriod = 60.0 / $bpm
    foreach ($seg in @($manifestObj.segments)) {
        $cutSec = [double]$seg.start
        $nearest = [Math]::Round($cutSec / $beatPeriod) * $beatPeriod
        $beatGridLog.Add([ordered]@{
            segmentId      = [string]$seg.id
            cutSec         = [Math]::Round($cutSec, 3)
            nearestBeatSec = [Math]::Round($nearest, 3)
            deltaMs        = [Math]::Round(($cutSec - $nearest) * 1000.0, 1)
        })
    }
}

$hybridCues = New-Object 'System.Collections.Generic.List[CineFrameHybridCue]'
foreach ($pc in @($sfxPlanObj.cues)) {
    if ($null -eq $pc) { continue }
    $hc = New-Object CineFrameHybridCue
    $hc.Intent          = [string]$pc.intent
    $hc.Routing         = [string]$pc.routing
    $hc.AssetPath       = if ($pc.PSObject.Properties["assetPath"] -and $pc.assetPath) { [string]$pc.assetPath } else { "" }
    $hc.VisualContactSec = [double]$pc.visualContactSec
    $hc.DurationSec     = [double]$pc.durationSec
    $hc.Gain            = [double]$pc.gain
    $hc.Pan             = [double]$pc.pan
    $hc.BedAutomationDb = if ($pc.PSObject.Properties["bedAutomationDb"]) { [double]$pc.bedAutomationDb } else { 0.0 }
    $hc.PreRevealDipDb  = if ($pc.PSObject.Properties["preRevealDipDb"]) { [double]$pc.preRevealDipDb } else { 0.0 }
    $hc.VisualEvent     = [string]$pc.visualEvent
    $hybridCues.Add($hc)
}

Write-Host ""
Write-Host ("[Mix] Hybrid Broadcast Mixing (Target: {0:F1} LUFS, VAD Duck: {1:F1} dB, Pre-Dip: {2:F1} dB, SFX Cap: {3:F1} dB rel speech)..." -f $TargetLufs, $DuckDb, $preRevealDipDb, $SfxCeilingRelDb) -ForegroundColor Cyan

$cueArray = $hybridCues.ToArray()
$stats = [CineFrameHybridDspMixer]::MixMasterSoundtrack(
    $voiceoverWavPath,
    $masterWavPath,
    $stylePreset,
    $segStartsList.ToArray(),
    $lastSegEnd,
    $endCardSec,
    $bpm,
    $preRevealDipDb,
    $actList.ToArray(),
    $TargetLufs,
    $DuckDb,
    $SfxCeilingRelDb,
    $MusicGain,
    $SfxGain,
    $cueArray
)

Write-Host ""
Write-Host "[CineFrame Hybrid SFX — -30 dBFS Transient Attack-Offset Log]" -ForegroundColor Cyan
for ($ci = 0; $ci -lt $cueArray.Length; $ci++) {
    $c = $cueArray[$ci]
    $srcName = if ($c.Routing -eq "catalog" -and $c.AssetPath) { "catalog:" + (Split-Path -Leaf $c.AssetPath) } else { "procedural:" + $c.Intent }
    Write-Host ([string]::Format($inv, "  [Cue #{0:D2}] {1,-13} ({2,-35}) | Visual={3,6:F3}s | Attack={4,5:F1}ms -> Placed={5,6:F3}s | {6}",
        ($ci + 1), $c.Intent, $srcName, $c.VisualContactSec, ($c.MeasuredAttackSec * 1000.0), $c.PlacedStartSec, $c.VisualEvent)) -ForegroundColor Gray
}

# Persist measured attack offsets back into audio/sfx-plan.json
if (Test-Path -LiteralPath $sfxPlanPath) {
    $updatedCues = New-Object System.Collections.Generic.List[object]
    for ($ci = 0; $ci -lt $cueArray.Length; $ci++) {
        $orig = @($sfxPlanObj.cues)[$ci]
        $meas = $cueArray[$ci]
        $updatedCues.Add([ordered]@{
            index              = $orig.index
            sceneFile          = $orig.sceneFile
            segmentId          = $orig.segmentId
            intent             = $orig.intent
            rawIntent          = $orig.rawIntent
            routing            = $orig.routing
            assetPath          = $orig.assetPath
            localStartSec      = $orig.localStartSec
            visualContactSec   = $orig.visualContactSec
            visualContactFrame = $orig.visualContactFrame
            attackSec          = $meas.MeasuredAttackSec
            placedStartSec     = $meas.PlacedStartSec
            trimHeadSec        = $meas.TrimHeadSec
            durationSec        = $orig.durationSec
            gain               = $orig.gain
            pan                = $orig.pan
            visualEvent        = $orig.visualEvent
            startExpr          = $orig.startExpr
            bedAutomationDb    = $orig.bedAutomationDb
            preRevealDipDb     = $orig.preRevealDipDb
        })
    }
    $sfxPlanObj.cues = $updatedCues.ToArray()
    Write-Utf8NoBom -FilePath $sfxPlanPath -Content ($sfxPlanObj | ConvertTo-Json -Depth 12)
}

# Update manifest.json totalDuration & masterAudio
if ($manifestObj.PSObject.Properties["totalDuration"]) {
    $manifestObj.totalDuration = [double]$stats.MasterDurationSec
} else {
    $manifestObj | Add-Member -NotePropertyName "totalDuration" -NotePropertyValue ([double]$stats.MasterDurationSec)
}
if ($manifestObj.PSObject.Properties["masterAudio"]) {
    $manifestObj.masterAudio = "audio/master.wav"
} else {
    $manifestObj | Add-Member -NotePropertyName "masterAudio" -NotePropertyValue "audio/master.wav"
}
Write-Utf8NoBom -FilePath $manifestJsonPath -Content ($manifestObj | ConvertTo-Json -Depth 12)

$telemetryObj = [ordered]@{
    targetLufs          = $TargetLufs
    integratedLufs      = $stats.MasterIntegratedLufs
    truePeakDbtp        = $stats.MasterTruePeakDbtp
    duckDb              = $stats.DuckAttenuationDb
    preRevealDipDb      = $preRevealDipDb
    sfxCeilingRelDb     = $SfxCeilingRelDb
    speechPeakDbfs      = $stats.SpeechPeakDbfs
    sfxBusPeakDbfs      = $stats.SfxBusPeakDbfs
    sfxCeilingDbfs      = $stats.SfxCeilingDbfs
    voiceDurationSec    = $stats.VoiceDurationSec
    endCardStartSec     = $stats.EndCardStartSec
    masterDurationSec   = $stats.MasterDurationSec
    sfxCuesAligned      = $stats.SfxRenderedCount
    beatGridAlignment   = $beatGridLog.ToArray()
}
Write-Utf8NoBom -FilePath $telemetryPath -Content ($telemetryObj | ConvertTo-Json -Depth 10)

$masterFile = Get-Item -LiteralPath $masterWavPath
Write-Host ""
Write-Host "[CineFrame Master Soundtrack Complete]" -ForegroundColor Green
Write-Host ("  Master WAV : {0} ({1:N0} KB)" -f $masterWavPath, ($masterFile.Length / 1KB))
Write-Host ("  Loudness   : {0:F2} LUFS (ITU-R BS.1770-4) | True Peak: {1:F2} dBTP" -f $stats.MasterIntegratedLufs, $stats.MasterTruePeakDbtp)
Write-Host ("  Bus Peaks  : Speech {0:F2} dBFS | SFX Bus {1:F2} dBFS (Ceiling {2:F2} dBFS)" -f $stats.SpeechPeakDbfs, $stats.SfxBusPeakDbfs, $stats.SfxCeilingDbfs)
Write-Host ("  Sections   : Voice {0:F2}s -> End-Card Bed [{1:F2}s .. {2:F2}s]" -f $stats.VoiceDurationSec, $stats.EndCardStartSec, $stats.MasterDurationSec)

# Automatically invoke Broadcast Audio-Lint Gate at end of Stage 2
if (-not $SkipLint) {
    $lintPy  = Join-Path $PSScriptRoot "audio_lint.py"
    $lintPs1 = Join-Path $PSScriptRoot "audio-lint.ps1"
    $ffCmd   = Get-Command ffmpeg -ErrorAction SilentlyContinue
    $pyCmd   = Get-Command python -ErrorAction SilentlyContinue
    $hasPy   = $false
    if ($pyCmd -and $ffCmd) {
        try {
            $vOut = & $pyCmd.Source --version 2>&1
            if ($LASTEXITCODE -eq 0 -and "$vOut" -match 'Python\s+3') { $hasPy = $true }
        } catch { $hasPy = $false }
    }

    if ($hasPy -and (Test-Path -LiteralPath $lintPy)) {
        & $pyCmd.Source $lintPy --project $ProjectDir
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } elseif (Test-Path -LiteralPath $lintPs1) {
        & powershell -NoProfile -ExecutionPolicy Bypass -File $lintPs1 -ProjectDir $ProjectDir
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
}
