<#
.SYNOPSIS
    Dual-tier voiceover synthesizer for CineFrame Director (Kokoro-82M WebGPU/WASM + Broadcast SAPI/OneCore DSP fallback).

.DESCRIPTION
    Reads <ProjectDir>\script.json and generates:
      1. <ProjectDir>\audio\voiceover.wav (48,000 Hz, 16-bit Mono PCM WAV, broadcast-mastered to -2.5 dBFS)
      2. <ProjectDir>\audio\manifest.json (exact segment & word-level timestamps)
      3. <ProjectDir>\audio\captions.srt  (3-4 word viral documentary caption phrases)
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$ProjectDir,
    [string]$Provider = "auto",
    [int]$Rate = 0,
    [int]$InterBeatAirMs = 0
)

$ErrorActionPreference = 'Stop'

function Resolve-FullProjectPath {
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
        if ($c -and (Test-Path -LiteralPath $c)) {
            return $c
        }
    }
    return $null
}

function Format-SrtTimestamp {
    param([double]$Seconds)
    if ($Seconds -lt 0) { $Seconds = 0.0 }
    $totalMs = [long][Math]::Round($Seconds * 1000.0)
    $hours = [int]($totalMs / 3600000)
    $rem = $totalMs % 3600000
    $mins = [int]($rem / 60000)
    $rem = $rem % 60000
    $secs = [int]($rem / 1000)
    $ms = [int]($rem % 1000)
    return [string]::Format([System.Globalization.CultureInfo]::InvariantCulture, "{0:D2}:{1:D2}:{2:D2},{3:D3}", $hours, $mins, $secs, $ms)
}

function Build-ViralCaptionsSrt {
    param([object[]]$Words)
    if (-not $Words -or $Words.Count -eq 0) {
        return ""
    }

    # Group words by segmentId first so captions never bleed across scene cuts
    $segGroups = New-Object System.Collections.Generic.List[object]
    $currentSegId = $null
    $currentList = $null
    foreach ($w in $Words) {
        $sid = [string]$w.segmentId
        if ($null -eq $currentList -or $sid -ne $currentSegId) {
            $currentSegId = $sid
            $currentList = New-Object System.Collections.Generic.List[object]
            $segGroups.Add($currentList)
        }
        $currentList.Add($w)
    }

    $phrases = New-Object System.Collections.Generic.List[object]
    foreach ($group in $segGroups) {
        $buf = New-Object System.Collections.Generic.List[object]
        for ($i = 0; $i -lt $group.Count; $i++) {
            $item = $group[$i]
            $buf.Add($item)
            $txt = ([string]$item.word).Trim()
            $remaining = $group.Count - 1 - $i

            $endsSentence = ($txt -match '[\.\!\?]["'']*$' -and $txt -notmatch '^(Mr|Mrs|Ms|Dr|St|vs|etc)\.$')
            $endsClause = ($txt -match '[,;:\u2014]["'']*$')

            $shouldFlush = $false
            if ($endsSentence) {
                $shouldFlush = $true
            } elseif ($endsClause -and $buf.Count -ge 2) {
                $shouldFlush = $true
            } elseif ($buf.Count -ge 4) {
                $shouldFlush = $true
            } elseif ($buf.Count -eq 3 -and $remaining -ne 1) {
                $shouldFlush = $true
            }

            if ($shouldFlush -and $buf.Count -gt 0) {
                $phrases.Add($buf.ToArray())
                $buf = New-Object System.Collections.Generic.List[object]
            }
        }
        if ($buf.Count -gt 0) {
            $phrases.Add($buf.ToArray())
        }
    }

    $sb = New-Object System.Text.StringBuilder
    $idx = 1
    foreach ($phrase in $phrases) {
        $startSec = [double]$phrase[0].start
        $endSec = [double]$phrase[$phrase.Length - 1].end
        if ($endSec -le $startSec) {
            $endSec = $startSec + 0.25
        }
        $lineWords = New-Object System.Collections.Generic.List[string]
        foreach ($pw in $phrase) {
            $lineWords.Add(([string]$pw.word).Trim())
        }
        $captionLine = ($lineWords -join " ")
        [void]$sb.AppendLine($idx.ToString([System.Globalization.CultureInfo]::InvariantCulture))
        [void]$sb.AppendLine(("{0} --> {1}" -f (Format-SrtTimestamp $startSec), (Format-SrtTimestamp $endSec)))
        [void]$sb.AppendLine($captionLine)
        [void]$sb.AppendLine("")
        $idx++
    }
    return $sb.ToString().TrimEnd() + "`r`n"
}

