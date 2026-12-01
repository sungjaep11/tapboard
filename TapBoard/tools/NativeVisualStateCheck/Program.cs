using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Reflection;

// Inspect the actual packaged native board without running Main/Run or creating
// a window. Remove output callbacks before touching any input state.
internal static class VisualStateChecks
{
    private const BindingFlags Instance = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
    private static object board, input;
    private static Type boardType, inputType, eventType, strokeType;
    private static IDictionary appearances;
    private static readonly List<object> keys = new List<object>();
    private static int checks;

    private static object Field(object target, string name) { return target.GetType().GetField(name, Instance).GetValue(target); }
    private static void SetField(object target, string name, object value) { target.GetType().GetField(name, Instance).SetValue(target, value); }
    private static object Call(object target, string name, params object[] args) { return target.GetType().GetMethod(name, Instance).Invoke(target, args); }
    private static void Check(bool ok, string name) { if (!ok) throw new Exception("FAIL: " + name); checks++; }
    private static object Event(string name) { return Enum.Parse(eventType, name); }
    private static void Refresh() { Call(board, "RefreshVisuals"); }
    private static object Key(string name)
    {
        foreach (object key in keys) if ((string)Call(key, "GetName") == name) return key;
        throw new Exception("Missing key " + name);
    }
    private static object LabelKey(string label)
    {
        foreach (object key in keys) if ((string)Call(key, "GetLabel", false, false, false) == label) return key;
        throw new Exception("Missing label " + label);
    }
    private static Point Point(object key)
    {
        var bounds = (Rectangle)key.GetType().GetProperty("VisualBounds").GetValue(key, null);
        return new Point(bounds.Left + bounds.Width / 2, bounds.Top + bounds.Height / 2);
    }
    private static Dictionary<object, object> Snapshot()
    {
        var snapshot = new Dictionary<object, object>();
        foreach (DictionaryEntry item in appearances) snapshot.Add(item.Key, item.Value);
        return snapshot;
    }
    private static int Changed(Dictionary<object, object> previous)
    {
        int count = 0;
        foreach (object key in keys) if (!ReferenceEquals(previous[key], appearances[key])) count++;
        return count;
    }
    private static uint Fill(object key) { return (uint)Field(appearances[key], "Fill"); }
    private static uint Text(object key) { return (uint)Field(appearances[key], "Text"); }
    private static string Label(object key) { return (string)Field(appearances[key], "Label"); }
    private static uint Rgb(Color color) { return (uint)(color.R | color.G << 8 | color.B << 16); }
    private static void KeyEvent(object key, string kind, int id, Point point)
    { Call(key, "OnKeyAreaEvent", Event(kind), id, point.X, point.Y); }
    private static object DeterministicDown(object key, int id, Func<long> age)
    {
        Point point = Point(key);
        KeyEvent(key, "TOUCH", id, point);
        object stroke = Activator.CreateInstance(strokeType, Instance, null,
            new object[] { id, point.X, point.Y, age }, null);
        ((IDictionary)Field(Field(key, "State"), "tappingContacts"))[id] = stroke;
        return stroke;
    }
    private static void Stable(int repetitions, string name)
    {
        var previous = Snapshot();
        for (int i = 0; i < repetitions; i++) Refresh();
        Check(Changed(previous) == 0, name);
    }
    private static void Run()
    {
        Refresh();
        Check(appearances.Count == keys.Count, "first snapshot covers every key");
        Stable(1000, "idle polls create no visual changes");

        object j = Key("{j}"), k = Key("{k}");
        uint idle = Fill(j);
        var before = Snapshot();
        long age = 0;
        object stroke = DeterministicDown(j, 1, () => age);
        Refresh();
        Check(Changed(before) == 1 && Fill(j) == Rgb(Color.Yellow), "touch changes only the pressed key");
        Stable(1000, "unexpired stationary touch does not repaint repeatedly");

        object settings = Field(board, "settings");
        int distance = (int)Math.Ceiling((double)Field(settings, "TapDistancePixels")) + 1;
        Point p = Point(j);
        Call(stroke, "AddPoint", 1, p.X + distance, p.Y);
        before = Snapshot(); Refresh();
        Check(Changed(before) == 1 && Fill(j) == Rgb(Color.Gray), "movement beyond tap distance updates resting color");
        Call(stroke, "AddPoint", 1, p.X, p.Y);
        before = Snapshot(); Refresh();
        Check(Changed(before) == 1 && Fill(j) == Rgb(Color.Yellow), "young contact returning to origin restores active color");

        age = (int)Field(settings, "TapDurationMs");
        before = Snapshot(); Refresh();
        Check(Changed(before) == 1 && Fill(j) == Rgb(Color.Gray), "timeout updates resting color once");
        Stable(1000, "stationary expired rest creates no repeated dirty frames");
        before = Snapshot(); KeyEvent(j, "RELEASE", 1, p); Refresh();
        Check(Changed(before) == 1 && Fill(j) == idle, "release restores only the released key");

        object shift = LabelKey("Shift"), control = LabelKey("Ctrl");
        KeyEvent(shift, "TOUCH", 2, Point(shift)); Refresh();
        Check(Label(j) == "J" && Fill(shift) == Rgb(Color.Yellow), "held Shift refreshes character labels and modifier highlight");
        Stable(100, "held Shift remains visually stable");
        KeyEvent(shift, "RELEASE", 2, Point(shift)); Refresh();
        Check(Label(j) == "j", "Shift release restores lowercase labels");
        KeyEvent(control, "TOUCH", 3, Point(control)); Refresh();
        Check(Text(j) == Rgb(Color.Red) && Text(k) == Rgb(Color.Red), "held Ctrl updates shortcut label colors");
        KeyEvent(control, "RELEASE", 3, Point(control)); Refresh();
        Check(Text(j) == Rgb(Color.White), "Ctrl release restores normal label color");

        SetField(board, "physicalShift", true); Refresh();
        Check(Label(j) == "J", "physical Shift updates labels");
        SetField(board, "physicalShift", false);
        SetField(board, "caps", true); Refresh();
        Check(Label(j) == "J" && Fill(Key("{CAPSLOCK}")) == Rgb(Color.DarkGoldenrod), "Caps Lock updates letters and its own color");
        Stable(100, "unchanged Caps Lock creates no dirty frames");
        SetField(board, "caps", false); Refresh();
        SetField(board, "displayedKorean", true); Refresh();
        Check(Label(j) != "j", "IME state updates the character label");
        Stable(100, "unchanged IME state creates no dirty frames");
        SetField(board, "displayedKorean", false); Refresh();
        Check(Label(j) == "j", "Latin IME state restores the character label");

        int limit = (int)Field(settings, "MaxActiveKeys");
        var lockKeys = new List<object>();
        for (int i = 0; i <= limit; i++)
        {
            object key = Key("{" + "asdfghjkl"[i] + "}");
            lockKeys.Add(key);
            Call(input, "TouchDown", 20 + i, Point(key));
        }
        before = Snapshot(); Refresh();
        Check((bool)inputType.GetProperty("IsLocked", Instance).GetValue(input, null) && Changed(before) > 10,
            "contact limit dims the keyboard");
        Stable(1000, "locked resting hand creates no repeated dirty frames");
        for (int i = 0; i < lockKeys.Count; i++)
        {
            Point point = Point(lockKeys[i]);
            Call(input, "DistributeEvent", Event("RELEASE"), 20 + i, point.X, point.Y);
        }
        Refresh();
        Check(!(bool)inputType.GetProperty("IsLocked", Instance).GetValue(input, null) && Fill(j) == idle,
            "releasing the locked hand restores the keyboard");
        Stable(1000, "released keyboard remains stable");
    }
    private static int Main(string[] args)
    {
        try
        {
            if (args.Length != 1) throw new ArgumentException("Pass the packaged TapBoard.exe path.");
            Assembly assembly = Assembly.LoadFrom(Path.GetFullPath(args[0]));
            boardType = assembly.GetType("TapBoard.ConvBoard", true);
            inputType = assembly.GetType("TapBoard.KeyboardInputController", true);
            eventType = assembly.GetType("TapBoard.KeyAreaEvent", true);
            strokeType = assembly.GetType("TapBoard.Stroke", true);
            board = Activator.CreateInstance(boardType, true);
            input = Field(board, "input");
            SetField(input, "KeyInput", null);
            SetField(input, "ModifiersChanged", null);
            // No experiment is started. Prevent Dispose from writing test traces.
            SetField(Field(input, "Diagnostics"), "traceTouches", false);
            Check((IntPtr)Field(board, "hwnd") == IntPtr.Zero, "test has no native window");
            Call(input, "CreateKeys", 74.0, 1500);
            foreach (object key in (IEnumerable)Field(input, "keys")) keys.Add(key);
            appearances = (IDictionary)Field(board, "appearances");
            Run();
            ((IDisposable)board).Dispose();
            Console.WriteLine("PASS: " + checks + " native visual-state checks; no window, real keyboard input, or experiment logging was created.");
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }
}
