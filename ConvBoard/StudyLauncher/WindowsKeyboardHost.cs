using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace TapBoard.StudyLauncher
{
    internal sealed class WindowsKeyboardHost : IKeyboardHost
    {
        private readonly string directory;
        private readonly Stopwatch clock = Stopwatch.StartNew();
        internal WindowsKeyboardHost(string directory)
        { this.directory = Path.GetFullPath(directory).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar); }
        private string Executable(string keyboard)
        {
            if (!LaunchCommand.IsKeyboard(keyboard)) throw new ArgumentException("허용되지 않은 키보드입니다.");
            string path = Path.GetFullPath(Path.Combine(directory, keyboard == "tapboard" ? "TapBoard.exe" : "ConvBoard.exe"));
            if (!string.Equals(Path.GetDirectoryName(path), directory, StringComparison.OrdinalIgnoreCase))
                throw new IOException("앱 경로가 런처 폴더 밖입니다.");
            return path;
        }
        private bool Matches(Process process, string keyboard)
        {
            try { return !process.HasExited && string.Equals(Path.GetFullPath(process.MainModule.FileName), Executable(keyboard), StringComparison.OrdinalIgnoreCase); }
            catch (Win32Exception) { return false; }
            catch (InvalidOperationException) { return false; }
        }
        public IList<KeyboardProcess> GetProcesses()
        {
            var result = new List<KeyboardProcess>();
            foreach (string keyboard in new[] { "tapboard", "convboard" })
                foreach (var process in Process.GetProcessesByName(keyboard == "tapboard" ? "TapBoard" : "ConvBoard"))
                    using (process)
                        if (Matches(process, keyboard)) result.Add(new KeyboardProcess(process.Id, keyboard));
            return result;
        }
        public bool Exists(string keyboard) { return File.Exists(Executable(keyboard)); }
        public KeyboardProcess Start(string keyboard)
        {
            string executable = Executable(keyboard);
            if (!Directory.Exists(directory) || !File.Exists(executable)) throw new FileNotFoundException("키보드 실행 파일이 없습니다.", executable);
            using (var process = Process.Start(new ProcessStartInfo(executable) {
                UseShellExecute = false, WorkingDirectory = directory, Arguments = ""
            }))
            {
                if (process == null) throw new IOException("키보드 프로세스를 시작하지 못했습니다.");
                return new KeyboardProcess(process.Id, keyboard);
            }
        }
        public bool HasExited(KeyboardProcess process)
        {
            try { using (var current = Process.GetProcessById(process.Id)) return !Matches(current, process.Keyboard); }
            catch (ArgumentException) { return true; }
        }
        public bool Close(KeyboardProcess process)
        {
            try
            {
                using (var current = Process.GetProcessById(process.Id))
                {
                    if (!Matches(current, process.Keyboard)) return false;
                    if (current.CloseMainWindow()) return true;
                    bool sent = false;
                    string windowClass = LaunchCommand.Marker(process.Keyboard) + "Keyboard";
                    EnumWindows(delegate(IntPtr window, IntPtr _) {
                        uint owner; GetWindowThreadProcessId(window, out owner);
                        if (owner != (uint)process.Id) return true;
                        var name = new StringBuilder(256);
                        if (GetClassName(window, name, name.Capacity) > 0 && name.ToString() == windowClass)
                            sent |= PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero);
                        return true;
                    }, IntPtr.Zero);
                    return sent;
                }
            }
            catch (ArgumentException) { return true; }
            catch (InvalidOperationException) { return true; }
            catch (Win32Exception) { return false; }
        }
        public long NowMilliseconds { get { return clock.ElapsedMilliseconds; } }
        public void Sleep(int milliseconds) { Thread.Sleep(milliseconds); }

        // Identify the actual IPv4 loopback/wildcard listener before touching any app.
        public int? GetFeedOwner()
        {
            int size = 0;
            uint result = GetExtendedTcpTable(IntPtr.Zero, ref size, false, 2, 3, 0);
            if (result != 122 && result != 0) throw new Win32Exception((int)result);
            for (int attempt = 0; attempt < 3; attempt++)
            {
                if (size < 4 || size > 4 * 1024 * 1024) throw new IOException("Windows TCP 목록 크기가 올바르지 않습니다.");
                int allocated = size;
                IntPtr memory = Marshal.AllocHGlobal(allocated);
                try
                {
                    result = GetExtendedTcpTable(memory, ref size, false, 2, 3, 0);
                    if (result == 122) continue;
                    if (result != 0) throw new Win32Exception((int)result);
                    int count = Marshal.ReadInt32(memory), rowSize = Marshal.SizeOf(typeof(TcpRow));
                    if (count < 0 || count > (allocated - 4) / rowSize) throw new IOException("Windows TCP 목록이 올바르지 않습니다.");
                    int? owner = null;
                    for (int i = 0; i < count; i++)
                    {
                        var row = (TcpRow)Marshal.PtrToStructure(IntPtr.Add(memory, 4 + i * rowSize), typeof(TcpRow));
                        int port = (int)(((row.LocalPort & 255) << 8) | ((row.LocalPort >> 8) & 255));
                        if (port != 47831 || row.LocalAddress != 0 && row.LocalAddress != 0x0100007f) continue;
                        if (owner.HasValue && owner.Value != row.ProcessId) throw new IOException("여러 프로그램이 터치 포트를 사용합니다.");
                        owner = checked((int)row.ProcessId);
                    }
                    return owner;
                }
                finally { Marshal.FreeHGlobal(memory); }
            }
            throw new IOException("Windows TCP 목록을 안정적으로 읽지 못했습니다.");
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct TcpRow { internal uint State, LocalAddress, LocalPort, RemoteAddress, RemotePort, ProcessId; }
        private delegate bool EnumWindowCallback(IntPtr window, IntPtr data);
        [DllImport("iphlpapi.dll", SetLastError = true)]
        private static extern uint GetExtendedTcpTable(IntPtr table, ref int size, bool order, int family, int tableClass, uint reserved);
        [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowCallback callback, IntPtr data);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int count);
        [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    }
}
