using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace TapBoard.StudyLauncher
{
    internal static class LaunchCommand
    {
        internal static bool TryParse(string[] args, out string keyboard)
        {
            keyboard = null;
            if (args == null) return false;
            if (args.Length == 0) return true;
            if (args.Length != 1) return false;
            if (args[0] == "tapboard-study://open/") return true;
            if (args[0] == "tapboard-study://tapboard/") { keyboard = "tapboard"; return true; }
            if (args[0] == "tapboard-study://convboard/") { keyboard = "convboard"; return true; }
            return false;
        }

        internal static bool IsKeyboard(string value) { return value == "tapboard" || value == "convboard"; }
        internal static string Marker(string value) { return value == "tapboard" ? "TapBoard+" : "ConvBoard"; }
        internal static string Quote(string value)
        {
            if (value == null) return "null";
            var result = new StringBuilder("\"");
            foreach (char c in value)
                if (c == '"' || c == '\\') result.Append('\\').Append(c);
                else if (c < 32) result.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                else result.Append(c);
            return result.Append('"').ToString();
        }
    }

    internal sealed class LauncherStatus
    {
        internal string Keyboard;
        internal bool Ready, Switching;
        internal string Error;
        internal LauncherStatus() { }
        internal LauncherStatus(string keyboard, bool ready, bool switching, string error)
        { Keyboard = keyboard; Ready = ready; Switching = switching; Error = error; }
        internal string ToJson()
        {
            return "{\"keyboard\":" + LaunchCommand.Quote(Keyboard) + ",\"ready\":" + (Ready ? "true" : "false") +
                ",\"switching\":" + (Switching ? "true" : "false") + ",\"error\":" + LaunchCommand.Quote(Error) + "}";
        }
    }

    internal sealed class SwitchResult
    {
        internal int StatusCode;
        internal LauncherStatus State;
        internal SwitchResult(int code, LauncherStatus state) { StatusCode = code; State = state; }
    }
    internal interface ILauncherController
    {
        LauncherStatus GetStatus();
        SwitchResult Switch(string keyboard);
    }
    internal interface ITouchProxy { byte[] Read(string target); }
    internal interface ITouchProbe { TouchObservation Inspect(); }
    internal sealed class TouchObservation
    {
        internal string Keyboard, SessionId, Error;
        internal bool Ready;
    }
    internal sealed class KeyboardProcess
    {
        internal readonly int Id;
        internal readonly string Keyboard;
        internal KeyboardProcess(int id, string keyboard) { Id = id; Keyboard = keyboard; }
    }
    internal interface IKeyboardHost
    {
        IList<KeyboardProcess> GetProcesses();
        int? GetFeedOwner();
        bool Exists(string keyboard);
        KeyboardProcess Start(string keyboard);
        bool Close(KeyboardProcess process);
        bool HasExited(KeyboardProcess process);
        long NowMilliseconds { get; }
        void Sleep(int milliseconds);
    }
}
