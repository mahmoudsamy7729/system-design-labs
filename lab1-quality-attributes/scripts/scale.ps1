# Changes the number of app instances, then reloads Nginx so it sees the new list.
# Usage:  .\scripts\scale.ps1 -N 2
param([Parameter(Mandatory = $true)][int]$N)

Set-Location (Join-Path $PSScriptRoot '..')
docker compose --progress quiet up -d --scale app=$N --no-recreate --wait
docker compose exec lb nginx -s reload 2>$null | Out-Null
Write-Host "`nNow running $N instance(s):" -ForegroundColor Green
docker compose ps app --format "table {{.Name}}\t{{.Status}}"