if (-not ("CineFrame.Voiceover.BroadcastVoiceProcessor" -as [type])) {
    $csharpSource = @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Speech.Synthesis;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace CineFrame.Voiceover
{
    public sealed class WordTiming
    {
        public string Word;
        public double Start;
        public double End;
        public string SegmentId;
    }

    public sealed class SegmentTiming
    {
        public string Id;
        public string Text;
        public double Start;
        public double End;
    }

    public sealed class RawSegmentInput
    {
        public string Id;
        public string Text;
        public byte[] WavBytes;
        public List<WordTiming> RawWords = new List<WordTiming>();
    }

    public sealed class VoiceMasterResult
    {
        public double Duration;
        public int SampleRate;
        public string Engine;
        public string Voice;
        public List<SegmentTiming> Segments = new List<SegmentTiming>();
        public List<WordTiming> Words = new List<WordTiming>();
    }

    internal struct BiquadFilter
    {
        private double b0, b1, b2, a1, a2;
        private double z1, z2;

        public static BiquadFilter HighPass(double sampleRate, double freq, double q)
        {
            double w0 = 2.0 * Math.PI * freq / sampleRate;
            double cosw = Math.Cos(w0);
            double sinw = Math.Sin(w0);
            double alpha = sinw / (2.0 * q);
            double a0 = 1.0 + alpha;
            BiquadFilter f = new BiquadFilter();
            f.b0 = ((1.0 + cosw) * 0.5) / a0;
            f.b1 = (-(1.0 + cosw)) / a0;
            f.b2 = ((1.0 + cosw) * 0.5) / a0;
            f.a1 = (-2.0 * cosw) / a0;
            f.a2 = (1.0 - alpha) / a0;
            return f;
        }

        public static BiquadFilter PeakingEq(double sampleRate, double freq, double q, double gainDb)
        {
            double A = Math.Pow(10.0, gainDb / 40.0);
            double w0 = 2.0 * Math.PI * freq / sampleRate;
            double cosw = Math.Cos(w0);
            double sinw = Math.Sin(w0);
            double alpha = sinw / (2.0 * q);
            double a0 = 1.0 + alpha / A;
            BiquadFilter f = new BiquadFilter();
            f.b0 = (1.0 + alpha * A) / a0;
            f.b1 = (-2.0 * cosw) / a0;
            f.b2 = (1.0 - alpha * A) / a0;
            f.a1 = (-2.0 * cosw) / a0;
            f.a2 = (1.0 - alpha / A) / a0;
            return f;
        }

        public static BiquadFilter HighShelf(double sampleRate, double freq, double q, double gainDb)
        {
            double A = Math.Pow(10.0, gainDb / 40.0);
            double w0 = 2.0 * Math.PI * freq / sampleRate;
            double cosw = Math.Cos(w0);
            double sinw = Math.Sin(w0);
            double alpha = sinw / (2.0 * q);
            double twoSqrtAAlpha = 2.0 * Math.Sqrt(A) * alpha;
            double a0 = (A + 1.0) - (A - 1.0) * cosw + twoSqrtAAlpha;
            BiquadFilter f = new BiquadFilter();
            f.b0 = (A * ((A + 1.0) + (A - 1.0) * cosw + twoSqrtAAlpha)) / a0;
            f.b1 = (-2.0 * A * ((A - 1.0) + (A + 1.0) * cosw)) / a0;
            f.b2 = (A * ((A + 1.0) + (A - 1.0) * cosw - twoSqrtAAlpha)) / a0;
            f.a1 = (2.0 * ((A - 1.0) - (A + 1.0) * cosw)) / a0;
            f.a2 = ((A + 1.0) - (A - 1.0) * cosw - twoSqrtAAlpha) / a0;
            return f;
        }

        public float Process(float x)
        {
            double y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            return (float)y;
        }
    }

    public static class BroadcastVoiceProcessor
    {
        public const int TargetSampleRate = 48000;

        public static List<RawSegmentInput> SynthesizeWithSystemSpeech(
            string[] ids,
            string[] texts,
            string preferredVoice,
            int rate,
            out string selectedVoice)
        {
            selectedVoice = "SAPI5 Default";
            List<RawSegmentInput> outputs = new List<RawSegmentInput>();

            using (SpeechSynthesizer synth = new SpeechSynthesizer())
            {
                synth.Rate = Math.Max(-10, Math.Min(10, rate));
                synth.Volume = 100;
                TrySelectBestSapiVoice(synth, preferredVoice, out selectedVoice);

                for (int i = 0; i < ids.Length; i++)
                {
                    string segId = ids[i];
                    string segText = texts[i] ?? "";
                    RawSegmentInput seg = new RawSegmentInput { Id = segId, Text = segText };

                    List<WordTiming> progressWords = new List<WordTiming>();
                    EventHandler<SpeakProgressEventArgs> handler = (sender, e) =>
                    {
                        string w = (e.Text ?? "").Trim();
                        if (w.Length > 0)
                        {
                            progressWords.Add(new WordTiming
                            {
                                Word = w,
                                Start = e.AudioPosition.TotalSeconds,
                                End = e.AudioPosition.TotalSeconds,
                                SegmentId = segId
                            });
                        }
                    };

                    synth.SpeakProgress += handler;
                    try
                    {
                        using (MemoryStream ms = new MemoryStream())
                        {
                            synth.SetOutputToWaveStream(ms);
                            synth.Speak(segText);
                            synth.SetOutputToNull();
                            seg.WavBytes = ms.ToArray();
                        }
                    }
                    finally
                    {
                        synth.SpeakProgress -= handler;
                    }

                    seg.RawWords = progressWords;
                    outputs.Add(seg);
                }
            }

            return outputs;
        }

        private static void TrySelectBestSapiVoice(SpeechSynthesizer synth, string preferred, out string chosenName)
        {
            chosenName = "System Default";
            bool wantFemale = false;
            string pref = (preferred ?? "").Trim();
            if (pref.StartsWith("af_", StringComparison.OrdinalIgnoreCase) ||
                pref.StartsWith("bf_", StringComparison.OrdinalIgnoreCase) ||
                pref.IndexOf("zira", StringComparison.OrdinalIgnoreCase) >= 0 ||
                pref.IndexOf("hazel", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                wantFemale = true;
            }

            try
            {
                var voices = synth.GetInstalledVoices();
                string exactMatch = null;
                string markOrDavid = null;
                string genderMatch = null;
                string firstEnabled = null;

                foreach (InstalledVoice iv in voices)
                {
                    if (iv == null || !iv.Enabled || iv.VoiceInfo == null) continue;
                    string vName = iv.VoiceInfo.Name ?? "";
                    if (firstEnabled == null) firstEnabled = vName;

                    if (pref.Length > 0 &&
                        !pref.StartsWith("am_", StringComparison.OrdinalIgnoreCase) &&
                        !pref.StartsWith("af_", StringComparison.OrdinalIgnoreCase) &&
                        !pref.StartsWith("bm_", StringComparison.OrdinalIgnoreCase) &&
                        !pref.StartsWith("bf_", StringComparison.OrdinalIgnoreCase) &&
                        vName.IndexOf(pref, StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        exactMatch = vName;
                        break;
                    }

                    if (!wantFemale && (vName.IndexOf("Mark", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                        vName.IndexOf("David", StringComparison.OrdinalIgnoreCase) >= 0))
                    {
                        if (markOrDavid == null || vName.IndexOf("Mark", StringComparison.OrdinalIgnoreCase) >= 0)
                            markOrDavid = vName;
                    }

                    if (wantFemale && iv.VoiceInfo.Gender == VoiceGender.Female)
                        genderMatch = vName;
                    else if (!wantFemale && iv.VoiceInfo.Gender == VoiceGender.Male && genderMatch == null)
                        genderMatch = vName;
                }

                string pick = exactMatch ?? markOrDavid ?? genderMatch ?? firstEnabled;
                if (!string.IsNullOrEmpty(pick))
                {
                    synth.SelectVoice(pick);
                    chosenName = pick;
                    return;
                }
            }
            catch
            {
                // Fall back to default active voice if registry enumeration has broken tokens
            }

            if (synth.Voice != null && !string.IsNullOrEmpty(synth.Voice.Name))
                chosenName = synth.Voice.Name;
        }

        public static VoiceMasterResult ProcessAndWriteMasterVoiceover(
            List<RawSegmentInput> rawSegments,
            string outputWavPath,
            string engineName,
            string voiceName,
            double defaultInterBeatSec = 0.42,
            double[] perSegmentBreathSec = null)
        {
            const double leadInSec = 0.10;
            double baseBreathSec = (defaultInterBeatSec > 0.05) ? defaultInterBeatSec : 0.42;
            const double tailOutSec = 0.18;

            int leadInSamples = (int)Math.Round(leadInSec * TargetSampleRate);
            int tailSamples = (int)Math.Round(tailOutSec * TargetSampleRate);

            List<float> stitched = new List<float>(TargetSampleRate * 30);
            AddSilence(stitched, leadInSamples);

            VoiceMasterResult result = new VoiceMasterResult
            {
                SampleRate = TargetSampleRate,
                Engine = engineName,
                Voice = voiceName
            };

            for (int s = 0; s < rawSegments.Count; s++)
            {
                RawSegmentInput rawSeg = rawSegments[s];
                int srcRate;
                float[] rawMono = ParseWavToMonoFloat(rawSeg.WavBytes, out srcRate);
                float[] resampled = ResampleCatmullRom(rawMono, srcRate, TargetSampleRate);

                // Trim dead leading/trailing silence (> 140ms eliminated for punchy documentary cadence)
                int trimStart, trimEnd;
                FindActiveSpeechBounds(resampled, TargetSampleRate, out trimStart, out trimEnd);

                int activeLen = Math.Max(1, trimEnd - trimStart);
                float[] trimmed = new float[activeLen];
                Array.Copy(resampled, trimStart, trimmed, 0, activeLen);

                double trimStartSec = (double)trimStart / TargetSampleRate;
                List<WordTiming> segWords = AlignAndCalibrateWords(
                    rawSeg.Id,
                    rawSeg.Text,
                    rawSeg.RawWords,
                    trimmed,
                    trimStartSec,
                    TargetSampleRate);

                // Tighten any excessive internal dead pauses (> 260ms -> 135ms) and shift subsequent word timings
                trimmed = TightenInternalDeadPauses(trimmed, segWords, TargetSampleRate);

                // Enforce hard 30ms segment boundary fades (afade=t=in:st=0:d=0.03,afade=t=out:st={dur-0.03}:d=0.03)
                ApplyMicroFade(trimmed, TargetSampleRate, 0.030, 0.030);

                double segGlobalStart = (double)stitched.Count / TargetSampleRate;
                stitched.AddRange(trimmed);
                double segGlobalEnd = (double)stitched.Count / TargetSampleRate;

                result.Segments.Add(new SegmentTiming
                {
                    Id = rawSeg.Id,
                    Text = rawSeg.Text,
                    Start = Math.Round(segGlobalStart, 3),
                    End = Math.Round(segGlobalEnd, 3)
                });

                for (int w = 0; w < segWords.Count; w++)
                {
                    WordTiming wt = segWords[w];
                    double ws = Math.Round(segGlobalStart + wt.Start, 3);
                    double we = Math.Round(segGlobalStart + wt.End, 3);
                    if (we <= ws) we = Math.Round(ws + 0.06, 3);
                    if (we > Math.Round(segGlobalEnd, 3)) we = Math.Round(segGlobalEnd, 3);
                    result.Words.Add(new WordTiming
                    {
                        Word = wt.Word,
                        Start = ws,
                        End = we,
                        SegmentId = rawSeg.Id
                    });
                }

                if (s < rawSegments.Count - 1)
                {
                    double segBreath = (perSegmentBreathSec != null && s < perSegmentBreathSec.Length && perSegmentBreathSec[s] > 0.05)
                        ? perSegmentBreathSec[s]
                        : baseBreathSec;
                    int segBreathSamples = (int)Math.Round(segBreath * TargetSampleRate);
                    AddSilence(stitched, segBreathSamples);
                }
            }

            AddSilence(stitched, tailSamples);

            float[] masterSamples = stitched.ToArray();
            ApplyBroadcastVoiceEnhancer(masterSamples, TargetSampleRate);
            WriteMono16BitWav(outputWavPath, masterSamples, TargetSampleRate);

            result.Duration = Math.Round((double)masterSamples.Length / TargetSampleRate, 3);
            return result;
        }

        private static void AddSilence(List<float> buf, int count)
        {
            for (int i = 0; i < count; i++) buf.Add(0f);
        }

        public static float[] ParseWavToMonoFloat(byte[] wav, out int sampleRate)
        {
            sampleRate = 22050;
            if (wav == null || wav.Length < 44)
                return new float[(int)(TargetSampleRate * 0.25)];

            int channels = 1;
            int bitsPerSample = 16;
            int audioFormat = 1;
            int dataOffset = -1;
            int dataSize = 0;

            int pos = 12;
            while (pos + 8 <= wav.Length)
            {
                string chunkId = Encoding.ASCII.GetString(wav, pos, 4);
                int chunkSize = BitConverter.ToInt32(wav, pos + 4);
                int chunkDataPos = pos + 8;
                if (chunkSize < 0 || chunkDataPos > wav.Length) break;

                if (chunkId == "fmt " && chunkSize >= 16 && chunkDataPos + 16 <= wav.Length)
                {
                    audioFormat = BitConverter.ToUInt16(wav, chunkDataPos);
                    channels = Math.Max(1, (int)BitConverter.ToUInt16(wav, chunkDataPos + 2));
                    sampleRate = Math.Max(8000, BitConverter.ToInt32(wav, chunkDataPos + 4));
                    bitsPerSample = Math.Max(8, (int)BitConverter.ToUInt16(wav, chunkDataPos + 14));
                }
                else if (chunkId == "data")
                {
                    dataOffset = chunkDataPos;
                    dataSize = Math.Min(chunkSize, wav.Length - chunkDataPos);
                    break;
                }

                pos = chunkDataPos + chunkSize + (chunkSize & 1);
            }

            if (dataOffset < 0 || dataSize <= 0)
            {
                dataOffset = 44;
                dataSize = Math.Max(0, wav.Length - 44);
            }

            int bytesPerSample = Math.Max(1, bitsPerSample / 8);
            int frameSize = bytesPerSample * channels;
            int frameCount = dataSize / frameSize;
            float[] mono = new float[Math.Max(1, frameCount)];

            for (int f = 0; f < frameCount; f++)
            {
                int framePos = dataOffset + f * frameSize;
                float sum = 0f;
                for (int c = 0; c < channels; c++)
                {
                    int sp = framePos + c * bytesPerSample;
                    float val = 0f;
                    if (audioFormat == 3 && bitsPerSample == 32)
                    {
                        val = BitConverter.ToSingle(wav, sp);
                    }
                    else if (bitsPerSample == 16)
                    {
                        short s16 = BitConverter.ToInt16(wav, sp);
                        val = s16 / 32768f;
                    }
                    else if (bitsPerSample == 8)
                    {
                        val = (wav[sp] - 128) / 128f;
                    }
                    else if (bitsPerSample == 24)
                    {
                        int s24 = (wav[sp] | (wav[sp + 1] << 8) | (wav[sp + 2] << 16));
                        if ((s24 & 0x800000) != 0) s24 |= unchecked((int)0xFF000000);
                        val = s24 / 8388608f;
                    }
                    else if (bitsPerSample == 32)
                    {
                        int s32 = BitConverter.ToInt32(wav, sp);
                        val = s32 / 2147483648f;
                    }
                    sum += val;
                }
                mono[f] = sum / channels;
            }
            return mono;
        }

        public static float[] ResampleCatmullRom(float[] input, int srcRate, int dstRate)
        {
            if (input == null || input.Length == 0) return new float[1];
            if (srcRate == dstRate)
            {
                float[] copy = new float[input.Length];
                Array.Copy(input, copy, input.Length);
                return copy;
            }

            double ratio = (double)srcRate / dstRate;
            int outLen = Math.Max(1, (int)Math.Round((double)input.Length * dstRate / srcRate));
            float[] output = new float[outLen];
            int maxIdx = input.Length - 1;

            for (int i = 0; i < outLen; i++)
            {
                double srcPos = i * ratio;
                int i1 = (int)srcPos;
                double t = srcPos - i1;

                int i0 = i1 > 0 ? i1 - 1 : 0;
                int i2 = i1 < maxIdx ? i1 + 1 : maxIdx;
                int i3 = i1 + 2 <= maxIdx ? i1 + 2 : maxIdx;

                float y0 = input[i0];
                float y1 = input[Math.Min(i1, maxIdx)];
                float y2 = input[i2];
                float y3 = input[i3];

                double a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
                double a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
                double a2 = -0.5 * y0 + 0.5 * y2;
                double a3 = y1;

                output[i] = (float)(((a0 * t + a1) * t + a2) * t + a3);
            }
            return output;
        }

        private static void FindActiveSpeechBounds(float[] samples, int sr, out int startIdx, out int endIdx)
        {
            int n = samples.Length;
            if (n == 0) { startIdx = 0; endIdx = 0; return; }

            // -44 dBFS threshold over 8ms RMS window
            float threshold = 0.00631f;
            int win = Math.Max(1, (int)(sr * 0.008));
            int firstActive = -1;
            int lastActive = -1;

            for (int i = 0; i < n; i += win / 2)
            {
                int end = Math.Min(n, i + win);
                double sumSq = 0.0;
                for (int j = i; j < end; j++) sumSq += samples[j] * samples[j];
                double rms = Math.Sqrt(sumSq / Math.Max(1, end - i));
                if (rms > threshold)
                {
                    if (firstActive < 0) firstActive = i;
                    lastActive = end;
                }
            }

            if (firstActive < 0)
            {
                startIdx = 0;
                endIdx = Math.Min(n, (int)(sr * 0.25));
                return;
            }

            int preGuard = (int)(sr * 0.018);   // 18ms pre-attack guard for soft consonants
            int postGuard = (int)(sr * 0.028);  // 28ms natural release tail
            startIdx = Math.Max(0, firstActive - preGuard);
            endIdx = Math.Min(n, lastActive + postGuard);
        }

        private static void ApplyMicroFade(float[] samples, int sr, double fadeInSec, double fadeOutSec)
        {
            int n = samples.Length;
            int fi = Math.Min(n / 2, (int)(sr * fadeInSec));
            int fo = Math.Min(n / 2, (int)(sr * fadeOutSec));
            for (int i = 0; i < fi; i++)
            {
                float g = 0.5f * (1f - (float)Math.Cos(Math.PI * i / Math.Max(1, fi)));
                samples[i] *= g;
            }
            for (int i = 0; i < fo; i++)
            {
                float g = 0.5f * (1f - (float)Math.Cos(Math.PI * i / Math.Max(1, fo)));
                samples[n - 1 - i] *= g;
            }
        }

        private static List<WordTiming> AlignAndCalibrateWords(
            string segId,
            string sourceText,
            List<WordTiming> rawCues,
            float[] trimmedSamples,
            double trimStartSec,
            int sr)
        {
            double segDur = (double)trimmedSamples.Length / sr;
            List<string> displayTokens = TokenizeDisplayWords(sourceText);

            if (rawCues == null || rawCues.Count == 0)
            {
                return BuildSyllableWeightedWords(segId, displayTokens, segDur);
            }

            // Shift raw cues by trimmed leading silence and decorate punctuation from sourceText
            List<WordTiming> calibrated = new List<WordTiming>();
            int srcCursor = 0;
            string src = sourceText ?? "";

            for (int i = 0; i < rawCues.Count; i++)
            {
                string cueWord = (rawCues[i].Word ?? "").Trim();
                if (cueWord.Length == 0) continue;

                double s = Math.Max(0.0, rawCues[i].Start - trimStartSec);
                if (s >= segDur) s = Math.Max(0.0, segDur - 0.08);

                double nextStart = segDur;
                if (i + 1 < rawCues.Count)
                {
                    nextStart = Math.Max(s + 0.06, Math.Min(segDur, rawCues[i + 1].Start - trimStartSec));
                }

                // Scan acoustic energy backwards from nextStart so words before pauses end tightly on speech decay
                double acousticEnd = FindAcousticWordEnd(trimmedSamples, sr, s, nextStart);

                // Match display casing & attached punctuation from sourceText
                string decorated = MatchDecoratedToken(src, cueWord, ref srcCursor);

                // Merge orphan apostrophe contraction suffixes like "'s" or "s" from "shark's"
                if (calibrated.Count > 0 && (decorated == "'s" || decorated == "’s"))
                {
                    calibrated[calibrated.Count - 1].Word += decorated;
                    calibrated[calibrated.Count - 1].End = acousticEnd;
                    continue;
                }

                calibrated.Add(new WordTiming
                {
                    Word = decorated,
                    Start = s,
                    End = Math.Max(s + 0.05, acousticEnd),
                    SegmentId = segId
                });
            }

            if (calibrated.Count == 0)
            {
                return BuildSyllableWeightedWords(segId, displayTokens, segDur);
            }

            return calibrated;
        }

        private static string MatchDecoratedToken(string src, string cueWord, ref int cursor)
        {
            if (string.IsNullOrEmpty(src) || cursor >= src.Length) return cueWord;

            int searchLimit = Math.Min(src.Length, cursor + Math.Max(48, cueWord.Length * 4));
            string window = src.Substring(cursor, searchLimit - cursor);
            int idx = window.IndexOf(cueWord, StringComparison.OrdinalIgnoreCase);
            if (idx < 0) return cueWord;

            int absStart = cursor + idx;
            int absEnd = absStart + cueWord.Length;

            // Include immediately attached apostrophe suffix ('s, 't, 're, 've, 'd, 'll) and trailing punctuation
            while (absEnd < src.Length)
            {
                char c = src[absEnd];
                if (c == '\'' || c == '\u2019')
                {
                    int k = absEnd + 1;
                    while (k < src.Length && char.IsLetter(src[k])) k++;
                    absEnd = k;
                    continue;
                }
                if (c == ',' || c == '.' || c == '!' || c == '?' || c == ';' || c == ':' || c == '"' || c == ')')
                {
                    absEnd++;
                    continue;
                }
                break;
            }

            // Include leading quote or parenthesis if immediately adjacent
            if (absStart > cursor && (src[absStart - 1] == '"' || src[absStart - 1] == '('))
            {
                absStart--;
            }

            cursor = absEnd;
            return src.Substring(absStart, absEnd - absStart);
        }

        private static double FindAcousticWordEnd(float[] samples, int sr, double startSec, double maxEndSec)
        {
            int startSample = Math.Max(0, Math.Min(samples.Length - 1, (int)(startSec * sr)));
            int endSample = Math.Max(startSample + 1, Math.Min(samples.Length, (int)(maxEndSec * sr)));
            int win = Math.Max(1, (int)(sr * 0.010));
            float thresh = 0.0075f; // ~ -42.5 dBFS

            int lastSpeech = -1;
            for (int p = endSample - win; p >= startSample; p -= win / 2)
            {
                if (p < 0) break;
                int stop = Math.Min(samples.Length, p + win);
                double sumSq = 0;
                for (int j = p; j < stop; j++) sumSq += samples[j] * samples[j];
                double rms = Math.Sqrt(sumSq / Math.Max(1, stop - p));
                if (rms > thresh)
                {
                    lastSpeech = Math.Min(endSample, stop + (int)(sr * 0.016));
                    break;
                }
            }

            if (lastSpeech <= startSample)
                return maxEndSec;

            return Math.Min(maxEndSec, (double)lastSpeech / sr);
        }

        private static float[] TightenInternalDeadPauses(float[] samples, List<WordTiming> words, int sr)
        {
            // Compress internal dead silence runs > 260ms down to 135ms for punchy viral documentary delivery
            int maxPauseSamples = (int)(sr * 0.260);
            int targetPauseSamples = (int)(sr * 0.135);
            int win = (int)(sr * 0.010);
            float silenceThresh = 0.0055f;

            if (samples.Length < maxPauseSamples * 2) return samples;

            List<float> outBuf = new List<float>(samples.Length);
            int i = 0;
            double cumulativeRemovedSec = 0.0;
            int wordAdjustCursor = 0;

            while (i < samples.Length)
            {
                int stop = Math.Min(samples.Length, i + win);
                double sumSq = 0;
                for (int j = i; j < stop; j++) sumSq += samples[j] * samples[j];
                double rms = Math.Sqrt(sumSq / Math.Max(1, stop - i));

                if (rms < silenceThresh)
                {
                    int runStart = i;
                    int runEnd = stop;
                    while (runEnd < samples.Length)
                    {
                        int nextStop = Math.Min(samples.Length, runEnd + win);
                        double s2 = 0;
                        for (int j = runEnd; j < nextStop; j++) s2 += samples[j] * samples[j];
                        if (Math.Sqrt(s2 / Math.Max(1, nextStop - runEnd)) >= silenceThresh) break;
                        runEnd = nextStop;
                    }

                    int runLen = runEnd - runStart;
                    if (runLen > maxPauseSamples && runStart > 0 && runEnd < samples.Length)
                    {
                        double pauseOrigEndSec = (double)runEnd / sr;
                        while (wordAdjustCursor < words.Count && words[wordAdjustCursor].Start < pauseOrigEndSec - 0.02)
                        {
                            words[wordAdjustCursor].Start = Math.Max(0.0, words[wordAdjustCursor].Start - cumulativeRemovedSec);
                            words[wordAdjustCursor].End = Math.Max(words[wordAdjustCursor].Start + 0.05, words[wordAdjustCursor].End - cumulativeRemovedSec);
                            wordAdjustCursor++;
                        }

                        for (int k = 0; k < targetPauseSamples; k++)
                            outBuf.Add(samples[runStart + k] * 0.25f);

                        int removed = runLen - targetPauseSamples;
                        cumulativeRemovedSec += (double)removed / sr;
                        i = runEnd;
                        continue;
                    }
                }

                outBuf.Add(samples[i]);
                i++;
            }

            while (wordAdjustCursor < words.Count)
            {
                words[wordAdjustCursor].Start = Math.Max(0.0, words[wordAdjustCursor].Start - cumulativeRemovedSec);
                words[wordAdjustCursor].End = Math.Max(words[wordAdjustCursor].Start + 0.05, words[wordAdjustCursor].End - cumulativeRemovedSec);
                wordAdjustCursor++;
            }

            return outBuf.ToArray();
        }

        public static List<string> TokenizeDisplayWords(string text)
        {
            List<string> list = new List<string>();
            if (string.IsNullOrWhiteSpace(text)) return list;
            string[] parts = Regex.Split(text.Trim(), @"\s+");
            foreach (string p in parts)
            {
                if (!string.IsNullOrWhiteSpace(p)) list.Add(p.Trim());
            }
            return list;
        }

        public static List<WordTiming> BuildSyllableWeightedWords(string segId, List<string> tokens, double segDur)
        {
            List<WordTiming> result = new List<WordTiming>();
            if (tokens == null || tokens.Count == 0) return result;

            double[] speechWeights = new double[tokens.Count];
            double[] pauseAfter = new double[tokens.Count];
            double totalWeight = 0.0;

            for (int i = 0; i < tokens.Count; i++)
            {
                string t = tokens[i];
                int syllables = EstimateSyllables(t);
                double w = 0.35 + syllables * 0.65;
                speechWeights[i] = w;

                double p = 0.0;
                if (i < tokens.Count - 1)
                {
                    if (Regex.IsMatch(t, @"[\.\!\?][""']*$")) p = 0.55;
                    else if (Regex.IsMatch(t, @"[,;:\u2014][""']*$")) p = 0.28;
                }
                pauseAfter[i] = p;
                totalWeight += w + p;
            }

            if (totalWeight <= 0.0) totalWeight = 1.0;
            double cursor = 0.0;
            for (int i = 0; i < tokens.Count; i++)
            {
                double wordDur = segDur * (speechWeights[i] / totalWeight);
                double gapDur = segDur * (pauseAfter[i] / totalWeight);
                double ws = cursor;
                double we = Math.Min(segDur, ws + Math.Max(0.05, wordDur));
                result.Add(new WordTiming
                {
                    Word = tokens[i],
                    Start = ws,
                    End = we,
                    SegmentId = segId
                });
                cursor = we + gapDur;
            }
            return result;
        }

        public static int CountTextSyllables(string text)
        {
            List<string> words = TokenizeDisplayWords(text);
            if (words.Count == 0) return 0;
            int sum = 0;
            for (int i = 0; i < words.Count; i++) sum += EstimateSyllables(words[i]);
            return sum;
        }

        private static int EstimateSyllables(string word)
        {
            if (string.IsNullOrEmpty(word)) return 1;
            string clean = Regex.Replace(word.ToLowerInvariant(), @"[^a-z0-9]", " ");
            string[] subParts = clean.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
            int total = 0;
            foreach (string part in subParts)
            {
                if (Regex.IsMatch(part, @"^\d+$"))
                {
                    total += Math.Max(1, part.Length);
                    continue;
                }
                MatchCollection matches = Regex.Matches(part, @"[aeiouy]+");
                int count = matches.Count;
                if (part.Length > 3 && part.EndsWith("e") && !part.EndsWith("le")) count--;
                total += Math.Max(1, count);
            }
            return Math.Max(1, total);
        }

        public static void ApplyBroadcastVoiceEnhancer(float[] samples, int sr)
        {
            if (samples == null || samples.Length == 0) return;

            // 1. Sub-rumble HPF (68 Hz) + Warm 110 Hz Broadcast Chest Presence + Boxiness Cleanup + 3.5 kHz Clarity Shelf
            BiquadFilter hpf = BiquadFilter.HighPass(sr, 68.0, 0.7071);
            BiquadFilter chestEq = BiquadFilter.PeakingEq(sr, 110.0, 0.85, 3.2);
            BiquadFilter mudCleanup = BiquadFilter.PeakingEq(sr, 380.0, 1.4, -1.3);
            BiquadFilter clarityShelf = BiquadFilter.HighShelf(sr, 3500.0, 0.75, 2.8);

            for (int i = 0; i < samples.Length; i++)
            {
                float x = samples[i];
                x = hpf.Process(x);
                x = chestEq.Process(x);
                x = mudCleanup.Process(x);
                x = clarityShelf.Process(x);
                samples[i] = x;
            }

            // 2. Smooth Soft-Knee Broadcast Compressor
            double attackCoeff = Math.Exp(-1.0 / (0.005 * sr));  // 5ms attack
            double releaseCoeff = Math.Exp(-1.0 / (0.095 * sr)); // 95ms release
            double threshDb = -18.0;
            double ratio = 3.0;
            double kneeDb = 6.0;
            double env = 0.0;

            for (int i = 0; i < samples.Length; i++)
            {
                double absX = Math.Abs(samples[i]);
                if (absX > env)
                    env = attackCoeff * env + (1.0 - attackCoeff) * absX;
                else
                    env = releaseCoeff * env + (1.0 - releaseCoeff) * absX;

                double envDb = 20.0 * Math.Log10(Math.Max(1e-6, env));
                double overDb = envDb - threshDb;
                double gainRedDb = 0.0;

                if (overDb > kneeDb * 0.5)
                {
                    gainRedDb = overDb * (1.0 - 1.0 / ratio);
                }
                else if (overDb > -kneeDb * 0.5)
                {
                    double k = overDb + kneeDb * 0.5;
                    gainRedDb = (1.0 - 1.0 / ratio) * (k * k) / (2.0 * kneeDb);
                }

                double linGain = Math.Pow(10.0, -gainRedDb / 20.0);
                samples[i] = (float)(samples[i] * linGain);
            }

            // 3. Normalize cleanly to -2.5 dBFS (0.749894f) with soft saturation protection
            float targetPeak = 0.749894f; // -2.5 dBFS
            float peak = 0f;
            for (int i = 0; i < samples.Length; i++)
            {
                float a = Math.Abs(samples[i]);
                if (a > peak) peak = a;
            }

            if (peak > 1e-5f)
            {
                float normGain = targetPeak / peak;
                // Cap excessive boost on silence
                if (normGain > 12.0f) normGain = 12.0f;
                for (int i = 0; i < samples.Length; i++)
                {
                    float v = samples[i] * normGain;
                    if (Math.Abs(v) > targetPeak)
                    {
                        v = targetPeak * (float)Math.Tanh(v / targetPeak);
                    }
                    samples[i] = v;
                }
            }
        }

        public static void WriteMono16BitWav(string path, float[] samples, int sampleRate)
        {
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir))
                Directory.CreateDirectory(dir);

            int dataBytes = samples.Length * 2;
            using (FileStream fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.Read))
            using (BinaryWriter bw = new BinaryWriter(fs))
            {
                bw.Write(Encoding.ASCII.GetBytes("RIFF"));
                bw.Write(36 + dataBytes);
                bw.Write(Encoding.ASCII.GetBytes("WAVE"));
                bw.Write(Encoding.ASCII.GetBytes("fmt "));
                bw.Write(16);
                bw.Write((ushort)1);              // PCM
                bw.Write((ushort)1);              // Mono
                bw.Write(sampleRate);             // 48000 Hz
                bw.Write(sampleRate * 2);         // ByteRate
                bw.Write((ushort)2);              // BlockAlign
                bw.Write((ushort)16);             // BitsPerSample
                bw.Write(Encoding.ASCII.GetBytes("data"));
                bw.Write(dataBytes);

                for (int i = 0; i < samples.Length; i++)
                {
                    float clamped = Math.Max(-1f, Math.Min(1f, samples[i]));
                    short pcm = (short)Math.Round(clamped * 32767f);
                    bw.Write(pcm);
                }
            }
        }
    }

    public sealed class KokoroHttpRequest
    {
        public string Method;
        public string Path;
        public byte[] Body;
        private Action<int, string, byte[]> _responder;

        public KokoroHttpRequest(string method, string path, byte[] body, Action<int, string, byte[]> responder)
        {
            Method = method;
            Path = path;
            Body = body ?? new byte[0];
            _responder = responder;
        }

        public void Respond(int statusCode, string contentType, byte[] data)
        {
            if (_responder != null) _responder(statusCode, contentType, data ?? new byte[0]);
        }

        public void RespondText(int statusCode, string contentType, string text)
        {
            Respond(statusCode, contentType, Encoding.UTF8.GetBytes(text ?? ""));
        }
    }

    public sealed class MiniLocalServer : IDisposable
    {
        private HttpListener _httpListener;
        private TcpListener _tcpListener;
        private volatile bool _running;
        private BlockingCollection<KokoroHttpRequest> _queue = new BlockingCollection<KokoroHttpRequest>();
        public int Port { get; private set; }
        public string Mode { get; private set; }

        public MiniLocalServer(int port)
        {
            Port = port;
            _running = true;

            if (HttpListener.IsSupported)
            {
                try
                {
                    _httpListener = new HttpListener();
                    _httpListener.Prefixes.Add("http://127.0.0.1:" + port + "/");
                    _httpListener.Start();
                    Mode = "HttpListener";
                    Thread t = new Thread(HttpAcceptLoop) { IsBackground = true };
                    t.Start();
                    return;
                }
                catch
                {
                    try { if (_httpListener != null) _httpListener.Close(); } catch { }
                    _httpListener = null;
                }
            }

            _tcpListener = new TcpListener(IPAddress.Loopback, port);
            _tcpListener.Start();
            Mode = "TcpListener";
            Thread tcpThread = new Thread(TcpAcceptLoop) { IsBackground = true };
            tcpThread.Start();
        }

        public static int GetFreeLoopbackPort()
        {
            TcpListener probe = new TcpListener(IPAddress.Loopback, 0);
            probe.Start();
            int port = ((IPEndPoint)probe.LocalEndpoint).Port;
            probe.Stop();
            return port;
        }

        public KokoroHttpRequest TryTake(int timeoutMs)
        {
            KokoroHttpRequest req;
            if (_queue.TryTake(out req, timeoutMs)) return req;
            return null;
        }

        private void HttpAcceptLoop()
        {
            while (_running && _httpListener != null && _httpListener.IsListening)
            {
                try
                {
                    HttpListenerContext ctx = _httpListener.GetContext();
                    ThreadPool.QueueUserWorkItem(_ => HandleHttpContext(ctx));
                }
                catch
                {
                    if (!_running) break;
                }
            }
        }

        private void HandleHttpContext(HttpListenerContext ctx)
        {
            try
            {
                byte[] body;
                using (MemoryStream ms = new MemoryStream())
                {
                    if (ctx.Request.HasEntityBody)
                        ctx.Request.InputStream.CopyTo(ms);
                    body = ms.ToArray();
                }

                ManualResetEventSlim done = new ManualResetEventSlim(false);
                KokoroHttpRequest req = new KokoroHttpRequest(
                    ctx.Request.HttpMethod,
                    ctx.Request.Url.AbsolutePath,
                    body,
                    (code, ctype, respBytes) =>
                    {
                        try
                        {
                            ctx.Response.StatusCode = code;
                            ctx.Response.ContentType = ctype;
                            ctx.Response.Headers["Cache-Control"] = "no-store";
                            ctx.Response.ContentLength64 = respBytes.Length;
                            if (respBytes.Length > 0)
                                ctx.Response.OutputStream.Write(respBytes, 0, respBytes.Length);
                            ctx.Response.Close();
                        }
                        catch { }
                        finally { done.Set(); }
                    });
                _queue.Add(req);
                done.Wait(30000);
            }
            catch { }
        }

        private void TcpAcceptLoop()
        {
            while (_running && _tcpListener != null)
            {
                try
                {
                    TcpClient client = _tcpListener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(_ => HandleTcpClient(client));
                }
                catch
                {
                    if (!_running) break;
                }
            }
        }

        private void HandleTcpClient(TcpClient client)
        {
            try
            {
                client.ReceiveTimeout = 30000;
                client.SendTimeout = 30000;
                using (client)
                using (NetworkStream stream = client.GetStream())
                {
                    byte[] headerBuf;
                    byte[] initialBody;
                    if (!ReadHttpHeaders(stream, out headerBuf, out initialBody)) return;

                    string headerText = Encoding.ASCII.GetString(headerBuf);
                    string[] lines = headerText.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                    if (lines.Length == 0) return;

                    string[] reqParts = lines[0].Split(' ');
                    if (reqParts.Length < 2) return;
                    string method = reqParts[0].ToUpperInvariant();
                    string rawTarget = reqParts[1];
                    int qIdx = rawTarget.IndexOf('?');
                    string path = Uri.UnescapeDataString(qIdx >= 0 ? rawTarget.Substring(0, qIdx) : rawTarget);

                    int contentLen = 0;
                    bool isChunked = false;
                    for (int i = 1; i < lines.Length; i++)
                    {
                        int colon = lines[i].IndexOf(':');
                        if (colon <= 0) continue;
                        string hName = lines[i].Substring(0, colon).Trim();
                        string hVal = lines[i].Substring(colon + 1).Trim();
                        if (hName.Equals("Content-Length", StringComparison.OrdinalIgnoreCase))
                            int.TryParse(hVal, out contentLen);
                        else if (hName.Equals("Transfer-Encoding", StringComparison.OrdinalIgnoreCase) &&
                                 hVal.IndexOf("chunked", StringComparison.OrdinalIgnoreCase) >= 0)
                            isChunked = true;
                    }

                    byte[] body = ReadRequestBody(stream, initialBody, contentLen, isChunked);

                    ManualResetEventSlim done = new ManualResetEventSlim(false);
                    KokoroHttpRequest req = new KokoroHttpRequest(
                        method,
                        path,
                        body,
                        (code, ctype, respBytes) =>
                        {
                            try
                            {
                                string statusText = code == 200 ? "OK" : (code == 204 ? "No Content" : "Error");
                                string hdr = "HTTP/1.1 " + code + " " + statusText + "\r\n" +
                                             "Content-Type: " + ctype + "\r\n" +
                                             "Content-Length: " + respBytes.Length + "\r\n" +
                                             "Cache-Control: no-store\r\n" +
                                             "Connection: close\r\n\r\n";
                                byte[] hdrBytes = Encoding.ASCII.GetBytes(hdr);
                                stream.Write(hdrBytes, 0, hdrBytes.Length);
                                if (respBytes.Length > 0)
                                    stream.Write(respBytes, 0, respBytes.Length);
                                stream.Flush();
                            }
                            catch { }
                            finally { done.Set(); }
                        });
                    _queue.Add(req);
                    done.Wait(30000);
                }
            }
            catch { }
        }

        private static bool ReadHttpHeaders(NetworkStream stream, out byte[] headers, out byte[] remainder)
        {
            headers = null;
            remainder = null;
            using (MemoryStream ms = new MemoryStream())
            {
                byte[] buf = new byte[8192];
                while (ms.Length < 65536)
                {
                    int n = stream.Read(buf, 0, buf.Length);
                    if (n <= 0) return false;
                    ms.Write(buf, 0, n);
                    byte[] arr = ms.ToArray();
                    int idx = FindDoubleCrlf(arr);
                    if (idx >= 0)
                    {
                        headers = new byte[idx];
                        Array.Copy(arr, 0, headers, 0, idx);
                        int remStart = idx + 4;
                        int remLen = arr.Length - remStart;
                        remainder = new byte[remLen];
                        if (remLen > 0) Array.Copy(arr, remStart, remainder, 0, remLen);
                        return true;
                    }
                }
            }
            return false;
        }

        private static int FindDoubleCrlf(byte[] data)
        {
            for (int i = 0; i <= data.Length - 4; i++)
            {
                if (data[i] == 13 && data[i + 1] == 10 && data[i + 2] == 13 && data[i + 3] == 10)
                    return i;
            }
            return -1;
        }

        private static byte[] ReadRequestBody(NetworkStream stream, byte[] initial, int contentLength, bool chunked)
        {
            if (chunked)
            {
                using (MemoryStream raw = new MemoryStream())
                {
                    if (initial != null && initial.Length > 0) raw.Write(initial, 0, initial.Length);
                    byte[] buf = new byte[16384];
                    while (true)
                    {
                        byte[] current = raw.ToArray();
                        byte[] decoded;
                        if (TryDecodeChunked(current, out decoded)) return decoded;
                        int n = stream.Read(buf, 0, buf.Length);
                        if (n <= 0) break;
                        raw.Write(buf, 0, n);
                    }
                    return new byte[0];
                }
            }

            if (contentLength <= 0) return new byte[0];
            byte[] result = new byte[contentLength];
            int copied = 0;
            if (initial != null && initial.Length > 0)
            {
                copied = Math.Min(contentLength, initial.Length);
                Array.Copy(initial, 0, result, 0, copied);
            }
            while (copied < contentLength)
            {
                int n = stream.Read(result, copied, contentLength - copied);
                if (n <= 0) break;
                copied += n;
            }
            return result;
        }

        private static bool TryDecodeChunked(byte[] src, out byte[] decoded)
        {
            decoded = null;
            using (MemoryStream dst = new MemoryStream())
            {
                int pos = 0;
                while (true)
                {
                    int lineEnd = -1;
                    for (int i = pos; i <= src.Length - 2; i++)
                    {
                        if (src[i] == 13 && src[i + 1] == 10) { lineEnd = i; break; }
                    }
                    if (lineEnd < 0) return false;
                    string hex = Encoding.ASCII.GetString(src, pos, lineEnd - pos).Split(';')[0].Trim();
                    int chunkSize;
                    if (!int.TryParse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out chunkSize))
                        return false;
                    pos = lineEnd + 2;
                    if (chunkSize == 0)
                    {
                        if (pos + 2 > src.Length) return false;
                        decoded = dst.ToArray();
                        return true;
                    }
                    if (pos + chunkSize + 2 > src.Length) return false;
                    dst.Write(src, pos, chunkSize);
                    pos += chunkSize + 2;
                }
            }
        }

        public void Dispose()
        {
            _running = false;
            try { if (_httpListener != null) { _httpListener.Stop(); _httpListener.Close(); } } catch { }
            try { if (_tcpListener != null) _tcpListener.Stop(); } catch { }
        }
    }
}
'@
    Add-Type -AssemblyName System.Speech
    $speechDllPath = [System.Speech.Synthesis.SpeechSynthesizer].Assembly.Location
    Add-Type -TypeDefinition $csharpSource -ReferencedAssemblies @("System.dll", "System.Core.dll", $speechDllPath)
}

