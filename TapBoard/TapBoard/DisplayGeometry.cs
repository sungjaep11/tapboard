using System;
using System.Drawing;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Security;
using System.Windows.Forms;
using Microsoft.Win32;

namespace TapBoard
{
    internal static class DisplayGeometry
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct DisplayDevice
        {
            public int cb;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
            public int StateFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
        }
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern bool EnumDisplayDevices(string name, uint index, ref DisplayDevice device, uint flags);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct DisplayMode
        {
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
            public ushort SpecVersion, DriverVersion, Size, DriverExtra;
            public uint Fields;
            public int PositionX, PositionY;
            public uint Orientation, FixedOutput;
            public short Color, Duplex, YResolution, TTOption, Collate;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string FormName;
            public ushort LogPixels;
            public uint BitsPerPixel, PixelsWidth, PixelsHeight, DisplayFlags, DisplayFrequency;
            public uint IcmMethod, IcmIntent, MediaType, DitherType, Reserved1, Reserved2;
            public uint PanningWidth, PanningHeight;
        }
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern bool EnumDisplaySettings(string name, int modeNumber, ref DisplayMode mode);

        public static Screen SelectScreen()
        {
            string configured = KeyboardSettings.Current.KeyboardDisplay;
            Screen chosen = null;
            foreach (Screen screen in Screen.AllScreens)
            {
                if (string.Equals(screen.DeviceName, configured, StringComparison.OrdinalIgnoreCase)) return screen;
                if (chosen == null || screen.Bounds.Bottom > chosen.Bounds.Bottom) chosen = screen;
            }
            return chosen ?? Screen.PrimaryScreen;
        }

        // The interface name identifies a physical instance, unlike a model ID:
        // two identical panels can have different calibration data.
        internal static string MonitorInstanceId(string interfaceName)
        {
            if (string.IsNullOrEmpty(interfaceName) ||
                !interfaceName.StartsWith(@"\\?\DISPLAY#", StringComparison.OrdinalIgnoreCase)) return null;
            string[] parts = interfaceName.Split('#');
            if (parts.Length != 4 || parts[1].Length == 0 || parts[2].Length == 0 ||
                parts[1].IndexOfAny(new[] { '\\', '/' }) >= 0 ||
                parts[2].IndexOfAny(new[] { '\\', '/' }) >= 0) return null;
            return @"DISPLAY\" + parts[1] + "\\" + parts[2];
        }

        internal static bool TryReadEdidSize(byte[] edid, out double widthMm, out double heightMm)
        {
            widthMm = heightMm = 0;
            if (edid == null || edid.Length < 128 || edid[18] != 1) return false;
            byte[] header = { 0, 255, 255, 255, 255, 255, 255, 0 };
            for (int i = 0; i < header.Length; i++) if (edid[i] != header[i]) return false;
            int checksum = 0;
            for (int i = 0; i < 128; i++) checksum += edid[i];
            if ((checksum & 255) != 0) return false;

            // EDID 1.4 uses these bytes for an aspect ratio if either is zero.
            double basicWidth = edid[21] != 0 && edid[22] != 0 ? edid[21] * 10 : 0;
            double basicHeight = basicWidth > 0 ? edid[22] * 10 : 0;
            for (int offset = 54; offset < 126; offset += 18)
            {
                if (edid[offset] == 0 && edid[offset + 1] == 0) continue; // Text/range descriptor.
                int detailedWidth = edid[offset + 12] | ((edid[offset + 14] & 0xf0) << 4);
                int detailedHeight = edid[offset + 13] | ((edid[offset + 14] & 0x0f) << 8);
                // DTV timings may encode aspect ratios such as 16 x 9 here.
                // Do not mistake those, or letterboxed timing sizes, for panel mm.
                if (detailedWidth < 50 || detailedHeight < 50) continue;
                if (basicWidth > 0 && (Math.Abs(detailedWidth - basicWidth) > 10 ||
                    Math.Abs(detailedHeight - basicHeight) > 10)) continue;
                widthMm = detailedWidth;
                heightMm = detailedHeight;
                return true;
            }
            widthMm = basicWidth;
            heightMm = basicHeight;
            return widthMm > 0 && heightMm > 0;
        }

