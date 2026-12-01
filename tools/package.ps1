# 打包 Chrome Web Store / Edge Add-ons 可上传的 zip。
# 用法：pwsh tools/package.ps1
# 产物：dist/video-grabber-<version>.zip（manifest.json 位于包根，无外层目录）

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$manifestPath = Join-Path $root 'manifest.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $manifest.version
if ($version -notmatch '^\d+(\.\d+){0,3}$') {
    throw "manifest.json 的 version 不合规（要求 1~4 段整数）：$version"
}

$dist = Join-Path $root 'dist'
$stage = Join-Path $dist 'stage'
$zip = Join-Path $dist "video-grabber-$version.zip"

if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null
if (Test-Path $zip) { Remove-Item $zip -Force }

# 只放运行时需要的文件；docs/README/.gitignore/icons/icon512 不进包
$items = @(
    'manifest.json',
    'background',
    'content',
    'core',
    'adapters',
    'offscreen',
    'ui',
    'vendor'
)
foreach ($it in $items) {
    Copy-Item -LiteralPath (Join-Path $root $it) -Destination $stage -Recurse -Force
}

# 图标只带 manifest 里声明过的四个尺寸
$iconDst = Join-Path $stage 'icons'
New-Item -ItemType Directory -Path $iconDst -Force | Out-Null
foreach ($size in 16, 32, 48, 128) {
    Copy-Item -LiteralPath (Join-Path $root "icons\icon$size.png") -Destination $iconDst -Force
}

Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal

Remove-Item $stage -Recurse -Force

Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [System.IO.Compression.ZipFile]::OpenRead($zip)
try {
    $names = $archive.Entries | ForEach-Object { $_.FullName }
    if ($names -notcontains 'manifest.json') { throw '包根缺少 manifest.json' }
    if ($names | Where-Object { $_ -like 'stage/*' }) { throw '包内出现了 stage/ 前缀' }
    $bad = $names | Where-Object { $_ -match '^(docs|README|\.git|tools|dist)/' }
    if ($bad) { throw "包里混入了非运行时文件：$($bad -join ', ')" }
    $bytes = (Get-Item $zip).Length
    $mb = [math]::Round($bytes / 1MB, 1)
    "OK  $zip"
    "    条目 $($names.Count) 个 / $mb MB / 版本 $version"
    "    manifest 位置: 根目录"
} finally {
    $archive.Dispose()
}

