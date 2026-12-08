# The screen helper behind the hands: compiles hands.cs and runs it, talking JSON lines on its standard input and output.
# Tavi starts one, hidden, for each Full hands access and stops it when access closes.
#   -SelfTest  compiles everything, checks every Windows function it uses is there and runs the pure parts on made-up
#              numbers; it never takes a picture, moves the mouse, presses a key, sets a hook or lists a window.
param([switch]$SelfTest)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -AssemblyName System.Drawing, System.Windows.Forms, UIAutomationClient, UIAutomationTypes, WindowsBase, System.Web.Extensions
$references = @(
    [System.Drawing.Bitmap].Assembly.Location,
    [System.Windows.Forms.Form].Assembly.Location,
    [System.Windows.Automation.AutomationElement].Assembly.Location,
    [System.Windows.Automation.AutomationProperty].Assembly.Location,
    [System.Windows.Rect].Assembly.Location,
    [System.Web.Script.Serialization.JavaScriptSerializer].Assembly.Location
)
$source = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot 'hands.cs'))
Add-Type -TypeDefinition $source -Language CSharp -ReferencedAssemblies $references

if ($SelfTest) { exit [TaviHands.Helper]::SelfTest() }
exit [TaviHands.Helper]::Run()
