# Builds "Crate Setup.exe" from the files one folder up. Usage: build.ps1 -Electron <zip> -Nsis <folder> -Work <temp folder>
param([string]$Electron, [string]$Nsis, [string]$Work, [string]$Version = '1.0.0')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot; $stage = Join-Path $Work 'stage'
if (Test-Path $stage) { throw "Use an empty work folder: $stage is already there." }
New-Item -ItemType Directory -Force $stage | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem, System.Drawing
[IO.Compression.ZipFile]::ExtractToDirectory($Electron, $stage)

$code = @'
using System; using System.IO; using System.Text; using System.Drawing; using System.Drawing.Drawing2D; using System.Drawing.Imaging; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class CrateRes {
  [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr BeginUpdateResource(string f, bool del);
  [DllImport("kernel32", SetLastError=true)] static extern bool UpdateResource(IntPtr h, IntPtr type, IntPtr name, ushort lang, byte[] d, uint n);
  [DllImport("kernel32", SetLastError=true)] static extern bool EndUpdateResource(IntPtr h, bool discard);
  static readonly int[] Sizes = {16,20,24,32,40,48,64,256};
  static Bitmap Draw(int n) {
    var b = new Bitmap(n, n, PixelFormat.Format32bppArgb);
    using (var g = Graphics.FromImage(b)) {
      g.SmoothingMode = SmoothingMode.AntiAlias; g.PixelOffsetMode = PixelOffsetMode.HighQuality; g.ScaleTransform(n/32f, n/32f);
      using (var p = new GraphicsPath()) { p.AddArc(0,0,14,14,180,90); p.AddArc(18,0,14,14,270,90); p.AddArc(18,18,14,14,0,90); p.AddArc(0,18,14,14,90,90); p.CloseFigure(); using (var o = new SolidBrush(ColorTranslator.FromHtml("#ff6a3d"))) g.FillPath(o, p); }
      using (var k = new SolidBrush(ColorTranslator.FromHtml("#0b0b0d"))) { g.FillRectangle(k,7,9,18,4); g.FillRectangle(k,9,15,14,4); g.FillRectangle(k,11,21,10,4); }
    }
    return b;
  }
  static byte[] Image(int n) {
    using (var b = Draw(n)) using (var m = new MemoryStream()) {
      if (n == 256) { b.Save(m, ImageFormat.Png); return m.ToArray(); }
      var w = new BinaryWriter(m); w.Write(40); w.Write(n); w.Write(n*2); w.Write((short)1); w.Write((short)32); for (int i = 0; i < 6; i++) w.Write(0);
      for (int y = n-1; y >= 0; y--) for (int x = 0; x < n; x++) w.Write(b.GetPixel(x,y).ToArgb());
      w.Write(new byte[(n+31)/32*4*n]); return m.ToArray();
    }
  }
  static byte[] Dir(List<byte[]> im, bool file) {
    var m = new MemoryStream(); var w = new BinaryWriter(m); w.Write((short)0); w.Write((short)1); w.Write((short)im.Count); int at = 6+16*im.Count;
    for (int i = 0; i < im.Count; i++) { byte s = (byte)(Sizes[i] == 256 ? 0 : Sizes[i]); w.Write(s); w.Write(s); w.Write((short)0); w.Write((short)1); w.Write((short)32); w.Write(im[i].Length); if (file) { w.Write(at); at += im[i].Length; } else w.Write((short)(i+1)); }
    if (file) foreach (var x in im) w.Write(x); return m.ToArray();
  }
  static byte[] Node(string key, byte[] val, int vlen, bool text, params byte[][] kids) {
    var m = new MemoryStream(); var w = new BinaryWriter(m); w.Write((short)0); w.Write((short)vlen); w.Write((short)(text ? 1 : 0)); w.Write(Encoding.Unicode.GetBytes(key+"\0")); while (m.Length%4 != 0) w.Write((byte)0);
    if (val != null) w.Write(val); foreach (var k in kids) { while (m.Length%4 != 0) w.Write((byte)0); w.Write(k); } var a = m.ToArray(); a[0] = (byte)a.Length; a[1] = (byte)(a.Length >> 8); return a;
  }
  static byte[] Str(string k, string v) { return Node(k, Encoding.Unicode.GetBytes(v+"\0"), v.Length+1, true); }
  public static void Ico(string f) { var im = new List<byte[]>(); foreach (var n in Sizes) im.Add(Image(n)); File.WriteAllBytes(f, Dir(im, true)); }
  public static void Brand(string exe, string ver) {
    var im = new List<byte[]>(); foreach (var n in Sizes) im.Add(Image(n)); var v = new Version(ver);
    var fx = new MemoryStream(); var w = new BinaryWriter(fx); uint hi = (uint)(v.Major<<16|v.Minor), lo = (uint)(v.Build<<16);
    foreach (uint x in new uint[]{0xFEEF04BD,0x10000,hi,lo,hi,lo,0x3f,0,0x40004,1,0,0,0}) w.Write(x);
    var info = Node("VS_VERSION_INFO", fx.ToArray(), 52, false, Node("StringFileInfo", null, 0, true, Node("040904B0", null, 0, true, Str("FileDescription","Crate"), Str("FileVersion",ver), Str("InternalName","Crate"), Str("OriginalFilename","Crate.exe"), Str("ProductName","Crate"), Str("ProductVersion",ver))), Node("VarFileInfo", null, 0, true, Node("Translation", new byte[]{9,4,0xB0,4}, 4, false)));
    IntPtr h = BeginUpdateResource(exe, false); if (h == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(); bool ok = true;
    for (int i = 0; i < im.Count; i++) ok &= UpdateResource(h, (IntPtr)3, (IntPtr)(i+1), 1033, im[i], (uint)im[i].Length);
    var d = Dir(im, false); ok &= UpdateResource(h, (IntPtr)14, (IntPtr)1, 1033, d, (uint)d.Length); ok &= UpdateResource(h, (IntPtr)16, (IntPtr)1, 1033, info, (uint)info.Length);
    if (!EndUpdateResource(h, !ok) || !ok) throw new System.ComponentModel.Win32Exception();
  }
}
'@
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Drawing

Rename-Item "$stage\electron.exe" 'Crate.exe'
Remove-Item "$stage\resources\default_app.asar" -ErrorAction Ignore
Get-ChildItem "$stage\locales" -Filter *.pak | Where-Object { $_.Name -notin 'en-US.pak','en-GB.pak' } | Remove-Item
$app = New-Item -ItemType Directory "$stage\resources\app"
Copy-Item "$root\crate.html","$root\server.js","$root\songs.js","$PSScriptRoot\main.js","$PSScriptRoot\preload.js" $app
[IO.File]::WriteAllText("$app\package.json", "{`"name`":`"crate`",`"productName`":`"Crate`",`"version`":`"$Version`",`"main`":`"main.js`"}")
[CrateRes]::Ico("$app\crate.ico"); [CrateRes]::Brand("$stage\Crate.exe", $Version)

# what the uninstaller may delete: exactly these files, then folders that end up empty
$files = Get-ChildItem $stage -Recurse -File; $dirs = Get-ChildItem $stage -Recurse -Directory | Sort-Object { $_.FullName.Length } -Descending
$lines = @($files | ForEach-Object { 'Delete "$INSTDIR' + $_.FullName.Substring($stage.Length) + '"' }) + @($dirs | ForEach-Object { 'RMDir "$INSTDIR' + $_.FullName.Substring($stage.Length) + '"' })
[IO.File]::WriteAllLines("$Work\files.nsh", $lines)
$kb = [int](($files | Measure-Object Length -Sum).Sum / 1KB); $env:NSISDIR = $Nsis
& "$Nsis\Bin\makensis.exe" /V2 "/DSTAGE=$stage" "/DLIST=$Work\files.nsh" "/DVER=$Version" "/DKB=$kb" "/DOUT=$root\Crate Setup.exe" "$PSScriptRoot\setup.nsi"
if ($LASTEXITCODE) { throw "The setup file didn't build ($LASTEXITCODE)." }
"Built Crate Setup.exe, {0:N0} MB ({1:N0} MB installed)" -f ((Get-Item "$root\Crate Setup.exe").Length / 1MB), ($kb / 1KB)
