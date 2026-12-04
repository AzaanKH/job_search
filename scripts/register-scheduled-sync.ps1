# Registers the background jobs as Windows scheduled tasks:
#   "Job Search Sync"  boards, feeds, leads, notifications (every -IntervalHours)
#   "Job Search Mail"  replies, assessments and interview requests (every
#                      -MailIntervalMinutes; 0 leaves mail to the sync)
#
# Both run under `conhost --headless`, so no window opens. -WindowStyle Hidden
# alone is not enough on Windows 11: when Windows Terminal is the default
# terminal it opens its own window and ignores the flag. Each run's output is
# written to data/last-sync.log or data/last-mail.log.
#
# Usage: .\scripts\register-scheduled-sync.ps1 [-IntervalHours 1] [-MailIntervalMinutes 15]
param(
  [string]$TaskName = "Job Search Sync",
  [int]$IntervalHours = 1,
  [string]$MailTaskName = "Job Search Mail",
  [int]$MailIntervalMinutes = 15
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot

function New-HeadlessAction([string]$Command, [string]$Log) {
  $script = "Set-Location -LiteralPath '$ProjectRoot'; $Command *> 'data\$Log'"
  New-ScheduledTaskAction -Execute "conhost.exe" -WorkingDirectory $ProjectRoot `
    -Argument "--headless powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command `"$script`""
}

$Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2)

# A separate mail task checks mail itself; the sync then skips it, so one
# message is never announced twice.
$SyncCommand = if ($MailIntervalMinutes -gt 0) { "npm run sync -- --no-mail" } else { "npm run sync" }
$SyncTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Hours $IntervalHours)
Register-ScheduledTask -TaskName $TaskName -Action (New-HeadlessAction $SyncCommand "last-sync.log") -Trigger $SyncTrigger -Settings $Settings `
  -Description "Synchronizes due company job boards and configured discovery sources." -Force | Out-Null
Write-Output "Registered '$TaskName' to run every $IntervalHours hour(s)."

if ($MailIntervalMinutes -gt 0) {
  $MailTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $MailIntervalMinutes)
  Register-ScheduledTask -TaskName $MailTaskName -Action (New-HeadlessAction "npm run mail:check" "last-mail.log") -Trigger $MailTrigger -Settings $Settings `
    -Description "Reads replies to job applications and announces assessments and interviews to schedule." -Force | Out-Null
  Write-Output "Registered '$MailTaskName' to run every $MailIntervalMinutes minute(s)."
} elseif (Get-ScheduledTask -TaskName $MailTaskName -ErrorAction SilentlyContinue) {
  Unregister-ScheduledTask -TaskName $MailTaskName -Confirm:$false
  Write-Output "Removed '$MailTaskName'; the sync checks mail again."
}
