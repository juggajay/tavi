# pc_run's wrapper. Tavi starts it hidden, in the folder the command runs in, and sends it one line on standard input:
# {"nonce": "...", "encoded": "...", "sweep": true}: the command, already encoded, so none of the bot's words are ever on a command
# line in clear. It puts itself in a Windows job object set to end every program inside it when the job's last handle
# closes, then starts the command inside the job. When the command ends it says so, with how many programs the command
# started are still running, and stays (keeping the job open) until Tavi closes its standard input or they have all
# ended. If Tavi closes its input, or this wrapper is killed (a time limit, the end of the request, access closing, the
# safety switch, Tavi stopping), the job ends and takes everything the command started with it.
# Office automation (New-Object -ComObject Excel.Application and the like) is started by Windows, not by the command, so
# it is outside the job: when the command ends, and when Tavi stops it, a hidden program of that kind the command started
# is found and ended, and Tavi is told its name ("hidden names=EXCEL.EXE"). Only when Tavi asks (never in a test).
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$stdout = [Console]::OpenStandardOutput()
$stderr = [Console]::OpenStandardError()
$fromTavi = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$spec = $fromTavi.ReadLine() | ConvertFrom-Json
$nonce = [string]$spec.nonce
$sweep = $spec.sweep -eq $true
function Say([string]$words) {
    $bytes = $utf8.GetBytes("`n$nonce $words`n")
    $stdout.Write($bytes, 0, $bytes.Length)
    $stdout.Flush()
}

$job = $false
try {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TaviJob {
    [StructLayout(LayoutKind.Sequential)]
    struct BASIC_LIMIT {
        public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit;
        public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
    [StructLayout(LayoutKind.Sequential)]
    struct EXTENDED_LIMIT {
        public BASIC_LIMIT Basic; public IO_COUNTERS Io; public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ACCOUNTING {
        public long TotalUserTime; public long TotalKernelTime; public long ThisPeriodTotalUserTime; public long ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount; public uint TotalProcesses; public uint ActiveProcesses; public uint TotalTerminatedProcesses;
    }
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref EXTENDED_LIMIT info, uint size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int infoClass, out ACCOUNTING info, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "QueryInformationJobObject")] static extern bool QueryJobList(IntPtr job, int infoClass, IntPtr info, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();
    static IntPtr job = IntPtr.Zero;
    // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (0x2000): when the last handle to the job closes, everything in it ends.
    // No break-away is allowed, so a program the command starts stays in the job.
    public static bool Join() {
        job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) return false;
        EXTENDED_LIMIT info = new EXTENDED_LIMIT();
        info.Basic.LimitFlags = 0x2000;
        if (!SetInformationJobObject(job, 9, ref info, (uint)Marshal.SizeOf(typeof(EXTENDED_LIMIT)))) return false;
        return AssignProcessToJobObject(job, GetCurrentProcess());
    }
    public static int Active() {
        ACCOUNTING a;
        return QueryInformationJobObject(job, 1, out a, (uint)Marshal.SizeOf(typeof(ACCOUNTING)), IntPtr.Zero) ? (int)a.ActiveProcesses : -1;
    }
    public static void End() { if (job != IntPtr.Zero) TerminateJobObject(job, 1); }
    // Every program in the job but this wrapper (JobObjectBasicProcessIdList, 3), at once: the command and all it
    // started. Each is checked to be in the job still before it is ended, so a number Windows has given to another
    // program since is never touched. The wrapper ends the job itself afterwards.
    public static void EndOthers() {
        if (job == IntPtr.Zero) return;
        int max = 4096, size = 8 + max * IntPtr.Size;
        IntPtr list = Marshal.AllocHGlobal(size);
        try {
            if (!QueryJobList(job, 3, list, (uint)size, IntPtr.Zero)) return;
            int count = Marshal.ReadInt32(list, 4);
            uint self = GetCurrentProcessId();
            for (int i = 0; i < count && i < max; i++) {
                uint pid = (uint)Marshal.ReadIntPtr(list, 8 + i * IntPtr.Size).ToInt64();
                if (pid == 0 || pid == self) continue;
                IntPtr process = OpenProcess(0x1000 | 0x0001, false, pid);
                if (process == IntPtr.Zero) continue;
                bool inJob;
                if (IsProcessInJob(process, job, out inJob) && inJob) TerminateProcess(process, 1);
                CloseHandle(process);
            }
        } finally { Marshal.FreeHGlobal(list); }
    }
}
'@
    $job = [TaviJob]::Join()
} catch { $job = $false }
Say ('start job=' + $(if ($job) { 'yes' } else { 'no' }))

