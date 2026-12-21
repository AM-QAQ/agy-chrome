param(
  [switch]$SkipPluginRegistration,
  [switch]$CopyExtensionPathToClipboard = $true
)

$ErrorActionPreference = 'Stop'

$PluginRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$PluginParent = (Split-Path -Parent $PluginRoot) -replace '\\', '/'
$PluginDirName = Split-Path -Leaf $PluginRoot
$ExtensionDir = Join-Path $PluginRoot 'extension'
$NativeHostScript = Join-Path $PluginRoot 'server\native-host.mjs'
$ExtensionId = 'mflbbnkdoeaolomijpgjfnckhpljgion'
$HostName = 'com.antigravity.chrome'

# 1. Resolve absolute node.exe path so Chrome GUI process does not depend on terminal PATH
$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
  throw 'Node.js (node.exe) not found on PATH. Please install Node.js 20+ first.'
}
$NodeExe = $NodeCmd.Source

# 2. Ensure extension icons exist
$Icon128 = Join-Path $ExtensionDir 'icons\icon128.png'
if (-not (Test-Path $Icon128)) {
  & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'generate-icons.ps1')
}

# 3. Write Native Messaging wrapper (.cmd) & host manifest (.json)
$StateDir = Join-Path $HOME '.gemini\antigravity\agy-chrome'
New-Item -ItemType Directory -Force -Path $StateDir | Out-Null

$WrapperCmdPath = Join-Path $StateDir 'native-host.cmd'
$CmdContent = "@echo off`r`n`"$NodeExe`" `"$NativeHostScript`" %*`r`n"
[System.IO.File]::WriteAllText($WrapperCmdPath, $CmdContent, [System.Text.Encoding]::ASCII)

$ManifestPath = Join-Path $StateDir "$HostName.json"
$ManifestObj = [ordered]@{
  name            = $HostName
  description     = 'Google Antigravity Host Chrome Native Messaging Bridge'
  path            = $WrapperCmdPath
  type            = 'stdio'
  allowed_origins = @(
    "chrome-extension://$ExtensionId/"
  )
}
$ManifestJson = $ManifestObj | ConvertTo-Json -Depth 4
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($ManifestPath, $ManifestJson, $Utf8NoBom)

# 4. Register Native Messaging Host under HKCU (no Administrator elevation needed)
$RegTargets = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
  "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName"
)
foreach ($regPath in $RegTargets) {
  New-Item -Path $regPath -Force | Out-Null
  Set-ItemProperty -Path $regPath -Name '(default)' -Value $ManifestPath
}

Write-Host "[OK] Registered Native Messaging Host: $HostName -> $ManifestPath"

# 5. Register source repository in ~/.gemini/config/plugins.json (discovered live by Antigravity LS)
if (-not $SkipPluginRegistration) {
  $ConfigDir = Join-Path $HOME '.gemini\config'
  New-Item -ItemType Directory -Force -Path $ConfigDir | Out-Null
  $PluginsJsonPath = Join-Path $ConfigDir 'plugins.json'

  $entries = @()
  $inherits = $null
  if (Test-Path $PluginsJsonPath) {
    try {
      $parsed = Get-Content $PluginsJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($parsed.entries) { $entries = @($parsed.entries) }
      if ($parsed.inherits) { $inherits = @($parsed.inherits) }
    } catch {}
  }

  $alreadyPresent = $false
  foreach ($item in $entries) {
    $norm = ($item.path -replace '\\', '/').TrimEnd('/')
    if ($norm -ieq $PluginParent.TrimEnd('/') -and ($item.include_only -contains $PluginDirName)) {
      $alreadyPresent = $true
      break
    }
  }

  if (-not $alreadyPresent) {
    $entries += [pscustomobject]@{
      path         = $PluginParent
      include_only = @($PluginDirName)
    }
  }

  $outDoc = [ordered]@{}
  if ($inherits) { $outDoc['inherits'] = $inherits }
  $outDoc['entries'] = $entries

  [System.IO.File]::WriteAllText($PluginsJsonPath, ($outDoc | ConvertTo-Json -Depth 6), $Utf8NoBom)
  Write-Host "[OK] Registered Antigravity plugin in $PluginsJsonPath -> $PluginRoot"
}

if ($CopyExtensionPathToClipboard) {
  try {
    Set-Clipboard -Value $ExtensionDir
    Write-Host "[OK] Copied unpacked extension path to clipboard: $ExtensionDir"
  } catch {}
}

Write-Host ""
Write-Host "=== Next Step (One-Time Chrome Extension Load) ==="
Write-Host "1. Open chrome://extensions in your host Google Chrome"
Write-Host "2. Enable 'Developer mode' (top-right)"
Write-Host "3. Click 'Load unpacked' and select:"
Write-Host "   $ExtensionDir"
Write-Host "   (Expected Extension ID: $ExtensionId)"
