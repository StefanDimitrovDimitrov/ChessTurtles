# Start the Chess Review server if it is stopped, stop it if it is running.
# Used by the desktop shortcut (see create-desktop-shortcut.ps1).

$Root    = Split-Path $PSScriptRoot -Parent
$Bat     = Join-Path $Root "start-server.bat"
$PidFile = Join-Path $env:TEMP "chess-review-server.pid"

# the port is read from start-server.bat, so it only has to be set in one place
$Port = 8000
$m = Select-String -Path $Bat -Pattern '--port\s+(\d+)' | Select-Object -First 1
if ($m) { $Port = [int]$m.Matches[0].Groups[1].Value }

$shell = New-Object -ComObject WScript.Shell
function Notify($text) { $null = $shell.Popup($text, 3, "Chess Review", 64) }   # closes itself after 3 s

function Get-ListeningPid {
    $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c) { return [int]$c.OwningProcess } else { return $null }
}

function Stop-Tree([int]$id) {
    # /T stops the whole tree: cmd window, uv, python and Stockfish
    taskkill /PID $id /T /F 2>$null | Out-Null
    Start-Sleep -Milliseconds 800
}

# ---------- running? -> stop ----------
$started = $null
if (Test-Path $PidFile) {
    $saved = [int](Get-Content $PidFile -ErrorAction SilentlyContinue)
    $proc  = if ($saved) { Get-Process -Id $saved -ErrorAction SilentlyContinue }
    # only trust it if it is still the same cmd window (a PID can be reused after a reboot)
    $written = (Get-Item $PidFile).LastWriteTime
    if ($proc -and $proc.ProcessName -eq "cmd" -and [math]::Abs(($proc.StartTime - $written).TotalSeconds) -lt 30) {
        $started = $saved
    }
}
$listening = Get-ListeningPid

if ($started -or $listening) {
    if ($started) {
        Stop-Tree $started                      # the window this shortcut opened (cmd -> uv -> python)
    }
    $listening = Get-ListeningPid
    if ($listening) {                           # started some other way (e.g. typed in PowerShell)
        $parent = (Get-CimInstance Win32_Process -Filter "ProcessId=$listening").ParentProcessId
        $parentName = (Get-Process -Id $parent -ErrorAction SilentlyContinue).ProcessName
        if ($parentName -eq "uv") { Stop-Tree $parent } else { Stop-Tree $listening }
    }
    Remove-Item $PidFile -ErrorAction SilentlyContinue
    if (Get-ListeningPid) { Notify "Could not stop the server on port $Port." }
    else { Notify "Chess Review server stopped." }
    exit
}

# ---------- stopped -> start ----------
$p = Start-Process -FilePath "cmd.exe" -ArgumentList "/c `"$Bat`"" -WorkingDirectory $Root -PassThru
Set-Content -Path $PidFile -Value $p.Id
Notify "Chess Review server is starting on port $Port.`nClick the icon again to stop it."
