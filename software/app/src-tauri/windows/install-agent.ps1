# KILLJOY Free: installs / removes the agent service. Run by the NSIS installer (hooks.nsh),
# elevated, from the app's install folder:
#   install-agent.ps1 -Source "<INSTDIR>\agent"            install or update, then start
#   install-agent.ps1 -Source "<INSTDIR>\agent" -Uninstall stop and remove the service
# The config and the user's data in C:\ProgramData\Killjoy are kept on uninstall.
param([Parameter(Mandatory)][string]$Source, [switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$name    = 'KilljoyAgent'
$binDir  = Join-Path $env:ProgramFiles 'Killjoy\agent'
$dataDir = Join-Path $env:ProgramData 'Killjoy'
$exe     = Join-Path $binDir 'killjoy-agent.exe'
$cfg     = Join-Path $dataDir 'killjoy.toml'

function Stop-Agent {
    if (Get-Service $name -ErrorAction SilentlyContinue) {
        sc.exe stop $name | Out-Null
        for ($i = 0; $i -lt 20 -and (Get-Service $name).Status -ne 'Stopped'; $i++) { Start-Sleep -Milliseconds 250 }
    }
}

if ($Uninstall) {
    Stop-Agent
    if ((Get-Service $name -ErrorAction SilentlyContinue).Status -eq 'Running') {
        # The service refuses STOP while a rule lock is running. The lock ends at the day reset.
        Write-Error 'KILLJOY is LOCKED. Uninstall works again after the day reset.'
        exit 2
    }
    sc.exe delete $name | Out-Null
    Remove-Item $binDir -Recurse -Force -ErrorAction SilentlyContinue
    exit 0
}

New-Item -ItemType Directory -Force $binDir, $dataDir | Out-Null
Stop-Agent
Copy-Item (Join-Path $Source 'killjoy-agent.exe') $exe -Force

if (-not (Test-Path $cfg)) {
    # Fresh install: bridge token from the OS CSPRNG. The MT5 bridge's InpToken must match;
    # the app shows it on the Connect screen.
    $bytes = New-Object byte[] 16
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)   # works in PowerShell 5.1
    $token = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    (Get-Content (Join-Path $Source 'killjoy.example.toml')) -replace 'change-me', $token |
        Set-Content $cfg -Encoding utf8
}

# Standard users can read the config (the app needs the token) but not change rules or state.
icacls $dataDir /inheritance:r /grant 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' 'Users:(OI)(CI)RX' | Out-Null

& $exe check --config $cfg
if ($LASTEXITCODE -ne 0) { Write-Error 'Config check failed; service not installed.'; exit 1 }

if (-not (Get-Service $name -ErrorAction SilentlyContinue)) {
    # New-Service takes the path as one string. (sc.exe create via PowerShell 5.1 loses the embedded
    # quotes around a path with spaces, and the service silently never gets created.)
    New-Service -Name $name -DisplayName 'KILLJOY Free' -StartupType Automatic `
        -BinaryPathName "`"$exe`" service --config `"$cfg`"" `
        -Description 'KILLJOY Free: closes your trading apps and sites when you break one of your sealed rules.' | Out-Null
}
if (-not (Get-Service $name -ErrorAction SilentlyContinue)) { Write-Error 'Could not register the KilljoyAgent service.'; exit 3 }
# Restart 1 s after any crash or kill, forever.
& sc.exe failure $name reset= 0 actions= restart/1000/restart/1000/restart/1000 | Out-Null
& sc.exe failureflag $name 1 | Out-Null
Start-Service $name
$svc = Get-Service $name
for ($i = 0; $i -lt 20 -and $svc.Status -ne 'Running'; $i++) { Start-Sleep -Milliseconds 250; $svc.Refresh() }
if ($svc.Status -ne 'Running') { Write-Error "KilljoyAgent did not start (status: $($svc.Status))."; exit 4 }
exit 0