function Invoke-WinRtOneCoreSynthesis {
    param(
        [string[]]$SegmentIds,
        [string[]]$SegmentTexts,
        [string]$PreferredVoice,
        [int]$RateOffset
    )
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType=WindowsRuntime]
    $null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType=WindowsRuntime]

    $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]

    $synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
    try {
        $wantFemale = ($PreferredVoice -match '^(af_|bf_)' -or $PreferredVoice -match 'zira|hazel|female')
        $allVoices = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices
        $chosen = $null

        foreach ($v in $allVoices) {
            if ($PreferredVoice -and $PreferredVoice -notmatch '^(am_|af_|bm_|bf_)' -and $v.DisplayName -match [Regex]::Escape($PreferredVoice)) {
                $chosen = $v
                break
            }
        }
        if (-not $chosen) {
            foreach ($v in $allVoices) {
                if (-not $wantFemale -and $v.DisplayName -match 'Mark') { $chosen = $v; break }
                if ($wantFemale -and $v.DisplayName -match 'Zira') { $chosen = $v; break }
            }
        }
        if (-not $chosen) {
            foreach ($v in $allVoices) {
                if (-not $wantFemale -and $v.Gender.ToString() -eq 'Male') { $chosen = $v; break }
                if ($wantFemale -and $v.Gender.ToString() -eq 'Female') { $chosen = $v; break }
            }
        }
        if ($chosen) {
            $synth.Voice = $chosen
        }

        try {
            $synth.Options.IncludeWordBoundaryMetadata = $true
        } catch { }
        try {
            $clampedRate = [Math]::Max(-5, [Math]::Min(5, $RateOffset))
            $synth.Options.SpeakingRate = [Math]::Pow(1.09, $clampedRate)
        } catch { }

        $rawList = New-Object 'System.Collections.Generic.List[CineFrame.Voiceover.RawSegmentInput]'

        for ($i = 0; $i -lt $SegmentIds.Count; $i++) {
            $segId = $SegmentIds[$i]
            $segText = $SegmentTexts[$i]

            $synthOp = $synth.SynthesizeTextToStreamAsync($segText)
            $synthTask = $asTaskGeneric.MakeGenericMethod([Windows.Media.SpeechSynthesis.SpeechSynthesisStream]).Invoke($null, @($synthOp))
            $synthTask.Wait(-1) | Out-Null
            $stream = $synthTask.Result

            $rawSeg = New-Object CineFrame.Voiceover.RawSegmentInput
            $rawSeg.Id = $segId
            $rawSeg.Text = $segText

            foreach ($track in $stream.TimedMetadataTracks) {
                foreach ($cue in $track.Cues) {
                    $wText = ([string]$cue.Text).Trim()
                    if ($wText.Length -gt 0) {
                        $wt = New-Object CineFrame.Voiceover.WordTiming
                        $wt.Word = $wText
                        $wt.Start = [double]$cue.StartTime.TotalSeconds
                        $wt.End = [double]$cue.StartTime.TotalSeconds
                        $wt.SegmentId = $segId
                        $rawSeg.RawWords.Add($wt)
                    }
                }
            }

            $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
            $loadOp = $reader.LoadAsync([uint32]$stream.Size)
            $loadTask = $asTaskGeneric.MakeGenericMethod([uint32]).Invoke($null, @($loadOp))
            $loadTask.Wait(-1) | Out-Null
            $byteCount = $loadTask.Result
            $wavBytes = New-Object byte[] $byteCount
            $reader.ReadBytes($wavBytes)
            $rawSeg.WavBytes = $wavBytes

            $reader.Dispose()
            $stream.Dispose()
            $rawList.Add($rawSeg)
        }

        return @{
            Voice = $synth.Voice.DisplayName
            Segments = $rawList
        }
    } finally {
        $synth.Dispose()
    }
}

