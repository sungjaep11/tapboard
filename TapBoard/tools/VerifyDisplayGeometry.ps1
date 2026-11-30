param([string]$BuildDirectory = "$PSScriptRoot\..\TapBoard\bin\Debug")
$ErrorActionPreference = 'Stop'
$directory = Join-Path ([IO.Path]::GetTempPath()) ('tapboard-display-check-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $directory | Out-Null
try {
    # Compile the production geometry class with a settings fixture so both
    # automatic and manual calibration are checked without editing app config.
    $source = @'
using System;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using TapBoard;

namespace TapBoard
{
    internal sealed class KeyboardSettings
    {
        internal static readonly KeyboardSettings Current = new KeyboardSettings();
        internal string KeyboardDisplay = "";
        internal double DisplayWidthMm = 0;
        internal double KeyPitchMm = 19.5;
    }
    internal static class KeyArea
    {
        internal const double LayoutWidthUnits = 15, LayoutHeightUnits = 5.5;
    }
}

internal static class DisplayGeometryCheck
{
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    [DllImport("shcore.dll")] private static extern int SetProcessDpiAwareness(int awareness);
    private static int checks;
    private static void Check(bool value, string message)
    { if (!value) throw new Exception(message); checks++; }
    private static void Checksum(byte[] bytes)
    {
        bytes[127] = 0;
        int sum = 0;
        for (int i = 0; i < 128; i++) sum += bytes[i];
        bytes[127] = (byte)((256 - sum % 256) % 256);
    }
    private static byte[] Edid(int widthCm, int heightCm, int widthMm, int heightMm)
    {
        byte[] bytes = new byte[128];
        for (int i = 1; i < 7; i++) bytes[i] = 255;
        bytes[18] = 1; bytes[19] = 4;
        bytes[21] = (byte)widthCm; bytes[22] = (byte)heightCm;
        bytes[54] = 1;
        bytes[66] = (byte)(widthMm & 255); bytes[67] = (byte)(heightMm & 255);
        bytes[68] = (byte)(((widthMm >> 8) << 4) | (heightMm >> 8));
        Checksum(bytes);
        return bytes;
    }
    private static void Size(byte[] bytes, bool valid, double width, double height, string message)
    {
        double actualWidth, actualHeight;
        bool result = DisplayGeometry.TryReadEdidSize(bytes, out actualWidth, out actualHeight);
        Check(result == valid && actualWidth == width && actualHeight == height, message);
    }
    private static void Main(string[] args)
    {
        try { SetProcessDpiAwareness(2); }
        catch (DllNotFoundException) { SetProcessDPIAware(); }
        catch (EntryPointNotFoundException) { SetProcessDPIAware(); }

        Size(Edid(30, 19, 302, 189), true, 302, 189, "Millimetre DTD must override centimetre base");
        Size(Edid(115, 65, 16, 9), true, 1150, 650, "DTV aspect ratio is not physical mm");
        Size(Edid(30, 19, 280, 170), true, 300, 190, "Letterboxed timing is not whole-panel size");
        Size(Edid(0, 0, 302, 189), true, 302, 189, "DTD works without a basic size");
        Size(Edid(30, 0, 0, 0), false, 0, 0, "Basic aspect ratio is not physical mm");
        byte[] bytes = Edid(30, 19, 302, 189);
        bytes[54] = 0; Checksum(bytes);
        Size(bytes, true, 300, 190, "Non-timing descriptor must be skipped");
        bytes = Edid(30, 19, 302, 189); bytes[0] = 1; Checksum(bytes);
        Size(bytes, false, 0, 0, "Invalid EDID header must be rejected");
        bytes = Edid(30, 19, 302, 189); bytes[127]++;
        Size(bytes, false, 0, 0, "Invalid EDID checksum must be rejected");
        Size(new byte[127], false, 0, 0, "Truncated EDID must be rejected");
        Size(null, false, 0, 0, "Missing EDID must be rejected");
        string path = @"\\?\DISPLAY#SDC41A0#4&26730137&0&UID8388688#{e6f07b5f-ee97-4a90-b076-33f57bf4eaa7}";
        Check(DisplayGeometry.MonitorInstanceId(path) == @"DISPLAY\SDC41A0\4&26730137&0&UID8388688", "Exact physical instance routing");
        Check(DisplayGeometry.MonitorInstanceId(path.Replace("UID8388688", "UID8392785")) != DisplayGeometry.MonitorInstanceId(path), "Same-model monitors must keep separate instances");
        Check(DisplayGeometry.MonitorInstanceId(@"\\?\DISPLAY#SDC41A0#bad\path#{guid}") == null, "Invalid instance segment must be rejected");
        Check(DisplayGeometry.MonitorInstanceId(@"MONITOR\SDC41A0\class\0001") == null, "Driver path must not be confused with a physical instance");
        Type modeType = typeof(DisplayGeometry).GetNestedType("DisplayMode", BindingFlags.NonPublic);
        Check(Marshal.SizeOf(modeType) == 220, "DEVMODEW native layout");

        Screen screen = DisplayGeometry.SelectScreen();
        MethodInfo readWidth = typeof(DisplayGeometry).GetMethod("ReadMonitorWidth", BindingFlags.Static | BindingFlags.NonPublic);
        double detectedWidth = (double)readWidth.Invoke(null, new object[] { screen });
        double widthMm, pitch;
        if (detectedWidth > 0)
        {
            double expectedPitch = screen.Bounds.Width * 19.5 / detectedWidth;
            bool fits = Math.Round(expectedPitch * 15) <= screen.Bounds.Width && Math.Round(expectedPitch * 5.5) <= screen.Bounds.Height;
            if (fits)
            {
                pitch = DisplayGeometry.GetPitch(screen, out widthMm);
                Check(widthMm == detectedWidth, "Automatic calibration must preserve detected width");
                Check(Math.Abs(pitch * widthMm / screen.Bounds.Width - 19.5) < 1e-10, "Live physical pitch must remain unrounded");
                Assembly production = Assembly.LoadFrom(args[0]);
                MethodInfo productionPitch = production.GetType("TapBoard.DisplayGeometry").GetMethod("GetPitch", BindingFlags.Static | BindingFlags.Public);
                object[] parameters = { screen, 0.0 };
                double builtPitch = (double)productionPitch.Invoke(null, parameters);
                Check((double)parameters[1] == detectedWidth && Math.Abs(builtPitch - expectedPitch) < 1e-10,
                    "Built TapBoard executable must use the detected mm size and fractional pitch");
            }
            else
            {
                bool rejected = false;
                try { DisplayGeometry.GetPitch(screen, out widthMm); }
                catch (InvalidOperationException) { rejected = true; }
                Check(rejected, "Oversized physical keyboard must not silently shrink");
            }
            Console.WriteLine("Live monitor: " + screen.DeviceName + " " + screen.Bounds + "; width=" + detectedWidth + " mm; pitch=" + expectedPitch.ToString("F9") + " px.");
        }
        else Console.WriteLine("SKIP: live automatic calibration (monitor does not expose readable physical dimensions).");

        // Choose a width that fits even an unusually wide display aspect ratio.
        double configuredWidth = Math.Max(310, screen.Bounds.Width * 19.5 * 5.5 / screen.Bounds.Height + 1);
        KeyboardSettings.Current.DisplayWidthMm = configuredWidth;
        pitch = DisplayGeometry.GetPitch(screen, out widthMm);
        Check(widthMm == configuredWidth, "Explicit measured width must override EDID");
        Check(Math.Abs(pitch - screen.Bounds.Width * 19.5 / configuredWidth) < 1e-10, "Configured physical pitch must retain fractional pixels");
        Console.WriteLine("PASS: " + checks + " EDID, instance routing, native layout and calibration checks.");
    }
}
'@
    $testSource = Join-Path $directory 'Check.cs'
    $executable = Join-Path $directory 'Check.exe'
    Set-Content -LiteralPath $testSource -Value $source -Encoding UTF8
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (-not (Test-Path -LiteralPath $compiler)) { $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
    $productionSource = (Resolve-Path (Join-Path $PSScriptRoot '..\TapBoard\DisplayGeometry.cs')).Path
    & $compiler /nologo /target:exe "/out:$executable" /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Management.dll $productionSource $testSource
    if ($LASTEXITCODE -ne 0) { throw 'Display geometry check did not compile' }
    $builtApplication = (Resolve-Path (Join-Path $BuildDirectory 'TapBoard.exe')).Path
    & $executable $builtApplication
    if ($LASTEXITCODE -ne 0) { throw 'Display geometry check failed' }
} finally {
    $resolved = [IO.Path]::GetFullPath($directory)
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    if (-not $resolved.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected temporary path' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
