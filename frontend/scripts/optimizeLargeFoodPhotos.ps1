$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$foodDirectory = (Resolve-Path (Join-Path $PSScriptRoot '..\src\assets\food')).Path
$backupDirectory = Join-Path (Split-Path $PSScriptRoot -Parent) '.image-optimization-backup'
New-Item -ItemType Directory -Force -Path $backupDirectory | Out-Null

$targets = @('aloo-paratha.png', 'aloo_posto.png')
$jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
$encoderParameters = New-Object System.Drawing.Imaging.EncoderParameters(1)
$encoderParameters.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter(
  [System.Drawing.Imaging.Encoder]::Quality,
  [long]85
)
$report = @()

foreach ($filename in $targets) {
  $sourcePath = Join-Path $foodDirectory $filename
  $backupPath = Join-Path $backupDirectory $filename
  $optimizedPath = Join-Path $foodDirectory ([IO.Path]::ChangeExtension($filename, '.jpg'))
  if (!(Test-Path -LiteralPath $sourcePath -PathType Leaf)) { throw "Missing expected source image: $filename" }
  if (Test-Path -LiteralPath $optimizedPath) { throw "Refusing to overwrite existing image: $([IO.Path]::GetFileName($optimizedPath))" }
  if (Test-Path -LiteralPath $backupPath) { throw "Refusing to overwrite existing backup: $filename" }

  $sourceHash = (Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash
  Copy-Item -LiteralPath $sourcePath -Destination $backupPath
  if ((Get-FileHash -LiteralPath $backupPath -Algorithm SHA256).Hash -ne $sourceHash) {
    throw "Backup verification failed for $filename"
  }

  $source = [System.Drawing.Image]::FromFile($sourcePath)
  try {
    $scale = [Math]::Min(1.0, [Math]::Min(960.0 / $source.Width, 960.0 / $source.Height))
    $width = [int][Math]::Round($source.Width * $scale)
    $height = [int][Math]::Round($source.Height * $scale)
    $bitmap = New-Object System.Drawing.Bitmap($width, $height)
    try {
      $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
      try {
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $graphics.DrawImage($source, 0, 0, $width, $height)
      } finally {
        $graphics.Dispose()
      }
      $bitmap.Save($optimizedPath, $jpegCodec, $encoderParameters)
    } finally {
      $bitmap.Dispose()
    }
  } finally {
    $source.Dispose()
  }

  $optimizedBytes = (Get-Item -LiteralPath $optimizedPath).Length
  $sourceBytes = (Get-Item -LiteralPath $sourcePath).Length
  if ($optimizedBytes -ge $sourceBytes) {
    Remove-Item -LiteralPath $optimizedPath
    throw "Optimization did not reduce file size for $filename; original retained."
  }
  Remove-Item -LiteralPath $sourcePath
  $report += [pscustomobject]@{
    Original = $filename
    Optimized = [IO.Path]::GetFileName($optimizedPath)
    OriginalBytes = $sourceBytes
    OptimizedBytes = $optimizedBytes
    SavedPercent = [Math]::Round((1 - ($optimizedBytes / $sourceBytes)) * 100, 1)
    BackupSha256 = $sourceHash
    BackupVerified = $true
    Dimensions = "${width}x${height}"
  }
}

$manifestPath = Join-Path $backupDirectory 'manifest.json'
$report | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $manifestPath -Encoding utf8
$report | Format-Table -AutoSize
Write-Output "Backup directory: $backupDirectory"
