# 生成商店素材（图标 300x300 / 小促销图 440x280 / 大促销图 1400x560）。
# 用法：pwsh tools/make-store-assets.ps1
# 产物：dist/store/*.png

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$srcIcon = Join-Path $root 'icons\icon512.png'
$outDir = Join-Path $root 'dist\store'
New-Item -ItemType Directory -Path $outDir -Force | Out-Null

function New-Canvas([int]$w, [int]$h) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
    $rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        $rect,
        [System.Drawing.Color]::FromArgb(255, 12, 18, 30),
        [System.Drawing.Color]::FromArgb(255, 30, 44, 68),
        45.0)
    $g.FillRectangle($brush, $rect)
    $brush.Dispose()
    return @{ Bitmap = $bmp; Graphics = $g }
}

function Draw-CenteredText($g, [string]$text, [single]$size, [System.Drawing.Color]$color, [single]$centerY, [int]$canvasW, [bool]$bold) {
    $style = if ($bold) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular }
    $font = New-Object System.Drawing.Font('Microsoft YaHei UI', $size, $style, [System.Drawing.GraphicsUnit]::Pixel)
    $fmt = New-Object System.Drawing.StringFormat
    $fmt.Alignment = [System.Drawing.StringAlignment]::Center
    $fmt.LineAlignment = [System.Drawing.StringAlignment]::Center
    $brush = New-Object System.Drawing.SolidBrush($color)
    $rect = New-Object System.Drawing.RectangleF(0, ($centerY - $size), $canvasW, ($size * 2))
    $g.DrawString($text, $font, $brush, $rect, $fmt)
    $brush.Dispose()
    $fmt.Dispose()
    $font.Dispose()
}

function Draw-Icon($g, [int]$size, [int]$centerX, [int]$topY) {
    $img = [System.Drawing.Image]::FromFile($srcIcon)
    $x = $centerX - [int]($size / 2)
    $g.DrawImage($img, $x, $topY, $size, $size)
    $img.Dispose()
}

# ---- 1. Edge 商店 logo：300x300，1:1，图标铺满安全区 ----
$c = New-Canvas 300 300
Draw-Icon $c.Graphics 240 150 30
$c.Graphics.Dispose()
$c.Bitmap.Save((Join-Path $outDir 'logo-300.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$c.Bitmap.Dispose()

# ---- 2. 小促销图 440x280 ----
$c = New-Canvas 440 280
Draw-Icon $c.Graphics 76 220 44
Draw-CenteredText $c.Graphics '通用视频嗅探下载器' 23 ([System.Drawing.Color]::FromArgb(255, 244, 247, 251)) 150 440 $true
Draw-CenteredText $c.Graphics 'HLS / DASH 分片本地合并 · 数据不出本机' 13 ([System.Drawing.Color]::FromArgb(255, 150, 166, 190)) 184 440 $false
$c.Graphics.Dispose()
$c.Bitmap.Save((Join-Path $outDir 'promo-440x280.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$c.Bitmap.Dispose()

# ---- 3. 大促销图（marquee）1400x560 ----
$c = New-Canvas 1400 560
Draw-Icon $c.Graphics 140 700 82
Draw-CenteredText $c.Graphics '通用视频嗅探下载器' 46 ([System.Drawing.Color]::FromArgb(255, 246, 249, 253)) 276 1400 $true
Draw-CenteredText $c.Graphics '直链 · HLS · DASH  一键嗅探，分片本地合并' 20 ([System.Drawing.Color]::FromArgb(255, 160, 176, 200)) 342 1400 $false
Draw-CenteredText $c.Graphics '不上传任何数据 · 不绕过登录与 DRM' 17 ([System.Drawing.Color]::FromArgb(255, 122, 138, 162)) 392 1400 $false
$c.Graphics.Dispose()
$c.Bitmap.Save((Join-Path $outDir 'marquee-1400x560.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$c.Bitmap.Dispose()

Get-ChildItem $outDir -Filter *.png | ForEach-Object {
    $img = [System.Drawing.Image]::FromFile($_.FullName)
    "{0,-26} {1}x{2}  {3} KB" -f $_.Name, $img.Width, $img.Height, [math]::Round($_.Length / 1KB, 1)
    $img.Dispose()
}
