# Shows a Windows toast for the sync digest. The text comes from the
# environment (JOB_SEARCH_TOAST_TITLE / JOB_SEARCH_TOAST_BODY) and is
# XML-escaped; clicking the toast opens -Url (the Matches page by default).
param(
  [string]$Url = "http://localhost:3000/companies"
)

$ErrorActionPreference = "Stop"
$title = $env:JOB_SEARCH_TOAST_TITLE
$body = $env:JOB_SEARCH_TOAST_BODY
if (-not $title) { exit 0 }

[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]

$escape = { param($text) [System.Security.SecurityElement]::Escape($text) }
$xml = @"
<toast activationType="protocol" launch="$(& $escape $Url)">
  <visual>
    <binding template="ToastGeneric">
      <text>$(& $escape $title)</text>
      <text>$(& $escape $body)</text>
    </binding>
  </visual>
</toast>
"@

$document = New-Object Windows.Data.Xml.Dom.XmlDocument
$document.LoadXml($xml)
$toast = New-Object Windows.UI.Notifications.ToastNotification $document
# PowerShell's own app id: registered on every Windows install, so no setup is needed.
$appId = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe"
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
