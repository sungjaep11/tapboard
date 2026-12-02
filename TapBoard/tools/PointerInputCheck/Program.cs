using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using TapBoard;

// Exercise the production pointer route with a fake Win32 boundary. No window,
// native hook, SendInput, touch injection, or experiment log is created.
internal static class PointerChecks
{
    private static readonly IntPtr Window = new IntPtr(123), Device = new IntPtr(456);
    private static int checks;
    private static void Check(bool condition, string name)
    { if (!condition) throw new Exception("FAIL: " + name); checks++; }

    private sealed class Api : WindowsPointerInput.IApi
    {
        internal uint Type = WindowsPointerInput.TouchType;
        internal bool TypeAvailable = true, FrameAvailable = true, SkipSucceeds = true;
        internal int TypeReads, FrameReads, Skips;
        internal WindowsPointerInput.TouchInfo[] Frame = new WindowsPointerInput.TouchInfo[0];
        public bool TryGetType(uint id, out uint type) { TypeReads++; type = Type; return TypeAvailable; }
        public bool ReadFrame(uint id, out WindowsPointerInput.TouchInfo[] frame)
        { FrameReads++; frame = Frame; return FrameAvailable; }
        public bool SkipFrame(uint id) { Skips++; return SkipSucceeds; }
    }
    private sealed class Rig
    {
        internal readonly Api Api = new Api();
        internal readonly WindowsPointerInput Input;
        internal readonly List<WindowsTouchInput.NativeTouch[]> Batches = new List<WindowsTouchInput.NativeTouch[]>();
        internal int Cancellations;
        internal Action<WindowsTouchInput.NativeTouch[]> Process;
        internal Action Cancel;
        internal Rig() { Input = new WindowsPointerInput(Api); }
        internal bool Send(int message, uint id, out IntPtr result)
        {
            return Input.HandleMessage(Window, message, new IntPtr(0x00400000L | id), IntPtr.Zero,
                samples => { Batches.Add(samples); Process?.Invoke(samples); },
                () => { Cancellations++; Cancel?.Invoke(); }, out result);
        }
        internal void Touch(int message, uint id, params WindowsPointerInput.TouchInfo[] frame)
        {
            Api.Frame = frame;
            IntPtr result;
            Check(Send(message, id, out result) && result == IntPtr.Zero, "touch data consumed without default mouse promotion");
        }
    }
    private static WindowsPointerInput.TouchInfo Touch(uint id, uint frame, uint flags,
        int x = 10, int y = 20, IntPtr? window = null, IntPtr? device = null, uint type = WindowsPointerInput.TouchType)
    {
        return new WindowsPointerInput.TouchInfo { pointer = new WindowsPointerInput.PointerInfo {
            pointerType = type, pointerId = id, frameId = frame, pointerFlags = flags,
            hwndTarget = window ?? Window, sourceDevice = device ?? Device,
            pixelLocationRaw = new WindowsPointerInput.Point { x = x, y = y },
            pixelLocation = new WindowsPointerInput.Point { x = x + 300, y = y + 300 },
            time = 98765
        } };
    }

