$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
New-Item -ItemType Directory -Force data/logs | Out-Null
$ErrorActionPreference='Continue'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$PSScriptRoot/ensure-postgres.ps1" >> data/logs/server.log 2>&1
$dockerExit=$LASTEXITCODE
$ErrorActionPreference='Stop'
if($dockerExit){throw 'PostgreSQL startup failed'}
$ErrorActionPreference='Continue'
& node --import tsx server/index.ts >> data/logs/server.log 2>&1
$serverExit=$LASTEXITCODE
Add-Content data/logs/server.log "Dashboard exited at $(Get-Date -Format o) with code $serverExit"
exit $serverExit