function Invoke-KokoroTier1 {
    param(
        [object[]]$Segments,
        [string]$PreferredVoice,
        [int]$RateOffset,
        [int]$DefaultBreathMs,
        [string]$OutputWavPath
    )
    $browserExe = Find-BrowserExecutable
    if (-not $browserExe) {
        throw "Chrome/Edge executable not found for Tier 1 Kokoro synthesis."
    }

    $kokoroVoice = $PreferredVoice
    if (-not $kokoroVoice -or $kokoroVoice -notmatch '^(am_|af_|bm_|bf_)') {
        if ($kokoroVoice -match 'zira|female|heart|bella') {
            $kokoroVoice = "af_heart"
        } else {
            $kokoroVoice = "am_adam"
        }
    }

    $speed = [Math]::Round([Math]::Max(0.65, [Math]::Min(1.55, [Math]::Pow(1.08, $RateOffset))), 3)
    $segPayloads = New-Object System.Collections.Generic.List[object]
    for ($si = 0; $si -lt $Segments.Count; $si++) {
        $s = $Segments[$si]
        $prevText = if ($si -gt 0) { [string]$Segments[$si - 1].text } else { "" }
        $nextText = if ($si -lt ($Segments.Count - 1)) { [string]$Segments[$si + 1].text } else { "" }
        $bMs = $DefaultBreathMs
        if ($s.PSObject.Properties["breathAfterMs"] -and $null -ne $s.breathAfterMs) {
            $bMs = [int]$s.breathAfterMs
        }
        $segPayloads.Add([ordered]@{
            id            = [string]$s.id
            text          = [string]$s.text
            previous_text = $prevText
            next_text     = $nextText
            breathAfterMs = [Math]::Max(120, [Math]::Min(1200, $bMs))
        })
    }
    $jobPayload = [ordered]@{
        voice           = $kokoroVoice
        speed           = $speed
        interBeatAirMs  = $DefaultBreathMs
        segments        = $segPayloads.ToArray()
    } | ConvertTo-Json -Depth 10

    $kokoroHtml = @'
<!doctype html>
<html>
<head><meta charset="utf-8"><title>CineFrame Kokoro Synthesizer</title></head>
<body>
<script type="module">
const postJson = (url, obj) => fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(obj)
}).catch(() => {});