    private static void Routing()
    {
        var rig = new Rig();
        IntPtr result;
        Check(!rig.Send(0x0200, 1, out result) && rig.Api.TypeReads == 0, "ordinary mouse movement is untouched");
        foreach (uint type in new uint[] { 3, 4 })
        {
            rig.Api.Type = type;
            foreach (int message in new[] { WindowsPointerInput.Enter, WindowsPointerInput.Activate,
                WindowsPointerInput.Down, WindowsPointerInput.Update, WindowsPointerInput.Up,
                WindowsPointerInput.Leave, WindowsPointerInput.CaptureChanged, 0x024E, 0x024F })
                Check(!rig.Send(message, 1, out result), "pen and physical mouse pointer streams pass through");
        }
        Check(rig.Api.FrameReads == 0 && rig.Cancellations == 0 && rig.Batches.Count == 0,
            "mouse/pen routing never reads or cancels touch data");
        rig.Api.Type = WindowsPointerInput.TouchType;
        Check(rig.Send(WindowsPointerInput.Activate, 1, out result) && result.ToInt32() == 3,
            "touch activation keeps the focused editor active");
        Check(rig.Send(WindowsPointerInput.Enter, 1, out result) && result == IntPtr.Zero,
            "touch enter is consumed");
        Check(rig.Send(0x024E, 1, out result) && rig.Send(0x024F, 1, out result),
            "touch wheel notifications do not enter default mouse handling");

        rig.Touch(WindowsPointerInput.Down, 1,
            Touch(1, 1, WindowsPointerInput.DownFlag | WindowsPointerInput.Primary | WindowsPointerInput.InContact, -135, 1800),
            Touch(2, 1, WindowsPointerInput.DownFlag | WindowsPointerInput.InContact, -80, 1900));
        var first = rig.Batches.Single();
        Check(first.Length == 2, "all contacts including low-confidence palm are delivered as one frame");
        Check(first[0].x == -13500 && first[0].y == 180000 && first[1].x == -8000,
            "raw physical screen coordinates preserve negative displays without prediction");
        Check(first[0].time == 98765 && first[0].source == Device && first[0].id == 1 &&
            first[0].flags == (WindowsTouchInput.Down | WindowsTouchInput.Primary),
            "contact identity, source, primary flag and native timestamp survive conversion");
        Check(rig.Api.Skips == 1, "processed touch frame skips redundant pointer messages");
        rig.Touch(WindowsPointerInput.Down, 2, rig.Api.Frame);
        Check(rig.Batches.Count == 1, "second pointer message in the same frame is not delivered twice");
        rig.Api.SkipSucceeds = false;
        rig.Touch(WindowsPointerInput.Update, 1, Touch(1, 2, WindowsPointerInput.UpdateFlag | WindowsPointerInput.InContact));
        rig.Touch(WindowsPointerInput.Update, 1, Touch(1, 2, WindowsPointerInput.UpdateFlag | WindowsPointerInput.InContact));
        Check(rig.Batches.Count == 2 && rig.Batches.Last()[0].flags == WindowsTouchInput.Move,
            "dedup still protects input when native skipping fails");
        rig.Touch(WindowsPointerInput.Up, 1, Touch(1, 3, WindowsPointerInput.UpFlag));
        Check(rig.Batches.Last()[0].flags == WindowsTouchInput.Up, "normal lift preserves release input");
        rig.Api.TypeAvailable = false;
        Check(rig.Send(WindowsPointerInput.Leave, 1, out result), "owned leave is consumed after pointer metadata expires");
        Check(!rig.Send(WindowsPointerInput.Update, 99, out result), "unknown input with missing source metadata is not guessed to be touch");
        rig.Input.Reset();
        Check(!rig.Send(WindowsPointerInput.Up, 2, out result), "reset clears stale contact ownership");
    }

