using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using TapBoard.StudyLauncher;

namespace StudyLauncherChecks
{
    internal static class Program
    {
        private const string Host = "127.0.0.1:47832", Origin = "http://" + Host;
        private static readonly byte[] Page = Encoding.UTF8.GetBytes("<!doctype html><p>키보드 실행</p>");
        private static int checks;

        private sealed class Controller : ILauncherController
        {
            internal readonly List<string> Requests = new List<string>();
            internal LauncherStatus State = new LauncherStatus("tapboard", true, false, null);
            internal int ResultCode = 200;
            public LauncherStatus GetStatus() { return State; }
            public SwitchResult Switch(string keyboard)
            {
                Requests.Add(keyboard);
                return new SwitchResult(ResultCode, State);
            }
        }

        private sealed class Proxy : ITouchProxy
        {
            internal readonly List<string> Requests = new List<string>();
            internal bool Fail;
            public byte[] Read(string target)
            {
                Requests.Add(target);
                if (Fail) throw new IOException("simulated disconnected keyboard");
                return Encoding.UTF8.GetBytes("{\"events\":[]}");
            }
        }

        private sealed class KeyboardHost : IKeyboardHost
        {
            internal readonly List<KeyboardProcess> Processes = new List<KeyboardProcess>();
            internal readonly List<string> Operations = new List<string>();
            internal readonly HashSet<string> Missing = new HashSet<string>();
            internal int? Owner;
            internal bool RefuseClose, DelayExit;
            internal Action Starting;
            private int nextId = 10;
            public long NowMilliseconds { get; private set; }
            public IList<KeyboardProcess> GetProcesses() { return Processes.ToArray(); }
            public int? GetFeedOwner() { return Owner; }
            public bool Exists(string keyboard) { return !Missing.Contains(keyboard); }
            internal KeyboardProcess Add(string keyboard)
            {
                var process = new KeyboardProcess(nextId++, keyboard);
                Processes.Add(process); Owner = process.Id;
                return process;
            }
            public KeyboardProcess Start(string keyboard)
            {
                Operations.Add("start:" + keyboard); Starting?.Invoke();
                return Add(keyboard);
            }
            public bool Close(KeyboardProcess process)
            {
                Operations.Add("close:" + process.Keyboard);
                if (RefuseClose) return false;
                if (!DelayExit)
                {
                    Processes.RemoveAll(p => p.Id == process.Id);
                    if (Owner == process.Id) Owner = null;
                }
                return true;
            }
            public bool HasExited(KeyboardProcess process) { return Processes.All(p => p.Id != process.Id); }
            public void Sleep(int milliseconds) { NowMilliseconds += milliseconds; }
        }

        private sealed class Probe : ITouchProbe
        {
            private readonly KeyboardHost host;
            internal bool NeverReady;
            internal Probe(KeyboardHost host) { this.host = host; }
            public TouchObservation Inspect()
            {
                var process = host.Processes.FirstOrDefault(p => p.Id == host.Owner);
                return new TouchObservation {
                    Keyboard = process?.Keyboard,
                    SessionId = process == null ? null : "session-" + process.Id,
                    Ready = process != null && !NeverReady,
                    Error = process == null ? "Keyboard is not running" : null
                };
            }
        }

        private sealed class Response
        {
            internal readonly int Code;
            internal readonly string Head, Body;
            internal Response(byte[] bytes)
            {
                var text = Encoding.UTF8.GetString(bytes);
                int split = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
                Require(split > 0, "HTTP response has complete headers");
                Head = text.Substring(0, split);
                Body = text.Substring(split + 4);
                Code = int.Parse(Head.Split(' ')[1]);
                string length = Head.Split(new[] { "\r\n" }, StringSplitOptions.None)
                    .Single(line => line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase)).Split(':')[1];
                Require(int.Parse(length) == Encoding.UTF8.GetByteCount(Body), "Content-Length counts UTF-8 bytes");
            }
        }

