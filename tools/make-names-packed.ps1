<#
  Writes the compact copy <names file>.namesz beside the names file (COMBINED-Sorted.txt.gz) in the folders under
  data\, for this page and DrawMapPhone_Names2: a third of the download, and nothing to take apart line by line.  The page reads it
  when it is there and was made from the names file beside it, else the names file itself, so that file stays.  Run
  it after replacing the names file, before make-manifest.ps1; a copy that is up to date is left alone (-Force makes it again).

      powershell -ExecutionPolicy Bypass -File tools\make-names-packed.ps1 [-Root "C:\folder"] [-Filter "COMBINED*.txt.gz"] [-Force]

  The records are chosen with the same rules as in js\namesworker.js.  Every figure is kept exactly.

  The file is one gzip stream of: "DMNAMES1"; the names file's size (8 bytes, a double); then 4 bytes each: the first
  year, the number of years, of states, of names, of records and of lines skipped, and the bytes of the names;
  the states (2 letters each, A-Z); the names (UTF-8, a line feed between them, A-Z in capital letters); then for each
  group (state, boys and girls, year) its number of records; then every record's name (its number, as the difference from the
  record before in the group: they are in order) and then every record's babies.  Those numbers are variable length, 7 bits
  a byte, lowest first.
#>
param([string]$Root = (Join-Path $PSScriptRoot '..\data'), [string]$Filter = 'COMBINED*.txt.gz', [switch]$Force)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.IO; using System.IO.Compression; using System.Collections.Generic; using System.Text;
public static class NamesPacker {
  static void Var(Stream s, uint v) { while (v >= 128) { s.WriteByte((byte)(v | 128)); v >>= 7; } s.WriteByte((byte)v); }
  static bool Digits(string s, out int v) { v = 0; if (s.Length == 0) return false; long n = 0; foreach (char c in s) { if (c < '0' || c > '9') return false; n = n * 10 + (c - '0'); if (n > int.MaxValue) return false; } v = (int)n; return true; }
  public static string Pack(string file, string target) {
    var ids = new Dictionary<string, int>(StringComparer.Ordinal); var names = new List<string>(); var keys = new List<string>();
    var states = new Dictionary<string, int>(StringComparer.Ordinal); var stateList = new List<string>();
    var rs = new List<int>(7000000); var ry = new List<int>(7000000); var rn = new List<int>(7000000); var rc = new List<int>(7000000);
    int skipped = 0, min = int.MaxValue, max = int.MinValue;
    using (var f = File.OpenRead(file)) {
      int a = f.ReadByte(), b = f.ReadByte(); f.Position = 0;
      Stream input = a == 0x1f && b == 0x8b ? (Stream)new GZipStream(f, CompressionMode.Decompress) : f;
      using (var r = new StreamReader(input, new UTF8Encoding(false))) {
        string line;
        while ((line = r.ReadLine()) != null) {
          var p = line.Split(',');
          if (p.Length != 5) { skipped++; continue; }
          string st = p[0].Trim().ToUpperInvariant(), sx = p[1].Trim().ToUpperInvariant(), nm = p[3].Trim();
          int year, count;
          if (st.Length != 2 || st[0] < 'A' || st[0] > 'Z' || st[1] < 'A' || st[1] > 'Z' || (sx != "M" && sx != "F") || nm.Length == 0 ||
              !Digits(p[2].Trim(), out year) || !Digits(p[4].Trim(), out count) || year < 1800 || year > 2200 || count <= 0) { skipped++; continue; }
          int s, n; string key = nm.ToUpperInvariant();
          if (!states.TryGetValue(st, out s)) { s = stateList.Count; states[st] = s; stateList.Add(st); }
          if (!ids.TryGetValue(key, out n)) { n = names.Count; ids[key] = n; names.Add(nm); keys.Add(key); }
          rs.Add(s * 2 + (sx == "F" ? 1 : 0)); ry.Add(year); rn.Add(n); rc.Add(count);
          if (year < min) min = year; if (year > max) max = year;
        }
      }
    }
    if (rn.Count == 0) return null;
    int years = max - min + 1;
    var sorted = stateList.ToArray(); Array.Sort(sorted, StringComparer.Ordinal);
    var newState = new int[sorted.Length]; for (int i = 0; i < sorted.Length; i++) newState[states[sorted[i]]] = i;
    var order = new int[names.Count]; for (int i = 0; i < order.Length; i++) order[i] = i;
    Array.Sort(order, (x, y) => string.CompareOrdinal(keys[x], keys[y]));
    var newId = new int[order.Length]; for (int i = 0; i < order.Length; i++) newId[order[i]] = i;
    int groups = sorted.Length * 2 * years;
    var perGroup = new int[groups]; var recs = new long[rn.Count]; var index = new int[rn.Count];
    for (int i = 0; i < recs.Length; i++) {
      int g = (newState[rs[i] >> 1] * 2 + (rs[i] & 1)) * years + (ry[i] - min);
      perGroup[g]++; recs[i] = (long)g * order.Length + newId[rn[i]]; index[i] = rc[i];
    }
    Array.Sort(recs, index);
    var gs = new MemoryStream(); var idStream = new MemoryStream(); var counts = new MemoryStream();
    int at = 0;
    for (int g = 0; g < groups; g++) {
      Var(gs, (uint)perGroup[g]); int before = 0;
      for (int k = 0; k < perGroup[g]; k++, at++) { int id = (int)(recs[at] - (long)g * order.Length); Var(idStream, (uint)(id - before)); before = id; Var(counts, (uint)index[at]); }
    }
    var text = new string[order.Length]; for (int i = 0; i < order.Length; i++) text[i] = names[order[i]];
    byte[] nameBytes = new UTF8Encoding(false).GetBytes(string.Join("\n", text));
    string temp = target + ".tmp"; long size = new FileInfo(file).Length;
    using (var f = File.Create(temp)) using (var z = new GZipStream(f, CompressionLevel.Optimal)) {
      var head = new MemoryStream(); var w = new BinaryWriter(head);
      w.Write(Encoding.ASCII.GetBytes("DMNAMES1")); w.Write((double)size);
      foreach (int v in new[] { min, years, sorted.Length, order.Length, recs.Length, skipped, nameBytes.Length }) w.Write(v);
      w.Write(Encoding.ASCII.GetBytes(string.Concat(sorted))); w.Write(nameBytes); w.Flush();
      foreach (var m in new[] { head, gs, idStream, counts }) { var a = m.ToArray(); z.Write(a, 0, a.Length); }
    }
    if (File.Exists(target)) File.Delete(target);
    File.Move(temp, target);
    return string.Format("{0:N0} records, {1:N0} names, {2:N1} MB to {3:N1} MB", recs.Length, order.Length, size / 1e6, new FileInfo(target).Length / 1e6);
  }
}
'@
foreach ($dir in Get-ChildItem -LiteralPath $Root -Directory) {
    foreach ($file in Get-ChildItem -LiteralPath $dir.FullName -Filter $Filter -File | Where-Object { $_.Extension -ne '.namesz' }) {
        $target = $file.FullName + '.namesz'
        if (-not $Force -and (Test-Path -LiteralPath $target) -and (Get-Item -LiteralPath $target).LastWriteTimeUtc -ge $file.LastWriteTimeUtc) { "{0}: up to date" -f $file.Name; continue }
        $made = [NamesPacker]::Pack($file.FullName, $target)
        if ($made) { "{0}: {1}" -f $file.Name, $made } else { "{0}: not packed (no records laid out STATE,SEX,YEAR,NAME,COUNT)" -f $file.Name }
    }
}