    private static void ConversionAndCancellation()
    {
        var rig = new Rig();
        rig.Touch(WindowsPointerInput.Update, 77, Touch(77, 1, WindowsPointerInput.UpdateFlag | WindowsPointerInput.InContact));
        rig.Touch(WindowsPointerInput.Up, 77, Touch(77, 2, WindowsPointerInput.UpFlag));
        Check(rig.Batches.Count == 0, "missing down cannot reconstruct a tap from update or up");
        rig.Touch(WindowsPointerInput.Down, 1, Touch(1, 3, WindowsPointerInput.DownFlag), Touch(2, 3, WindowsPointerInput.DownFlag));
        int before = rig.Batches.Count;
        rig.Touch(WindowsPointerInput.Up, 1, Touch(1, 4, WindowsPointerInput.UpFlag),
            Touch(2, 4, WindowsPointerInput.UpdateFlag | WindowsPointerInput.Canceled));
        Check(rig.Cancellations == 1 && rig.Batches.Count == before,
            "one canceled contact cancels the frame before another release could type");
        rig.Touch(WindowsPointerInput.Update, 2, Touch(2, 5, WindowsPointerInput.UpdateFlag | WindowsPointerInput.InContact));
        rig.Touch(WindowsPointerInput.Up, 2, Touch(2, 6, WindowsPointerInput.UpFlag));
        Check(rig.Batches.Count == before, "canceled contacts remain suppressed through their final release");
        rig.Touch(WindowsPointerInput.Down, 2, Touch(2, 7, WindowsPointerInput.DownFlag));
        Check(rig.Batches.Count == before + 1, "a fresh down after lifting can type normally");
        IntPtr result;
        Check(rig.Send(WindowsPointerInput.CaptureChanged, 2, out result) && rig.Cancellations == 2,
            "lost capture cancels without synthesizing a release");
        rig.Touch(WindowsPointerInput.Up, 2, Touch(2, 8, WindowsPointerInput.UpFlag));
        Check(rig.Batches.Count == before + 1, "late release after capture loss is ignored");
        rig.Touch(WindowsPointerInput.Down, 3, Touch(3, 9, WindowsPointerInput.DownFlag));
        Check(rig.Send(WindowsPointerInput.Leave, 3, out result) && rig.Cancellations == 3,
            "unexpected leave with no up cancels held input");

        rig = new Rig();
        rig.Api.FrameAvailable = false;
        rig.Touch(WindowsPointerInput.Down, 1);
        Check(rig.Cancellations == 1 && rig.Batches.Count == 0, "failed touch read is consumed and cancels instead of reaching default processing");
        rig.Api.FrameAvailable = true;
        rig.Touch(WindowsPointerInput.Update, 1, Touch(1, 1, WindowsPointerInput.UpdateFlag | WindowsPointerInput.InContact));
        rig.Touch(WindowsPointerInput.Up, 1, Touch(1, 2, WindowsPointerInput.UpFlag));
        Check(rig.Batches.Count == 0, "read failure cannot become an accidental later tap");
        rig.Touch(WindowsPointerInput.Down, 2, Touch(2, 3, WindowsPointerInput.DownFlag));
        rig.Api.TypeAvailable = false; rig.Api.FrameAvailable = false;
        int delivered = rig.Batches.Count, cancellations = rig.Cancellations;
        Check(rig.Send(WindowsPointerInput.Update, 2, out result) && rig.Cancellations == cancellations + 1 &&
            rig.Batches.Count == delivered, "an owned touch stays consumed when both type metadata and frame disappear");

        bool canceled;
        var input = new WindowsPointerInput(new Api());
        var filtered = input.ConvertFrame(Window, new[] {
            Touch(1, 1, WindowsPointerInput.DownFlag),
            Touch(2, 1, WindowsPointerInput.DownFlag | WindowsPointerInput.Canceled, window: new IntPtr(999)),
            Touch(3, 1, WindowsPointerInput.DownFlag, type: 3)
        }, out canceled);
        Check(!canceled && filtered.Length == 1 && filtered[0].id == 1,
            "another window and pen data cannot cancel or enter this keyboard");
        var otherDevice = input.ConvertFrame(Window, new[] { Touch(4, 1, WindowsPointerInput.DownFlag, device: new IntPtr(789)) }, out canceled);
        Check(otherDevice.Length == 1, "equal frame numbers from different digitizers are not conflated");
    }