        private static void Require(bool value, string message)
        { if (!value) throw new Exception(message); }

        private static void Check(string name, Action check)
        { check(); checks++; Console.WriteLine("PASS: " + name); }

        private static Response Raw(string request, Controller controller = null, Proxy proxy = null)
        {
            using var input = new MemoryStream(Encoding.UTF8.GetBytes(request));
            using var output = new MemoryStream();
            LauncherServer.Serve(input, output, Page, controller ?? new Controller(), proxy ?? new Proxy());
            return new Response(output.ToArray());
        }

        private static Response Http(string method, string target, Controller controller = null, Proxy proxy = null,
            string host = Host, string origin = Origin, bool apiHeader = true, string extra = "", string body = "")
        {
            return Raw(method + " " + target + " HTTP/1.1\r\nHost: " + host + "\r\n" +
                (origin == null ? "" : "Origin: " + origin + "\r\n") +
                (apiHeader ? "X-TapBoard-Study: 1\r\n" : "") + extra +
                "Content-Length: " + Encoding.UTF8.GetByteCount(body) + "\r\n\r\n" + body, controller, proxy);
        }

        private static void Rejected(string method, string target, string host = Host, string origin = Origin,
            bool apiHeader = true, string extra = "", string body = "")
        {
            var controller = new Controller(); var proxy = new Proxy();
            var response = Http(method, target, controller, proxy, host, origin, apiHeader, extra, body);
            Require(response.Code >= 400 && response.Code < 500, "Reject unsafe request: " + method + " " + target);
            Require(controller.Requests.Count == 0 && proxy.Requests.Count == 0, "Rejected request has no side effects");
            Require(!response.Head.Contains("Access-Control-Allow-Origin", StringComparison.OrdinalIgnoreCase), "No cross-origin grant");
        }

        private static void CheckCommands()
        {
            Check("only fixed launcher URIs and an empty command are accepted", () =>
            {
                Require(LaunchCommand.TryParse(Array.Empty<string>(), out var empty) && empty == null, "No arguments opens launcher");
                foreach (string target in new[] { "open", "tapboard", "convboard" })
                {
                    Require(LaunchCommand.TryParse(new[] { "tapboard-study://" + target + "/" }, out var keyboard), target);
                    Require(keyboard == (target == "open" ? null : target), "Mapped target " + target);
                }
            });
            Check("URI parsing rejects alternate schemes, arguments, encoding and command injection", () =>
            {
                foreach (string value in new[] {
                    "", "tapboard", "convboard", "open", "tapboard-study://tapboard", "Tapboard-study://tapboard/",
                    "tapboard-study://TAPBOARD/", "tapboard-study://unknown/", "tapboard-study://tapboard/?exe=cmd",
                    "tapboard-study://tapboard/#ignored", "tapboard-study://tapboard/extra", "tapboard-study://%74apboard/",
                    "tapboard-study://user@tapboard/", "tapboard-study://tapboard:47832/", "tapboard-study://tapboard/\r\n",
                    "tapboard-study://tapboard/ & calc.exe", "file:///C:/Windows/System32/cmd.exe", "https://example.com/",
                    " tapboard-study://tapboard/", "tapboard-study://tapboard/ " })
                    Require(!LaunchCommand.TryParse(new[] { value }, out _), "Reject URI " + value);
                Require(!LaunchCommand.TryParse(new[] { "tapboard-study://open/", "tapboard-study://tapboard/" }, out _), "Reject multiple args");
                Require(!LaunchCommand.TryParse(null, out _), "Reject null argument list");
            });
        }

