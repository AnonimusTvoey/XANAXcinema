Add-Type -AssemblyName System.Drawing

$out = Join-Path (Split-Path -Parent $PSScriptRoot) "src-tauri\icons"
New-Item -ItemType Directory -Force -Path $out | Out-Null

function New-LogoBitmap([int]$size) {
  $bmp = [System.Drawing.Bitmap]::new($size, $size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

  [single]$s = [single]$size / 512.0
  $rect = [System.Drawing.RectangleF]::new(0, 0, [single]$size, [single]$size)
  $bgTop = [System.Drawing.Color]::FromArgb(255, 14, 21, 34)
  $bgBottom = [System.Drawing.Color]::FromArgb(255, 3, 6, 11)
  $bgBrush = [System.Drawing.Drawing2D.LinearGradientBrush]::new($rect, $bgTop, $bgBottom, [single]90)
  $g.FillRectangle($bgBrush, $rect)
  $bgBrush.Dispose()

  # soft aura
  $aura = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(34, 120, 229, 185))
  $g.FillEllipse($aura, 70 * $s, 70 * $s, 372 * $s, 372 * $s)
  $aura.Dispose()

  # mint ring
  $ringColor = [System.Drawing.Color]::FromArgb(90, 173, 240, 211)
  $ring = [System.Drawing.Pen]::new($ringColor, [Math]::Max(1.2, 2.4 * $s))
  $g.DrawEllipse($ring, 96 * $s, 96 * $s, 320 * $s, 320 * $s)
  $ring.Dispose()

  # play triangle with mint -> cyan gradient
  $p1 = [System.Drawing.PointF]::new(211 * $s, 166 * $s)
  $p2 = [System.Drawing.PointF]::new(211 * $s, 346 * $s)
  $p3 = [System.Drawing.PointF]::new(362 * $s, 256 * $s)
  $points = [System.Drawing.PointF[]]@($p1, $p2, $p3)
  $triRect = [System.Drawing.RectangleF]::new(200 * $s, 150 * $s, 180 * $s, 220 * $s)
  $mint = [System.Drawing.Color]::FromArgb(255, 173, 240, 211)
  $cyan = [System.Drawing.Color]::FromArgb(255, 76, 199, 255)
  $triBrush = [System.Drawing.Drawing2D.LinearGradientBrush]::new($triRect, $mint, $cyan, [single]45)
  $g.FillPolygon($triBrush, $points)
  $triBrush.Dispose()

  # top glass sheen
  $hlRect = [System.Drawing.RectangleF]::new(0, 0, [single]$size, [single]$size * 0.46)
  $hlTop = [System.Drawing.Color]::FromArgb(30, 255, 255, 255)
  $hlBottom = [System.Drawing.Color]::FromArgb(0, 255, 255, 255)
  $hl = [System.Drawing.Drawing2D.LinearGradientBrush]::new($hlRect, $hlTop, $hlBottom, [single]90)
  $g.FillRectangle($hl, $hlRect)
  $hl.Dispose()

  $g.Dispose()
  return $bmp
}

$sizes = @(32, 128, 256, 512)
$bitmaps = @{}
foreach ($sz in $sizes) { $bitmaps[$sz] = New-LogoBitmap $sz }

$bitmaps[32].Save((Join-Path $out "32x32.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$bitmaps[128].Save((Join-Path $out "128x128.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$bitmaps[256].Save((Join-Path $out "128x128@2x.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$bitmaps[512].Save((Join-Path $out "icon.png"), [System.Drawing.Imaging.ImageFormat]::Png)

# PNG-compressed ICO (256x256)
$ms = [System.IO.MemoryStream]::new()
$bitmaps[256].Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
$png = $ms.ToArray()
$icoPath = Join-Path $out "icon.ico"
$fs = [System.IO.File]::Open($icoPath, [System.IO.FileMode]::Create)
$bw = [System.IO.BinaryWriter]::new($fs)
$bw.Write([UInt16]0)
$bw.Write([UInt16]1)
$bw.Write([UInt16]1)
$bw.Write([Byte]0)
$bw.Write([Byte]0)
$bw.Write([Byte]0)
$bw.Write([Byte]0)
$bw.Write([UInt16]1)
$bw.Write([UInt16]32)
$bw.Write([UInt32]$png.Length)
$bw.Write([UInt32]22)
$bw.Write($png)
$bw.Flush(); $bw.Close(); $fs.Close(); $ms.Dispose()

foreach ($b in $bitmaps.Values) { $b.Dispose() }
Write-Output "Icons written to $out"
