$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
function Invoke-DockerStep([string]$Label, [int]$Seconds, [string[]]$Arguments) {
  # Windows PowerShell turns redirected native stderr progress into error records.
  # Exit status, not Docker's progress stream, determines success.
  $previousPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    & node "$PSScriptRoot/run-command.mjs" --label $Label --timeout $Seconds -- docker @Arguments
    $commandExit = $LASTEXITCODE
  } finally { $ErrorActionPreference = $previousPreference }
  if ($commandExit -ne 0) { throw "$Label failed. Docker Desktop must be running and able to list containers. If it is stuck, restart Docker Desktop; do not delete your database volume." }
}
Invoke-DockerStep 'Checking Docker container manager' 15 @('container','ls','--filter','label=com.docker.compose.project=jobfinder','--format','{{.Names}}')
Invoke-DockerStep 'Checking existing PostgreSQL image' 15 @('image','inspect','postgres:17-alpine','--format','{{.Id}}')
Invoke-DockerStep 'Starting PostgreSQL' 90 @('compose','up','-d','--wait','--wait-timeout','60','postgres')