        private static void CheckHttp()
        {
            Check("root serves the bundled page without requiring an API header", () =>
            {
                var response = Http("GET", "/", origin: null, apiHeader: false);
                Require(response.Code == 200 && response.Body == Encoding.UTF8.GetString(Page), "Exact page content");
                Require(response.Head.Contains("no-store", StringComparison.OrdinalIgnoreCase), "Do not cache stale launcher state");
            });
            Check("status and switch responses preserve backend status", () =>
            {
                var controller = new Controller();
                var status = Http("GET", "/launcher/status", controller, origin: null);
                Require(status.Code == 200, "Status route");
                using var parsed = JsonDocument.Parse(status.Body);
                Require(parsed.RootElement.GetProperty("keyboard").GetString() == "tapboard", "Selected keyboard");
                foreach (string keyboard in new[] { "tapboard", "convboard" })
                    Require(Http("POST", "/launcher/switch/" + keyboard, controller).Code == 200, "Switch " + keyboard);
                Require(controller.Requests.SequenceEqual(new[] { "tapboard", "convboard" }), "Only fixed targets reach controller");
                controller.ResultCode = 409;
                Require(Http("POST", "/launcher/switch/convboard", controller).Code == 409, "Busy response preserved");
                controller.ResultCode = 200;
                Require(Raw("POST /launcher/switch/tapboard HTTP/1.1\r\nHost: " + Host + "\r\nOrigin: " + Origin +
                    "\r\nX-TapBoard-Study: 1\r\n\r\n", controller).Code == 200, "Empty POST does not require Content-Length");
            });
            Check("request boundary rejects foreign host, origin and missing API header", () =>
            {
                foreach (string host in new[] { "localhost:47832", "127.0.0.1", "127.0.0.1:47831", "foreign.test", "127.0.0.1:47832.evil.test" })
                    Rejected("POST", "/launcher/switch/tapboard", host: host);
                foreach (string origin in new[] { "null", "https://foreign.test", "http://localhost:47832", "http://127.0.0.1:47831" })
                    Rejected("POST", "/launcher/switch/tapboard", origin: origin);
                Rejected("POST", "/launcher/switch/tapboard", origin: null);
                Rejected("POST", "/launcher/switch/tapboard", apiHeader: false);
                Rejected("GET", "/launcher/status", apiHeader: false);
                Rejected("GET", "/touch", apiHeader: false);
                Rejected("GET", "/", origin: "https://foreign.test", apiHeader: false);
            });
            Check("only explicit mutation routes accept POST with an empty body", () =>
            {
                foreach (string target in new[] { "/launcher/switch/cmd", "/launcher/switch/TapBoard", "/launcher/switch/tapboard/", "/launcher/switch/tapboard?x=1", "/launcher/switch/%74apboard", "/launcher/switch/../tapboard", "/launcher/status", "/touch", "/" })
                    Rejected("POST", target);
                foreach (string method in new[] { "GET", "PUT", "DELETE", "OPTIONS", "HEAD" })
                    Rejected(method, "/launcher/switch/tapboard");
                Rejected("POST", "/launcher/switch/tapboard", body: "convboard");
                Rejected("POST", "/launcher/switch/tapboard", body: "{\"keyboard\":\"cmd.exe\"}");
            });
            Check("ambiguous framing and duplicate headers do not trigger operations", () =>
            {
                foreach (string extra in new[] { "Host: " + Host + "\r\n", "host: " + Host + "\r\n", "Origin: " + Origin + "\r\n", "X-TapBoard-Study: 1\r\n", "Content-Length: 0\r\n", "Transfer-Encoding: chunked\r\n" })
                    Rejected("POST", "/launcher/switch/tapboard", extra: extra);
            });
            Check("touch proxy accepts only the fixed relative cursor route", () =>
            {
                var proxy = new Proxy();
                foreach (string target in new[] { "/touch", "/touch?session=abc_123-xyz&after=0", "/touch?session=session&after=9223372036854775807" })
                {
                    var response = Http("GET", target, proxy: proxy, origin: null);
                    Require(response.Code == 200 && response.Body == "{\"events\":[]}", "Proxy response");
                    Require(proxy.Requests.Last() == target, "Proxy retains only validated relative target");
                }
                foreach (string target in new[] { "/touch/", "/touch?session=&after=0", "/touch?session=a&after=-1", "/touch?session=a&after=9223372036854775808", "/touch?session=a&after=1&url=https://example.com", "/touch?after=0&session=a", "/touch?session=a%26after=0&after=0", "/touch?session=a&after=+1", "/touch?session=a&after=1.0", "/touch?session=" + new string('a', 129) + "&after=0", "http://example.com/touch", "//example.com/touch" })
                    Rejected("GET", target);
            });
            Check("disconnected keyboard reports a gateway failure", () =>
            {
                var response = Http("GET", "/touch", proxy: new Proxy { Fail = true });
                Require(response.Code >= 500 && response.Code <= 504, "Proxy failure is visible");
            });
        }

