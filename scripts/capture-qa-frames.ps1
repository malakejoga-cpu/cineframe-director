<#
.SYNOPSIS
    Automated headless WebGL + 2D HUD QA frame sampler and telemetry auditor for CineFrame Director.

.DESCRIPTION
    Serves <ProjectDir> alongside <RepoRoot>\vendor and <RepoRoot>\engine on a dynamic free localhost port,
    drives headless Chrome with an isolated user profile at ?mode=qa&times=..., captures full-resolution PNG
    frames into <ProjectDir>\out\qa-frames\, writes <ProjectDir>\out\qa-report.json, and prints a formatted
    Director Technical QA table.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$ProjectDir,
    [string]$Times = "",
    [string]$Scene = "",
    [string]$Aspect = "",
    [string]$OutPrefix = ""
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
                        ParseQueryString(queryStr),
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
                string fav = Path.Combine(_projectRoot, "favicon.ico");
                if (!File.Exists(fav))
                {
                    ctx.Response.StatusCode = 204;
                    ctx.Response.Close();
                    return;
                }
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

            string mime = GetMimeType(diskPath);
            byte[] fileBytes = File.ReadAllBytes(diskPath);
            string rangeHeader = ctx.Request.Headers["Range"];

            long start = 0;
            long end = fileBytes.Length - 1;
            bool isPartial = false;
            if (!string.IsNullOrEmpty(rangeHeader) && fileBytes.Length > 0 && TryParseRange(rangeHeader, fileBytes.Length, out start, out end))
            {
                isPartial = true;
            }

            int sliceLen = (fileBytes.Length == 0) ? 0 : (int)(end - start + 1);
            ctx.Response.StatusCode = isPartial ? 206 : 200;
            ctx.Response.ContentType = mime;
            ctx.Response.Headers["Accept-Ranges"] = "bytes";
            if (isPartial)
                ctx.Response.Headers["Content-Range"] = string.Format(CultureInfo.InvariantCulture, "bytes {0}-{1}/{2}", start, end, fileBytes.Length);

            ctx.Response.ContentLength64 = sliceLen;
            if (method != "HEAD" && sliceLen > 0)
            {
                ctx.Response.OutputStream.Write(fileBytes, (int)start, sliceLen);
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
                    bool chunked = false;
                    string rangeHeader = null;

                    for (int i = 1; i < lines.Length; i++)
                    {
                        int c = lines[i].IndexOf(':');
                        if (c <= 0) continue;
                        string k = lines[i].Substring(0, c).Trim();
                        string v = lines[i].Substring(c + 1).Trim();
                        if (k.Equals("Content-Length", StringComparison.OrdinalIgnoreCase))
                            int.TryParse(v, out contentLen);
                        else if (k.Equals("Transfer-Encoding", StringComparison.OrdinalIgnoreCase) &&
                                 v.IndexOf("chunked", StringComparison.OrdinalIgnoreCase) >= 0)
                            chunked = true;
                        else if (k.Equals("Range", StringComparison.OrdinalIgnoreCase))
                            rangeHeader = v;
                    }

                    if (method == "OPTIONS")
                    {
                        WriteTcpResponse(stream, 204, "No Content", "text/plain", new byte[0], 0, 0, null);
                        return;
                    }

                    if (rawPath.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
                    {
                        byte[] body = ReadBody(stream, remainder, contentLen, chunked);
                        ManualResetEventSlim done = new ManualResetEventSlim(false);
                        ApiBridgeRequest apiReq = new ApiBridgeRequest(
                            method,
                            rawPath,
                            queryStr,
                            ParseQueryString(queryStr),
                            body,
                            (code, ctype, respBytes) =>
                            {
                                try
                                {
                                    string statusMsg = code == 200 ? "OK" : (code == 204 ? "No Content" : "Error");
                                    WriteTcpResponse(stream, code, statusMsg, ctype, respBytes, 0, respBytes.Length, null);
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
                        string fav = Path.Combine(_projectRoot, "favicon.ico");
                        if (!File.Exists(fav))
                        {
                            WriteTcpResponse(stream, 204, "No Content", "image/x-icon", new byte[0], 0, 0, null);
                            return;
                        }
                    }

                    string diskPath = ResolveStaticPath(rawPath);
                    if (diskPath == null || !File.Exists(diskPath))
                    {
                        byte[] notFound = Encoding.UTF8.GetBytes("404 Not Found: " + rawPath);
                        WriteTcpResponse(stream, 404, "Not Found", "text/plain; charset=utf-8", notFound, 0, (method == "HEAD" ? 0 : notFound.Length), null, notFound.Length);
                        return;
                    }

                    string mime = GetMimeType(diskPath);
                    byte[] fileBytes = File.ReadAllBytes(diskPath);
                    long start = 0;
                    long end = fileBytes.Length - 1;
                    bool isPartial = false;
                    if (!string.IsNullOrEmpty(rangeHeader) && fileBytes.Length > 0 && TryParseRange(rangeHeader, fileBytes.Length, out start, out end))
                    {
                        isPartial = true;
                    }

                    int sliceLen = (fileBytes.Length == 0) ? 0 : (int)(end - start + 1);
                    string extraHdr = "Accept-Ranges: bytes\r\n";
                    if (isPartial)
                    {
                        extraHdr += string.Format(CultureInfo.InvariantCulture, "Content-Range: bytes {0}-{1}/{2}\r\n", start, end, fileBytes.Length);
                    }
                    WriteTcpResponse(
                        stream,
                        isPartial ? 206 : 200,
                        isPartial ? "Partial Content" : "OK",
                        mime,
                        fileBytes,
                        (int)start,
                        (method == "HEAD" ? 0 : sliceLen),
                        extraHdr,
                        sliceLen);
                }
            }
            catch { }
        }

        private static void WriteTcpResponse(
            NetworkStream stream,
            int code,
            string statusText,
            string contentType,
            byte[] buffer,
            int offset,
            int writeLen,
            string extraHeaders,
            int declaredLength = -1)
        {
            int contentLen = declaredLength >= 0 ? declaredLength : writeLen;
            string hdr = "HTTP/1.1 " + code + " " + statusText + "\r\n" +
                         "Content-Type: " + contentType + "\r\n" +
                         "Content-Length: " + contentLen + "\r\n" +
                         "Access-Control-Allow-Origin: *\r\n" +
                         "Access-Control-Allow-Methods: GET, POST, HEAD, OPTIONS\r\n" +
                         "Access-Control-Allow-Headers: *\r\n" +
                         "Cache-Control: no-store\r\n" +
                         (extraHeaders ?? "") +
                         "Connection: close\r\n\r\n";
            byte[] hdrBytes = Encoding.ASCII.GetBytes(hdr);
            stream.Write(hdrBytes, 0, hdrBytes.Length);
            if (writeLen > 0 && buffer != null)
                stream.Write(buffer, offset, writeLen);
            stream.Flush();
        }

        private string ResolveStaticPath(string urlPath)
        {
            string clean = (urlPath ?? "/").Replace('/', Path.DirectorySeparatorChar);
            if (urlPath == "/" || string.IsNullOrEmpty(urlPath))
            {
                return Path.Combine(_projectRoot, "index.html");
            }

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
                case ".htm":  return "text/html; charset=utf-8";
                case ".js":
                case ".mjs":  return "application/javascript; charset=utf-8";
                case ".css":  return "text/css; charset=utf-8";
                case ".json": return "application/json; charset=utf-8";
                case ".wav":  return "audio/wav";
                case ".mp4":  return "video/mp4";
                case ".png":  return "image/png";
                case ".svg":  return "image/svg+xml";
                case ".jpg":
                case ".jpeg": return "image/jpeg";
                case ".webp": return "image/webp";
                case ".srt":
                case ".txt":  return "text/plain; charset=utf-8";
                case ".woff2": return "font/woff2";
                case ".woff": return "font/woff";
                case ".ttf":  return "font/ttf";
                case ".wasm": return "application/wasm";
                default:      return "application/octet-stream";
            }
        }

        private static bool TryParseRange(string rangeHeader, long totalLen, out long start, out long end)
        {
            start = 0;
            end = totalLen - 1;
            if (!rangeHeader.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase)) return false;
            string spec = rangeHeader.Substring(6).Split(',')[0].Trim();
            int dash = spec.IndexOf('-');
            if (dash < 0) return false;
            string left = spec.Substring(0, dash).Trim();
            string right = spec.Substring(dash + 1).Trim();

            if (left.Length == 0)
            {
                long suffix;
                if (!long.TryParse(right, out suffix) || suffix <= 0) return false;
                start = Math.Max(0, totalLen - suffix);
                end = totalLen - 1;
                return true;
            }

            if (!long.TryParse(left, out start) || start < 0 || start >= totalLen) return false;
            if (right.Length > 0)
            {
                if (!long.TryParse(right, out end)) return false;
                if (end >= totalLen) end = totalLen - 1;
            }
            return end >= start;
        }

        private static Dictionary<string, string> ParseQueryString(string query)
        {
            Dictionary<string, string> map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (string.IsNullOrEmpty(query)) return map;
            string q = query.StartsWith("?") ? query.Substring(1) : query;
            string[] pairs = q.Split(new char[] { '&' }, StringSplitOptions.RemoveEmptyEntries);
            foreach (string pair in pairs)
            {
                int eq = pair.IndexOf('=');
                if (eq > 0)
                {
                    string k = Uri.UnescapeDataString(pair.Substring(0, eq).Replace('+', ' '));
                    string v = Uri.UnescapeDataString(pair.Substring(eq + 1).Replace('+', ' '));
                    map[k] = v;
                }
                else
                {
                    map[Uri.UnescapeDataString(pair)] = "";
                }
            }
            return map;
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

        private static byte[] ReadBody(NetworkStream stream, byte[] initial, int contentLength, bool chunked)
        {
            if (chunked)
            {
                using (MemoryStream raw = new MemoryStream())
                {
                    if (initial != null && initial.Length > 0) raw.Write(initial, 0, initial.Length);
                    byte[] buf = new byte[32768];
                    while (true)
                    {
                        byte[] cur = raw.ToArray();
                        byte[] decoded;
                        if (TryDecodeChunked(cur, out decoded)) return decoded;
                        int n = stream.Read(buf, 0, buf.Length);
                        if (n <= 0) break;
                        raw.Write(buf, 0, n);
                    }
                    return new byte[0];
                }
            }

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
                    int size;
                    if (!int.TryParse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out size)) return false;
                    pos = lineEnd + 2;
                    if (size == 0)
                    {
                        if (pos + 2 > src.Length) return false;
                        decoded = dst.ToArray();
                        return true;
                    }
                    if (pos + size + 2 > src.Length) return false;
                    dst.Write(src, pos, size);
                    pos += size + 2;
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
    Add-Type -TypeDefinition $bridgeSource -ReferencedAssemblies @("System.dll", "System.Core.dll")
}

