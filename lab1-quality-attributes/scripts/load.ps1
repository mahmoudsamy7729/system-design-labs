# Runs a load test through the load balancer and prints a short report.
# Usage:  .\scripts\load.ps1 -Rate 30
#         .\scripts\load.ps1 -Rate 60 -Duration 30s -Target /noretry/ -SloP95 100
param(
    [int]$Rate = 30,
    [string]$Duration = '20s',
    [string]$Target = '/',
    [int]$SloP95 = 200,
    [double]$SloAvail = 99.9
)

Set-Location (Join-Path $PSScriptRoot '..')
docker compose run --rm -T k6 run -q --log-output=none `
    -e RATE=$Rate -e DURATION=$Duration -e TARGET=$Target `
    -e SLO_P95=$SloP95 -e SLO_AVAIL=$SloAvail /scripts/load.js 2>$null
