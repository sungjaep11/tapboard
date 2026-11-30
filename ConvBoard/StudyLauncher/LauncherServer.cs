using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace TapBoard.StudyLauncher
{
    internal sealed class LauncherServer : IDisposable
    {
        internal const int Port = 47832;
        internal const string Host = "127.0.0.1:47832", Origin = "http://127.0.0.1:47832";
        private readonly TcpListener listener = new TcpListener(IPAddress.Loopback, Port);
        private readonly byte[] page;
        private readonly ILauncherController controller;
        private readonly ITouchProxy proxy;
        private volatile bool stopped;
        private int clients;

        internal LauncherServer(byte[] page, ILauncherController controller, ITouchProxy proxy)
        {
            this.page = page; this.controller = controller; this.proxy = proxy;
            try
            {
                listener.ExclusiveAddressUse = true;
                listener.Start(12);
                new Thread(Accept) { IsBackground = true, Name = "Study launcher HTTP" }.Start();
            }
            catch { listener.Stop(); throw; }
        }

        private void Accept()
        {
            while (!stopped)
            {
                TcpClient client;
                try { client = listener.AcceptTcpClient(); }
                catch (SocketException) { if (stopped) return; continue; }
                catch (ObjectDisposedException) { return; }
                if (Interlocked.Increment(ref clients) > 12)
                { Interlocked.Decrement(ref clients); client.Close(); continue; }
                ThreadPool.QueueUserWorkItem(_ =>
                {
                    try
                    {
                        using (client)
                        {
                            client.ReceiveTimeout = 2000; client.SendTimeout = 3000;
                            using (var stream = client.GetStream()) Serve(stream, stream, page, controller, proxy);
                        }
                    }
                    catch (IOException) { }
                    catch (SocketException) { }
                    finally { Interlocked.Decrement(ref clients); }
                });
            }
        }

        // No persistent connections, request bodies, transfer encoding, redirects, or filesystem routes.
        internal static void Serve(Stream input, Stream output, byte[] page, ILauncherController controller, ITouchProxy proxy)
        {
            var bytes = new byte[8192];
            var reading = Stopwatch.StartNew();
            int count = 0, end = -1;
            while (count < bytes.Length)
            {
                if (reading.ElapsedMilliseconds > 3000) break;
                int n = input.Read(bytes, count, bytes.Length - count);
                if (n == 0) break;
                int scan = Math.Max(0, count - 3); count += n;
                for (int i = scan; i <= count - 4; i++)
                    if (bytes[i] == 13 && bytes[i + 1] == 10 && bytes[i + 2] == 13 && bytes[i + 3] == 10)
                    { end = i; break; }
                if (end >= 0) break;
            }
            if (end < 0 || count != end + 4) { Send(output, 400, "text/plain", new byte[0]); return; }
            for (int i = 0; i < end; i++)
                if (bytes[i] > 126 || bytes[i] < 32 && bytes[i] != 13 && bytes[i] != 10 && bytes[i] != 9)
                { Send(output, 400, "text/plain", new byte[0]); return; }
            string[] lines = Encoding.ASCII.GetString(bytes, 0, end).Split(new[] { "\r\n" }, StringSplitOptions.None);
            string[] first = lines[0].Split(' ');
            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 1; i < lines.Length; i++)
            {
                int colon = lines[i].IndexOf(':');
                if (colon < 1 || lines[i].IndexOf('\r') >= 0 || lines[i].IndexOf('\n') >= 0 ||
                    !Regex.IsMatch(lines[i].Substring(0, colon), "^[A-Za-z0-9-]+$"))
                { Send(output, 400, "text/plain", new byte[0]); return; }
                string name = lines[i].Substring(0, colon);
                if (headers.ContainsKey(name)) { Send(output, 400, "text/plain", new byte[0]); return; }
                headers.Add(name, lines[i].Substring(colon + 1).Trim());
            }
            string host, origin, token, length;
            if (first.Length != 3 || first[2] != "HTTP/1.1" || headers.ContainsKey("Transfer-Encoding") ||
                headers.ContainsKey("Expect") || headers.ContainsKey("Upgrade") ||
                headers.TryGetValue("Content-Length", out length) && length != "0")
            { Send(output, 400, "text/plain", new byte[0]); return; }
            if (!headers.TryGetValue("Host", out host) || host != Host ||
                headers.TryGetValue("Origin", out origin) && origin != Origin)
            { Send(output, 403, "text/plain", new byte[0]); return; }
            string method = first[0], path = first[1];
            if (method == "GET" && path == "/") { Send(output, 200, "text/html; charset=utf-8", page); return; }
            if (!headers.TryGetValue("X-TapBoard-Study", out token) || token != "1")
            { Send(output, 403, "text/plain", new byte[0]); return; }
            try
            {
                if (method == "GET" && path == "/launcher/status")
                { SendJson(output, 200, controller.GetStatus()); return; }
                if (method == "GET" && ValidTouchTarget(path))
                { Send(output, 200, "application/json; charset=utf-8", proxy.Read(path)); return; }
                if (method == "POST" && (path == "/launcher/switch/tapboard" || path == "/launcher/switch/convboard"))
                {
                    if (!headers.TryGetValue("Origin", out origin) || origin != Origin)
                    { Send(output, 403, "text/plain", new byte[0]); return; }
                    var result = controller.Switch(path.Substring("/launcher/switch/".Length));
                    SendJson(output, result.StatusCode, result.State); return;
                }
                Send(output, 404, "text/plain", new byte[0]);
            }
            catch (Exception error)
            { SendJson(output, 503, new LauncherStatus(null, false, false, "실험 연결 실패: " + error.GetBaseException().Message)); }
        }

        internal static bool ValidTouchTarget(string target)
        {
            if (target == "/touch") return true;
            if (target == null || target.Length > 200 || !Regex.IsMatch(target, "^/touch\\?session=[A-Za-z0-9_-]{1,128}&after=[0-9]{1,19}$")) return false;
            long after;
            return long.TryParse(target.Substring(target.LastIndexOf('=') + 1), NumberStyles.None, CultureInfo.InvariantCulture, out after);
        }
        private static void SendJson(Stream output, int code, LauncherStatus status)
        { Send(output, code, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(status.ToJson())); }
        private static void Send(Stream output, int code, string mime, byte[] body)
        {
            string label = code == 200 ? "OK" : code == 400 ? "Bad Request" : code == 403 ? "Forbidden" :
                code == 404 ? "Not Found" : code == 409 ? "Conflict" : "Service Unavailable";
            byte[] head = Encoding.ASCII.GetBytes("HTTP/1.1 " + code + " " + label + "\r\nConnection: close\r\nCache-Control: no-store\r\n" +
                "X-TapBoard-Launcher: 1\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: frame-ancestors 'none'\r\n" +
                "Content-Type: " + mime + "\r\nContent-Length: " + body.Length.ToString(CultureInfo.InvariantCulture) + "\r\n\r\n");
            output.Write(head, 0, head.Length); output.Write(body, 0, body.Length);
        }
        public void Dispose() { stopped = true; listener.Stop(); }
    }
}
