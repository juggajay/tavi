# pc_run's wrapper. Tavi starts it hidden, in the folder the command runs in, and sends it one line on standard input:
# {"nonce": "...", "encoded": "..."}: the command, already encoded, so none of the bot's words are ever on a command
# line in clear. It puts itself in a Windows job object set to end every program inside it when the job's last handle
# closes, then starts the command inside the job. When the command ends it says so, with how many programs the command
# started are still running, and stays (keeping the job open) until Tavi closes its standard input or they have all
# ended. If Tavi closes its input, or this wrapper is killed (a time limit, the end of the request, access closing, the
# safety switch, Tavi stopping), the job ends and takes everything the command started with it.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$stdout = [Console]::OpenStandardOutput()
$stderr = [Console]::OpenStandardError()
$fromTavi = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$spec = $fromTavi.ReadLine() | ConvertFrom-Json
$nonce = [string]$spec.nonce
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
}
'@
    $job = [TaviJob]::Join()
} catch { $job = $false }
Say ('start job=' + $(if ($job) { 'yes' } else { 'no' }))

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
$command = [System.Diagnostics.Process]::Start($info)
$command.StandardInput.Close()
$copyOut = $command.StandardOutput.BaseStream.CopyToAsync($stdout)
$copyErr = $command.StandardError.BaseStream.CopyToAsync($stderr)
while (-not $command.HasExited) {
    if ($stop.IsCompleted) {
        if ($job) { [TaviJob]::End() }
        try { $command.Kill() } catch {}
        exit 1
    }
    Start-Sleep -Milliseconds 100
}
# Its output is passed on in full, unless a program it started is still holding the output open.
try { [void][System.Threading.Tasks.Task]::WaitAll(@($copyOut, $copyErr), 2000) } catch {}
$left = if ($job) { [Math]::Max(0, [TaviJob]::Active() - 1) } else { -1 }
Say ('end exit=' + $command.ExitCode + ' left=' + $left)
while (-not $stop.IsCompleted) {
    if ($job -and [TaviJob]::Active() -le 1) { exit 0 }
    Start-Sleep -Milliseconds 250
}
if ($job) { [TaviJob]::End() }
exit 0
