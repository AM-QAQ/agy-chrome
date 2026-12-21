param(
  [string]$OutDir = "$PSScriptRoot\..\extension\icons",
  [string]$FallbackMasterPng = "$PSScriptRoot\..\assets\logo.png"
)

Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$OfficialIco = Join-Path $env:LOCALAPPDATA 'Programs\antigravity\resources\app.asar.unpacked\icon.ico'
$srcImg = $null
$memStream = $null

if (Test-Path $OfficialIco) {
  $bytes = [System.IO.File]::ReadAllBytes($OfficialIco)
  $count = [System.BitConverter]::ToUInt16($bytes, 4)
  for ($i = 0; $i -lt $count; $i++) {
    $off = 6 + ($i * 16)
    $w = if ($bytes[$off] -eq 0) { 256 } else { [int]$bytes[$off] }
    $size = [System.BitConverter]::ToUInt32($bytes, $off + 8)
    $dataOff = [System.BitConverter]::ToUInt32($bytes, $off + 12)
    if ($w -eq 256 -and $bytes[$dataOff] -eq 0x89 -and $bytes[$dataOff + 1] -eq 0x50) {
      $pngSlice = New-Object byte[] $size
      [System.Array]::Copy($bytes, $dataOff, $pngSlice, 0, $size)
      $memStream = New-Object System.IO.MemoryStream(,$pngSlice)
      $srcImg = [System.Drawing.Image]::FromStream($memStream)
      break
    }
  }
}

if (-not $srcImg -and (Test-Path $FallbackMasterPng)) {
  $srcImg = [System.Drawing.Image]::FromFile((Resolve-Path $FallbackMasterPng).Path)
}

if (-not $srcImg) {
  throw "Could not locate official Antigravity icon source ($OfficialIco or $FallbackMasterPng)."
}

foreach ($size in @(16, 32, 48, 128)) {
  $dest = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($dest)
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.DrawImage($srcImg, (New-Object System.Drawing.Rectangle(0, 0, $size, $size)))
  $dest.Save((Join-Path $OutDir "icon$size.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose()
  $dest.Dispose()
}

$srcImg.Dispose()
if ($memStream) { $memStream.Dispose() }
Write-Host "Generated official Antigravity extension icons (16, 32, 48, 128) in $OutDir"
