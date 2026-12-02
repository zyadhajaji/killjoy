# Read the KILLJOY desktop agent's local HTTP API (loopback only) and submit a rulebook.
# Reads need no token. Writes need the bridge token from [bridge] token in
# C:\ProgramData\Killjoy\killjoy.toml.
#
#   .\status.ps1                          read state, stats and accounts
#   .\status.ps1 -Post -Token "<token>"   also submit example-rulebook-3-rules.json
param(
    [string]$Base = "http://127.0.0.1:47600",
    [switch]$Post,
    [string]$Token = ""
)

Write-Host "--- GET /v1/state"
Invoke-RestMethod "$Base/v1/state" | ConvertTo-Json -Depth 8

Write-Host "--- GET /v1/stats"
Invoke-RestMethod "$Base/v1/stats" | ConvertTo-Json -Depth 8

Write-Host "--- GET /v1/accounts"
Invoke-RestMethod "$Base/v1/accounts" | ConvertTo-Json -Depth 8

if ($Post) {
    if (-not $Token) { throw "pass -Token with the bridge token" }
    Write-Host "--- POST /v1/rulebook"
    $rulebook = Get-Content (Join-Path $PSScriptRoot "example-rulebook-3-rules.json") -Raw | ConvertFrom-Json
    $body = @{ token = $Token; rulebook = $rulebook } | ConvertTo-Json -Depth 10
    Invoke-RestMethod -Method Post -Uri "$Base/v1/rulebook" -ContentType "application/json" -Body $body |
        ConvertTo-Json -Depth 8
}
