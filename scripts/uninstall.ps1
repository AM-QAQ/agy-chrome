$ErrorActionPreference = 'SilentlyContinue'

$PluginRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$PluginParent = (Split-Path -Parent $PluginRoot) -replace '\\', '/'
$PluginDirName = Split-Path -Leaf $PluginRoot
$HostName = 'com.antigravity.chrome'

$RegTargets = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
  "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName"
)
foreach ($regPath in $RegTargets) {
  if (Test-Path $regPath) {
    Remove-Item -Path $regPath -Recurse -Force
  }
}

$PluginsJsonPath = Join-Path $HOME '.gemini\config\plugins.json'
if (Test-Path $PluginsJsonPath) {
  try {
    $parsed = Get-Content $PluginsJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($parsed.entries) {
      $filtered = @($parsed.entries | Where-Object {
        $norm = ($_.path -replace '\\', '/').TrimEnd('/')
        -not ($norm -ieq $PluginParent.TrimEnd('/') -and ($_.include_only -contains $PluginDirName))
      })
      if ($filtered.Count -eq 0 -and -not $parsed.inherits) {
        Remove-Item $PluginsJsonPath -Force
      } else {
        $outDoc = [ordered]@{}
        if ($parsed.inherits) { $outDoc['inherits'] = $parsed.inherits }
        $outDoc['entries'] = $filtered
        $Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($PluginsJsonPath, ($outDoc | ConvertTo-Json -Depth 6), $Utf8NoBom)
      }
    }
  } catch {}
}

Write-Host "[OK] Unregistered Native Messaging Host ($HostName) and removed plugin entry from plugins.json."
