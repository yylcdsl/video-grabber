# 把任意截图裁成商店要求的精确尺寸（默认 1280x800），等比缩放 + 居中 + 纯色留白。
# 用法： pwsh tools/shot-fit.ps1 -In .\shot1.png -Out .\store-1.png
#        可选 -Bg "#101418" 指定留白底色（跟界面深色背景一致，就不会看出是补边的）

param(
  [Parameter(Mandatory = $true)][string]$In,
  [Parameter(Mandatory = $true)][string]$Out,
  [int]$Width = 1280,
  [int]$Height = 800,
  [string]$Bg = "#101418"
)

Add-Type -AssemblyName System.Drawing

$src = [System.Drawing.Image]::FromFile((Resolve-Path -LiteralPath $In).Path)
try {
  $scale = [Math]::Min($Width / $src.Width, $Height / $src.Height)
  $w = [int]($src.Width * $scale)
  $h = [int]($src.Height * $scale)
  $x = [int](($Width - $w) / 2)
  $y = [int](($Height - $h) / 2)

  $bmp = New-Object System.Drawing.Bitmap($Width, $Height)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.ColorTranslator]::FromHtml($Bg))
    $g.DrawImage($src, (New-Object System.Drawing.Rectangle($x, $y, $w, $h))
      , 0, 0, $src.Width, $src.Height, [System.Drawing.GraphicsUnit]::Pixel)
  } finally { $g.Dispose() }

  if ([System.IO.Path]::IsPathRooted($Out)) {
    $full = [System.IO.Path]::GetFullPath($Out)
  } else {
    $full = [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path $Out))
  }
  $bmp.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  "ok  {0}  {1}x{2}  ({3} KB)" -f $full, $Width, $Height, [Math]::Round((Get-Item -LiteralPath $full).Length / 1KB)
} finally { $src.Dispose() }
