# Development installer for the KILLJOY agent service. Run from an elevated PowerShell:
#   .\scripts\install-service.ps1            install / update and start
#   .\scripts\install-service.ps1 -Uninstall remove (refused by the service itself while LOCKED)
# The shipped product uses a signed MSI (Tauri bundler / WiX) that does the same things.
param([switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$name    = 'KilljoyAgent'
$binDir  = Join-Path $env:ProgramFiles 'Killjoy'
$dataDir = Join-Path $env:ProgramData 'Killjoy'
$exe     = Join-Path $binDir 'killjoy-agent.exe'
$cfg     = Join-Path $dataDir 'killjoy.toml'
$root    = Split-Path $PSScriptRoot -Parent

if ($Uninstall) {
    sc.exe stop $name | Out-Null
    Start-Sleep -Seconds 2
    if ((Get-Service $name -ErrorAction SilentlyContinue).Status -eq 'Running') {
        Write-Error 'Service refused to stop: KILLJOY is LOCKED. Unlock at the device first.'
    }
    sc.exe delete $name | Out-Null
    Remove-Item $binDir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host "Removed. Config and state kept in $dataDir."
    return
}

New-Item -ItemType Directory -Force $binDir, $dataDir | Out-Null
if (Get-Service $name -ErrorAction SilentlyContinue) { sc.exe stop $name | Out-Null; Start-Sleep -Seconds 2 }
Copy-Item (Join-Path $root 'target\release\killjoy-agent.exe') $exe -Force

if (-not (Test-Path $cfg)) {
    # Fresh install: example config with a random bridge token (the EA input InpToken must match).
    $token = -join ((1..32) | ForEach-Object { '{0:x}' -f (Get-Random -Maximum 16) })
    (Get-Content (Join-Path $root 'config\killjoy.example.toml')) -replace 'change-me', $token |
        Set-Content $cfg -Encoding utf8
    Write-Host "Bridge token written to $cfg"
}

# ProgramData subfolders are user-writable by default. Lock the folder down so a standard
# user cannot edit the rules or the persisted lock state.
icacls $dataDir /inheritance:r /grant 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' 'Users:(OI)(CI)RX' | Out-Null

& $exe check --config $cfg
if ($LASTEXITCODE -ne 0) { throw 'Config check failed; service not installed.' }

if (-not (Get-Service $name -ErrorAction SilentlyContinue)) {
    sc.exe create $name binPath= "`"$exe`" service --config `"$cfg`"" start= auto obj= LocalSystem DisplayName= 'KILLJOY Agent' | Out-Null
    sc.exe description $name 'Enforces your trading rules: locks trading apps and sites while the KILLJOY device says LOCKED.' | Out-Null
}
# Restart 1 s after any crash or kill, forever.
sc.exe failure $name reset= 0 actions= restart/1000/restart/1000/restart/1000 | Out-Null
sc.exe failureflag $name 1 | Out-Null
sc.exe start $name | Out-Null
Get-Service $name
