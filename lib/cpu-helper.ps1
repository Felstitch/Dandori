# Dandori agent process helper (Windows): containment and the CPU limit. Started by lib/cpulimit.js; commands on stdin:
#   name <prefix>        job object name prefix (set first)
#   state <file>         where the owner records are kept, so they survive a Dandori restart (loaded at once)
#   protect <pid,...>    processes that are never killed (Dandori itself, the agent host)
#   limit <percent>      CPU cap for each agent tree, percent of the whole PC; 0 removes the cap
#   autokill <seconds>   kill what an agent left running this long after its own process ended; 0 = off
#   roots <pid,...>      agent processes; they and everything they start are tracked
#   kill <pid>           kill everything the agent with this root process started (not the root itself), for 10 s;
#                        also after the root has ended (its start time is remembered from when it was tracked)
#   killall              kill every tracked process and every agent root, for 10 s (the kill switch)
# Every 2 s it prints one JSON line: {"cpu","procs","jobs","limit","failed","owned","orphans","killed"}.
#
# Containment: each process an agent starts is recorded with its owner (the agent's root process). A process whose
# parent has ended keeps its owner, and so does anything it starts later, so background loops and wrappers that
# outlive their shell stay attached to the agent. Process ids are matched with their start time, so a reused id is
# never mistaken for an old process.
# The cap is a Windows job object with a hard CPU rate, one per agent tree (Windows only nests a job inside one
# hierarchy, and Claude agents put their children in their own job first).
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Threading; using System.IO; using System.Text;
public static class DandoriCpu {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(IntPtr proc, IntPtr job, out bool result);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref RateInfo info, int len);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int cls, out Accounting info, int len, IntPtr ret);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h, uint code);
  [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job, uint code);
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
  class Own { public long Created; public int Root; public long RootCreated; public string Key { get { return Root + ":" + RootCreated; } } }
  static readonly object L = new object();
  static string prefix = "Dandori-agents"; static string stateFile = null; static int limit = 0; static long autokillTicks = 0;
  static HashSet<int> roots = new HashSet<int>(); static HashSet<int> protect = new HashSet<int>();
  static Dictionary<int, Own> owned = new Dictionary<int, Own>();
  static Dictionary<string, long> goneAt = new Dictionary<string, long>(); static Dictionary<string, long> killUntil = new Dictionary<string, long>(); static long killAllUntil = 0;
  static Dictionary<int, long> rootSeen = new Dictionary<int, long>(); // root pid -> start time, kept while it owns processes
  static List<IntPtr> jobs = new List<IntPtr>(); static Dictionary<int, long> done = new Dictionary<int, long>(); static Dictionary<int, long> skip = new Dictionary<int, long>();
  static long lastT = 0, lastCpu = 0, lastSave = 0; static int killed = 0, tickNo = 0; static bool dirty = false;

  static List<int> Pids(string arg) { var o = new List<int>(); foreach (var s in arg.Split(',')) { int p; if (int.TryParse(s.Trim(), out p) && p > 0) o.Add(p); } return o; }
  public static void Command(string line) {
    lock (L) {
      line = (line ?? "").Trim(); int sp = line.IndexOf(' '); string cmd = sp < 0 ? line : line.Substring(0, sp); string arg = sp < 0 ? "" : line.Substring(sp + 1).Trim();
      long now = DateTime.UtcNow.Ticks;
      if (cmd == "name" && arg.Length > 0) prefix = arg;
      else if (cmd == "state" && arg.Length > 0) { stateFile = arg; Load(); }
      else if (cmd == "protect") { protect = new HashSet<int>(Pids(arg)); }
      else if (cmd == "limit") { int v; if (int.TryParse(arg, out v)) { limit = Math.Max(0, Math.Min(100, v)); ApplyRates(); } }
      else if (cmd == "autokill") { int v; if (int.TryParse(arg, out v)) autokillTicks = Math.Max(0, v) * 10000000L; }
      else if (cmd == "roots") { roots = new HashSet<int>(Pids(arg)); }
      else if (cmd == "kill") { foreach (var p in Pids(arg)) { long c = RootCreated(p); long seen; if (rootSeen.TryGetValue(p, out seen) && seen != c) c = seen; if (c != 0) killUntil[p + ":" + c] = now + 10 * 10000000L; } }
      else if (cmd == "killall") { killAllUntil = now + 10 * 10000000L; }
    }
  }
  static long RootCreated(int pid) { IntPtr h = OpenProcess(0x1000, false, pid); if (h == IntPtr.Zero) return 0; long c = Created(h); CloseHandle(h); return c; }
  static void ApplyRates() {
    if (jobs.Count == 0) return;
    var info = new RateInfo(); if (limit > 0 && limit < 100) { info.Flags = 0x1 | 0x4; info.Rate = limit * 100; }
    foreach (var j in jobs) SetInformationJobObject(j, 15, ref info, Marshal.SizeOf(typeof(RateInfo)));
  }
  static long Created(IntPtr h) { long c, e, k, u; return GetProcessTimes(h, out c, out e, out k, out u) ? c : 0; }
  static bool Kill(int pid) {
    if (protect.Contains(pid) || pid == System.Diagnostics.Process.GetCurrentProcess().Id) return false;
    IntPtr h = OpenProcess(0x0001 | 0x1000, false, pid); if (h == IntPtr.Zero) return false;
    bool ok = TerminateProcess(h, 1); CloseHandle(h); if (ok) killed++; return ok;
  }
  static void Load() {
    try { if (stateFile == null || !File.Exists(stateFile)) return;
      foreach (var ln in File.ReadAllLines(stateFile)) { var f = ln.Split(' '); if (f.Length != 4) continue;
        owned[int.Parse(f[0])] = new Own { Created = long.Parse(f[1]), Root = int.Parse(f[2]), RootCreated = long.Parse(f[3]) }; }
    } catch { }
  }
  static void Save() {
    if (stateFile == null || !dirty) return; dirty = false;
    try { var sb = new StringBuilder(); foreach (var kv in owned) sb.Append(kv.Key).Append(' ').Append(kv.Value.Created).Append(' ').Append(kv.Value.Root).Append(' ').Append(kv.Value.RootCreated).Append('\n');
      File.WriteAllText(stateFile + ".tmp", sb.ToString()); if (File.Exists(stateFile)) File.Delete(stateFile); File.Move(stateFile + ".tmp", stateFile); } catch { }
  }
  static void Tick() {
    lock (L) {
      long now = DateTime.UtcNow.Ticks;
      var kids = new Dictionary<int, List<int>>(); var alive = new HashSet<int>();
      IntPtr snap = CreateToolhelp32Snapshot(0x2, 0);
      if (snap == new IntPtr(-1)) return;
      var e = new PE32(); e.dwSize = Marshal.SizeOf(typeof(PE32));
      if (Process32FirstW(snap, ref e)) do { alive.Add(e.th32ProcessID); List<int> l; if (!kids.TryGetValue(e.th32ParentProcessID, out l)) kids[e.th32ParentProcessID] = l = new List<int>(); l.Add(e.th32ProcessID); } while (Process32NextW(snap, ref e));
      CloseHandle(snap);
      foreach (var k in new List<int>(owned.Keys)) if (!alive.Contains(k)) { owned.Remove(k); dirty = true; }
      foreach (var k in new List<int>(done.Keys)) if (!alive.Contains(k)) done.Remove(k);
      foreach (var k in new List<int>(skip.Keys)) if (!alive.Contains(k)) skip.Remove(k);

      // walk down from every agent root and from everything already owned (a process keeps its owner after its parent ends)
      var queue = new Queue<int>(); var created = new Dictionary<int, long>(); var owner = new Dictionary<int, Own>();
      foreach (var r in roots) if (alive.Contains(r)) { long c = RootCreated(r); if (c == 0) continue; created[r] = c; rootSeen[r] = c; owner[r] = new Own { Created = c, Root = r, RootCreated = c }; queue.Enqueue(r); }
      foreach (var kv in owned) if (!owner.ContainsKey(kv.Key)) { created[kv.Key] = kv.Value.Created; owner[kv.Key] = kv.Value; queue.Enqueue(kv.Key); }
      var seen = new HashSet<int>();
      while (queue.Count > 0) {
        int pid = queue.Dequeue(); if (!seen.Add(pid)) continue;
        List<int> ch; if (!kids.TryGetValue(pid, out ch)) continue;
        foreach (var c in ch) {
          if (seen.Contains(c) || protect.Contains(c)) continue;
          Own existing; if (owned.TryGetValue(c, out existing)) { if (!owner.ContainsKey(c)) { owner[c] = existing; created[c] = existing.Created; } queue.Enqueue(c); continue; }
          if (owner.ContainsKey(c)) { queue.Enqueue(c); continue; }
          long cc = RootCreated(c); if (cc == 0 || cc < created[pid]) continue; // not really a child (reused id)
          var o = owner[pid]; var no = new Own { Created = cc, Root = o.Root, RootCreated = o.RootCreated };
          owned[c] = no; owner[c] = no; created[c] = cc; dirty = true; queue.Enqueue(c);
        }
      }
      // a stop can arrive after its root has ended: keep the start time of every root that still owns processes
      var owning = new HashSet<int>(); foreach (var kv in owned.Values) owning.Add(kv.Root);
      foreach (var k in new List<int>(rootSeen.Keys)) if (!roots.Contains(k) && !owning.Contains(k)) rootSeen.Remove(k);
      // root processes themselves are tracked through roots, not through owned
      foreach (var r in roots) if (owned.ContainsKey(r) && owned[r].Root == r) owned.Remove(r);

      // an owner is gone when its root process has ended (not merely left the roots list)
      var rootAlive = new Dictionary<string, bool>(); int orphans = 0;
      foreach (var kv in owned) { string key = kv.Value.Key; bool a;
        if (!rootAlive.TryGetValue(key, out a)) { a = alive.Contains(kv.Value.Root) && RootCreated(kv.Value.Root) == kv.Value.RootCreated; rootAlive[key] = a; }
        if (!a) orphans++; }
      foreach (var kv in rootAlive) { if (kv.Value) goneAt.Remove(kv.Key); else if (!goneAt.ContainsKey(kv.Key)) goneAt[kv.Key] = now; }

      // kills: the kill switch, a stopped agent, and leftovers of agents that ended
      var toKill = new List<int>();
      foreach (var kv in owned) { string key = kv.Value.Key; long until, since;
        if (now < killAllUntil) toKill.Add(kv.Key);
        else if (killUntil.TryGetValue(key, out until) && now < until) toKill.Add(kv.Key);
        else if (autokillTicks > 0 && goneAt.TryGetValue(key, out since) && now - since >= autokillTicks) toKill.Add(kv.Key); }
      if (now < killAllUntil) { foreach (var r in roots) if (alive.Contains(r)) toKill.Add(r); foreach (var j in jobs) TerminateJobObject(j, 1); }
      foreach (var p in toKill) Kill(p);
      foreach (var k in new List<string>(killUntil.Keys)) if (now >= killUntil[k]) killUntil.Remove(k);

      // CPU cap: every tracked process, roots included
      if (limit > 0) {
        var all = new List<int>(owned.Keys); foreach (var r in roots) if (alive.Contains(r)) all.Add(r);
        foreach (var pid in all) {
          long cr; if (!created.TryGetValue(pid, out cr)) cr = RootCreated(pid);
          long prev; if ((done.TryGetValue(pid, out prev) && prev == cr) || (skip.TryGetValue(pid, out prev) && prev == cr)) continue;
          IntPtr h = OpenProcess(ACCESS, false, pid); if (h == IntPtr.Zero) continue;
          if (Assign(h)) done[pid] = cr; else skip[pid] = cr; CloseHandle(h);
        }
      }
      long cpu = 0; int procs = 0; double pct = -1;
      if (tickNo % 4 == 0) { foreach (var j in jobs) { Accounting a; if (QueryInformationJobObject(j, 1, out a, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero)) { cpu += a.User + a.Kernel; procs += a.Active; } }
        pct = lastT > 0 && now > lastT ? (cpu - lastCpu) * 100.0 / ((now - lastT) * (double)Environment.ProcessorCount) : -1;
        lastT = now; lastCpu = cpu; }
      if (now - lastSave > 10 * 10000000L) { Save(); lastSave = now; }
      if (tickNo++ % 4 != 0) return; // new processes are looked for every 0.5 s (a shell that starts a background loop and exits is
      // gone within a second); usage is reported every 2 s
      Console.Out.WriteLine("{\"cpu\":" + (pct < 0 || limit == 0 ? "null" : Math.Round(Math.Max(0, pct), 1).ToString(System.Globalization.CultureInfo.InvariantCulture)) + ",\"procs\":" + procs + ",\"jobs\":" + jobs.Count + ",\"limit\":" + limit + ",\"failed\":" + skip.Count + ",\"owned\":" + owned.Count + ",\"orphans\":" + orphans + ",\"killed\":" + killed + "}");
      Console.Out.Flush();
    }
  }
  static bool Assign(IntPtr h) {
    foreach (var j in jobs) { bool inJob; if (IsProcessInJob(h, j, out inJob) && inJob) { SetPriorityClass(h, BELOW_NORMAL); return true; } }
    foreach (var j in jobs) if (AssignProcessToJobObject(j, h)) { SetPriorityClass(h, BELOW_NORMAL); return true; }
    if (jobs.Count < 64) {
      IntPtr nj = CreateJobObject(IntPtr.Zero, prefix + "-" + (jobs.Count + 1));
      if (nj != IntPtr.Zero) { jobs.Add(nj); ApplyRates(); if (AssignProcessToJobObject(nj, h)) { SetPriorityClass(h, BELOW_NORMAL); return true; } }
    }
    return false;
  }
  public static void Start() { var t = new Thread(Run); t.IsBackground = true; t.Start(); }
  static void Run() { while (true) { try { Tick(); } catch (Exception ex) { Console.Error.WriteLine(ex.Message); } Thread.Sleep(500); } }
  public static void Stop() { lock (L) { dirty = true; Save(); } }
}
'@
$started = $false
while ($true) {
  $line = [Console]::In.ReadLine(); if ($null -eq $line) { break }
  [DandoriCpu]::Command($line)
  if (-not $started -and $line -like 'roots*') { [DandoriCpu]::Start(); $started = $true }
}
[DandoriCpu]::Stop()
