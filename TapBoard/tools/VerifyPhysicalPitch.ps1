param([string]$BuildDirectory = "$PSScriptRoot\..\TapBoard\bin\Debug")
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Configuration, System.Windows.Forms, System.Drawing
[System.Configuration.ConfigurationManager]::AppSettings.Set('ExperimentLogging', 'false')
$build = (Resolve-Path $BuildDirectory).Path
$assembly = [Reflection.Assembly]::LoadFrom((Join-Path $build 'TapBoard.exe'))
$flags = [Reflection.BindingFlags]'NonPublic,Instance'
$area = New-Object TapBoard.KeyArea
function Check($condition, $message) { if (-not $condition) { throw $message } }
try {
    $controller = $area.GetType().GetField('input', $flags).GetValue($area)
    $keyField = $controller.GetType().GetField('keys', $flags)
    foreach ($calibration in @(@(1920, 302.0), @(1920, 310.0), @(2560, 344.0))) {
        $widthPx = [int]$calibration[0]
        $widthMm = [double]$calibration[1]
        $pitch = $widthPx * 19.5 / $widthMm
        $area.Size = New-Object Drawing.Size $widthPx, 1600
        $area.CreateKeys($pitch, $widthMm)
        $keys = @($keyField.GetValue($controller))
        foreach ($row in @('`1234567890-=', 'qwertyuiop[]', "asdfghjkl;'", 'zxcvbnm,./')) {
            $centers = @()
            foreach ($letter in $row.ToCharArray()) {
                $key = @($keys | Where-Object { $_.GetName() -ceq ('{' + $letter + '}') })[0]
                $centers += $key.x + $key.width / 2.0
            }
            for ($i = 1; $i -lt $centers.Count; $i++) {
                Check ([Math]::Abs($centers[$i] - $centers[$i - 1] - $pitch) -le 0.500001) 'Adjacent key-center pitch exceeds pixel rounding tolerance'
                # Two independently rounded centers can differ by up to one
                # pixel; this bound stays constant across the entire row.
                Check ([Math]::Abs($centers[$i] - $centers[0] - $i * $pitch) -le 1.000001) 'Rounding error accumulated across a row'
            }
        }
        $ys = @()
        foreach ($code in @('{1}', '{q}', '{a}', '{z}', ' ')) {
            $key = @($keys | Where-Object { $_.GetName() -ceq $code })[0]
            $ys += $key.y + $key.height / 2.0
        }
        for ($i = 1; $i -lt $ys.Count; $i++) {
            Check ([Math]::Abs($ys[$i] - $ys[$i - 1] - $pitch) -le 0.500001) 'Standard row-center spacing exceeds pixel rounding tolerance'
        }
        $left = ($keys | Measure-Object x -Minimum).Minimum
        $right = ($keys | ForEach-Object { $_.x + $_.width } | Measure-Object -Maximum).Maximum
        Check ([Math]::Abs(($right - $left) - 292.5 * $widthPx / $widthMm) -le 0.500001) 'Overall width differs from 292.5 mm beyond pixel rounding'
        $recording = $assembly.GetType('TapBoard.KeyboardLayout').GetMethod('RecordingBounds', [Reflection.BindingFlags]'Static,NonPublic').Invoke($null, @($pitch, $widthPx))
        foreach ($key in $keys) {
            Check ($recording.Contains($key.VisualBounds)) 'Recording bounds exclude a visible key'
        }
        for ($i = 0; $i -lt $keys.Count; $i++) {
            for ($j = $i + 1; $j -lt $keys.Count; $j++) {
                Check (-not $keys[$i].VisualBounds.IntersectsWith($keys[$j].VisualBounds)) 'Fractional layout contains overlapping keys'
            }
        }
    }
    'PASS: 19.5 mm horizontal/vertical pitch, full-row scale, no overlaps, and recording bounds at three display calibrations.'
} finally { $area.Dispose() }

# The decimal pitch must survive JSON serialization even in comma-decimal locales.
$directory = Join-Path ([IO.Path]::GetTempPath()) ('tapboard-pitch-' + [Guid]::NewGuid().ToString('N'))
$culture = [Threading.Thread]::CurrentThread.CurrentCulture
$log = $null
try {
    [Threading.Thread]::CurrentThread.CurrentCulture = [Globalization.CultureInfo]::GetCultureInfo('fr-FR')
    $type = $assembly.GetType('TapBoard.TouchExperimentLog')
    $constructor = $type.GetConstructors($flags)[0]
    $pitch = 1920.0 * 19.5 / 302.0
    $log = $constructor.Invoke(@([string]$directory, 300, 'TapBoard+', 1920, $pitch, $false, 302.0, $null))
    $log.Dispose()
    $path = $type.GetField('Path', $flags).GetValue($log)
    $header = (Get-Content -LiteralPath $path -TotalCount 1) | ConvertFrom-Json
    Check ([Math]::Abs($header.pitchPx - $pitch) -lt 0.0000001) 'Log lost fractional pitch or used a locale decimal separator'
    Check ($header.widthMm -eq 302 -and $header.widthPx -eq 1920) 'Log lost monitor calibration'
    'PASS: fractional pitch and monitor dimensions preserved in JSON under fr-FR culture.'
} finally {
    if ($log) { $log.Dispose() }
    [Threading.Thread]::CurrentThread.CurrentCulture = $culture
    if (Test-Path -LiteralPath $directory) {
        # Delete only this test-created directory under the resolved temporary root.
        $resolved = [IO.Path]::GetFullPath($directory)
        $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
        if (-not $resolved.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected temporary path' }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
