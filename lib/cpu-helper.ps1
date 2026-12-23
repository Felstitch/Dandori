# Dandori agent CPU limit helper (Windows). Started by lib/cpulimit.js; reads commands on stdin:
#   name <prefix>        job object name prefix (set first)
#   limit <percent>      shared cap for all agents, percent of the whole PC; 0 removes the cap
#   roots <pid,pid,...>  agent processes; they and everything they start are put under the cap
# Every 2 s it prints one JSON line: {"cpu":..,"procs":..,"jobs":..,"limit":..,"failed":..}
# The cap is a Windows job object with a hard CPU rate: Windows itself stops scheduling the processes in it
# past the limit. Processes keep the cap after this helper exits (jobs live as long as their processes).
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Threading;
public static class DandoriCpu {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(IntPtr proc, IntPtr job, out bool result);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref RateInfo info, int len);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int cls, out Accounting info, int len, IntPtr ret);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool SetPriorityClass(IntPtr h, int cls);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr h, out long created, out long exited, out long kernel, out long user);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(int flags, int pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref PE32 e);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref PE32 e);
  [StructLayout(LayoutKind.Sequential)] struct RateInfo { public int Flags; public int Rate; }
  [StructLayout(LayoutKind.Sequential)] struct Accounting { public long User, Kernel, PUser, PKernel; public int Faults, Total, Active, Terminated; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct PE32 { public int dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public int th32ModuleID, cntThreads, th32ParentProcessID, pcPriClassBase, dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile; }
  const int ACCESS = 0x0100 | 0x0001 | 0x0200 | 0x1000; // SET_QUOTA | TERMINATE | SET_INFORMATION | QUERY_LIMITED_INFORMATION
  const int BELOW_NORMAL = 0x4000;
  static readonly object L = new object();
  static string prefix = "Dandori-agents"; static int limit = 0; static HashSet<int> roots = new HashSet<int>();
  static List<IntPtr> jobs = new List<IntPtr>(); static Dictionary<int, long> done = new Dictionary<int, long>();
  static int failed = 0; static long lastT = 0, lastCpu = 0;

  public static void Command(string line) {
    lock (L) {
      line = (line ?? "").Trim(); int sp = line.IndexOf(' '); string cmd = sp < 0 ? line : line.Substring(0, sp); string arg = sp < 0 ? "" : line.Substring(sp + 1).Trim();
      if (cmd == "name" && arg.Length > 0) prefix = arg;
      else if (cmd == "limit") { int v; if (int.TryParse(arg, out v)) { limit = Math.Max(0, Math.Min(100, v)); ApplyRates(); } }
      else if (cmd == "roots") { roots.Clear(); foreach (var s in arg.Split(',')) { int p; if (int.TryParse(s.Trim(), out p) && p > 0) roots.Add(p); } }
    }
  }
  static void ApplyRates() {
    if (jobs.Count == 0) return;
    // the shared cap is split across jobs: Windows only nests a process's job under one parent, so agents started
    // by different programs (Dandori's host, the Claude app) can need separate jobs; together they stay under the cap
    var info = new RateInfo(); if (limit > 0 && limit < 100) { info.Flags = 0x1 | 0x4; info.Rate = Math.Max(1, limit * 100 / jobs.Count); }
    foreach (var j in jobs) SetInformationJobObject(j, 15, ref info, Marshal.SizeOf(typeof(RateInfo)));
  }
  static long Created(IntPtr h) { long c, e, k, u; return GetProcessTimes(h, out c, out e, out k, out u) ? c : 0; }
  static void Tick() {
    lock (L) {
      // process tree from a snapshot; a child must be newer than its parent (guards against reused process ids)
      var kids = new Dictionary<int, List<int>>(); var alive = new HashSet<int>();
      IntPtr snap = CreateToolhelp32Snapshot(0x2, 0);
      if (snap != new IntPtr(-1)) {
        var e = new PE32(); e.dwSize = Marshal.SizeOf(typeof(PE32));
        if (Process32FirstW(snap, ref e)) do { alive.Add(e.th32ProcessID); List<int> l; if (!kids.TryGetValue(e.th32ParentProcessID, out l)) kids[e.th32ParentProcessID] = l = new List<int>(); l.Add(e.th32ProcessID); } while (Process32NextW(snap, ref e));
        CloseHandle(snap);
      }
      foreach (var k in new List<int>(done.Keys)) if (!alive.Contains(k)) done.Remove(k);
      if (limit > 0) {
        var queue = new Queue<KeyValuePair<int, long>>();
        foreach (var r in roots) if (alive.Contains(r)) queue.Enqueue(new KeyValuePair<int, long>(r, 0));
        var seen = new HashSet<int>();
        while (queue.Count > 0) {
          var cur = queue.Dequeue(); int pid = cur.Key; if (!seen.Add(pid)) continue;
          IntPtr h = OpenProcess(ACCESS, false, pid); long created = 0;
          if (h != IntPtr.Zero) {
            created = Created(h);
            if (cur.Value != 0 && created < cur.Value) { CloseHandle(h); continue; } // not really a child
            long prev; if (!(done.TryGetValue(pid, out prev) && prev == created)) { if (Assign(h)) done[pid] = created; }
            CloseHandle(h);
          }
          List<int> ch; if (kids.TryGetValue(pid, out ch)) foreach (var c in ch) queue.Enqueue(new KeyValuePair<int, long>(c, created));
        }
      }
      // usage of everything under the cap
      long cpu = 0; int procs = 0;
      foreach (var j in jobs) { Accounting a; if (QueryInformationJobObject(j, 1, out a, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero)) { cpu += a.User + a.Kernel; procs += a.Active; } }
      long now = DateTime.UtcNow.Ticks; double pct = lastT > 0 && now > lastT ? (cpu - lastCpu) * 100.0 / ((now - lastT) * (double)Environment.ProcessorCount) : -1;
      lastT = now; lastCpu = cpu;
      Console.Out.WriteLine("{\"cpu\":" + (pct < 0 ? "null" : Math.Round(Math.Max(0, pct), 1).ToString(System.Globalization.CultureInfo.InvariantCulture)) + ",\"procs\":" + procs + ",\"jobs\":" + jobs.Count + ",\"limit\":" + limit + ",\"failed\":" + failed + "}");
      Console.Out.Flush();
    }
  }
  static bool Assign(IntPtr h) {
    foreach (var j in jobs) { bool inJob; if (IsProcessInJob(h, j, out inJob) && inJob) { SetPriorityClass(h, BELOW_NORMAL); return true; } }
    foreach (var j in jobs) if (AssignProcessToJobObject(j, h)) { SetPriorityClass(h, BELOW_NORMAL); return true; }
    if (jobs.Count < 8) {
      IntPtr nj = CreateJobObject(IntPtr.Zero, prefix + "-" + (jobs.Count + 1));
      if (nj != IntPtr.Zero) { jobs.Add(nj); ApplyRates(); if (AssignProcessToJobObject(nj, h)) { SetPriorityClass(h, BELOW_NORMAL); return true; } }
    }
    failed++; return false;
  }
  public static void Start() { var t = new Thread(Run); t.IsBackground = true; t.Start(); }
  static void Run() { while (true) { try { Tick(); } catch (Exception ex) { Console.Error.WriteLine(ex.Message); } Thread.Sleep(2000); } }
}
'@
$started = $false
while ($true) {
  $line = [Console]::In.ReadLine(); if ($null -eq $line) { break }
  [DandoriCpu]::Command($line)
  if (-not $started -and $line -like 'roots*') { [DandoriCpu]::Start(); $started = $true }
}
