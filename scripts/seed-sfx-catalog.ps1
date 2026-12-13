<#
.SYNOPSIS
    Seeds deterministic 48kHz 16-bit Stereo WAV starter assets for `<repo>/assets/sfx/`
    across all 6 canonical intents (`ui_tick`, `hud_lock`, `riser`, `impact`, `whoosh_subtle`, `ambience`).
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$SfxRoot = Join-Path $RepoRoot "assets\sfx"

if (-not ("CineFrameSfxCatalogSeeder" -as [type])) {
    $cs = @'
using System;
using System.IO;
using System.Text;

public static class CineFrameSfxCatalogSeeder
{
    public const int Sr = 48000;

    private static void WriteStereoWav(string path, float[] L, float[] R)
    {
        string dir = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
        int n = Math.Min(L.Length, R.Length);
        int dataBytes = n * 4;
        using (FileStream fs = new FileStream(path, FileMode.Create, FileAccess.Write))
        using (BinaryWriter bw = new BinaryWriter(fs))
        {
            bw.Write(Encoding.ASCII.GetBytes("RIFF"));
            bw.Write(36 + dataBytes);
            bw.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
            bw.Write(16);
            bw.Write((ushort)1);
            bw.Write((ushort)2);
            bw.Write(Sr);
            bw.Write(Sr * 4);
            bw.Write((ushort)4);
            bw.Write((ushort)16);
            bw.Write(Encoding.ASCII.GetBytes("data"));
            bw.Write(dataBytes);
            for (int i = 0; i < n; i++)
            {
                short sL = (short)Math.Round(Math.Max(-1f, Math.Min(1f, L[i])) * 32767f);
                short sR = (short)Math.Round(Math.Max(-1f, Math.Min(1f, R[i])) * 32767f);
                bw.Write(sL);
                bw.Write(sR);
            }
        }
    }

    public static void SeedAll(string sfxRoot)
    {
        // 1. ui_tick: Cohesive D-minor crystalline family (D6 = 1174.66 Hz + A6 = 1760 Hz, 55ms)
        {
            int n = (int)(0.055 * Sr);
            float[] L = new float[n], R = new float[n];
            double p1 = 0, p2 = 0;
            for (int i = 0; i < n; i++)
            {
                double t = (double)i / Sr;
                double pitchEnv = 1.0 + 0.12 * Math.Exp(-t / 0.002);
                p1 += 2.0 * Math.PI * (1174.66 * pitchEnv) / Sr;
                p2 += 2.0 * Math.PI * (1760.00 * pitchEnv) / Sr;
                double att = t < 0.001 ? (t / 0.001) : 1.0;
                double env = att * Math.Exp(-t / 0.009);
                float v = (float)((0.64 * Math.Sin(p1) + 0.36 * Math.Sin(p2)) * env * 0.78);
                L[i] = v; R[i] = v * 0.96f;
            }
            WriteStereoWav(Path.Combine(sfxRoot, @"ui_tick\ui_tick_crystal.wav"), L, R);
        }

        // 2. hud_lock: Cohesive two-pulse D6 -> A6 harmonic confirm (145ms)
        {
            int n = (int)(0.145 * Sr);
            float[] L = new float[n], R = new float[n];
            double p = 0;
            for (int i = 0; i < n; i++)
            {
                double t = (double)i / Sr;
                bool second = t >= 0.048;
                double lt = second ? (t - 0.048) : t;
                double freq = second ? 1760.00 : 1174.66;
                p += 2.0 * Math.PI * freq / Sr;
                double att = lt < 0.0015 ? (lt / 0.0015) : 1.0;
                double dec = Math.Exp(-lt / (second ? 0.026 : 0.015));
                float v = (float)((Math.Sin(p) + 0.25 * Math.Sin(2.0 * p)) * att * dec * 0.72);
                L[i] = second ? v * 0.94f : v;
                R[i] = second ? v : v * 0.92f;
            }
            WriteStereoWav(Path.Combine(sfxRoot, @"hud_lock\hud_lock_confirm.wav"), L, R);
        }

        // 3. impact: 85ms pre-suck windup (< -31 dBFS until ~78ms) -> sharp physical sub slam at t = 0.085s (1.25s total)
        {
            int n = (int)(1.25 * Sr);
            float[] L = new float[n], R = new float[n];
            Random rng = new Random(4011);
            double phase = 0, lpL = 0, lpR = 0;
            double hitT = 0.085;
            for (int i = 0; i < n; i++)
            {
                double t = (double)i / Sr;
                double nL = rng.NextDouble() * 2.0 - 1.0;
                double nR = rng.NextDouble() * 2.0 - 1.0;
                if (t < hitT)
                {
                    // Reverse pre-impact air-suck: stays softly below -30 dBFS until ~78ms right before impact frame!
                    double u = t / hitT;
                    double suckEnv = 0.026 * Math.Pow(u, 3.8);
                    lpL += 0.14 * (nL - lpL);
                    lpR += 0.14 * (nR - lpR);
                    L[i] = (float)(lpL * suckEnv);
                    R[i] = (float)(lpR * suckEnv);
                }
                else
                {
                    double dt = t - hitT;
                    double freq = 33.0 + 68.0 * Math.Exp(-dt / 0.18);
                    phase += 2.0 * Math.PI * freq / Sr;
                    double sub = Math.Sin(phase) + 0.26 * Math.Sin(2.0 * phase);
                    lpL += 0.07 * (nL - lpL);
                    lpR += 0.07 * (nR - lpR);
                    double crack = Math.Exp(-dt / 0.024) * 0.55;
                    double att = dt < 0.003 ? (dt / 0.003) : 1.0;
                    double body = Math.Exp(-dt / 0.36);
                    double tail = t > 1.08 ? Math.Max(0.0, (1.25 - t) / 0.17) : 1.0;
                    L[i] = (float)(Math.Tanh((sub + lpL * crack) * 1.85) * att * body * tail * 0.88);
                    R[i] = (float)(Math.Tanh((sub + lpR * crack) * 1.85) * att * body * tail * 0.88);
                }
            }
            WriteStereoWav(Path.Combine(sfxRoot, @"impact\cinematic_sub_impact.wav"), L, R);
        }

        // 4. whoosh_subtle: Smooth editorial air displacement (0.58s, crosses -30 dBFS around ~58ms, peaks at ~240ms)
        {
            int n = (int)(0.58 * Sr);
            float[] L = new float[n], R = new float[n];
            Random rng = new Random(5022);
            double lp1L = 0, lp2L = 0, lp1R = 0, lp2R = 0;
            for (int i = 0; i < n; i++)
            {
                double u = (double)i / n;
                double bell = Math.Sin(Math.PI * Math.Pow(u, 1.15));
                double env = Math.Pow(bell, 2.4);
                double alpha = 0.03 + 0.16 * bell;
                double nL = rng.NextDouble() * 2.0 - 1.0;
                double nR = rng.NextDouble() * 2.0 - 1.0;
                lp1L += alpha * (nL - lp1L); lp2L += alpha * 0.45 * (lp1L - lp2L);
                lp1R += alpha * (nR - lp1R); lp2R += alpha * 0.45 * (lp1R - lp2R);
                double bpL = (lp1L - lp2L) * 2.3;
                double bpR = (lp1R - lp2R) * 2.3;
                double pan = 0.25 + 0.55 * u;
                L[i] = (float)(bpL * env * (1.0 - 0.35 * pan) * 0.84);
                R[i] = (float)(bpR * env * (0.65 + 0.35 * pan) * 0.84);
            }
            WriteStereoWav(Path.Combine(sfxRoot, @"whoosh_subtle\lens_whoosh_subtle.wav"), L, R);
        }

        // 5. riser: 1.50s harmonic + filtered air tension build culminating right before cut
        {
            int n = (int)(1.50 * Sr);
            float[] L = new float[n], R = new float[n];
            Random rng = new Random(6033);
            double pL = 0, pR = 0, lpL = 0, lpR = 0;
            for (int i = 0; i < n; i++)
            {
                double u = (double)i / n;
                double freq = 73.416 * Math.Pow(2.5, Math.Pow(u, 1.7));
                pL += 2.0 * Math.PI * freq / Sr;
                pR += 2.0 * Math.PI * (freq * 1.005) / Sr;
                double nL = rng.NextDouble() * 2.0 - 1.0;
                double nR = rng.NextDouble() * 2.0 - 1.0;
                double alpha = 0.015 + 0.22 * Math.Pow(u, 2.0);
                lpL += alpha * ((0.55 * Math.Sin(pL) + 0.45 * nL) - lpL);
                lpR += alpha * ((0.55 * Math.Sin(pR) + 0.45 * nR) - lpR);
                double env = u < 0.96 ? Math.Pow(u / 0.96, 2.25) : Math.Max(0.0, (1.0 - u) / 0.04);
                L[i] = (float)(lpL * env * 0.82);
                R[i] = (float)(lpR * env * 0.82);
            }
            WriteStereoWav(Path.Combine(sfxRoot, @"riser\tension_riser_swell.wav"), L, R);
        }

        // 6. ambience: 2.40s warm investigative room-tone / deep abyssal air texture
        {
            int n = (int)(2.40 * Sr);
            float[] L = new float[n], R = new float[n];
            Random rng = new Random(7044);
            double lpL = 0, lpR = 0, p1 = 0, p2 = 0;
            int fade = (int)(0.05 * Sr);
            for (int i = 0; i < n; i++)
            {
                p1 += 2.0 * Math.PI * 55.0 / Sr;
                p2 += 2.0 * Math.PI * 82.41 / Sr;
                lpL += 0.012 * ((rng.NextDouble() * 2.0 - 1.0) - lpL);
                lpR += 0.012 * ((rng.NextDouble() * 2.0 - 1.0) - lpR);
                double drone = 0.22 * Math.Sin(p1) + 0.14 * Math.Sin(p2);
                double fadeEnv = 1.0;
                if (i < fade) fadeEnv = (double)i / fade;
                else if (i > n - fade) fadeEnv = (double)(n - i) / fade;
                L[i] = (float)((drone + lpL * 1.8) * fadeEnv * 0.55);
                R[i] = (float)((drone + lpR * 1.8) * fadeEnv * 0.55);
            }
            WriteStereoWav(Path.Combine(sfxRoot, @"ambience\dark_room_ambience.wav"), L, R);
        }
    }
}
'@
    Add-Type -TypeDefinition $cs -ReferencedAssemblies @("System.dll")
}

[CineFrameSfxCatalogSeeder]::SeedAll($SfxRoot)
Write-Host "[CineFrame SFX Catalog] Seeded 6 canonical intent WAV folders under $SfxRoot" -ForegroundColor Green
