# pc_delete's way to the Recycle Bin. The paths arrive as JSON on standard input, never on the command line.
# Each one is checked first: on a drive Windows keeps a Recycle Bin for (a fixed drive, not a network, USB or card
# drive), the Recycle Bin not turned off, and not bigger than that drive's Recycle Bin holds. Only then is it moved,
# with Windows told to put it in the Recycle Bin and to warn him rather than delete anything for good if it finds it
# can't after all. Prints {"results":[{"ok":true},{"ok":false,"why":"..."}]} in the same order as the paths.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TaviRecycle {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct SHFILEOPSTRUCT {
        public IntPtr hwnd;
        public uint wFunc;
        [MarshalAs(UnmanagedType.LPWStr)] public string pFrom;
        [MarshalAs(UnmanagedType.LPWStr)] public string pTo;
        public ushort fFlags;
        [MarshalAs(UnmanagedType.Bool)] public bool fAnyOperationsAborted;
        public IntPtr hNameMappings;
        [MarshalAs(UnmanagedType.LPWStr)] public string lpszProgressTitle;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SHFileOperation(ref SHFILEOPSTRUCT op);
    // FO_DELETE (3) with FOF_ALLOWUNDO (0x40: to the Recycle Bin), FOF_NOCONFIRMATION (0x10), FOF_SILENT (0x4),
    // FOF_NOERRORUI (0x400) and FOF_WANTNUKEWARNING (0x4000: if Windows finds it would delete it for good after all,
    // it asks him instead of doing it quietly).
    public static string Recycle(string path) {
        SHFILEOPSTRUCT op = new SHFILEOPSTRUCT();
        op.wFunc = 3;
        op.pFrom = path + "\0\0";
        op.fFlags = (ushort)(0x40 | 0x10 | 0x4 | 0x400 | 0x4000);
        int r = SHFileOperation(ref op);
        if (r != 0) return "Windows could not move it to the Recycle Bin (it may be open in another program), so it was left where it is.";
        if (op.fAnyOperationsAborted) return "The move to the Recycle Bin was stopped, so it was left where it is.";
        return null;
    }
}
'@

function Why([string]$p) {
    $policy = Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer' -Name NoRecycleFiles -ErrorAction SilentlyContinue
    if ($policy -and $policy.NoRecycleFiles -eq 1) { return 'The Recycle Bin is turned off on this PC, so it was not deleted. He can delete it himself.' }
    $item = Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue
    if (-not $item) { return 'It is no longer there.' }
    $root = [System.IO.Path]::GetPathRoot($item.FullName)
    if (-not ($root -match '^[A-Za-z]:\\$')) { return 'It is not on a drive with a Recycle Bin, so it was not deleted. He can delete it himself.' }
    $drive = New-Object System.IO.DriveInfo($root)
    if ($drive.DriveType -ne [System.IO.DriveType]::Fixed) { return 'It is on a drive with no Recycle Bin (a network, USB or card drive), so it was not deleted. He can delete it himself.' }
    $settings = $null
    $volume = Get-CimInstance -ClassName Win32_Volume -Filter ("DriveLetter='" + $root.Substring(0, 2) + "'") -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($volume) {
        $guid = ([regex]::Match([string]$volume.DeviceID, '\{[0-9A-Fa-f-]+\}')).Value
        if ($guid) { $settings = Get-ItemProperty -Path ("HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\" + $guid) -ErrorAction SilentlyContinue }
    }
    if ($settings -and $settings.NukeOnDelete -eq 1) { return 'The Recycle Bin is turned off for this drive, so it was not deleted. He can delete it himself.' }
    $size = if ($item.PSIsContainer) { [double](Get-ChildItem -LiteralPath $item.FullName -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum } else { [double]$item.Length }
    # Without a size set for this drive's Recycle Bin, anything over 1 GB is not trusted to fit.
    $cap = if ($settings -and $settings.MaxCapacity) { [double]$settings.MaxCapacity * 1MB } else { 1GB }
    if ($size -gt $cap) { return "It is bigger than this drive's Recycle Bin holds, so it was not deleted. He can delete it himself." }
    $why = [TaviRecycle]::Recycle($item.FullName)
    if ($why) { return $why }
    if (Test-Path -LiteralPath $item.FullName) { return 'Windows left it where it is.' }
    return $null
}

$spec = (New-Object System.IO.StreamReader([Console]::OpenStandardInput(), (New-Object System.Text.UTF8Encoding($false)))).ReadToEnd() | ConvertFrom-Json
$results = New-Object System.Collections.ArrayList
foreach ($p in @($spec.paths)) {
    $why = $null
    try { $why = Why ([string]$p) } catch { $why = 'Windows could not move it to the Recycle Bin, so it was left where it is.' }
    if ($why) { [void]$results.Add(@{ ok = $false; why = $why }) } else { [void]$results.Add(@{ ok = $true }) }
}
@{ results = @($results) } | ConvertTo-Json -Depth 4 -Compress
