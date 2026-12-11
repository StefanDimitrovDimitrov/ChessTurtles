# Run once: puts a "Chess Review" icon on the desktop that starts / stops the server.
$Root     = Split-Path $PSScriptRoot -Parent
$Toggle   = Join-Path $PSScriptRoot "toggle-server.ps1"
$Icon     = Join-Path $PSScriptRoot "chess-review.ico"
$Desktop  = [Environment]::GetFolderPath("Desktop")      # also works when the desktop is in OneDrive
$LinkPath = Join-Path $Desktop "Chess Review.lnk"

$shell = New-Object -ComObject WScript.Shell
$link  = $shell.CreateShortcut($LinkPath)
$link.TargetPath       = "powershell.exe"
$link.Arguments        = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Toggle`""
$link.WorkingDirectory = $Root
$link.IconLocation     = "$Icon,0"
$link.Description      = "Start / stop the Chess Review server"
$link.WindowStyle      = 7                                  # start minimised (no PowerShell flash)
$link.Save()

Write-Host "Shortcut created: $LinkPath"
