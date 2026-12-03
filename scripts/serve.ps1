$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
New-Item -ItemType Directory -Force data/logs | Out-Null
try {
  & "$PSScriptRoot/ensure-postgres.ps1" >> data/logs/server.log 2>&1
} catch {
  Add-Content data/logs/server.log $_
  throw
}
$ErrorActionPreference='Continue'
& node --import tsx server/index.ts >> data/logs/server.log 2>&1
$serverExit=$LASTEXITCODE
Add-Content data/logs/server.log "Dashboard exited at $(Get-Date -Format o) with code $serverExit"
exit $serverExit
