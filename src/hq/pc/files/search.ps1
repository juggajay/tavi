# pc_find's look in the Windows Search index (the one File Explorer's search box uses). It only reads the index.
# The words, the folder and the limit arrive as JSON on standard input, never on the command line, and every word is
# quoted before it goes into the index's query. Prints {"found":[...]} or {"unavailable":"..."}.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

function Quoted([string]$s) { "'" + $s.Replace("'", "''") + "'" }
# Inside LIKE, the marks % _ and [ are taken as themselves.
function LikeText([string]$s) { $s.Replace('[', '[[]').Replace('%', '[%]').Replace('_', '[_]').Replace("'", "''") }
# Inside CONTAINS, one quoted word each, with a star for words that start the same.
function ContainsText([string]$s) { '"' + $s.Replace('"', '').Replace("'", "''") + '*"' }

try {
    $spec = (New-Object System.IO.StreamReader([Console]::OpenStandardInput(), (New-Object System.Text.UTF8Encoding($false)))).ReadToEnd() | ConvertFrom-Json
    $words = @($spec.words | ForEach-Object { [string]$_ } | Where-Object { $_ })
    if (-not $words.Count) { throw 'no words' }
    $limit = [Math]::Max(1, [Math]::Min(500, [int]$spec.limit))
    $scope = 'file:' + ([string]$spec.scope).Replace('\', '/')
    $byName = '(' + ((@($words | ForEach-Object { "System.FileName LIKE '%" + (LikeText $_) + "%'" })) -join ' AND ') + ')'
    $byText = "CONTAINS(*, '" + ((@($words | ForEach-Object { ContainsText $_ })) -join ' AND ') + "')"
    $where = switch ([string]$spec.by) { 'inside' { $byText } 'both' { "($byName OR $byText)" } default { $byName } }
    $sql = "SELECT TOP $limit System.ItemPathDisplay, System.Size, System.DateModified, System.ItemType FROM SYSTEMINDEX WHERE SCOPE=" + (Quoted $scope) + " AND $where ORDER BY System.DateModified DESC"

    $connection = New-Object -ComObject ADODB.Connection
    $connection.Open("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';")
    $records = New-Object -ComObject ADODB.Recordset
    $records.Open($sql, $connection)
    $found = New-Object System.Collections.ArrayList
    while (-not $records.EOF) {
        $fields = $records.Fields
        $size = $fields.Item('System.Size').Value
        $when = $fields.Item('System.DateModified').Value
        [void]$found.Add(@{
            path = [string]$fields.Item('System.ItemPathDisplay').Value
            size = $(if ($size -is [DBNull] -or $null -eq $size) { 0 } else { [double]$size })
            modified = $(if ($when -is [DateTime]) { $when.ToString('o') } else { '' })
            folder = ([string]$fields.Item('System.ItemType').Value -eq 'Directory')
        })
        $records.MoveNext()
    }
    $records.Close()
    $connection.Close()
    @{ found = @($found) } | ConvertTo-Json -Depth 4 -Compress
} catch {
    @{ unavailable = 'The Windows search index could not be asked.' } | ConvertTo-Json -Compress
}
