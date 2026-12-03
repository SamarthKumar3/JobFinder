$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
New-Item -ItemType Directory -Force data/logs | Out-Null
try {
  & "$PSScriptRoot/ensure-postgres.ps1" >> data/logs/scheduler.log 2>&1
} catch {
  Add-Content data/logs/scheduler.log $_
  throw
}
$ErrorActionPreference='Continue'
& node node_modules/tsx/dist/cli.mjs server/workflow-cli.ts schedule >> data/logs/scheduler.log 2>&1
exit $LASTEXITCODE