        private static void CheckLifecycle()
        {
            Check("switch closes the owned old keyboard before starting the selected one", () =>
            {
                var host = new KeyboardHost(); host.Add("tapboard");
                var controller = new KeyboardController(host, new Probe(host));
                var switched = controller.Switch("convboard");
                Require(switched.StatusCode == 200 && switched.State.Ready && switched.State.Keyboard == "convboard", "Selected keyboard ready");
                Require(host.Operations.SequenceEqual(new[] { "close:tapboard", "start:convboard" }), "Graceful close precedes launch");
                Require(host.Processes.Count == 1 && host.Processes[0].Keyboard == "convboard", "Only selected process remains");
                Require(controller.GetStatus().Ready, "Readiness persists");
                int selectedId = host.Processes[0].Id;
                Require(controller.Switch("convboard").StatusCode == 200, "Repeated selection succeeds");
                Require(host.Processes[0].Id == selectedId && host.Operations.Count == 2, "Repeated selection preserves session");
            });
            Check("a missing target or invalid keyboard never stops the running keyboard", () =>
            {
                var host = new KeyboardHost(); host.Add("tapboard"); host.Missing.Add("convboard");
                var controller = new KeyboardController(host, new Probe(host));
                Require(controller.Switch("convboard").StatusCode == 503, "Missing target reported");
                Require(controller.Switch("cmd.exe").StatusCode == 400, "Controller validates target too");
                Require(host.Operations.Count == 0 && host.Processes.Count == 1, "Existing keyboard kept alive");
            });
            Check("a foreign port owner is never closed or replaced", () =>
            {
                var host = new KeyboardHost(); host.Add("tapboard"); host.Owner = 999;
                var controller = new KeyboardController(host, new Probe(host));
                Require(!controller.GetStatus().Ready, "Foreign feed is not ready");
                Require(controller.Switch("convboard").StatusCode == 409, "Foreign listener conflict");
                Require(host.Operations.Count == 0, "No process operations on foreign listener");
            });
            Check("failed graceful close does not start a competing keyboard", () =>
            {
                var host = new KeyboardHost { RefuseClose = true }; host.Add("tapboard");
                var result = new KeyboardController(host, new Probe(host)).Switch("convboard");
                Require(result.StatusCode == 409 && !result.State.Ready, "Close failure reported");
                Require(host.Operations.SequenceEqual(new[] { "close:tapboard" }), "No new process launched");
                Require(host.Processes.Count == 1, "Old process was not killed");
            });
            Check("a keyboard that refuses to exit times out without force termination", () =>
            {
                var host = new KeyboardHost { DelayExit = true }; host.Add("tapboard");
                var result = new KeyboardController(host, new Probe(host)).Switch("convboard");
                Require(result.StatusCode == 409 && !result.State.Ready, "Exit timeout reported");
                Require(host.NowMilliseconds >= 5000 && host.NowMilliseconds <= 5100, "Bounded close timeout");
                Require(host.Operations.SequenceEqual(new[] { "close:tapboard" }) && host.Processes.Count == 1, "No kill or competing launch");
            });
            Check("startup readiness is required and has a bounded wait", () =>
            {
                var host = new KeyboardHost();
                var controller = new KeyboardController(host, new Probe(host) { NeverReady = true });
                var result = controller.Switch("tapboard");
                Require(result.StatusCode == 503 && !result.State.Ready, "Missing heartbeat cannot become success");
                Require(host.NowMilliseconds >= 8000 && host.NowMilliseconds <= 8100, "Bounded startup timeout");
                Require(host.Operations.SequenceEqual(new[] { "start:tapboard" }), "One launch only");
                Require(!controller.GetStatus().Ready, "Unready process remains visibly unready");
            });
            Check("duplicate target processes require manual resolution", () =>
            {
                var host = new KeyboardHost(); host.Add("tapboard"); host.Add("tapboard");
                var result = new KeyboardController(host, new Probe(host)).Switch("tapboard");
                Require(result.StatusCode == 409 && host.Operations.Count == 0, "No arbitrary duplicate chosen or terminated");
            });
            Check("concurrent switch requests return busy without starting twice", () =>
            {
                var host = new KeyboardHost();
                using var entered = new ManualResetEventSlim();
                using var release = new ManualResetEventSlim();
                host.Starting = () => { entered.Set(); Require(release.Wait(3000), "Test releases startup"); };
                var controller = new KeyboardController(host, new Probe(host));
                var first = Task.Run(() => controller.Switch("tapboard"));
                try
                {
                    Require(entered.Wait(3000), "First switch reached startup");
                    Require(controller.GetStatus().Switching, "Status shows ongoing switch");
                    var second = Task.Run(() => controller.Switch("convboard"));
                    Require(second.Wait(1000), "Concurrent request does not block on startup");
                    Require(second.Result.StatusCode == 409 && second.Result.State.Switching, "Concurrent switch rejected as busy");
                }
                finally { release.Set(); }
                Require(first.Wait(3000) && first.Result.StatusCode == 200, "Original switch completes");
                Require(host.Operations.SequenceEqual(new[] { "start:tapboard" }), "Only original keyboard started");
            });
            Check("selecting a ready keyboard also closes another supported keyboard", () =>
            {
                var host = new KeyboardHost(); host.Add("convboard"); var selected = host.Add("tapboard");
                var result = new KeyboardController(host, new Probe(host)).Switch("tapboard");
                Require(result.StatusCode == 200 && result.State.Ready, "Selected owner remains ready");
                Require(host.Operations.SequenceEqual(new[] { "close:convboard" }), "Other keyboard closed without restarting selection");
                Require(host.Processes.Count == 1 && host.Processes[0].Id == selected.Id, "Selected process preserved");
            });
        }

        private static void CheckLivePortOwner()
        {
            if (!RuntimeInformation.IsOSPlatform(OSPlatform.Windows))
            { Console.WriteLine("SKIP: Windows TCP owner check requires Windows."); return; }
            var listener = new TcpListener(IPAddress.Loopback, 47831) { ExclusiveAddressUse = true };
            try
            {
                try { listener.Start(1); }
                catch (SocketException error) when (error.SocketErrorCode == SocketError.AddressAlreadyInUse)
                { Console.WriteLine("SKIP: port 47831 is already in use; existing application was left untouched."); return; }
                Check("Windows TCP ownership identifies this process's temporary listener", () =>
                {
                    var host = new WindowsKeyboardHost(AppContext.BaseDirectory);
                    Require(host.GetFeedOwner() == Environment.ProcessId, "GetExtendedTcpTable returns listener PID");
                    Require(host.GetProcesses().Count == 0, "Unrelated keyboard processes are not owned by this test directory");
                });
            }
            finally { listener.Stop(); }
        }

        private static void Main()
        {
            CheckCommands(); CheckHttp(); CheckLifecycle(); CheckLivePortOwner();
            Console.WriteLine("PASS: " + checks + " launcher checks; no keyboard process or registry was changed.");
        }
    }
}
