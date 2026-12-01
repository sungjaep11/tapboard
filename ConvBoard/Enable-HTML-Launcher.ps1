param([switch]$NoOpen, [switch]$PrepareOnly)

$ErrorActionPreference = 'Stop'
$installDirectory = $PSScriptRoot
$archivePath = Join-Path (Split-Path -Parent $PSScriptRoot) 'tapboard-study\dist\downloads\ConvBoard-Windows.zip'
if (Test-Path -LiteralPath $archivePath -PathType Leaf) {
    # A repository checkout has sources and the release ZIP, not adjacent EXEs.
    # Keep its runnable bundle separate from existing manually built keyboards.
    $installDirectory = Join-Path $PSScriptRoot 'run\StudyLauncher'
    $bundleFiles = @('StudyLauncher.exe', 'TapBoard.exe', 'TapBoard.exe.config',
        'ConvBoard.exe', 'ConvBoard.exe.config', 'tapboard-test.html',
        'Open-Study.url', 'README.md', 'Enable-HTML-Launcher.cmd', 'Enable-HTML-Launcher.ps1')
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [System.IO.Compression.ZipFile]::OpenRead($archivePath)
    try {
        foreach ($fileName in $bundleFiles) {
            if ($null -eq $archive.GetEntry($fileName)) { throw "The Windows app ZIP is incomplete: missing $fileName." }
        }
        New-Item -ItemType Directory -Path $installDirectory -Force | Out-Null
        foreach ($fileName in $bundleFiles) {
            $destination = Join-Path $installDirectory $fileName
            # Preserve display calibration and other local keyboard settings.
            if ($fileName.EndsWith('.config') -and (Test-Path -LiteralPath $destination -PathType Leaf)) { continue }
            try {
                [System.IO.Compression.ZipFileExtensions]::ExtractToFile($archive.GetEntry($fileName), $destination, $true)
            }
            catch { throw "Could not update $fileName. Close the running StudyLauncher, TapBoard and ConvBoard apps, then run setup again. $($_.Exception.Message)" }
        }
    }
    finally { $archive.Dispose() }
}

$launcherPath = (Resolve-Path -LiteralPath (Join-Path $installDirectory 'StudyLauncher.exe')).Path
foreach ($fileName in @('TapBoard.exe', 'TapBoard.exe.config', 'ConvBoard.exe', 'ConvBoard.exe.config')) {
    if (-not (Test-Path -LiteralPath (Join-Path $installDirectory $fileName) -PathType Leaf)) {
        throw "Missing $fileName. Extract the entire Windows app ZIP into one folder first."
    }
}
if ($PrepareOnly) {
    Write-Host "Windows app bundle prepared: $installDirectory"
    return
}

# Per-user registration: no administrator access, startup task, or machine-wide change.
$protocolKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\Classes\tapboard-study')
try {
    $protocolKey.SetValue('', 'URL:TapBoard Study Launcher')
    $protocolKey.SetValue('URL Protocol', '')
    $commandKey = $protocolKey.CreateSubKey('shell\open\command')
    try { $commandKey.SetValue('', '"' + $launcherPath + '" "%1"') }
    finally { $commandKey.Dispose() }
}
finally { $protocolKey.Dispose() }

Write-Host 'HTML launcher connected. Use the ConvBoard / TapBoard buttons in the study page.'
if (-not $NoOpen) { Start-Process -FilePath $launcherPath -WindowStyle Hidden }