    private static void ControllerIntegration()
    {
        var controller = new KeyboardInputController(0, () => 0);
        controller.CreateKeys(74, 1500);
        var events = new List<string>();
        controller.KeyInput += (sender, args) => events.Add(args.key);
        var rig = new Rig();
        rig.Cancel = controller.CancelContacts;
        rig.Process = samples => {
            // Same complete-frame DOWN preflight as both keyboard windows.
            foreach (var s in samples)
                if ((s.flags & WindowsTouchInput.Down) != 0) controller.TrackKeyDown((int)s.id, s.x / 100, s.y / 100);
            foreach (var s in samples)
            {
                if ((s.flags & WindowsTouchInput.Down) != 0) controller.TouchDown((int)s.id, new Point(s.x / 100, s.y / 100));
                else controller.DistributeEvent((s.flags & WindowsTouchInput.Up) != 0 ? KeyAreaEvent.RELEASE : KeyAreaEvent.MOVE,
                    (int)s.id, s.x / 100, s.y / 100);
            }
        };
        var keys = new[] { "{j}", "{k}", "{l}", "{h}" }.Select(name => controller.keys.Single(k => k.GetName() == name)).ToArray();
        Func<int, uint, uint, WindowsPointerInput.TouchInfo> keyTouch = (index, frame, flags) => {
            var key = keys[index];
            return Touch((uint)index + 1, frame, flags, key.x + 10, key.y + 10);
        };
        rig.Touch(WindowsPointerInput.Down, 1, keyTouch(0, 1, WindowsPointerInput.DownFlag));
        Check(events.Count == 0, "pointer down never types a TapBoard character");
        rig.Touch(WindowsPointerInput.Up, 1, keyTouch(0, 2, WindowsPointerInput.UpFlag));
        Check(events.SequenceEqual(new[] { "{j}" }), "a genuine tap commits on release through the existing controller");
        events.Clear();
        rig.Touch(WindowsPointerInput.Down, 1, keyTouch(0, 3, WindowsPointerInput.DownFlag),
            keyTouch(1, 3, WindowsPointerInput.DownFlag), keyTouch(2, 3, WindowsPointerInput.DownFlag));
        Check(!controller.IsLocked, "three simultaneous key contacts remain available");
        rig.Touch(WindowsPointerInput.Up, 1, keyTouch(0, 4, WindowsPointerInput.UpFlag), keyTouch(3, 4, WindowsPointerInput.DownFlag));
        Check(controller.IsLocked && events.Count == 0,
            "fourth down in a mixed frame cancels an earlier-listed up before it can type");
        rig.Touch(WindowsPointerInput.Up, 2, keyTouch(1, 5, WindowsPointerInput.UpFlag),
            keyTouch(2, 5, WindowsPointerInput.UpFlag), keyTouch(3, 5, WindowsPointerInput.UpFlag));
        Check(!controller.IsLocked && events.Count == 0, "all lifts release the lock without phantom characters");
        rig.Touch(WindowsPointerInput.Down, 1, keyTouch(0, 6, WindowsPointerInput.DownFlag));
        rig.Touch(WindowsPointerInput.Up, 1, keyTouch(0, 7, WindowsPointerInput.UpFlag | WindowsPointerInput.Canceled));
        Check(events.Count == 0 && controller.keys.All(k => !k.IsActive()),
            "canceled up clears controller state and never types");
    }

    private static int Main()
    {
        try
        {
            Check(Marshal.SizeOf(typeof(WindowsPointerInput.PointerInfo)) == (IntPtr.Size == 8 ? 96 : 88), "POINTER_INFO native layout");
            Check(Marshal.SizeOf(typeof(WindowsPointerInput.TouchInfo)) == (IntPtr.Size == 8 ? 144 : 136), "POINTER_TOUCH_INFO native layout");
            Check(Marshal.OffsetOf(typeof(WindowsPointerInput.PointerInfo), "performanceCount").ToInt32() == (IntPtr.Size == 8 ? 80 : 72),
                "64-bit native timestamp remains correctly aligned");
            Check(Marshal.OffsetOf(typeof(WindowsPointerInput.TouchInfo), "touchFlags").ToInt32() == (IntPtr.Size == 8 ? 96 : 88),
                "touch fields follow the complete aligned pointer header");
            Routing(); ConversionAndCancellation(); ControllerIntegration();
            Console.WriteLine("PASS: " + checks + " pointer input checks; no desktop windows, real input or logs created.");
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }
}