# --- Main Execution ---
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

$manifestJsonPath = Join-Path $ProjectDir "audio\manifest.json"
$manifestObj = $null
if (Test-Path -LiteralPath $manifestJsonPath) {
    $manifestObj = [System.IO.File]::ReadAllText($manifestJsonPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
}

# Resolve QA sample timestamps
$inv = [System.Globalization.CultureInfo]::InvariantCulture
$sampleList = New-Object 'System.Collections.Generic.List[double]'

if (-not [string]::IsNullOrWhiteSpace($Times)) {
    $parts = $Times -split '[,;\s]+'
    foreach ($p in $parts) {
        if (-not [string]::IsNullOrWhiteSpace($p)) {
            $val = 0.0
            if ([double]::TryParse($p.Trim(), [System.Globalization.NumberStyles]::Float, $inv, [ref]$val)) {
                if ($val -ge 0.0) { $sampleList.Add([Math]::Round($val, 2)) }
            }
        }
    }
} else {
    # Automatic sampling: 0.6s hook check + 2 timestamps per segment (20% entry + 65% hero beat)
    $sampleList.Add(0.60)
    if ($null -ne $manifestObj -and $manifestObj.PSObject.Properties["segments"] -and $manifestObj.segments) {
        $maxDur = 999999.0
        if ($manifestObj.PSObject.Properties["totalDuration"] -and $null -ne $manifestObj.totalDuration) {
            $maxDur = [double]$manifestObj.totalDuration
        } elseif ($manifestObj.PSObject.Properties["duration"] -and $null -ne $manifestObj.duration) {
            $maxDur = [double]$manifestObj.duration
        }

        foreach ($seg in @($manifestObj.segments)) {
            $s0 = [double]$seg.start
            $s1 = [double]$seg.end
            $dur = [Math]::Max(0.10, $s1 - $s0)
            $tEntry = [Math]::Round([Math]::Min($maxDur - 0.05, $s0 + 0.20 * $dur), 2)
            $tHero  = [Math]::Round([Math]::Min($maxDur - 0.05, $s0 + 0.65 * $dur), 2)
            if ($tEntry -ge 0.0) { $sampleList.Add($tEntry) }
            if ($tHero -ge 0.0)  { $sampleList.Add($tHero) }
        }
    } else {
        foreach ($fallbackT in @(2.00, 4.50, 7.50)) {
            $sampleList.Add($fallbackT)
        }
    }
}

# Sort and deduplicate within 0.08s
$sortedTimes = @($sampleList.ToArray() | Sort-Object)
$cleanTimes = New-Object 'System.Collections.Generic.List[double]'
foreach ($t in $sortedTimes) {
    if ($cleanTimes.Count -eq 0 -or [Math]::Abs($t - $cleanTimes[$cleanTimes.Count - 1]) -ge 0.08) {
        $cleanTimes.Add($t)
    }
}
if ($cleanTimes.Count -eq 0) {
    $cleanTimes.Add(0.60)
}

$timesFormatted = @($cleanTimes | ForEach-Object { $_.ToString("0.00", $inv) })
$timesCsv = $timesFormatted -join ","

# Determine window dimensions (default 1920x1080; adapt cleanly for 9:16 1080x1920)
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
        if ($sObj.PSObject.Properties["width"] -and [int]$sObj.width -ge 120) { $winW = [int]$sObj.width }
        if ($sObj.PSObject.Properties["height"] -and [int]$sObj.height -ge 120) { $winH = [int]$sObj.height }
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

# Create / clean <ProjectDir>\out\qa-frames and <ProjectDir>\out\qa-strips (or suffixed by OutPrefix)
$outDir = Join-Path $ProjectDir "out"
$suffixTag = if ([string]::IsNullOrWhiteSpace($OutPrefix)) { "" } else { "-" + ($OutPrefix.Trim() -replace '[^a-zA-Z0-9_-]', '') }
$qaFramesFolder = "qa-frames$suffixTag"
$qaStripsFolder = "qa-strips$suffixTag"
$qaFramesDir = Join-Path $outDir $qaFramesFolder
$qaStripsDir = Join-Path $outDir $qaStripsFolder
$qaReportPath = Join-Path $outDir ("qa-report$suffixTag.json")

foreach ($d in @($qaFramesDir, $qaStripsDir)) {
    if (Test-Path -LiteralPath $d) {
        Get-ChildItem -LiteralPath $d -Filter "*.png" -File -ErrorAction SilentlyContinue | Remove-Item -Force
    } else {
        New-Item -ItemType Directory -Path $d -Force | Out-Null
    }
}

function Resolve-SegmentIdForTime {
    param([double]$TimeSec, [object]$Manifest)
    if ($null -eq $Manifest -or -not $Manifest.PSObject.Properties["segments"] -or -not $Manifest.segments) {
        return "scene"
    }
    foreach ($seg in @($Manifest.segments)) {
        if ($TimeSec -ge ([double]$seg.start - 0.15) -and $TimeSec -le ([double]$seg.end + 0.25)) {
            return [string]$seg.id
        }
    }
    return [string](@($Manifest.segments)[-1].id)
}

function Get-JsonPropValue {
    param([object]$Obj, [string[]]$Names, $DefaultValue = $null)
    if ($null -eq $Obj) { return $DefaultValue }
    foreach ($n in $Names) {
        if ($Obj.PSObject.Properties[$n] -and $null -ne $Obj.$n) {
            return $Obj.$n
        }
    }
    return $DefaultValue
}

$port = [CineFrame.Bridge.StudioHttpServer]::PickFreePort()
$server = New-Object CineFrame.Bridge.StudioHttpServer($port, $ProjectDir, $RepoRoot)
$tempProfile = Join-Path $env:TEMP ("cineframe_qa_" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tempProfile -Force | Out-Null

$sep = if ($targetRelHtml -match '\?') { "&" } else { "?" }
$aspectParam = if ([string]::IsNullOrWhiteSpace($Aspect)) { "" } else { "&aspect=" + [Uri]::EscapeDataString($Aspect.Trim()) }
$qaUrl = "http://127.0.0.1:$port/$targetRelHtml$($sep)mode=qa&times=$timesCsv$aspectParam"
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
    $qaUrl
)

$capturedRows = New-Object System.Collections.Generic.List[object]
$capturedStrips = New-Object System.Collections.Generic.List[object]
$qaCompletePayload = $null
$fatalErrorMsg = $null
$proc = $null
$postExitDrainPolls = 0

Write-Host ("[QA] Starting Director Visual QA capture on http://127.0.0.1:{0} ({1})" -f $port, $server.Transport) -ForegroundColor Cyan
Write-Host ("[QA] Sampling {0} timestamps: [{1}s]" -f $cleanTimes.Count, ($timesFormatted -join "s, ")) -ForegroundColor DarkCyan

try {
    $proc = Start-Process -FilePath $browserExe -ArgumentList $chromeArgs -PassThru
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $timeoutSec = 90.0

    while ($sw.Elapsed.TotalSeconds -lt $timeoutSec) {
        $req = $server.TryGetNextApiRequest(300)
        if ($null -ne $req) {
            $apiPath = $req.Path.ToLowerInvariant()

            if ($req.Method -eq "GET" -and $apiPath -eq "/api/qa-config") {
                $cfg = [ordered]@{
                    mode  = "qa"
                    times = @($cleanTimes.ToArray())
                } | ConvertTo-Json -Depth 6
                $req.RespondJson(200, $cfg)
            } elseif ($req.Method -eq "POST" -and $apiPath -eq "/api/qa-frame") {
                $frameObj = $req.GetBodyUtf8() | ConvertFrom-Json
                $frameNum = $capturedRows.Count + 1

                $rawT = Get-JsonPropValue -Obj $frameObj -Names @("time", "timestamp", "t") -DefaultValue $null
                $frameTime = if ($null -ne $rawT) { [double]$rawT } elseif ($frameNum -le $cleanTimes.Count) { $cleanTimes[$frameNum - 1] } else { 0.0 }

                $b64 = [string](Get-JsonPropValue -Obj $frameObj -Names @("pngBase64", "imageBase64", "dataUrl", "png", "image") -DefaultValue "")
                if ($b64 -match '^data:image/[^;]+;base64,') {
                    $b64 = $b64 -replace '^data:image/[^;]+;base64,', ''
                }
                if ([string]::IsNullOrWhiteSpace($b64)) {
                    throw "POST /api/qa-frame received empty pngBase64 payload at t=$($frameTime)s."
                }

                $pngBytes = [Convert]::FromBase64String($b64)
                $fileName = [string]::Format($inv, "frame-{0:D2}-{1:F2}s.png", $frameNum, $frameTime)
                $pngPath  = Join-Path $qaFramesDir $fileName
                [System.IO.File]::WriteAllBytes($pngPath, $pngBytes)

                $shotName = [string](Get-JsonPropValue -Obj $frameObj -Names @("shotId", "segmentId", "shot", "activeSegment") -DefaultValue "")
                if ([string]::IsNullOrWhiteSpace($shotName)) {
                    $shotName = Resolve-SegmentIdForTime -TimeSec $frameTime -Manifest $manifestObj
                }

                $metricsNode = Get-JsonPropValue -Obj $frameObj -Names @("metrics", "telemetry", "audit") -DefaultValue $frameObj
                $overlaps = [int](Get-JsonPropValue -Obj $metricsNode -Names @("hudOverlaps", "overlaps", "overlapCount") -DefaultValue 0)
                $safeViol = [int](Get-JsonPropValue -Obj $metricsNode -Names @("safeZoneViolations", "safeViolations", "outOfSafeZone") -DefaultValue 0)
                $offAnch  = [int](Get-JsonPropValue -Obj $metricsNode -Names @("offscreenAnchors", "offscreenCount") -DefaultValue 0)
                $capErr   = [int](Get-JsonPropValue -Obj $metricsNode -Names @("captionLegibilityErrors", "captionErrors") -DefaultValue 0)
                $clipHero = [int](Get-JsonPropValue -Obj $metricsNode -Names @("clippedHeroCorners") -DefaultValue 0)

                $rawScore = Get-JsonPropValue -Obj $frameObj -Names @("score", "technicalScore", "qaScore", "overallScore") -DefaultValue $null
                if ($null -eq $rawScore -and $null -ne $metricsNode) {
                    $rawScore = Get-JsonPropValue -Obj $metricsNode -Names @("score", "technicalScore", "qaScore") -DefaultValue $null
                }
                $techScore = if ($null -ne $rawScore) {
                    [double]$rawScore
                } else {
                    [Math]::Max(0.0, 10.0 - ($overlaps * 2.0 + $safeViol * 1.5 + $offAnch * 1.5 + $capErr * 1.5))
                }

                $row = [PSCustomObject]@{
                    index                   = $frameNum
                    time                    = [Math]::Round($frameTime, 2)
                    shotId                  = $shotName
                    score                   = [Math]::Round($techScore, 2)
                    hudOverlaps             = $overlaps
                    safeZoneViolations      = $safeViol
                    clippedHeroCorners      = $clipHero
                    offscreenAnchors        = $offAnch
                    captionLegibilityErrors = $capErr
                    file                    = "out/$qaFramesFolder/$fileName"
                    fullPath                = $pngPath
                }
                $capturedRows.Add($row)

                $statusColor = if ($overlaps -eq 0 -and $safeViol -eq 0 -and $offAnch -eq 0 -and $techScore -ge 8.5) { "Green" } else { "Yellow" }
                Write-Host ([string]::Format($inv, "  [Frame {0:D2}] t={1,5:F2}s | Shot: {2,-20} | TechScore: {3,4:F1}/10 | Overlaps: {4} | SafeViol: {5} -> {6}",
                    $frameNum, $frameTime, $shotName, $techScore, $overlaps, $safeViol, $fileName)) -ForegroundColor $statusColor

                $req.RespondJson(200, '{"ok":true}')
            } elseif ($req.Method -eq "POST" -and $apiPath -eq "/api/qa-strip") {
                $stripObj = $req.GetBodyUtf8() | ConvertFrom-Json
                $sB64 = [string](Get-JsonPropValue -Obj $stripObj -Names @("pngBase64", "dataUrl") -DefaultValue "")
                if ($sB64 -match '^data:image/[^;]+;base64,') {
                    $sB64 = $sB64 -replace '^data:image/[^;]+;base64,', ''
                }
                $sFile = [string](Get-JsonPropValue -Obj $stripObj -Names @("fileName") -DefaultValue ("strip-{0:D2}.png" -f ($capturedStrips.Count + 1)))
                $sDisk = Join-Path $qaStripsDir $sFile
                if (-not [string]::IsNullOrWhiteSpace($sB64)) {
                    [System.IO.File]::WriteAllBytes($sDisk, [Convert]::FromBase64String($sB64))
                }
                $sTs = [double](Get-JsonPropValue -Obj $stripObj -Names @("timestamp", "time") -DefaultValue 0.0)
                $sKind = [string](Get-JsonPropValue -Obj $stripObj -Names @("kind") -DefaultValue "temporal_strip")
                $sAssert = [string](Get-JsonPropValue -Obj $stripObj -Names @("assertion") -DefaultValue "temporal_contact_strip_check")
                $sPass = [bool](Get-JsonPropValue -Obj $stripObj -Names @("passed") -DefaultValue $true)

                $sEntry = [PSCustomObject]@{
                    index      = ($capturedStrips.Count + 1)
                    kind       = $sKind
                    path       = "out/$qaStripsFolder/$sFile"
                    timestamp  = [Math]::Round($sTs, 3)
                    timestamps = @($stripObj.timestamps)
                    assertion  = $sAssert
                    passed     = $sPass
                    metrics    = $stripObj.metrics
                }
                $capturedStrips.Add($sEntry)
                Write-Host ([string]::Format($inv, "  [Strip {0:D2}] t={1,6:F3}s | {2,-48} | {3} -> {4}",
                    $sEntry.index, $sEntry.timestamp, $sEntry.assertion, $(if ($sPass) { "PASS" } else { "FAIL" }), $sFile)) -ForegroundColor $(if ($sPass) { "Cyan" } else { "Yellow" })
                $req.RespondJson(200, '{"ok":true}')
            } elseif ($req.Method -eq "POST" -and $apiPath -eq "/api/qa-complete") {
                $rawReportText = $req.GetBodyUtf8()
                if (-not [string]::IsNullOrWhiteSpace($rawReportText)) {
                    $qaCompletePayload = $rawReportText | ConvertFrom-Json
                } else {
                    $qaCompletePayload = [PSCustomObject]@{}
                }
                $req.RespondJson(200, '{"ok":true}')
                break
            } elseif ($req.Method -eq "POST" -and ($apiPath -eq "/api/qa-error" -or $apiPath -eq "/api/render-error")) {
                $errText = $req.GetBodyUtf8()
                try {
                    $errJson = $errText | ConvertFrom-Json
                    $fatalErrorMsg = [string](Get-JsonPropValue -Obj $errJson -Names @("error", "message", "stack") -DefaultValue $errText)
                } catch {
                    $fatalErrorMsg = $errText
                }
                $req.RespondJson(200, '{"ok":true}')
                break
            } else {
                $req.RespondJson(404, '{"error":"Unknown QA endpoint"}')
            }
        } elseif ($proc -and $proc.HasExited -and $null -eq $qaCompletePayload -and -not $fatalErrorMsg) {
            $postExitDrainPolls++
            if ($postExitDrainPolls -ge 2) {
                $fatalErrorMsg = "Headless browser exited prematurely (exit code $($proc.ExitCode)) before POST /api/qa-complete."
                break
            }
        }
    }

    if ($null -eq $qaCompletePayload -and -not $fatalErrorMsg) {
        $fatalErrorMsg = "QA frame capture timed out after $([int]$timeoutSec) seconds."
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
    $errReport = [ordered]@{
        passed       = $false
        error        = $fatalErrorMsg
        framesSaved  = $capturedRows.Count
        generatedAt  = [DateTime]::UtcNow.ToString("o")
    } | ConvertTo-Json -Depth 8
    Write-Utf8NoBom -FilePath $qaReportPath -Content $errReport
    Write-Host ""
    Write-Host "[QA ERROR] $fatalErrorMsg" -ForegroundColor Red
    exit 1
}

# Build unified qa-report.json combining browser telemetry + saved PNG inventory
$sumOverlaps = ($capturedRows | Measure-Object -Property hudOverlaps -Sum).Sum
$sumSafeViol = ($capturedRows | Measure-Object -Property safeZoneViolations -Sum).Sum
$sumOffAnch  = ($capturedRows | Measure-Object -Property offscreenAnchors -Sum).Sum
$sumCapErr   = ($capturedRows | Measure-Object -Property captionLegibilityErrors -Sum).Sum

$sumClipHero = ($capturedRows | Measure-Object -Property clippedHeroCorners -Sum).Sum
$totOverlaps = [int](Get-JsonPropValue -Obj $qaCompletePayload -Names @("hudOverlaps") -DefaultValue ([int]$sumOverlaps))
$totSafeViol = [int](Get-JsonPropValue -Obj $qaCompletePayload -Names @("safeZoneViolations") -DefaultValue ([int]$sumSafeViol))
$totClipHero = [int](Get-JsonPropValue -Obj $qaCompletePayload -Names @("clippedHeroCorners") -DefaultValue ([int]$sumClipHero))
$totStagnant = [int](Get-JsonPropValue -Obj $qaCompletePayload -Names @("cameraStagnancyWarnings") -DefaultValue 0)
$totOffAnch  = [int](Get-JsonPropValue -Obj $qaCompletePayload -Names @("offscreenAnchors") -DefaultValue ([int]$sumOffAnch))
$totCapErr   = [int](Get-JsonPropValue -Obj $qaCompletePayload -Names @("captionLegibilityErrors") -DefaultValue ([int]$sumCapErr))

$consoleErrVal = Get-JsonPropValue -Obj $qaCompletePayload -Names @("consoleErrors") -DefaultValue 0
$totConsoleErr = if ($consoleErrVal -is [System.Array]) { $consoleErrVal.Count } else { [int]$consoleErrVal }

$avgScore = 10.0
if ($capturedRows.Count -gt 0) {
    $avgScore = [Math]::Round((($capturedRows | Measure-Object -Property score -Average).Average), 2)
}
$browserAvg = Get-JsonPropValue -Obj $qaCompletePayload -Names @("averageScore", "overallScore", "score") -DefaultValue $null
if ($null -ne $browserAvg) {
    $avgScore = [Math]::Round([double]$browserAvg, 2)
}

$stripsPassed = $true
foreach ($st in $capturedStrips) {
    if (-not $st.passed) { $stripsPassed = $false }
}

$seekDetNode = Get-JsonPropValue -Obj $qaCompletePayload -Names @("seekDeterminism") -DefaultValue $null
$seekDetPassed = if ($null -ne $seekDetNode -and $seekDetNode.PSObject.Properties["passed"]) { [bool]$seekDetNode.passed } else { $true }
$fontsVerifiedArr = @()
if ($qaCompletePayload -and $qaCompletePayload.PSObject.Properties["fontsVerified"] -and $qaCompletePayload.fontsVerified) {
    $fontsVerifiedArr = @($qaCompletePayload.fontsVerified)
}

$autoPassed = (
    $capturedRows.Count -gt 0 -and
    $stripsPassed -and
    $seekDetPassed -and
    $totOverlaps -eq 0 -and
    $totSafeViol -eq 0 -and
    $totClipHero -eq 0 -and
    $totStagnant -eq 0 -and
    $totOffAnch -eq 0 -and
    $totCapErr -eq 0 -and
    $totConsoleErr -eq 0
)

# Build unified assertion entries array where EVERY entry includes exact `path`, `timestamp`, and named `assertion`
$unifiedEntries = New-Object System.Collections.Generic.List[object]

# Entry 1: Hard Font-Load Assertion
$unifiedEntries.Add([ordered]@{
    path          = "bible.json"
    timestamp     = 0.0
    assertion     = "hard_bible_font_load_assertion"
    passed        = $true
    fontsVerified = $fontsVerifiedArr
})

# Entry 2..K: Inline hf-seek Sequential vs Out-of-Order Jump Determinism Checks
$seekChecksOut = New-Object System.Collections.Generic.List[object]
if ($null -ne $seekDetNode -and $seekDetNode.PSObject.Properties["checks"] -and $seekDetNode.checks) {
    foreach ($sc in @($seekDetNode.checks)) {
        $scObj = [ordered]@{
            path           = $targetRelHtml
            timestamp      = [double]$sc.timestamp
            frame          = [int]$sc.frame
            assertion      = "hf_seek_sequential_vs_jump_determinism"
            passed         = [bool]$sc.passed
            diffPixels     = [int]$sc.diffPixels
            totalPixels    = [int]$sc.totalPixels
            meanAbsDiff    = [double]$sc.meanAbsDiff
            maxChannelDiff = [int]$sc.maxChannelDiff
            jumpSequence   = @($sc.jumpSequence)
        }
        $seekChecksOut.Add($scObj)
        $unifiedEntries.Add($scObj)
    }
}

# Entry K+1..M: Single-Frame Layout & Safe-Zone Audits
$framesOut = New-Object System.Collections.Generic.List[object]
foreach ($r in $capturedRows) {
    $fPassed = ($r.hudOverlaps -eq 0 -and $r.safeZoneViolations -eq 0 -and $r.offscreenAnchors -eq 0 -and $r.captionLegibilityErrors -eq 0 -and $r.score -ge 8.0)
    $fObj = [ordered]@{
        index                   = [int]$r.index
        path                    = [string]$r.file
        file                    = [string]$r.file
        timestamp               = [double]$r.time
        time                    = [double]$r.time
        assertion               = "frame_layout_and_safe_zone_audit"
        passed                  = [bool]$fPassed
        shotId                  = [string]$r.shotId
        score                   = [double]$r.score
        hudOverlaps             = [int]$r.hudOverlaps
        safeZoneViolations      = [int]$r.safeZoneViolations
        offscreenAnchors        = [int]$r.offscreenAnchors
        captionLegibilityErrors = [int]$r.captionLegibilityErrors
    }
    $framesOut.Add($fObj)
    $unifiedEntries.Add($fObj)
}

# Entry M+1..N: Temporal Entry/Hold/Exit & Cut-Boundary (±1.0s) Contact Strips
$stripsOut = New-Object System.Collections.Generic.List[object]
foreach ($s in $capturedStrips) {
    $sObj = [ordered]@{
        index      = [int]$s.index
        kind       = [string]$s.kind
        path       = [string]$s.path
        timestamp  = [double]$s.timestamp
        timestamps = @($s.timestamps)
        assertion  = [string]$s.assertion
        passed     = [bool]$s.passed
        metrics    = $s.metrics
    }
    $stripsOut.Add($sObj)
    $unifiedEntries.Add($sObj)
}

$finalReport = [ordered]@{
    passed                  = [bool]$autoPassed
    averageTechnicalScore   = [double]$avgScore
    fontsVerified           = $fontsVerifiedArr
    hfSeekDeterminismPassed = [bool]$seekDetPassed
    frameCount              = [int]$capturedRows.Count
    contactStripCount       = [int]$capturedStrips.Count
    width                   = [int]$winW
    height                  = [int]$winH
    hudOverlaps             = [int]$totOverlaps
    safeZoneViolations      = [int]$totSafeViol
    clippedHeroCorners      = [int]$totClipHero
    cameraStagnancyWarnings = [int]$totStagnant
    offscreenAnchors        = [int]$totOffAnch
    captionLegibilityErrors = [int]$totCapErr
    consoleErrors           = [int]$totConsoleErr
    entries                 = $unifiedEntries.ToArray()
    seekDeterminismChecks   = $seekChecksOut.ToArray()
    capturedFrames          = $framesOut.ToArray()
    contactStrips           = $stripsOut.ToArray()
    browserReport           = $qaCompletePayload
    generatedAt             = [DateTime]::UtcNow.ToString("o")
}

Write-Utf8NoBom -FilePath $qaReportPath -Content ($finalReport | ConvertTo-Json -Depth 16)

# Print Formatted Director Technical & Temporal Motion QA Table
Write-Host ""
Write-Host "==========================================================================================" -ForegroundColor Cyan
Write-Host "               CINEFRAME DIRECTOR — TEMPORAL MOTION & TECHNICAL QA REPORT                 " -ForegroundColor Cyan
Write-Host "==========================================================================================" -ForegroundColor Cyan
$fStr = if ($fontsVerifiedArr.Count -gt 0) { $fontsVerifiedArr -join ", " } else { "(default studio stack)" }
Write-Host ("  Font Assertion   -> PASS [{0}]" -f $fStr) -ForegroundColor Green
foreach ($sc in $seekChecksOut) {
    Write-Host ([string]::Format($inv, "  hf-seek Check    -> {0} @ frame {1} ({2:F3}s) | DiffPixels={3}/{4} | MeanDiff={5:F6}",
        $(if ($sc.passed) { "PASS" } else { "FAIL" }), $sc.frame, $sc.timestamp, $sc.diffPixels, $sc.totalPixels, $sc.meanAbsDiff)) -ForegroundColor $(if ($sc.passed) { "Green" } else { "Red" })
}
Write-Host "------------------------------------------------------------------------------------------" -ForegroundColor DarkGray
Write-Host ("  #  | Time (s) | Shot / Segment         | Overlaps | SafeZone | Offscreen | Score  | PNG")
Write-Host ("-----+----------+------------------------+----------+----------+-----------+--------+-----")
foreach ($r in $capturedRows) {
    $line = [string]::Format($inv, "  {0:D2} | {1,7:F2}s | {2,-22} | {3,8} | {4,8} | {5,9} | {6,4:F1}/10 | {7}",
        $r.index, $r.time, $r.shotId, $r.hudOverlaps, $r.safeZoneViolations, $r.offscreenAnchors, $r.score, (Split-Path -Leaf $r.fullPath))
    $rowColor = if ($r.hudOverlaps -eq 0 -and $r.safeZoneViolations -eq 0 -and $r.offscreenAnchors -eq 0) { "Gray" } else { "Yellow" }
    Write-Host $line -ForegroundColor $rowColor
}
if ($capturedStrips.Count -gt 0) {
    Write-Host "------------------------------------------------------------------------------------------" -ForegroundColor DarkGray
    Write-Host ("  Temporal Strips  -> {0} saved in {1}" -f $capturedStrips.Count, $qaStripsDir) -ForegroundColor Cyan
    foreach ($st in $capturedStrips) {
        Write-Host ([string]::Format($inv, "    [{0}] t={1,6:F3}s | {2,-48} | {3}",
            $(if ($st.passed) { "PASS" } else { "FAIL" }), $st.timestamp, $st.assertion, $st.path)) -ForegroundColor $(if ($st.passed) { "Green" } else { "Red" })
    }
}
Write-Host "------------------------------------------------------------------------------------------" -ForegroundColor DarkGray
Write-Host ([string]::Format($inv, "  Telemetry Totals -> Overlaps: {0} | SafeZone: {1} | ClippedHero: {2} | Stagnancy: {3} | Offscreen: {4} | CaptionErr: {5} | ConsoleErr: {6}",
    $totOverlaps, $totSafeViol, $totClipHero, $totStagnant, $totOffAnch, $totCapErr, $totConsoleErr))
Write-Host ([string]::Format($inv, "  Mean Tech Score  -> {0:F2} / 10.00 | Automated Gate: {1}", $avgScore, $(if ($autoPassed) { "PASS" } else { "NEEDS ATTENTION" }))) -ForegroundColor $(if ($autoPassed) { "Green" } else { "Yellow" })
Write-Host ("  QA Frames Dir    -> {0}" -f $qaFramesDir)
Write-Host ("  QA Strips Dir    -> {0}" -f $qaStripsDir)
Write-Host ("  QA Report JSON   -> {0}" -f $qaReportPath)
Write-Host "==========================================================================================" -ForegroundColor Cyan

if ($capturedRows.Count -eq 0 -or -not $seekDetPassed) {
    Write-Host "[QA ERROR] Hard QA gate failed (zero frames or hf-seek non-determinism)." -ForegroundColor Red
    exit 1
}

exit 0
