function New-FormulaIcon([string] $Path) {
    # Use the same two strokes as the application mark. Each ICO layer is
    # rendered at its own resolution so that small Start menu icons stay sharp.
    Add-Type -AssemblyName System.Drawing
    $layers = foreach ($size in 16, 24, 32, 48, 64, 128, 256) {
        $bitmap = [Drawing.Bitmap]::new($size, $size)
        $canvas = [Drawing.Graphics]::FromImage($bitmap)
        $png = [IO.MemoryStream]::new()
        $teal = [Drawing.Pen]::new([Drawing.Color]::FromArgb(28, 165, 166), 5.8)
        $violet = [Drawing.Pen]::new([Drawing.Color]::FromArgb(81, 70, 216), 6.1)
        try {
            $canvas.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
            $canvas.ScaleTransform($size / 40.0, $size / 40.0)
            foreach ($pen in $teal, $violet) {
                $pen.StartCap = $pen.EndCap = [Drawing.Drawing2D.LineCap]::Round
            }
            $canvas.DrawLine($teal, [single] 4, 17, 7.4, 17)
            $canvas.DrawBezier($teal, 7.4, 17, 10.4, 17, 12.2, 18.6, 13.2, 21.3)
            $canvas.DrawLine($teal, 13.2, 21.3, 17, 32)
            $canvas.DrawBezier($violet, 5, 27, 8.4, 32, 13.6, 35.1, 17, 31.5)
            $canvas.DrawBezier($violet, 17, 31.5, 22.8, 25.4, 17.9, 7, 29.8, 7)
            $canvas.DrawBezier($violet, 29.8, 7, 32.2, 7, 34.2, 8, 35.3, 9.4)
            $canvas.DrawLine($violet, 13.5, 17.5, 30, 17.5)
            $bitmap.Save($png, [Drawing.Imaging.ImageFormat]::Png)
            [pscustomobject] @{ Size = $size; Bytes = $png.ToArray() }
        }
        finally {
            $teal.Dispose()
            $violet.Dispose()
            $png.Dispose()
            $canvas.Dispose()
            $bitmap.Dispose()
        }
    }
    $writer = [IO.BinaryWriter]::new([IO.File]::Open($Path, [IO.FileMode]::CreateNew))
    try {
        $writer.Write([uint16] 0)
        $writer.Write([uint16] 1)
        $writer.Write([uint16] $layers.Count)
        $offset = 6 + 16 * $layers.Count
        foreach ($layer in $layers) {
            $writer.Write([byte] ($layer.Size % 256))
            $writer.Write([byte] ($layer.Size % 256))
            $writer.Write([uint16] 0)
            $writer.Write([uint16] 1)
            $writer.Write([uint16] 32)
            $writer.Write([uint32] $layer.Bytes.Length)
            $writer.Write([uint32] $offset)
            $offset += $layer.Bytes.Length
        }
        foreach ($layer in $layers) { $writer.Write($layer.Bytes) }
    }
    finally { $writer.Dispose() }
}