window.addEventListener('error', (e) => {
  postJson('/api/error', { message: e.message || 'Script error loading Kokoro' });
});
window.addEventListener('unhandledrejection', (e) => {
  const msg = e.reason ? (e.reason.message || String(e.reason)) : 'Unhandled rejection';
  postJson('/api/error', { message: msg });
});

function resample48k(input, srcRate) {
  const dstRate = 48000;
  if (srcRate === dstRate) return Float32Array.from(input);
  const outLen = Math.max(1, Math.round(input.length * dstRate / srcRate));
  const out = new Float32Array(outLen);
  const ratio = srcRate / dstRate;
  const maxIdx = input.length - 1;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[Math.min(idx, maxIdx)];
    const b = input[Math.min(idx + 1, maxIdx)];
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function trimSilence45dB(samples, sr) {
  const thresh = 0.0056234; // -45 dBFS
  const win = Math.max(1, Math.floor(sr * 0.008));
  let first = -1, last = -1;
  for (let i = 0; i < samples.length; i += Math.floor(win / 2)) {
    const end = Math.min(samples.length, i + win);
    let sum = 0;
    for (let j = i; j < end; j++) sum += samples[j] * samples[j];
    const rms = Math.sqrt(sum / Math.max(1, end - i));
    if (rms > thresh) {
      if (first < 0) first = i;
      last = end;
    }
  }
  if (first < 0) return samples.slice(0, Math.min(samples.length, Math.floor(sr * 0.2)));
  const start = Math.max(0, first - Math.floor(sr * 0.018));
  const stop = Math.min(samples.length, last + Math.floor(sr * 0.025));
  const out = samples.slice(start, stop);
  // Enforce hard 30ms segment boundary fades: afade=t=in:st=0:d=0.03,afade=t=out:st={dur-0.03}:d=0.03
  const fade = Math.min(Math.floor(out.length / 2), Math.floor(sr * 0.030));
  for (let i = 0; i < fade; i++) {
    const g = 0.5 * (1 - Math.cos(Math.PI * i / Math.max(1, fade)));
    out[i] *= g;
    out[out.length - 1 - i] *= g;
  }
  return out;
}

function countSyllables(word) {
  const clean = word.toLowerCase().replace(/[^a-z0-9]/g, ' ');
  const parts = clean.split(/\s+/).filter(Boolean);
  if (!parts.length) return 1;
  let total = 0;
  for (const p of parts) {
    if (/^\d+$/.test(p)) { total += Math.max(1, p.length); continue; }
    const m = p.match(/[aeiouy]+/g);
    let c = m ? m.length : 1;
    if (p.length > 3 && p.endsWith('e') && !p.endsWith('le')) c--;
    total += Math.max(1, c);
  }
  return Math.max(1, total);
}

function buildSegmentWords(segId, text, segStart, segEnd) {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  const dur = Math.max(0.08, segEnd - segStart);
  const weights = [];
  const pauses = [];
  let sum = 0;
  for (let i = 0; i < tokens.length; i++) {
    const w = 0.35 + countSyllables(tokens[i]) * 0.65;
    let p = 0;
    if (i < tokens.length - 1) {
      if (/[\.\!\?]["']*$/.test(tokens[i])) p = 0.55;
      else if (/[,;:\u2014]["']*$/.test(tokens[i])) p = 0.28;
    }
    weights.push(w);
    pauses.push(p);
    sum += w + p;
  }
  const words = [];
  let cursor = segStart;
  for (let i = 0; i < tokens.length; i++) {
    const wd = dur * (weights[i] / (sum || 1));
    const gd = dur * (pauses[i] / (sum || 1));
    const ws = Number(cursor.toFixed(3));
    const we = Number(Math.min(segEnd, cursor + Math.max(0.05, wd)).toFixed(3));
    words.push({ word: tokens[i], start: ws, end: Math.max(we, Number((ws + 0.05).toFixed(3))), segmentId: segId });
    cursor += wd + gd;
  }
  return words;
}

function encodeWav48kMono(samples) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  const gain = peak > 1e-5 ? (0.749894 / peak) : 1.0; // -2.5 dBFS
  const dataBytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 48000, true);
  view.setUint32(28, 96000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  let off = 44;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i] * gain));
    view.setInt16(off, Math.round(v * 32767), true);
    off += 2;
  }
  return buf;
}