# Hidden automation programs the command started: his programs in this session, started since the command began, with
# -Embedding or /automation on their command line (how Windows starts Excel, Word, Outlook and the like for a script),
# from outside the Windows folder, and with no window of their own on his screen. Not one he opened himself: that has
# a window.
function Get-Hidden {
    if (-not $sweep) { return @() }
    try {
        $session = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
        $all = @(Get-CimInstance -ClassName Win32_Process -OperationTimeoutSec 5 -ErrorAction Stop)
    } catch { return @() }
    $found = @()
    foreach ($p in $all) {
        if ($p.SessionId -ne $session -or $null -eq $p.CreationDate -or $p.CreationDate -lt $began) { continue }
        if ([string]$p.CommandLine -notmatch '(^|\s)[-/](embedding|automation)(\s|$)') { continue }
        $exe = [string]$p.ExecutablePath
        if (-not $exe -or ($env:SystemRoot -and $exe.StartsWith($env:SystemRoot, [StringComparison]::OrdinalIgnoreCase))) { continue }
        try { $live = [System.Diagnostics.Process]::GetProcessById([int]$p.ProcessId) } catch { continue }
        if ($live.MainWindowHandle -ne [IntPtr]::Zero) { continue }
        $found += $live
    }
    return $found
}
# Ends them, and tells Tavi which. When the command has ended, one it told to Quit() gets a moment to close by itself;
# when Tavi stops the command, none.
function End-Hidden([switch]$Quick) {
    $hidden = @(Get-Hidden)
    if ($hidden.Count -eq 0) { return }
    $until = [DateTime]::Now.AddMilliseconds($(if ($Quick) { 0 } else { 1500 }))
    $ended = @()
    foreach ($h in $hidden) {
        $wait = [int][Math]::Max(0, ($until - [DateTime]::Now).TotalMilliseconds)
        try { if ($h.WaitForExit($wait)) { continue } } catch { continue }
        try { $h.Kill(); $ended += (($h.ProcessName + '.exe') -replace '[^\w.-]', '') } catch {}
    }
    if ($ended.Count -gt 0) { Say ('hidden names=' + ($ended -join ',')) }
}
# Tavi closed its input (a time limit, the end of the request, access closing, the safety switch, Tavi stopping):
# everything in the job but this wrapper ends at once and Tavi is told; then hidden automation programs; then the job
# ends with this wrapper (and with it anything that started in the meantime).
function Stop-All {
    if ($job) { [TaviJob]::EndOthers() } else { try { $command.Kill() } catch {} }
    Say 'stopping'
    try { End-Hidden -Quick } catch {}
    if ($job) { [TaviJob]::End() }
    exit 1
}

$info = New-Object System.Diagnostics.ProcessStartInfo
$info.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$info.Arguments = '-NoLogo -NoProfile -NonInteractive -EncodedCommand ' + [string]$spec.encoded
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$info.RedirectStandardInput = $true
$info.RedirectStandardOutput = $true
$info.RedirectStandardError = $true
$info.WorkingDirectory = (Get-Location).ProviderPath
$stop = $fromTavi.ReadLineAsync()
$began = [DateTime]::Now
$command = [System.Diagnostics.Process]::Start($info)
$command.StandardInput.Close()
$copyOut = $command.StandardOutput.BaseStream.CopyToAsync($stdout)
$copyErr = $command.StandardError.BaseStream.CopyToAsync($stderr)
while (-not $command.HasExited) {
    if ($stop.IsCompleted) { Stop-All }
    Start-Sleep -Milliseconds 100
}
# Its output is passed on in full, unless a program it started is still holding the output open (2 seconds at most).
$copied = [DateTime]::Now.AddSeconds(2)
while (-not ($copyOut.IsCompleted -and $copyErr.IsCompleted) -and [DateTime]::Now -lt $copied) {
    if ($stop.IsCompleted) { Stop-All }
    Start-Sleep -Milliseconds 50
}
try { End-Hidden } catch {}
$left = if ($job) { [Math]::Max(0, [TaviJob]::Active() - 1) } else { -1 }
Say ('end exit=' + $command.ExitCode + ' left=' + $left)
while (-not $stop.IsCompleted) {
    if ($job -and [TaviJob]::Active() -le 1) { try { End-Hidden } catch {}; exit 0 }
    Start-Sleep -Milliseconds 100
}
Stop-All
