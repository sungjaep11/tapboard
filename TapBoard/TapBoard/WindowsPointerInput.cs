using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace TapBoard
{
    // Consume touch pointers before DefWindowProc can promote the primary
    // contact into mouse/gesture input. Mouse and pen messages stay untouched.
    internal sealed class WindowsPointerInput
    {
        internal const int Update = 0x0245, Down = 0x0246, Up = 0x0247;
        internal const int Enter = 0x0249, Leave = 0x024A, Activate = 0x024B, CaptureChanged = 0x024C;
        internal const uint TouchType = 2, InContact = 0x4, Primary = 0x2000, Canceled = 0x8000;
        internal const uint DownFlag = 0x10000, UpdateFlag = 0x20000, UpFlag = 0x40000, CaptureChangedFlag = 0x200000;
        private const int MaxPointers = 256;

        [StructLayout(LayoutKind.Sequential)]
        internal struct Point { internal int x, y; }
        [StructLayout(LayoutKind.Sequential)]
        internal struct Rect { internal int left, top, right, bottom; }
        [StructLayout(LayoutKind.Sequential)]
        internal struct PointerInfo
        {
            internal uint pointerType, pointerId, frameId, pointerFlags;
            internal IntPtr sourceDevice, hwndTarget;
            internal Point pixelLocation, himetricLocation, pixelLocationRaw, himetricLocationRaw;
            internal uint time, historyCount;
            internal int inputData;
            internal uint keyStates;
            internal ulong performanceCount;
            internal uint buttonChangeType;
        }
        [StructLayout(LayoutKind.Sequential)]
        internal struct TouchInfo
        {
            internal PointerInfo pointer;
            internal uint touchFlags, touchMask;
            internal Rect contact, contactRaw;
            internal uint orientation, pressure;
        }
        private struct FrameKey : IEquatable<FrameKey>
        {
            internal uint Id;
            internal IntPtr Device;
            public bool Equals(FrameKey other) { return Id == other.Id && Device == other.Device; }
            public override bool Equals(object obj) { return obj is FrameKey && Equals((FrameKey)obj); }
            public override int GetHashCode() { return (int)Id ^ Device.GetHashCode(); }
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool GetPointerType(uint pointerId, out uint pointerType);
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool GetPointerFrameTouchInfo(uint pointerId, ref uint count, [Out] TouchInfo[] touches);
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SkipPointerFrameMessages(uint pointerId);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr GetModuleHandle(string name);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr LoadLibrary(string name);
        [DllImport("kernel32.dll")]
        private static extern bool FreeLibrary(IntPtr module);
        [DllImport("kernel32.dll", CharSet = CharSet.Ansi, ExactSpelling = true)]
        private static extern IntPtr GetProcAddress(IntPtr module, string name);

        internal static readonly bool IsSupported = HasPointerApi();
        private static bool HasPointerApi()
        {
            IntPtr module = GetModuleHandle("user32.dll");
            bool loaded = module == IntPtr.Zero;
            if (loaded) module = LoadLibrary("user32.dll");
            if (module == IntPtr.Zero) return false;
            try
            {
                return GetProcAddress(module, "GetPointerType") != IntPtr.Zero &&
                    GetProcAddress(module, "GetPointerFrameTouchInfo") != IntPtr.Zero &&
                    GetProcAddress(module, "SkipPointerFrameMessages") != IntPtr.Zero;
            }
            finally { if (loaded) FreeLibrary(module); }
        }

        private readonly HashSet<uint> owned = new HashSet<uint>();
        private readonly HashSet<uint> active = new HashSet<uint>();
        private readonly HashSet<uint> suppressed = new HashSet<uint>();
        private readonly HashSet<FrameKey> seenFrames = new HashSet<FrameKey>();
        private readonly Queue<FrameKey> recentFrames = new Queue<FrameKey>();
        internal interface IApi
        {
            bool TryGetType(uint pointerId, out uint type);
            bool ReadFrame(uint pointerId, out TouchInfo[] frame);
            bool SkipFrame(uint pointerId);
        }
        private sealed class NativeApi : IApi
        {
            public bool TryGetType(uint pointerId, out uint type) { return GetPointerType(pointerId, out type); }
            public bool ReadFrame(uint pointerId, out TouchInfo[] frame) { return TryReadFrame(pointerId, out frame); }
            public bool SkipFrame(uint pointerId) { return SkipPointerFrameMessages(pointerId); }
        }
        private readonly IApi api;
        private readonly bool enabled;
        internal WindowsPointerInput() { api = new NativeApi(); enabled = IsSupported; }
        internal WindowsPointerInput(IApi api)
        {
            if (api == null) throw new ArgumentNullException("api");
            this.api = api; enabled = true;
        }

        internal void Reset()
        {
            owned.Clear(); active.Clear(); suppressed.Clear();
            seenFrames.Clear(); recentFrames.Clear();
        }

        internal bool HandleMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam,
            Action<WindowsTouchInput.NativeTouch[]> processFrame, Action cancel, out IntPtr result)
        {
            result = IntPtr.Zero;
            if (!enabled || !IsPointerMessage(message)) return false;
            uint id = (uint)(wParam.ToInt64() & 0xffff);
            uint type;
            if (api.TryGetType(id, out type))
            {
                if (type != TouchType) return false;
                owned.Add(id);
            }
            else if (!owned.Contains(id)) return false;

            if (message == Activate) { result = new IntPtr(3); return true; } // PA_NOACTIVATE
            if (message == Enter) return true;
            if (message == CaptureChanged || message == Leave)
            {
                // Capture can disappear without UP. Do not turn cancellation
                // into a release: a release would commit a pending character.
                if (active.Contains(id)) { SuppressActive(); cancel(); }
                active.Remove(id); suppressed.Remove(id);
                if (message == Leave) owned.Remove(id);
                return true;
            }
            if (!IsDataMessage(message)) return true;

            TouchInfo[] frame;
            if (!api.ReadFrame(id, out frame))
            {
                if (message == Down || message == 0x0242) active.Add(id);
                SuppressActive(); cancel();
                if (message == Up || message == 0x0243) { active.Remove(id); suppressed.Remove(id); }
                // Once a touch sequence is owned, even failures are consumed;
                // handing its remainder to DefWindowProc can create mouse input.
                return true;
            }
            // This UI thread owns the entire touch frame. All its contacts are
            // processed together, preserving the controller's DOWN preflight.
            if (!api.SkipFrame(id))
                Debug.WriteLine("SkipPointerFrameMessages failed: " + Marshal.GetLastWin32Error());
            bool canceled;
            WindowsTouchInput.NativeTouch[] samples = ConvertFrame(window, frame, out canceled);
            if (canceled) cancel();
            if (samples.Length != 0) processFrame(samples);
            return true;
        }

        private static bool IsPointerMessage(int message)
        {
            return IsDataMessage(message) || message == Enter || message == Leave ||
                message == Activate || message == CaptureChanged || message == 0x024E || message == 0x024F;
        }
        private static bool IsDataMessage(int message)
        { return message == Down || message == Update || message == Up || message >= 0x0241 && message <= 0x0243; }

        private static bool TryReadFrame(uint id, out TouchInfo[] frame)
        {
            frame = null;
            uint count = 0;
            if (!GetPointerFrameTouchInfo(id, ref count, null) && Marshal.GetLastWin32Error() != 122) return false;
            // The native API supplies the count; cap allocation before marshalling.
            for (int attempt = 0; attempt < 2; attempt++)
            {
                if (count == 0 || count > MaxPointers) return false;
                var buffer = new TouchInfo[count];
                uint received = count;
                if (GetPointerFrameTouchInfo(id, ref received, buffer))
                {
                    if (received == 0 || received > buffer.Length) return false;
                    if (received != buffer.Length) Array.Resize(ref buffer, (int)received);
                    frame = buffer; return true;
                }
                if (Marshal.GetLastWin32Error() != 122) return false;
                count = received;
            }
            return false;
        }

        private void SuppressActive() { suppressed.UnionWith(active); }

        // Pure state conversion, kept independent of the OS calls for regression
        // tests. Confidence is intentionally not used to discard resting palms.
        internal WindowsTouchInput.NativeTouch[] ConvertFrame(IntPtr window, TouchInfo[] frame, out bool canceled)
        {
            canceled = false;
            if (frame == null || frame.Length == 0) return new WindowsTouchInput.NativeTouch[0];
            var stamp = new FrameKey { Id = frame[0].pointer.frameId, Device = frame[0].pointer.sourceDevice };
            if (!seenFrames.Add(stamp)) return new WindowsTouchInput.NativeTouch[0];
            recentFrames.Enqueue(stamp);
            if (recentFrames.Count > 64) seenFrames.Remove(recentFrames.Dequeue());

            var started = new HashSet<uint>();
            foreach (var touch in frame)
            {
                var p = touch.pointer;
                if (p.pointerType != TouchType || p.hwndTarget != window) continue;
                owned.Add(p.pointerId);
                if ((p.pointerFlags & DownFlag) != 0 && active.Add(p.pointerId)) started.Add(p.pointerId);
                if ((p.pointerFlags & (Canceled | CaptureChangedFlag)) != 0) canceled = true;
            }
            if (canceled) SuppressActive();
            var samples = new List<WindowsTouchInput.NativeTouch>(frame.Length);
            foreach (var touch in frame)
            {
                var p = touch.pointer;
                if (p.pointerType != TouchType || p.hwndTarget != window) continue;
                bool up = (p.pointerFlags & UpFlag) != 0;
                bool skip = suppressed.Contains(p.pointerId);
                uint flags = 0;
                if (up)
                {
                    if (active.Remove(p.pointerId)) flags = WindowsTouchInput.Up;
                    suppressed.Remove(p.pointerId);
                }
                else if (started.Contains(p.pointerId)) flags = WindowsTouchInput.Down;
                else if ((p.pointerFlags & UpdateFlag) != 0 && active.Contains(p.pointerId)) flags = WindowsTouchInput.Move;
                if (flags == 0 || skip || canceled) continue;
                if ((p.pointerFlags & Primary) != 0) flags |= WindowsTouchInput.Primary;
                samples.Add(new WindowsTouchInput.NativeTouch {
                    id = p.pointerId, source = p.sourceDevice, flags = flags, time = p.time,
                    // Existing controller/logging code expects hundredths of a
                    // physical pixel. Use measured coordinates, not prediction.
                    x = checked(p.pixelLocationRaw.x * 100), y = checked(p.pixelLocationRaw.y * 100)
                });
            }
            return samples.ToArray();
        }
    }
}
