# Fault-tolerance experiment: starts a load test, kills an instance in the middle,
# prints the k6 report, then brings the instance back.
#
# Usage:
#   .\scripts\chaos.ps1                       # retries on  (path /)
#   .\scripts\chaos.ps1 -Target /noretry/     # retries off
#   .\scripts\chaos.ps1 -Mode stop            # graceful stop (SIGTERM) instead of kill (SIGKILL)
param(
    [string]$Target = '/',
    [int]$Rate = 60,
    [string]$Duration = '40s',
    [int]$KillAfter = 10,
    [ValidateSet('kill', 'stop')][string]$Mode = 'kill'
)

$labDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $labDir

$victim = docker compose ps -q app | Select-Object -First 1
if (-not $victim) { Write-Error 'No app instances are running. Run: docker compose up -d'; exit 1 }
$victimName = (docker inspect -f '{{.Name}}' $victim).TrimStart('/')

Write-Host "Load test: $Rate req/s on $Target for $Duration" -ForegroundColor Cyan
$job = Start-Job -ScriptBlock {
    param($dir, $t, $r, $d)
    Set-Location $dir
    docker compose run --rm -T k6 run -q --log-output=none -e TARGET=$t -e RATE=$r -e DURATION=$d /scripts/load.js
} -ArgumentList $labDir, $Target, $Rate, $Duration

# Wait for the k6 container to start sending load before counting down.
Start-Sleep -Seconds (3 + $KillAfter)
Write-Host "t=${KillAfter}s -> docker $Mode $victimName" -ForegroundColor Red
docker $Mode $victim | Out-Null

Wait-Job $job | Out-Null
Receive-Job $job -ErrorAction SilentlyContinue
Remove-Job $job

Write-Host "Bringing $victimName back..." -ForegroundColor Yellow
docker start $victim | Out-Null
Start-Sleep -Seconds 3
docker compose exec lb nginx -s reload 2>$null | Out-Null
docker compose ps app --format "table {{.Name}}\t{{.Status}}"
