param([switch]$SkipSchedule, [switch]$Reinstall)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
function Invoke-SetupStep([string]$Label, [int]$Seconds, [string]$Executable, [string[]]$Arguments) {
  $previousPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    & node "$PSScriptRoot/run-command.mjs" --label $Label --timeout $Seconds -- $Executable @Arguments
    $commandExit = $LASTEXITCODE
  } finally { $ErrorActionPreference = $previousPreference }
  if ($commandExit -ne 0) { throw "$Label failed (exit $commandExit). Setup stopped; fix this stage and rerun npm run setup." }
}
function Get-ManifestHash([string]$File) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes((Join-Path $PWD $File)))) }
  finally { $sha.Dispose() }
}
if (!(Test-Path .env)) {
  $bytes=New-Object byte[] 24; $rng=[Security.Cryptography.RandomNumberGenerator]::Create(); $rng.GetBytes($bytes); $rng.Dispose(); $password= -join ($bytes | ForEach-Object { $_.ToString('x2') })
  (Get-Content -Raw .env.example).Replace('CHANGE_ME',$password) | Set-Content -Encoding utf8 .env
}
& "$PSScriptRoot/ensure-postgres.ps1"
New-Item -ItemType Directory -Force .local | Out-Null
if (!(Test-Path '.local/career-ops/.git')) {
  Invoke-SetupStep 'Downloading Career Ops' 120 git @('-c','credential.interactive=never','clone','https://github.com/career-ops-hq/career-ops.git','.local/career-ops')
}
Invoke-SetupStep 'Checking pinned Career Ops' 30 git @('-C','.local/career-ops','checkout','8db98e3da9ba4accf89ee3984500d68564e58db5')
if (!(Test-Path '.venv/Scripts/python.exe')) { Invoke-SetupStep 'Creating Python environment' 60 python @('-m','venv','.venv') }
$statePath = Join-Path $PWD '.local/setup-state.json'
$state = @{}
if (Test-Path $statePath) {
  $saved = Get-Content -Raw $statePath | ConvertFrom-Json
  foreach ($property in $saved.PSObject.Properties) { $state[$property.Name] = $property.Value }
}
$pythonHash = Get-ManifestHash 'requirements.txt'
$nodeHash = (Get-ManifestHash 'package-lock.json') + (Get-ManifestHash 'package.json')
if ($Reinstall -or $state['python'] -ne $pythonHash) {
  Invoke-SetupStep 'Installing Python dependencies' 180 '.venv/Scripts/python.exe' @('-m','pip','install','--disable-pip-version-check','--timeout','15','--retries','1','-r','requirements.txt')
  $state['python'] = $pythonHash
}
Invoke-SetupStep 'Verifying Python dependencies' 30 '.venv/Scripts/python.exe' @('-c','import jobspy, pymupdf')
if ($Reinstall -or $state['node'] -ne $nodeHash -or !(Test-Path 'node_modules/tsx/dist/cli.mjs') -or !(Test-Path 'node_modules/typescript/bin/tsc')) {
  Invoke-SetupStep 'Installing Node dependencies' 180 npm.cmd @('ci','--prefer-offline','--no-audit','--no-fund','--fetch-retries=1','--fetch-timeout=30000')
  $state['node'] = $nodeHash
}
$state | ConvertTo-Json | Set-Content -Encoding utf8 $statePath
Invoke-SetupStep 'Building dashboard' 120 npm.cmd @('run','build')
if (!$SkipSchedule) {
  Invoke-SetupStep 'Registering existing JobFinder tasks' 30 powershell.exe @('-NoProfile','-ExecutionPolicy','Bypass','-File',"$PSScriptRoot/register-schedule.ps1")
  Start-ScheduledTask -TaskName 'JobFinder Dashboard'
  Invoke-SetupStep 'Waiting for dashboard readiness' 35 node @("$PSScriptRoot/check-dashboard.mjs")
} else { Write-Host 'Setup complete. Run npm start; open http://127.0.0.1:4100' }