        private static string GetMonitorInstanceId(Screen screen)
        {
            for (uint index = 0; ; index++)
            {
                DisplayDevice device = new DisplayDevice();
                device.cb = Marshal.SizeOf(device);
                // EDD_GET_DEVICE_INTERFACE_NAME returns the instance-specific path.
                if (!EnumDisplayDevices(screen.DeviceName, index, ref device, 1)) return null;
                if ((device.StateFlags & 1) != 0) return MonitorInstanceId(device.DeviceID);
            }
        }

        private static bool IsQuarterTurn(Screen screen)
        {
            DisplayMode mode = new DisplayMode();
            mode.Size = (ushort)Marshal.SizeOf(mode);
            return EnumDisplaySettings(screen.DeviceName, -1, ref mode) &&
                (mode.Orientation == 1 || mode.Orientation == 3);
        }

        private static double ReadMonitorWidth(Screen screen)
        {
            string instance = GetMonitorInstanceId(screen);
            if (instance == null) return 0;
            bool quarterTurn = IsQuarterTurn(screen);
            try
            {
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(
                    @"SYSTEM\CurrentControlSet\Enum\" + instance + @"\Device Parameters"))
                {
                    double widthMm, heightMm;
                    if (key != null && TryReadEdidSize(key.GetValue("EDID") as byte[], out widthMm, out heightMm))
                        return quarterTurn ? heightMm : widthMm;
                }
            }
            catch (UnauthorizedAccessException) { }
            catch (SecurityException) { }
            catch (IOException) { }

            // Keep the centimetre-resolution WMI data as a compatibility fallback.
            try
            {
                using (var searcher = new ManagementObjectSearcher(@"root\wmi",
                    "SELECT InstanceName, MaxHorizontalImageSize, MaxVerticalImageSize FROM WmiMonitorBasicDisplayParams"))
                using (var results = searcher.Get())
                    foreach (ManagementObject monitor in results)
                        using (monitor)
                        {
                            string name = Convert.ToString(monitor["InstanceName"]);
                            if (!string.Equals(name, instance, StringComparison.OrdinalIgnoreCase) &&
                                !name.StartsWith(instance + "_", StringComparison.OrdinalIgnoreCase)) continue;
                            double widthMm = Convert.ToDouble(monitor["MaxHorizontalImageSize"]) * 10;
                            double heightMm = Convert.ToDouble(monitor["MaxVerticalImageSize"]) * 10;
                            if (widthMm > 0 && heightMm > 0) return quarterTurn ? heightMm : widthMm;
                        }
            }
            catch (ManagementException) { }
            catch (UnauthorizedAccessException) { }
            catch (SecurityException) { }
            return 0;
        }

        public static double GetPitch(Screen screen, out double width)
        {
            width = KeyboardSettings.Current.DisplayWidthMm;
            if (width <= 0) width = ReadMonitorWidth(screen);
            if (width <= 0)
            {
                MessageBox.Show("The display did not report its physical width. Set DisplayWidthMm in TapBoard.exe.config to the visible screen width in millimetres for accurate 19.5 mm key spacing.", "TapBoard calibration");
                using (Graphics g = Graphics.FromHwnd(IntPtr.Zero)) width = screen.Bounds.Width * 25.4 / g.DpiX;
            }
            // Keep fractional pixels until each final key edge is rasterized. A
            // rounded per-key pitch would accumulate error across the whole row.
            double pitch = screen.Bounds.Width * KeyboardSettings.Current.KeyPitchMm / width;
            if (Math.Round(pitch * KeyArea.LayoutWidthUnits) > screen.Bounds.Width || Math.Round(pitch * KeyArea.LayoutHeightUnits) > screen.Bounds.Height)
                throw new InvalidOperationException("The keyboard does not fit this display at 19.5 mm spacing. Check KeyboardDisplay and DisplayWidthMm in TapBoard.exe.config.");
            return pitch;
        }
    }
}
