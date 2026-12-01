using System;
using static TapBoard.NativeWindow;

namespace TapBoard
{
    // Reuse one device-compatible surface so partial keyboard frames are never
    // visible. This owns only GDI objects, not the window's BeginPaint DC.
    internal sealed class NativeBackBuffer : IDisposable
    {
        private IntPtr dc, bitmap, previousBitmap;
        private int width, height;
        internal IntPtr DC { get { return dc; } }

        internal void EnsureSize(IntPtr reference, int newWidth, int newHeight)
        {
            if (newWidth <= 0 || newHeight <= 0) throw new ArgumentOutOfRangeException("newWidth");
            if (dc != IntPtr.Zero && width == newWidth && height == newHeight) return;
            Dispose();
            try
            {
                dc = CreateCompatibleDC(reference);
                Require(dc != IntPtr.Zero, "키보드 화면 버퍼 생성 실패");
                // A newly created memory DC initially contains a monochrome
                // bitmap. Use the display DC to preserve the keyboard colors.
                bitmap = CreateCompatibleBitmap(reference, newWidth, newHeight);
                Require(bitmap != IntPtr.Zero, "키보드 화면 비트맵 생성 실패");
                IntPtr old = SelectObject(dc, bitmap);
                Require(old != IntPtr.Zero && old != new IntPtr(-1), "키보드 화면 버퍼 선택 실패");
                previousBitmap = old;
                width = newWidth;
                height = newHeight;
            }
            catch { Dispose(); throw; }
        }

        internal void Present(IntPtr target, Rect area)
        {
            int copyWidth = area.right - area.left, copyHeight = area.bottom - area.top;
            if (copyWidth <= 0 || copyHeight <= 0) return;
            Require(BitBlt(target, area.left, area.top, copyWidth, copyHeight,
                dc, area.left, area.top, 0x00CC0020), "키보드 화면 표시 실패"); // SRCCOPY
        }

        public void Dispose()
        {
            if (previousBitmap != IntPtr.Zero) SelectObject(dc, previousBitmap);
            if (bitmap != IntPtr.Zero) DeleteObject(bitmap);
            if (dc != IntPtr.Zero) DeleteDC(dc);
            dc = bitmap = previousBitmap = IntPtr.Zero;
            width = height = 0;
        }
    }
}
