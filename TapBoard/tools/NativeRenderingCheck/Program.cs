using System;
using System.Runtime.InteropServices;
using TapBoard;
using static TapBoard.NativeWindow;

internal static class BufferChecks
{
    private static int checks;
    private const uint Sentinel = 0x00556677;
    [StructLayout(LayoutKind.Sequential)] private struct BitmapInfo
    {
        internal uint Size; internal int Width, Height; internal ushort Planes, BitCount;
        internal uint Compression, SizeImage; internal int XPels, YPels; internal uint Used, Important;
    }
    [DllImport("gdi32.dll")] private static extern IntPtr CreateDIBSection(IntPtr dc, ref BitmapInfo info, uint usage, out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32.dll")] private static extern uint GetPixel(IntPtr dc,int x,int y);
    [DllImport("gdi32.dll")] private static extern bool SetPixelV(IntPtr dc,int x,int y,uint color);
    [DllImport("gdi32.dll")] private static extern IntPtr GetCurrentObject(IntPtr dc,uint type);
    [DllImport("gdi32.dll")] private static extern bool GdiFlush();
    [DllImport("user32.dll")] private static extern uint GetGuiResources(IntPtr process,uint flags);
    [DllImport("kernel32.dll")] private static extern IntPtr GetCurrentProcess();
    private sealed class Surface : IDisposable
    {
        internal readonly IntPtr DC; private readonly IntPtr bitmap, previous;
        internal Surface(int width,int height)
        {
            DC=CreateCompatibleDC(IntPtr.Zero); Check(DC!=IntPtr.Zero,"target memory DC");
            var info=new BitmapInfo {Size=40,Width=width,Height=-height,Planes=1,BitCount=32};
            IntPtr bits; bitmap=CreateDIBSection(DC,ref info,0,out bits,IntPtr.Zero,0);
            Check(bitmap!=IntPtr.Zero,"32-bit test surface");previous=SelectObject(DC,bitmap);
        }
        public void Dispose(){SelectObject(DC,previous);DeleteObject(bitmap);DeleteDC(DC);}
    }
    private static void Check(bool ok,string name)
    {if(!ok)throw new Exception("FAIL: "+name);checks++;}
    private static uint ColorAt(int x,int y)
    {return (uint)(((x*17+29)&255) | ((y*19+41)&255)<<8 | (((x+y)*23+71)&255)<<16);}
    private static void Fill(IntPtr dc,int width,int height,uint color)
    {var rect=new Rect{right=width,bottom=height};SetDCBrushColor(dc,color);FillRect(dc,ref rect,GetStockObject(18));}
    private static void Pattern(IntPtr dc,int width,int height)
    {for(int y=0;y<height;y++)for(int x=0;x<width;x++)if(!SetPixelV(dc,x,y,ColorAt(x,y)))throw new Exception("SetPixelV failed");}
    private static bool AllPixels(IntPtr dc,int width,int height,Func<int,int,uint> expected)
    {for(int y=0;y<height;y++)for(int x=0;x<width;x++)if(GetPixel(dc,x,y)!=expected(x,y))return false;return true;}
    private static int Main()
    {
        try
        {
            using(var target=new Surface(80,60))
            using(var buffer=new NativeBackBuffer())
            {
                buffer.EnsureSize(target.DC,40,30);
                IntPtr dc=buffer.DC,bitmap=GetCurrentObject(dc,7);
                Fill(target.DC,80,60,Sentinel);
                Pattern(buffer.DC,40,30);
                Check(AllPixels(target.DC,80,60,(x,y)=>Sentinel),"partial frame remains invisible before present");
                buffer.Present(target.DC,new Rect{right=40,bottom=30});
                Check(AllPixels(target.DC,80,60,(x,y)=>x<40&&y<30?ColorAt(x,y):Sentinel),"complete frame preserves RGB and untouched exterior");
                buffer.EnsureSize(target.DC,40,30);
                Check(buffer.DC==dc&&GetCurrentObject(buffer.DC,7)==bitmap,"same-size frame reuses DC and bitmap");
                Fill(target.DC,80,60,Sentinel);
                buffer.Present(target.DC,new Rect{left=9,top=7,right=31,bottom=23});
                Check(AllPixels(target.DC,80,60,(x,y)=>x>=9&&x<31&&y>=7&&y<23?ColorAt(x,y):Sentinel),"clipped presentation uses matching source coordinates");
                buffer.Present(target.DC,new Rect{left=5,top=5,right=5,bottom=20});
                Check(GetPixel(target.DC,5,5)==Sentinel,"empty invalidation does not alter target");
                buffer.EnsureSize(target.DC,70,50);Pattern(buffer.DC,70,50);
                buffer.Present(target.DC,new Rect{right=70,bottom=50});
                Check(AllPixels(target.DC,70,50,ColorAt),"resized frame is complete");
                buffer.Dispose();buffer.Dispose();Check(buffer.DC==IntPtr.Zero,"dispose is idempotent");
                buffer.EnsureSize(target.DC,24,18);Pattern(buffer.DC,24,18);
                buffer.Present(target.DC,new Rect{right=24,bottom=18});
                Check(AllPixels(target.DC,24,18,ColorAt),"disposed buffer can be recreated");
                buffer.Dispose();GdiFlush();
                uint before=GetGuiResources(GetCurrentProcess(),0);
                Check(before>0,"GDI resource counter available");
                for(int i=0;i<250;i++)
                {
                    using(var repeated=new NativeBackBuffer())
                    {repeated.EnsureSize(target.DC,40,30);repeated.EnsureSize(target.DC,40,30);repeated.EnsureSize(target.DC,70,50);}
                }
                GdiFlush();uint after=GetGuiResources(GetCurrentProcess(),0);
                Check(after==before,"250 allocate/reuse/resize/dispose cycles leak no GDI handles: "+before+" -> "+after);
            }
            Console.WriteLine("PASS: "+checks+" offscreen GDI buffer checks; no window or keyboard input was created.");return 0;
        }
        catch(Exception error){Console.Error.WriteLine(error);return 1;}
    }
}
