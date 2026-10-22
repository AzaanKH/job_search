param(
  [string]$TaskName = "Job Search Sync",
  [int]$IntervalHours = 2
)

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$ActionCommand = "Set-Location -LiteralPath '$ProjectRoot'; npm run sync"
$Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -Command $ActionCommand"
$Trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Hours $IntervalHours)
$Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Description "Synchronizes due company job boards and configured discovery sources." -Force
Write-Output "Registered '$TaskName' to run every $IntervalHours hour(s)."
