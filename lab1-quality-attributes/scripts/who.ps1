# Sends N requests through the load balancer and counts which instance answered each one.
# Usage:  .\scripts\who.ps1          or   .\scripts\who.ps1 -Count 60 -Path /noretry/
param([int]$Count = 30, [string]$Path = '/')

$results = 1..$Count | ForEach-Object {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "http://localhost:8080$Path"
        $r.Headers['X-Instance']
    } catch {
        'ERROR'
    }
}
$results | Group-Object | Sort-Object Name |
    Format-Table @{n = 'Instance'; e = { $_.Name } }, @{n = 'Requests'; e = { $_.Count } } -AutoSize
