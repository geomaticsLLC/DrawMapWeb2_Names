<#
  Writes the compact copy <name>.shpz beside each line or polygon Shape file in the folders under data\, so the
  page loads faster: about a fifth of the download.  The page reads the .shpz when it is there and was made from the
  .shp beside it, else the .shp itself, so the .shp stays.  Run it after replacing a Shape file, before
  make-manifest.ps1; files that are up to date are left alone (-Force makes them again).

      powershell -ExecutionPolicy Bypass -File tools\make-packed.ps1 [-Root "C:\folder"] [-Force]

  Only for files in degrees (the .prj starts with GEOGCS).  Coordinates are kept to 0.000001 degree, so a point
  moves by at most 0.0000005 degree each way (6 cm, about 2 inches).

  The file is one gzip stream of: "DMSHPZ1" and a 0 byte; the .shp file's size (8 bytes) and the
  number of records (4 bytes); then for each record the number of parts and each part's number of points (0 parts:
  a record without a usable shape); then every point's X, then every point's Y, each as the difference from the
  point before.  Numbers are variable length, 7 bits a byte, lowest first; differences are zigzag coded.
#>
param([string]$Root = (Join-Path $PSScriptRoot '..\data'), [switch]$Force)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.IO; using System.IO.Compression; using System.Collections.Generic;
public static class ShapePacker {
  static int BE(byte[] b, int o) { return (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]; }
  static void Var(Stream s, uint v) { while (v >= 128) { s.WriteByte((byte)(v | 128)); v >>= 7; } s.WriteByte((byte)v); }
  static void Diff(Stream s, int d) { Var(s, (uint)((d << 1) ^ (d >> 31))); }
  static int Round(double v) { return (int)Math.Floor(v * 1e6 + 0.5); }
  /// Returns what was written, or null when the file cannot be packed.
  public static string Pack(string shp, string target) {
    byte[] b = File.ReadAllBytes(shp);
    int type = BitConverter.ToInt32(b, 32);
    if (Array.IndexOf(new[] { 3, 13, 23, 5, 15, 25 }, type) < 0) return null;
    var counts = new MemoryStream(); var xs = new MemoryStream(); var ys = new MemoryStream();
    int records = 0, px = 0, py = 0; long points = 0;
    long pos = 100;
    while (pos + 8 <= b.Length) {
      int o = (int)pos; long len = 2L * BE(b, o + 4);
      if (len < 0 || pos + 8 + len > b.Length) break;
      records++; pos += 8 + len;
      int c = o + 8;
      int nParts = 0, nPoints = 0;
      if (len >= 44) { nParts = BitConverter.ToInt32(b, c + 36); nPoints = BitConverter.ToInt32(b, c + 40); }
      if (len < 44 || BitConverter.ToInt32(b, c) != type || nPoints <= 0 || nParts < 0 || 44 + 4L * nParts + 16L * nPoints > len) { Var(counts, 0); continue; }
      int pts = c + 44 + 4 * nParts;
      var from = new List<int>(); var to = new List<int>();
      for (int p = 0; p < Math.Max(1, nParts); p++) {
        int s = nParts == 0 ? 0 : BitConverter.ToInt32(b, c + 44 + 4 * p);
        int e = p < nParts - 1 ? BitConverter.ToInt32(b, c + 48 + 4 * p) : nPoints;
        if (s < 0 || e > nPoints || e - s < 1) continue;
        from.Add(s); to.Add(e);
      }
      Var(counts, (uint)from.Count);
      for (int p = 0; p < from.Count; p++) {
        Var(counts, (uint)(to[p] - from[p]));
        for (int i = from[p]; i < to[p]; i++) {
          double x = BitConverter.ToDouble(b, pts + 16 * i), y = BitConverter.ToDouble(b, pts + 16 * i + 8);
          if (!(Math.Abs(x) <= 360 && Math.Abs(y) <= 90)) return null;       // Not degrees.
          int ix = Round(x), iy = Round(y);
          Diff(xs, ix - px); Diff(ys, iy - py);
          px = ix; py = iy; points++;
        }
      }
    }
    string temp = target + ".tmp";
    using (var f = File.Create(temp)) using (var z = new GZipStream(f, CompressionLevel.Optimal)) {
      var head = new MemoryStream(); var w = new BinaryWriter(head);
      w.Write(new byte[] { 68, 77, 83, 72, 80, 90, 49, 0 }); w.Write((double)b.Length); w.Write(records); w.Flush();
      foreach (var m in new[] { head, counts, xs, ys }) { var a = m.ToArray(); z.Write(a, 0, a.Length); }
    }
    if (File.Exists(target)) File.Delete(target);
    File.Move(temp, target);
    return string.Format("{0:N0} records, {1:N0} points, {2:N1} MB to {3:N1} MB", records, points, b.Length / 1e6, new FileInfo(target).Length / 1e6);
  }
}
'@
foreach ($dir in Get-ChildItem -LiteralPath $Root -Directory) {
    foreach ($shp in Get-ChildItem -LiteralPath $dir.FullName -Filter *.shp -File | Where-Object { $_.Extension -eq '.shp' }) {
        $prj = [IO.Path]::ChangeExtension($shp.FullName, '.prj')
        if (-not (Test-Path -LiteralPath $prj) -or -not ([IO.File]::ReadAllText($prj).TrimStart().StartsWith('GEOGCS'))) { "{0}: not in degrees, left as it is" -f $shp.Name; continue }
        $target = [IO.Path]::ChangeExtension($shp.FullName, '.shpz')
        if (-not $Force -and (Test-Path -LiteralPath $target) -and (Get-Item -LiteralPath $target).LastWriteTimeUtc -ge $shp.LastWriteTimeUtc) { "{0}: up to date" -f $shp.Name; continue }
        $made = [ShapePacker]::Pack($shp.FullName, $target)
        if ($made) { "{0}: {1}" -f $shp.Name, $made } else { "{0}: not packed (points, or not degrees)" -f $shp.Name }
    }
}
