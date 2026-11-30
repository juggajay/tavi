param([Parameter(Mandatory=$true)][string]$Path)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime]
    $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
    function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -eq $engine) { throw 'No reading language is installed.' }
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    try {
        $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        try {
            $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
            # A comma binds tighter than a division here, so each quotient below has its own brackets.
            $lines = @($result.Lines | ForEach-Object {
                $line = $_
                $words = @($line.Words | ForEach-Object { @{ text = $_.Text; box = @(($_.BoundingRect.X / $bitmap.PixelWidth), ($_.BoundingRect.Y / $bitmap.PixelHeight), (($_.BoundingRect.X + $_.BoundingRect.Width) / $bitmap.PixelWidth), (($_.BoundingRect.Y + $_.BoundingRect.Height) / $bitmap.PixelHeight)) } })
                @{ text = $line.Text; words = $words; box = @(($words | ForEach-Object { $_.box[0] } | Measure-Object -Minimum).Minimum, ($words | ForEach-Object { $_.box[1] } | Measure-Object -Minimum).Minimum, ($words | ForEach-Object { $_.box[2] } | Measure-Object -Maximum).Maximum, ($words | ForEach-Object { $_.box[3] } | Measure-Object -Maximum).Maximum) }
            })
            @{ lines = $lines } | ConvertTo-Json -Depth 10 -Compress
        } finally { if ($null -ne $bitmap) { $bitmap.Dispose() } }
    } finally { $stream.Dispose() }
} catch {
    @{ unavailable = 'The Windows picture reader is unavailable or has no reading language installed.' } | ConvertTo-Json -Compress
}