async function run() {
  try {
    await postJson('/api/status', { message: 'Importing kokoro-js@1.2.0 from CDN...' });
    const mod = await import('https://cdn.jsdelivr.net/npm/kokoro-js@1.2.0/+esm');
    const KokoroTTS = mod.KokoroTTS;
    const job = await (await fetch('/api/job')).json();

    let tts = null;
    let backendLabel = 'CPU SIMD WASM q8';
    await postJson('/api/status', { message: 'Loading Kokoro-82M ONNX (deterministic CPU SIMD WASM q8)...' });
    tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8', device: 'wasm' });

    let selectedVoice = job.voice || 'bm_fable';
    if (tts && tts.voices && !tts.voices[selectedVoice]) {
      const fallbacks = ['bm_fable', 'am_fenrir', 'am_puck', 'am_michael', 'af_heart', 'bm_george'];
      selectedVoice = fallbacks.find((v) => tts.voices[v]) || Object.keys(tts.voices)[0] || 'am_adam';
    }
    await postJson('/api/status', { message: `Ready (${backendLabel}) using voice '${selectedVoice}' @ speed ${job.speed}x (inter-beat air ${job.interBeatAirMs || 420}ms, 30ms fades)` });

    const sr = 48000;
    const leadSamples = Math.round(0.10 * sr);
    const defaultBreathMs = Number(job.interBeatAirMs) || 420;
    const tailSamples = Math.round(0.18 * sr);

    const chunks = [new Float32Array(leadSamples)];
    let totalSamples = leadSamples;
    const outSegments = [];
    const outWords = [];

    for (let i = 0; i < job.segments.length; i++) {
      const seg = job.segments[i];
      await postJson('/api/status', { message: `Synthesizing [${i + 1}/${job.segments.length}] ${seg.id}...` });
      const raw = await tts.generate(seg.text, { voice: selectedVoice, speed: job.speed });
      let sq = 0, validCnt = 0;
      for (let k = 0; k < raw.audio.length; k++) {
        const v = raw.audio[k];
        if (!Number.isFinite(v)) { raw.audio[k] = 0; }
        else { sq += v * v; validCnt++; }
      }
      const segRms = Math.sqrt(sq / Math.max(1, validCnt));
      if (segRms < 0.004) {
        throw new Error(`Kokoro segment '${seg.id}' produced near-silent audio (RMS=${segRms.toFixed(6)})`);
      }
      const mono48 = resample48k(raw.audio, raw.sampling_rate || 24000);
      const trimmed = trimSilence45dB(mono48, sr);

      const segStart = Number((totalSamples / sr).toFixed(3));
      chunks.push(trimmed);
      totalSamples += trimmed.length;
      const segEnd = Number((totalSamples / sr).toFixed(3));
      const segDur = Math.max(0.06, segEnd - segStart);
      const breathMs = (i < job.segments.length - 1) ? (Number(seg.breathAfterMs) || defaultBreathMs) : 0;

      outSegments.push({
        id: seg.id,
        text: seg.text,
        start: segStart,
        end: segEnd,
        breath_after_ms: breathMs,
        boundary_fade_filter: `afade=t=in:st=0:d=0.0300,afade=t=out:st=${Math.max(0, segDur - 0.03).toFixed(4)}:d=0.0300`
      });
      outWords.push(...buildSegmentWords(seg.id, seg.text, segStart, segEnd));

      if (i < job.segments.length - 1) {
        const bSamples = Math.round((breathMs / 1000) * sr);
        chunks.push(new Float32Array(bSamples));
        totalSamples += bSamples;
      }
    }

    chunks.push(new Float32Array(tailSamples));
    totalSamples += tailSamples;

    const fullAudio = new Float32Array(totalSamples);
    let offset = 0;
    for (const c of chunks) {
      fullAudio.set(c, offset);
      offset += c.length;
    }

    const wavBuffer = encodeWav48kMono(fullAudio);
    await fetch('/api/wav', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: wavBuffer
    });

    const duration = Number((totalSamples / sr).toFixed(3));
    await postJson('/api/done', {
      duration,
      totalDuration: duration,
      sampleRate: 48000,
      engine: 'kokoro-82m',
      voice: selectedVoice,
      segments: outSegments,
      words: outWords
    });
  } catch (err) {
    await postJson('/api/error', { message: err && err.message ? err.message : String(err) });
  }
}
run();
</script>
</body>
</html>
'@

    $port = [CineFrame.Voiceover.MiniLocalServer]::GetFreeLoopbackPort()
    $server = New-Object CineFrame.Voiceover.MiniLocalServer($port)
    $persistentCacheProfile = Join-Path $env:LOCALAPPDATA "CineFrame\kokoro-webgpu-cache"
    New-Item -ItemType Directory -Path $persistentCacheProfile -Force | Out-Null
    $proc = $null

    try {
        $chromeArgs = @(
            "--headless=new",
            "--no-sandbox",
            "--enable-unsafe-webgpu",
            "--user-data-dir=`"$persistentCacheProfile`"",
            "--no-first-run",
            "--no-default-browser-check",
            "--mute-audio",
            "--disable-background-timer-throttling",
            "http://127.0.0.1:$port/kokoro.html"
        )

        Write-Host "[Voiceover] Tier 1 Kokoro-82M starting via headless browser on port $port ($($server.Mode))..." -ForegroundColor Cyan
        $proc = Start-Process -FilePath $browserExe -ArgumentList $chromeArgs -PassThru

        $receivedWav = $null
        $receivedManifest = $null
        $kokoroError = $null
        $sw = [System.Diagnostics.Stopwatch]::StartNew()

        while ($sw.Elapsed.TotalSeconds -lt 360.0) {
            $req = $server.TryTake(400)
            if ($null -ne $req) {
                if ($req.Method -eq "GET" -and $req.Path -eq "/kokoro.html") {
                    $req.RespondText(200, "text/html; charset=utf-8", $kokoroHtml)
                } elseif ($req.Method -eq "GET" -and $req.Path -eq "/api/job") {
                    $req.RespondText(200, "application/json; charset=utf-8", $jobPayload)
                } elseif ($req.Path -eq "/favicon.ico") {
                    $req.Respond(204, "image/x-icon", [byte[]]@())
                } elseif ($req.Method -eq "POST" -and $req.Path -eq "/api/status") {
                    $msgJson = [System.Text.Encoding]::UTF8.GetString($req.Body) | ConvertFrom-Json
                    Write-Host "  [Kokoro] $($msgJson.message)" -ForegroundColor DarkCyan
                    $req.RespondText(200, "application/json; charset=utf-8", '{"ok":true}')
                } elseif ($req.Method -eq "POST" -and $req.Path -eq "/api/wav") {
                    $receivedWav = $req.Body
                    $req.RespondText(200, "application/json; charset=utf-8", '{"ok":true}')
                } elseif ($req.Method -eq "POST" -and $req.Path -eq "/api/done") {
                    $manifestText = [System.Text.Encoding]::UTF8.GetString($req.Body)
                    $receivedManifest = $manifestText | ConvertFrom-Json
                    $req.RespondText(200, "application/json; charset=utf-8", '{"ok":true}')
                    break
                } elseif ($req.Method -eq "POST" -and $req.Path -eq "/api/error") {
                    $errObj = [System.Text.Encoding]::UTF8.GetString($req.Body) | ConvertFrom-Json
                    $kokoroError = [string]$errObj.message
                    $req.RespondText(200, "application/json; charset=utf-8", '{"ok":true}')
                    break
                } else {
                    $req.RespondText(404, "text/plain; charset=utf-8", "Not found")
                }
            } elseif ($proc -and $proc.HasExited -and $null -eq $receivedManifest) {
                $kokoroError = "Headless browser exited prematurely (code $($proc.ExitCode))."
                break
            }
        }

        if ($kokoroError) {
            throw "Kokoro synthesis failed: $kokoroError"
        }
        if ($null -eq $receivedWav -or $receivedWav.Length -lt 100 -or $null -eq $receivedManifest) {
            throw "Kokoro synthesis timed out after 360s or returned empty audio."
        }

        [System.IO.File]::WriteAllBytes($OutputWavPath, $receivedWav)
        return $receivedManifest
    } finally {
        $server.Dispose()
        if ($proc -and -not $proc.HasExited) {
            Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
        }
        Start-Sleep -Milliseconds 250
    }
}

# --- Main Execution ---
$ProjectDir = Resolve-FullProjectPath -InputPath $ProjectDir
$scriptJsonPath = Join-Path $ProjectDir "script.json"
if (-not (Test-Path -LiteralPath $scriptJsonPath)) {
    throw "script.json not found at: $scriptJsonPath"
}

$scriptRaw = [System.IO.File]::ReadAllText($scriptJsonPath, [System.Text.Encoding]::UTF8)
$scriptObj = $scriptRaw | ConvertFrom-Json

$segments = @($scriptObj.segments)
if ($segments.Count -eq 0) {
    throw "script.json contains no segments."
}

$preferredVoice = "am_adam"
if ($scriptObj.PSObject.Properties["voice"] -and -not [string]::IsNullOrWhiteSpace([string]$scriptObj.voice)) {
    $preferredVoice = ([string]$scriptObj.voice).Trim()
}

$audioDir = Join-Path $ProjectDir "audio"
if (-not (Test-Path -LiteralPath $audioDir)) {
    New-Item -ItemType Directory -Path $audioDir -Force | Out-Null
}

$voiceoverWavPath = Join-Path $audioDir "voiceover.wav"
$manifestJsonPath = Join-Path $audioDir "manifest.json"
$captionsSrtPath  = Join-Path $audioDir "captions.srt"

$providerNorm = ($Provider.Trim()).ToLowerInvariant()
if ($providerNorm -notin @("auto", "kokoro", "elevenlabs", "fish", "sapi")) {
    throw "Unsupported -Provider '$Provider'. Valid values: auto, kokoro, elevenlabs, fish, sapi."
}

# Resolve configurable inter-beat breath/reveal air (default 420ms within 300-600ms broadcast sweet spot)
$resolvedBreathMs = 420
if ($InterBeatAirMs -gt 0) {
    $resolvedBreathMs = $InterBeatAirMs
} elseif ($scriptObj.PSObject.Properties["interBeatAirMs"] -and $null -ne $scriptObj.interBeatAirMs) {
    $resolvedBreathMs = [int]$scriptObj.interBeatAirMs
}
$resolvedBreathMs = [Math]::Max(120, [Math]::Min(1200, $resolvedBreathMs))

[double[]]$perSegBreathSec = New-Object double[] $segments.Count
for ($bi = 0; $bi -lt $segments.Count; $bi++) {
    $segBMs = $resolvedBreathMs
    if ($segments[$bi].PSObject.Properties["breathAfterMs"] -and $null -ne $segments[$bi].breathAfterMs) {
        $segBMs = [Math]::Max(120, [Math]::Min(1200, [int]$segments[$bi].breathAfterMs))
    }
    $perSegBreathSec[$bi] = [Math]::Round($segBMs / 1000.0, 3)
}

function Test-RealPythonAvailable {
    param([string]$ExePath)
    if (-not $ExePath) { return $false }
    try {
        $out = & $ExePath --version 2>&1
        return ($LASTEXITCODE -eq 0 -and ("$out" -match 'Python\s+3'))
    } catch {
        return $false
    }
}

function Invoke-ElevenLabsProsodyChained {
    param(
        [object[]]$Segments,
        [string]$VoiceId,
        [string]$ApiKey,
        [double[]]$BreathSecArr,
        [string]$OutputWavPath
    )
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $rawSegments = New-Object 'System.Collections.Generic.List[CineFrame.Voiceover.RawSegmentInput]'
    $modelId = if ($env:ELEVENLABS_MODEL_ID) { $env:ELEVENLABS_MODEL_ID } else { "eleven_multilingual_v2" }
    $uri = "https://api.elevenlabs.io/v1/text-to-speech/$VoiceId/with-timestamps?output_format=pcm_44100"

    for ($i = 0; $i -lt $Segments.Count; $i++) {
        $seg = $Segments[$i]
        $prevText = if ($i -gt 0) { ([string]$Segments[$i - 1].text).Trim() } else { "" }
        $nextText = if ($i -lt ($Segments.Count - 1)) { ([string]$Segments[$i + 1].text).Trim() } else { "" }

        $reqObj = [ordered]@{
            text     = ([string]$seg.text).Trim()
            model_id = $modelId
        }
        if ($prevText.Length -gt 0) { $reqObj["previous_text"] = $prevText }
        if ($nextText.Length -gt 0) { $reqObj["next_text"] = $nextText }

        $jsonBytes = [System.Text.Encoding]::UTF8.GetBytes(($reqObj | ConvertTo-Json -Depth 6))
        $webReq = [System.Net.HttpWebRequest]::Create($uri)
        $webReq.Method = "POST"
        $webReq.ContentType = "application/json; charset=utf-8"
        $webReq.Headers.Add("xi-api-key", $ApiKey)
        $webReq.Timeout = 90000
        $reqStream = $webReq.GetRequestStream()
        $reqStream.Write($jsonBytes, 0, $jsonBytes.Length)
        $reqStream.Close()

        $resp = $webReq.GetResponse()
        $reader = New-Object System.IO.StreamReader($resp.GetResponseStream(), [System.Text.Encoding]::UTF8)
        $respBody = $reader.ReadToEnd()
        $reader.Close()
        $resp.Close()

        $parsed = $respBody | ConvertFrom-Json
        $pcmBytes = [Convert]::FromBase64String([string]$parsed.audio_base64)

        # Wrap 44.1kHz s16le PCM into standard RIFF WAV header for BroadcastVoiceProcessor (30ms fades + 48kHz master)
        $ms = New-Object System.IO.MemoryStream
        $bw = New-Object System.IO.BinaryWriter($ms)
        $bw.Write([System.Text.Encoding]::ASCII.GetBytes("RIFF"))
        $bw.Write([int](36 + $pcmBytes.Length))
        $bw.Write([System.Text.Encoding]::ASCII.GetBytes("WAVEfmt "))
        $bw.Write([int]16)
        $bw.Write([uint16]1)
        $bw.Write([uint16]1)
        $bw.Write([int]44100)
        $bw.Write([int]88200)
        $bw.Write([uint16]2)
        $bw.Write([uint16]16)
        $bw.Write([System.Text.Encoding]::ASCII.GetBytes("data"))
        $bw.Write([int]$pcmBytes.Length)
        $bw.Write($pcmBytes)
        $bw.Flush()

        $rawIn = New-Object CineFrame.Voiceover.RawSegmentInput
        $rawIn.Id = [string]$seg.id
        $rawIn.Text = [string]$seg.text
        $rawIn.WavBytes = $ms.ToArray()
        $bw.Close()

        if ($parsed.PSObject.Properties["alignment"] -and $parsed.alignment) {
            $chars = @($parsed.alignment.characters)
            $starts = @($parsed.alignment.character_start_times_seconds)
            $ends = @($parsed.alignment.character_end_times_seconds)
            $curWord = ""
            $wStart = -1.0
            $wEnd = 0.0
            for ($ci = 0; $ci -lt $chars.Count; $ci++) {
                $ch = [string]$chars[$ci]
                if ([string]::IsNullOrWhiteSpace($ch)) {
                    if ($curWord.Length -gt 0) {
                        $wt = New-Object CineFrame.Voiceover.WordTiming
                        $wt.Word = $curWord
                        $wt.Start = $wStart
                        $wt.End = $wEnd
                        $wt.SegmentId = [string]$seg.id
                        $rawIn.RawWords.Add($wt)
                        $curWord = ""
                        $wStart = -1.0
                    }
                } else {
                    if ($wStart -lt 0) { $wStart = [double]$starts[$ci] }
                    $wEnd = [double]$ends[$ci]
                    $curWord += $ch
                }
            }
            if ($curWord.Length -gt 0) {
                $wt = New-Object CineFrame.Voiceover.WordTiming
                $wt.Word = $curWord
                $wt.Start = $wStart
                $wt.End = $wEnd
                $wt.SegmentId = [string]$seg.id
                $rawIn.RawWords.Add($wt)
            }
        }
        $rawSegments.Add($rawIn)
    }

    return [CineFrame.Voiceover.BroadcastVoiceProcessor]::ProcessAndWriteMasterVoiceover(
        $rawSegments,
        $OutputWavPath,
        "elevenlabs-prosody-chained",
        $VoiceId,
        ($resolvedBreathMs / 1000.0),
        $BreathSecArr
    )
}

# Optional Python + WhisperX Forced Alignment delegator when cloud providers or WhisperX CLI is requested
$whisperXScript = Join-Path $PSScriptRoot "tts_align_whisperx.py"
$pyCmd = Get-Command python -ErrorAction SilentlyContinue
$hasRealPython = ($pyCmd -and (Test-RealPythonAvailable -ExePath $pyCmd.Source))

if ($providerNorm -eq "elevenlabs" -and $env:ELEVENLABS_API_KEY -and -not $hasRealPython) {
    $elVoice = if ($env:ELEVENLABS_VOICE_ID) { $env:ELEVENLABS_VOICE_ID } elseif ($scriptObj.PSObject.Properties["elevenlabsVoiceId"]) { [string]$scriptObj.elevenlabsVoiceId } else { "pNInz6obpgDQGcFmaJgB" }
    Write-Host "[Voiceover] Synthesizing via ElevenLabs /with-timestamps + prosody chaining (previous_text / next_text)..." -ForegroundColor Cyan
    $elMaster = Invoke-ElevenLabsProsodyChained -Segments $segments -VoiceId $elVoice -ApiKey $env:ELEVENLABS_API_KEY -BreathSecArr $perSegBreathSec -OutputWavPath $voiceoverWavPath
    $manifestObj = [PSCustomObject]@{
        duration      = [double]$elMaster.Duration
        totalDuration = [double]$elMaster.Duration
        sampleRate    = [int]$elMaster.SampleRate
        engine        = [string]$elMaster.Engine
        voice         = [string]$elMaster.Voice
        segments      = @(foreach ($st in $elMaster.Segments) { [PSCustomObject]@{ id = $st.Id; text = $st.Text; start = $st.Start; end = $st.End } })
        words         = @(foreach ($wt in $elMaster.Words) { [PSCustomObject]@{ word = $wt.Word; start = $wt.Start; end = $wt.End; segmentId = $wt.SegmentId } })
    }
} elseif ($providerNorm -in @("elevenlabs", "fish")) {
    if ($hasRealPython -and (Test-Path -LiteralPath $whisperXScript)) {
        Write-Host "[Voiceover] Delegating pluggable cloud provider '$providerNorm' + prosody chaining to tts_align_whisperx.py..." -ForegroundColor Cyan
        & $pyCmd.Source $whisperXScript --project $ProjectDir --provider $providerNorm --breath-ms $resolvedBreathMs
        if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $manifestJsonPath)) {
            exit 0
        }
    }
    throw "Cloud provider '$providerNorm' requires API key (ELEVENLABS_API_KEY or FISH_API_KEY; Fish also requires Python + WhisperX). Use -Provider auto, -Provider kokoro, or -Provider sapi for local zero-key synthesis."
}

if ($null -eq $manifestObj -and ($providerNorm -eq "auto" -or $providerNorm -eq "kokoro")) {
    try {
        $manifestObj = Invoke-KokoroTier1 -Segments $segments -PreferredVoice $preferredVoice -RateOffset $Rate -DefaultBreathMs $resolvedBreathMs -OutputWavPath $voiceoverWavPath
        Write-Host "[Voiceover] Tier 1 Kokoro-82M synthesis succeeded ($($manifestObj.duration)s)." -ForegroundColor Green
    } catch {
        Write-Host "[Voiceover] Tier 1 Kokoro unavailable ($($_.Exception.Message)). Falling back cleanly to Tier 2 Broadcast Speech Engine..." -ForegroundColor Yellow
        $manifestObj = $null
    }
}

if ($null -eq $manifestObj) {
    [string[]]$segIds = @($segments | ForEach-Object { [string]$_.id })
    [string[]]$segTexts = @($segments | ForEach-Object { [string]$_.text })

    $rawSegments = $null
    $resolvedVoice = ""
    $engineLabel = "sapi-broadcast"

    try {
        Write-Host "[Voiceover] Running Tier 2 .NET SpeechSynthesizer + SpeakProgress word tracker..." -ForegroundColor Cyan
        $rawSegments = [CineFrame.Voiceover.BroadcastVoiceProcessor]::SynthesizeWithSystemSpeech(
            $segIds,
            $segTexts,
            $preferredVoice,
            $Rate,
            [ref]$resolvedVoice
        )
    } catch {
        Write-Host "[Voiceover] Classic SAPI5 registry inaccessible ($($_.Exception.Message)); engaging Windows OneCore SpeechSynthesizer..." -ForegroundColor DarkYellow
        $winRtOut = Invoke-WinRtOneCoreSynthesis -SegmentIds $segIds -SegmentTexts $segTexts -PreferredVoice $preferredVoice -RateOffset $Rate
        $rawSegments = $winRtOut.Segments
        $resolvedVoice = $winRtOut.Voice
        $engineLabel = "sapi-onecore-broadcast"
    }

    $masterRes = [CineFrame.Voiceover.BroadcastVoiceProcessor]::ProcessAndWriteMasterVoiceover(
        $rawSegments,
        $voiceoverWavPath,
        $engineLabel,
        $resolvedVoice,
        ($resolvedBreathMs / 1000.0),
        $perSegBreathSec
    )

    $manifestObj = [PSCustomObject]@{
        duration      = [double]$masterRes.Duration
        totalDuration = [double]$masterRes.Duration
        sampleRate    = [int]$masterRes.SampleRate
        engine        = [string]$masterRes.Engine
        voice         = [string]$masterRes.Voice
        segments      = @(
            foreach ($st in $masterRes.Segments) {
                [PSCustomObject]@{
                    id    = [string]$st.Id
                    text  = [string]$st.Text
                    start = [double]$st.Start
                    end   = [double]$st.End
                }
            }
        )
        words         = @(
            foreach ($wt in $masterRes.Words) {
                [PSCustomObject]@{
                    word      = [string]$wt.Word
                    start     = [double]$wt.Start
                    end       = [double]$wt.End
                    segmentId = [string]$wt.SegmentId
                }
            }
        )
    }
}

# Annotate every beat with prosody context, 30ms boundary fade metadata, inter-beat breath air, and syllables_per_second (no time-stretching)
$inv = [System.Globalization.CultureInfo]::InvariantCulture
$enrichedSegments = New-Object System.Collections.Generic.List[object]
$rawOutSegs = @($manifestObj.segments)

Write-Host ""
Write-Host "[CineFrame Pacing Audit — Syllables/Sec & Boundary Fades (No Speed Stretching)]" -ForegroundColor Cyan
for ($si = 0; $si -lt $rawOutSegs.Count; $si++) {
    $sNode = $rawOutSegs[$si]
    $sText = [string]$sNode.text
    $sStart = [double]$sNode.start
    $sEnd = [double]$sNode.end
    $sDur = [Math]::Max(0.05, $sEnd - $sStart)
    $sylCount = [CineFrame.Voiceover.BroadcastVoiceProcessor]::CountTextSyllables($sText)
    $sps = [Math]::Round($sylCount / $sDur, 2)
    $pacingFlag = if ($sps -gt 6.2) { "rushed" } elseif ($sps -lt 2.8) { "dragging" } else { "optimal" }

    $prevSegId = if ($si -gt 0) { [string]$rawOutSegs[$si - 1].id } else { $null }
    $nextSegId = if ($si -lt ($rawOutSegs.Count - 1)) { [string]$rawOutSegs[$si + 1].id } else { $null }
    $prevSegTxt = if ($si -gt 0) { [string]$rawOutSegs[$si - 1].text } else { $null }
    $nextSegTxt = if ($si -lt ($rawOutSegs.Count - 1)) { [string]$rawOutSegs[$si + 1].text } else { $null }
    $breathMsAfter = if ($si -lt ($rawOutSegs.Count - 1)) { [int][Math]::Round($perSegBreathSec[$si] * 1000) } else { 0 }
    $fadeOutStart = [Math]::Max(0.0, $sDur - 0.03)
    $afadeSpec = [string]::Format($inv, "afade=t=in:st=0:d=0.0300,afade=t=out:st={0:F4}:d=0.0300", $fadeOutStart)

    $flagColor = if ($pacingFlag -eq "optimal") { "Green" } else { "Yellow" }
    Write-Host ([string]::Format($inv, "  [{0,-18}] {1,5:F2}s | {2,3} syl | {3,4:F2} syl/s ({4,-8}) | air={5,3}ms | 30ms fades",
        [string]$sNode.id, $sDur, $sylCount, $sps, $pacingFlag.ToUpperInvariant(), $breathMsAfter)) -ForegroundColor $flagColor

    $enrichedSegments.Add([ordered]@{
        id                   = [string]$sNode.id
        text                 = $sText
        start                = [double]$sStart
        end                  = [double]$sEnd
        syllable_count       = [int]$sylCount
        syllables_per_second = [double]$sps
        pacing_flag          = $pacingFlag
        breath_after_ms      = [int]$breathMsAfter
        boundary_fade_filter = $afadeSpec
        prosody_context      = [ordered]@{
            chained          = ([string]$manifestObj.engine -match 'elevenlabs|fish')
            previous_segment = $prevSegId
            next_segment     = $nextSegId
            previous_text    = $prevSegTxt
            next_text        = $nextSegTxt
        }
    })
}

$finalManifestOrdered = [ordered]@{
    duration        = [double]$manifestObj.duration
    totalDuration   = [double]$manifestObj.totalDuration
    sampleRate      = [int]$manifestObj.sampleRate
    engine          = [string]$manifestObj.engine
    voice           = [string]$manifestObj.voice
    interBeatAirMs  = [int]$resolvedBreathMs
    segmentFadeMs   = 30
    prosodyChained  = ([string]$manifestObj.engine -match 'elevenlabs|fish')
    segments        = $enrichedSegments.ToArray()
    words           = @(
        foreach ($wt in @($manifestObj.words)) {
            [ordered]@{
                word      = [string]$wt.word
                start     = [double]$wt.start
                end       = [double]$wt.end
                segmentId = [string]$wt.segmentId
            }
        }
    )
}
$manifestJsonText = $finalManifestOrdered | ConvertTo-Json -Depth 12
Write-Utf8NoBom -FilePath $manifestJsonPath -Content $manifestJsonText
$manifestObj = $manifestJsonText | ConvertFrom-Json

$srtText = Build-ViralCaptionsSrt -Words @($manifestObj.words)
Write-Utf8NoBom -FilePath $captionsSrtPath -Content $srtText

$wavInfo = Get-Item -LiteralPath $voiceoverWavPath
Write-Host ""
Write-Host "[CineFrame Voiceover Complete]" -ForegroundColor Green
Write-Host ("  Engine   : {0} ({1})" -f $manifestObj.engine, $manifestObj.voice)
Write-Host ("  Duration : {0:F2}s @ {1} Hz (16-bit PCM)" -f [double]$manifestObj.duration, $manifestObj.sampleRate)
Write-Host ("  Segments : {0} | Tracked Words: {1}" -f @($manifestObj.segments).Count, @($manifestObj.words).Count)
Write-Host ("  WAV File : {0} ({1:N0} KB)" -f $voiceoverWavPath, ($wavInfo.Length / 1KB))
Write-Host ("  Manifest : {0}" -f $manifestJsonPath)
Write-Host ("  Captions : {0}" -f $captionsSrtPath)
