param([switch]$NoOpen)

$ErrorActionPreference = 'Stop'
$launcherPath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'StudyLauncher.exe')).Path
foreach ($fileName in @('TapBoard.exe', 'TapBoard.exe.config', 'ConvBoard.exe', 'ConvBoard.exe.config')) {
    if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $fileName) -PathType Leaf)) {
        throw "Missing $fileName. Extract the entire Windows app ZIP into one folder first."
    }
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
