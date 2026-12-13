<#
.SYNOPSIS
    Automated Hard Font-Load Assertion & `hf-seek` Determinism Checker for CineFrame Director.

.DESCRIPTION
    Serves <ProjectDir> alongside <RepoRoot>\vendor and <RepoRoot>\engine on a dynamic localhost port,
    launches headless Chrome/Edge at ?mode=seekcheck, awaits document.fonts.ready + bible.json font-load
    assertions, renders target frame(s) N sequentially (0 -> 1 -> ... -> N), and compares the full
    1920x1080 RGBA buffer against direct out-of-order `hf-seek` jumps to frame N.
    Fails with non-zero exit code if any required font fails/falls back or if pixel diff exceeds threshold.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$ProjectDir,
    [string]$Scene = "index.html",
    [string]$Frames = "",
    [int]$Fps = 30,
    [double]$MaxMeanDiff = 0.05,
    [int]$MaxChannelDiff = 2,
    [string]$RequireFont = "",
    [string]$Aspect = "",
    [string]$ReportName = "seek-check-report.json"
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
    $bridgeSource = @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace CineFrame.Bridge
{
    public sealed class ApiBridgeRequest
    {
        public string Method;
        public string Path;
        public string QueryString;
        public Dictionary<string, string> Query;
        public byte[] Body;
        private Action<int, string, byte[]> _respond;

        public ApiBridgeRequest(
            string method,
            string path,
            string queryString,
            Dictionary<string, string> query,
            byte[] body,
            Action<int, string, byte[]> respond)
        {
            Method = method;
            Path = path;
            QueryString = queryString ?? "";
            Query = query ?? new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            Body = body ?? new byte[0];
            _respond = respond;
        }

        public string GetBodyUtf8()
        {
            if (Body == null || Body.Length == 0) return "";
            return Encoding.UTF8.GetString(Body);
        }

        public void RespondBytes(int statusCode, string contentType, byte[] payload)
        {
            if (_respond != null) _respond(statusCode, contentType, payload ?? new byte[0]);
        }

        public void RespondJson(int statusCode, string json)
        {
            RespondBytes(statusCode, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json ?? "{}"));
        }
    }

    public sealed class StudioHttpServer : IDisposable
    {
        private readonly string _projectRoot;
        private readonly string _repoRoot;
        private readonly string _vendorRoot;
        private readonly string _engineRoot;
        private HttpListener _httpListener;
        private TcpListener _tcpListener;
        private volatile bool _running;
        private readonly BlockingCollection<ApiBridgeRequest> _apiQueue = new BlockingCollection<ApiBridgeRequest>();

        public int Port { get; private set; }
        public string Transport { get; private set; }

        public StudioHttpServer(int port, string projectRoot, string repoRoot)
        {
            Port = port;
            _projectRoot = Path.GetFullPath(projectRoot);
            _repoRoot = Path.GetFullPath(repoRoot);
            _vendorRoot = Path.Combine(_repoRoot, "vendor");
            _engineRoot = Path.Combine(_repoRoot, "engine");
            _running = true;

            if (HttpListener.IsSupported)
            {
                try
                {
                    _httpListener = new HttpListener();
                    _httpListener.Prefixes.Add("http://127.0.0.1:" + port + "/");
                    _httpListener.Start();
                    Transport = "HttpListener";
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
            Transport = "TcpListener";
            Thread tcpThread = new Thread(TcpAcceptLoop) { IsBackground = true };
            tcpThread.Start();
        }

        public static int PickFreePort()
        {
            TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            int port = ((IPEndPoint)listener.LocalEndpoint).Port;
            listener.Stop();
            return port;
        }

        public ApiBridgeRequest TryGetNextApiRequest(int timeoutMs)
        {
            ApiBridgeRequest req;
            if (_apiQueue.TryTake(out req, timeoutMs)) return req;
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
                string method = (ctx.Request.HttpMethod ?? "GET").ToUpperInvariant();
                string rawPath = Uri.UnescapeDataString(ctx.Request.Url.AbsolutePath ?? "/");
                string queryStr = ctx.Request.Url.Query ?? "";

                ctx.Response.Headers["Access-Control-Allow-Origin"] = "*";
                ctx.Response.Headers["Access-Control-Allow-Methods"] = "GET, POST, HEAD, OPTIONS";
                ctx.Response.Headers["Access-Control-Allow-Headers"] = "*";
                ctx.Response.Headers["Cache-Control"] = "no-store";

                if (method == "OPTIONS")
                {
                    ctx.Response.StatusCode = 204;
                    ctx.Response.Close();
                    return;
                }

                if (rawPath.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
                {
                    byte[] body;
                    using (MemoryStream ms = new MemoryStream())
                    {
                        if (ctx.Request.HasEntityBody)
                            ctx.Request.InputStream.CopyTo(ms);
                        body = ms.ToArray();
                    }

                    ManualResetEventSlim done = new ManualResetEventSlim(false);
                    ApiBridgeRequest apiReq = new ApiBridgeRequest(
                        method,
                        rawPath,
                        queryStr,
                        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase),
                        body,
                        (code, ctype, bytes) =>
                        {
                            try
                            {
                                ctx.Response.StatusCode = code;
                                ctx.Response.ContentType = ctype;
                                ctx.Response.ContentLength64 = bytes.Length;
                                if (bytes.Length > 0)
                                    ctx.Response.OutputStream.Write(bytes, 0, bytes.Length);
                                ctx.Response.Close();
                            }
                            catch { }
                            finally { done.Set(); }
                        });
                    _apiQueue.Add(apiReq);
                    done.Wait(60000);
                    return;
                }

                ServeStaticHttp(ctx, method, rawPath);
            }
            catch { }
        }

        private void ServeStaticHttp(HttpListenerContext ctx, string method, string urlPath)
        {
            if (urlPath.Equals("/favicon.ico", StringComparison.OrdinalIgnoreCase))
            {
                ctx.Response.StatusCode = 204;
                ctx.Response.Close();
                return;
            }

            string diskPath = ResolveStaticPath(urlPath);
            if (diskPath == null || !File.Exists(diskPath))
            {
                byte[] msg = Encoding.UTF8.GetBytes("404 Not Found: " + urlPath);
                ctx.Response.StatusCode = 404;
                ctx.Response.ContentType = "text/plain; charset=utf-8";
                ctx.Response.ContentLength64 = msg.Length;
                if (method != "HEAD") ctx.Response.OutputStream.Write(msg, 0, msg.Length);
                ctx.Response.Close();
                return;
            }

            byte[] fileBytes = File.ReadAllBytes(diskPath);
            ctx.Response.StatusCode = 200;
            ctx.Response.ContentType = GetMimeType(diskPath);
            ctx.Response.ContentLength64 = fileBytes.Length;
            if (method != "HEAD" && fileBytes.Length > 0)
            {
                ctx.Response.OutputStream.Write(fileBytes, 0, fileBytes.Length);
            }
            ctx.Response.Close();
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
                client.ReceiveTimeout = 60000;
                client.SendTimeout = 60000;
                using (client)
                using (NetworkStream stream = client.GetStream())
                {
                    byte[] headerBytes;
                    byte[] remainder;
                    if (!ReadHeaders(stream, out headerBytes, out remainder)) return;

                    string headerText = Encoding.ASCII.GetString(headerBytes);
                    string[] lines = headerText.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                    if (lines.Length == 0) return;

                    string[] parts = lines[0].Split(' ');
                    if (parts.Length < 2) return;

                    string method = parts[0].ToUpperInvariant();
                    string rawTarget = parts[1];
                    int qIdx = rawTarget.IndexOf('?');
                    string rawPath = Uri.UnescapeDataString(qIdx >= 0 ? rawTarget.Substring(0, qIdx) : rawTarget);
                    string queryStr = qIdx >= 0 ? rawTarget.Substring(qIdx) : "";

                    int contentLen = 0;
                    for (int i = 1; i < lines.Length; i++)
                    {
                        int c = lines[i].IndexOf(':');
                        if (c <= 0) continue;
                        string k = lines[i].Substring(0, c).Trim();
                        string v = lines[i].Substring(c + 1).Trim();
                        if (k.Equals("Content-Length", StringComparison.OrdinalIgnoreCase))
                            int.TryParse(v, out contentLen);
                    }

                    if (method == "OPTIONS")
                    {
                        WriteTcpResponse(stream, 204, "No Content", "text/plain", new byte[0]);
                        return;
                    }

                    if (rawPath.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
                    {
                        byte[] body = ReadBody(stream, remainder, contentLen);
                        ManualResetEventSlim done = new ManualResetEventSlim(false);
                        ApiBridgeRequest apiReq = new ApiBridgeRequest(
                            method,
                            rawPath,
                            queryStr,
                            new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase),
                            body,
                            (code, ctype, respBytes) =>
                            {
                                try
                                {
                                    WriteTcpResponse(stream, code, code == 200 ? "OK" : "Error", ctype, respBytes);
                                }
                                catch { }
                                finally { done.Set(); }
                            });
                        _apiQueue.Add(apiReq);
                        done.Wait(60000);
                        return;
                    }

                    if (rawPath.Equals("/favicon.ico", StringComparison.OrdinalIgnoreCase))
                    {
                        WriteTcpResponse(stream, 204, "No Content", "image/x-icon", new byte[0]);
                        return;
                    }

                    string diskPath = ResolveStaticPath(rawPath);
                    if (diskPath == null || !File.Exists(diskPath))
                    {
                        byte[] notFound = Encoding.UTF8.GetBytes("404 Not Found: " + rawPath);
                        WriteTcpResponse(stream, 404, "Not Found", "text/plain; charset=utf-8", notFound);
                        return;
                    }

                    byte[] fileBytes = File.ReadAllBytes(diskPath);
                    WriteTcpResponse(stream, 200, "OK", GetMimeType(diskPath), fileBytes);
                }
            }
            catch { }
        }

        private static void WriteTcpResponse(NetworkStream stream, int code, string statusText, string contentType, byte[] buffer)
        {
            int len = buffer != null ? buffer.Length : 0;
            string hdr = "HTTP/1.1 " + code + " " + statusText + "\r\n" +
                         "Content-Type: " + contentType + "\r\n" +
                         "Content-Length: " + len + "\r\n" +
                         "Access-Control-Allow-Origin: *\r\n" +
                         "Cache-Control: no-store\r\n" +
                         "Connection: close\r\n\r\n";
            byte[] hdrBytes = Encoding.ASCII.GetBytes(hdr);
            stream.Write(hdrBytes, 0, hdrBytes.Length);
            if (len > 0) stream.Write(buffer, 0, len);
            stream.Flush();
        }

        private string ResolveStaticPath(string urlPath)
        {
            string clean = (urlPath ?? "/").Replace('/', Path.DirectorySeparatorChar);
            if (urlPath == "/" || string.IsNullOrEmpty(urlPath))
                return Path.Combine(_projectRoot, "index.html");

            if (urlPath.StartsWith("/vendor/", StringComparison.OrdinalIgnoreCase))
            {
                string rel = urlPath.Substring("/vendor/".Length).Replace('/', Path.DirectorySeparatorChar);
                string cand = Path.GetFullPath(Path.Combine(_vendorRoot, rel));
                if (cand.StartsWith(_vendorRoot, StringComparison.OrdinalIgnoreCase) && File.Exists(cand))
                    return cand;
            }

            if (urlPath.StartsWith("/engine/", StringComparison.OrdinalIgnoreCase))
            {
                string rel = urlPath.Substring("/engine/".Length).Replace('/', Path.DirectorySeparatorChar);
                string cand = Path.GetFullPath(Path.Combine(_engineRoot, rel));
                if (cand.StartsWith(_engineRoot, StringComparison.OrdinalIgnoreCase) && File.Exists(cand))
                    return cand;
            }

            string trimmed = clean.TrimStart(Path.DirectorySeparatorChar);
            string projCand = Path.GetFullPath(Path.Combine(_projectRoot, trimmed));
            if (projCand.StartsWith(_projectRoot, StringComparison.OrdinalIgnoreCase))
            {
                if (Directory.Exists(projCand))
                    projCand = Path.Combine(projCand, "index.html");
                return projCand;
            }
            return null;
        }

        public static string GetMimeType(string filePath)
        {
            string ext = (Path.GetExtension(filePath) ?? "").ToLowerInvariant();
            switch (ext)
            {
                case ".html":
                case ".htm":   return "text/html; charset=utf-8";
                case ".js":
                case ".mjs":   return "application/javascript; charset=utf-8";
                case ".css":   return "text/css; charset=utf-8";
                case ".json":  return "application/json; charset=utf-8";
                case ".wav":   return "audio/wav";
                case ".mp4":   return "video/mp4";
                case ".png":   return "image/png";
                case ".svg":   return "image/svg+xml";
                case ".woff2": return "font/woff2";
                case ".woff":  return "font/woff";
                case ".ttf":   return "font/ttf";
                case ".wasm":  return "application/wasm";
                default:       return "application/octet-stream";
            }
        }

        private static bool ReadHeaders(NetworkStream stream, out byte[] headers, out byte[] remainder)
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
                    for (int i = 0; i <= arr.Length - 4; i++)
                    {
                        if (arr[i] == 13 && arr[i + 1] == 10 && arr[i + 2] == 13 && arr[i + 3] == 10)
                        {
                            headers = new byte[i];
                            Array.Copy(arr, 0, headers, 0, i);
                            int remPos = i + 4;
                            int remLen = arr.Length - remPos;
                            remainder = new byte[remLen];
                            if (remLen > 0) Array.Copy(arr, remPos, remainder, 0, remLen);
                            return true;
                        }
                    }
                }
            }
            return false;
        }

        private static byte[] ReadBody(NetworkStream stream, byte[] initial, int contentLength)
        {
            if (contentLength <= 0) return new byte[0];
            byte[] data = new byte[contentLength];
            int offset = 0;
            if (initial != null && initial.Length > 0)
            {
                offset = Math.Min(contentLength, initial.Length);
                Array.Copy(initial, 0, data, 0, offset);
            }
            while (offset < contentLength)
            {
                int n = stream.Read(data, offset, contentLength - offset);
                if (n <= 0) break;
                offset += n;
            }
            return data;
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
    Add-Type -TypeDefinition $bridgeSource -ReferencedAssemblies @("System.dll", "System.Core.dll")
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
$ProjectDir = Resolve-FullProjectPath -InputPath $ProjectDir
$targetRelHtml = "index.html"
if (-not [string]::IsNullOrWhiteSpace($Scene)) {
    $targetRelHtml = ($Scene.Trim() -replace '\\', '/').TrimStart('/')
}
$targetDiskPath = Join-Path $ProjectDir ($targetRelHtml -replace '/', '\')
if (-not (Test-Path -LiteralPath $targetDiskPath)) {
    throw "Target composition HTML not found at: $targetDiskPath"
}

$browserExe = Find-BrowserExecutable
if (-not $browserExe) {
    throw "Google Chrome or Microsoft Edge was not found on this machine."
}

$inv = [System.Globalization.CultureInfo]::InvariantCulture
$outDir = Join-Path $ProjectDir "out"
if (-not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}
$seekReportPath = Join-Path $outDir $ReportName

$winW = 1920
$winH = 1080
if ($Aspect -match '^(9:16|vertical|shorts|portrait)$') {
    $winW = 1080
    $winH = 1920
} elseif ($Aspect -match '^(\d+)x(\d+)$') {
    $winW = [int]$Matches[1]
    $winH = [int]$Matches[2]
}

$port = [CineFrame.Bridge.StudioHttpServer]::PickFreePort()
$server = New-Object CineFrame.Bridge.StudioHttpServer($port, $ProjectDir, $RepoRoot)
$tempProfile = Join-Path $env:TEMP ("cineframe_seek_" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tempProfile -Force | Out-Null

$sep = if ($targetRelHtml -match '\?') { "&" } else { "?" }
$qParts = New-Object System.Collections.Generic.List[string]
$qParts.Add("mode=seekcheck")
$qParts.Add("fps=$Fps")
$qParts.Add(("maxMeanDiff=" + $MaxMeanDiff.ToString("0.######", $inv)))
$qParts.Add("maxChannelDiff=$MaxChannelDiff")
if (-not [string]::IsNullOrWhiteSpace($Aspect)) {
    $qParts.Add("aspect=" + [Uri]::EscapeDataString($Aspect.Trim()))
}
if (-not [string]::IsNullOrWhiteSpace($Frames)) {
    $qParts.Add("frames=" + [Uri]::EscapeDataString($Frames.Trim()))
}
if (-not [string]::IsNullOrWhiteSpace($RequireFont)) {
    $qParts.Add("requireFont=" + [Uri]::EscapeDataString($RequireFont.Trim()))
}
$seekUrl = "http://127.0.0.1:$port/$targetRelHtml$sep" + ($qParts -join "&")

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
    $seekUrl
)

$seekPayload = $null
$fatalErrorMsg = $null
$proc = $null
$postExitDrainPolls = 0

Write-Host ("[SeekCheck] Starting Font Assertion & hf-seek Determinism Check on http://127.0.0.1:{0}/{1}" -f $port, $targetRelHtml) -ForegroundColor Cyan

try {
    $proc = Start-Process -FilePath $browserExe -ArgumentList $chromeArgs -PassThru
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $timeoutSec = 90.0

    while ($sw.Elapsed.TotalSeconds -lt $timeoutSec) {
        $req = $server.TryGetNextApiRequest(250)
        if ($null -ne $req) {
            $apiPath = $req.Path.ToLowerInvariant()
            if ($req.Method -eq "POST" -and $apiPath -eq "/api/seekcheck-complete") {
                $bodyText = $req.GetBodyUtf8()
                $seekPayload = $bodyText | ConvertFrom-Json
                Write-Utf8NoBom -FilePath $seekReportPath -Content $bodyText
                $req.RespondJson(200, '{"ok":true}')
                break
            } elseif ($req.Method -eq "POST" -and ($apiPath -eq "/api/render-error" -or $apiPath -eq "/api/qa-error")) {
                $errBody = $req.GetBodyUtf8()
                try {
                    $errObj = $errBody | ConvertFrom-Json
                    $fatalErrorMsg = if ($errObj.PSObject.Properties["error"]) { [string]$errObj.error } else { $errBody }
                } catch {
                    $fatalErrorMsg = $errBody
                }
                $req.RespondJson(200, '{"ok":true}')
                break
            } else {
                $req.RespondJson(404, '{"error":"Unknown seekcheck endpoint"}')
            }
        } elseif ($proc -and $proc.HasExited -and $null -eq $seekPayload -and -not $fatalErrorMsg) {
            $postExitDrainPolls++
            if ($postExitDrainPolls -ge 2) {
                $fatalErrorMsg = "Headless browser exited prematurely (exit code $($proc.ExitCode)) before POST /api/seekcheck-complete."
                break
            }
        }
    }

    if ($null -eq $seekPayload -and -not $fatalErrorMsg) {
        $fatalErrorMsg = "hf-seek determinism check timed out after $([int]$timeoutSec) seconds."
    }
} finally {
    $server.Dispose()
    if ($proc -and -not $proc.HasExited) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 250
    Remove-TempProfileSafely -ProfilePath $tempProfile
}

if ($fatalErrorMsg) {
    Write-Host ""
    Write-Host "[SEEKCHECK / FONT ASSERTION ERROR] $fatalErrorMsg" -ForegroundColor Red
    exit 1
}

$fontsList = @()
if ($seekPayload.PSObject.Properties["fontsVerified"] -and $seekPayload.fontsVerified) {
    $fontsList = @($seekPayload.fontsVerified)
}
$fontsStr = if ($fontsList.Count -gt 0) { $fontsList -join ", " } else { "(no explicit fonts declared in bible.json)" }

Write-Host ""
Write-Host "==========================================================================================" -ForegroundColor Cyan
Write-Host "             CINEFRAME DIRECTOR — FONT ASSERTION & HF-SEEK DETERMINISM REPORT             " -ForegroundColor Cyan
Write-Host "==========================================================================================" -ForegroundColor Cyan
Write-Host ("  Target Scene    -> {0} (compositionId: {1})" -f $targetRelHtml, $seekPayload.compositionId)
Write-Host ("  Fonts Asserted  -> PASS [{0}]" -f $fontsStr) -ForegroundColor Green
Write-Host ("  Thresholds      -> maxMeanDiff <= {0} | maxChannelDiff <= {1}" -f $MaxMeanDiff, $MaxChannelDiff)
Write-Host "------------------------------------------------------------------------------------------" -ForegroundColor DarkGray
Write-Host "  Frame | Time (s) | Seq Pass   | Out-of-Order Jump Path | Diff Pixels      | MeanDiff | MaxCh | Result"
Write-Host "--------+----------+------------+------------------------+------------------+----------+-------+--------"

foreach ($item in @($seekPayload.framesChecked)) {
    $jumpPath = (@($item.jumpSequence) -join "->")
    $pixStr = ("{0}/{1}" -f $item.diffPixels, $item.totalPixels)
    $resStr = if ($item.passed) { "PASS" } else { "FAIL" }
    $rowLine = [string]::Format(
        $inv,
        "  {0,5} | {1,7:F3}s | 0..{0,-7} | {2,-22} | {3,-16} | {4,8:F6} | {5,5} | {6}",
        [int]$item.frame,
        [double]$item.time,
        $jumpPath,
        $pixStr,
        [double]$item.meanAbsDiff,
        [int]$item.maxChannelDiff,
        $resStr
    )
    Write-Host $rowLine -ForegroundColor $(if ($item.passed) { "Green" } else { "Red" })
}

$overallPassed = [bool]$seekPayload.passed
Write-Host "------------------------------------------------------------------------------------------" -ForegroundColor DarkGray
Write-Host ("  Report JSON     -> {0}" -f $seekReportPath)
Write-Host ("  Overall Status  -> {0}" -f $(if ($overallPassed) { "PASS (DETERMINISTIC)" } else { "FAIL (NON-DETERMINISTIC DRIFT)" })) -ForegroundColor $(if ($overallPassed) { "Green" } else { "Red" })
Write-Host "==========================================================================================" -ForegroundColor Cyan

if (-not $overallPassed) {
    exit 1
}
exit 0
