# Signs KILLJOY Free release files with your Certum code signing certificate (SimplySign cloud).
#
# One-time setup on this PC:
#   1. Install SimplySign Desktop (certum.eu) and the SimplySign app on your phone.
#   2. Install signtool: Windows SDK, "Signing Tools for Desktop Apps" only (Microsoft-signed,
#      so Smart App Control allows it). Or: winget install Microsoft.WindowsSDK.10.0.26100
#   3. Install GitHub CLI and log in: winget install GitHub.cli ; gh auth login
#
# Each release:
#   - Open SimplySign Desktop and connect with the code from your phone (the certificate shows
#     up in your Windows certificate store while connected).
#   .\sign-release.ps1 -Tag free-v0.1.0               sign the two exes from the draft release
#   .\sign-release.ps1 -Tag free-v0.1.0 -Installer    sign KILLJOY-Free-Setup.exe
#   .\sign-release.ps1 -Files a.exe,b.exe             sign local files, no GitHub
param(
    [string]$Tag,
    [switch]$Installer,
    [string[]]$Files,
    [string]$Subject = ''   # part of the certificate's subject name if you have more than one
)
$ErrorActionPreference = 'Stop'

$signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending | Select-Object -First 1
if (-not $signtool) { throw 'signtool.exe not found. Install the Windows SDK signing tools (see the top of this file).' }

$cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
    Where-Object { $_.Issuer -match 'Certum' -and $_.NotAfter -gt (Get-Date) -and ($Subject -eq '' -or $_.Subject -match [regex]::Escape($Subject)) } |
    Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $cert) { throw 'No Certum code signing certificate found. Open SimplySign Desktop and connect first.' }
Write-Host "Signing with: $($cert.Subject)  (valid to $($cert.NotAfter.ToString('yyyy-MM-dd')))"

$work = Join-Path $env:TEMP "kj-sign-$Tag"
if ($Tag) {
    New-Item -ItemType Directory -Force $work | Out-Null
    $names = if ($Installer) { @('KILLJOY-Free-Setup.exe') } else { @('killjoy-agent.exe', 'killjoy-app.exe') }
    $patterns = $names | ForEach-Object { '-p'; $_ }
    gh release download $Tag @patterns -D $work --clobber
    if ($LASTEXITCODE -ne 0) { throw "Could not download from release $Tag." }
    $Files = $names | ForEach-Object { Join-Path $work $_ }
}
if (-not $Files) { throw 'Nothing to sign: pass -Tag or -Files.' }

foreach ($f in $Files) {
    & $signtool.FullName sign /sha1 $cert.Thumbprint /fd sha256 /tr http://time.certum.pl /td sha256 /d 'KILLJOY Free' $f
    if ($LASTEXITCODE -ne 0) { throw "signtool failed on $f" }
    $s = Get-AuthenticodeSignature $f
    if ($s.Status -ne 'Valid') { throw "$f signature check: $($s.Status)" }
    Write-Host "signed: $f"
}

if ($Tag) {
    gh release upload $Tag @Files --clobber
    if ($LASTEXITCODE -ne 0) { throw 'Upload failed.' }
    if ($Installer) { Write-Host "Done. Check the draft release $Tag on GitHub and publish it." }
    else { Write-Host "Done. Now run the workflow again with stage = installer, tag = $Tag." }
}
