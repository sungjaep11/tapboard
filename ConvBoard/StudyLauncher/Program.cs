using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;

namespace TapBoard.StudyLauncher
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            string keyboard;
            if (!LaunchCommand.TryParse(args, out keyboard))
            { ShowError("허용되지 않은 실행 인자입니다. StudyLauncher.exe 또는 설치한 실험 바로가기를 사용하세요."); return 2; }
            try
            {
                using (var mutex = new Mutex(false, "Local\\TapBoardStudyLauncher"))
                {
                    bool owns;
                    try { owns = mutex.WaitOne(0); }
                    catch (AbandonedMutexException) { owns = true; }
                    if (!owns)
                    {
                        Forward(keyboard);
                        OpenPage();
                        return 0;
                    }
                    try
                    {
                        byte[] page;
                        using (var embedded = Assembly.GetExecutingAssembly().GetManifestResourceStream("tapboard-test.html"))
                        using (var bytes = new MemoryStream())
                        {
                            if (embedded == null) throw new IOException("실험 HTML이 포함된 새 런처를 사용하세요.");
                            embedded.CopyTo(bytes); page = bytes.ToArray();
                        }
                        var touch = new TouchClient();
                        var host = new WindowsKeyboardHost(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location));
                        var controller = new KeyboardController(host, touch);
                        using (var server = new LauncherServer(page, controller, touch))
                        {
                            if (keyboard != null) controller.Switch(keyboard);
                            OpenPage();
                            // The helper outlives keyboard switches and their process/session changes.
                            using (var lifetime = new ManualResetEvent(false)) lifetime.WaitOne();
                        }
                    }
                    finally { mutex.ReleaseMutex(); }
                }
                return 0;
            }
            catch (Exception error) { ShowError(error.GetBaseException().Message); return 1; }
        }
        private static void Forward(string keyboard)
        {
            var wait = Stopwatch.StartNew();
            while (true)
            {
                try
                {
                    string target = keyboard == null ? "/launcher/status" : "/launcher/switch/" + keyboard;
                    var request = (HttpWebRequest)WebRequest.Create(LauncherServer.Origin + target);
                    request.Proxy = null; request.AllowAutoRedirect = false; request.KeepAlive = false;
                    request.Timeout = 20000; request.ReadWriteTimeout = 2000;
                    request.Headers["X-TapBoard-Study"] = "1";
                    request.Headers["Origin"] = LauncherServer.Origin;
                    if (keyboard != null) { request.Method = "POST"; request.ContentLength = 0; }
                    HttpWebResponse response;
                    try { response = (HttpWebResponse)request.GetResponse(); }
                    catch (WebException error)
                    {
                        response = error.Response as HttpWebResponse;
                        if (response == null) throw;
                    }
                    using (response)
                    {
                        if (response.Headers["X-TapBoard-Launcher"] != "1" ||
                            response.StatusCode != HttpStatusCode.OK && response.StatusCode != HttpStatusCode.Conflict && response.StatusCode != HttpStatusCode.ServiceUnavailable)
                            throw new IOException("47832 포트에서 올바른 실험 런처를 찾지 못했습니다.");
                    }
                    return;
                }
                catch (WebException)
                {
                    if (wait.ElapsedMilliseconds >= 2500) throw new IOException("기존 실험 런처에 연결할 수 없습니다. 실행 중인 런처 상태와 47832 포트를 확인하세요.");
                    Thread.Sleep(100);
                }
            }
        }
        private static void OpenPage()
        { Process.Start(new ProcessStartInfo(LauncherServer.Origin + "/") { UseShellExecute = true }); }
        private static void ShowError(string message) { MessageBox(IntPtr.Zero, message, "TapBoard Study Launcher", 0x10); }
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int MessageBox(IntPtr window, string text, string caption, uint flags);
    }
}
