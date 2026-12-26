# Sets up the grimsim sync program on a Windows PC. In PowerShell:
#   & ([scriptblock]::Create((irm https://your.server/download/install.ps1))) -Server https://your.server
# Run it again to update the program; it keeps the settings it has. Needs no administrator rights.
param([Parameter(Mandatory = $true)][string]$Server, [string]$Key = '')
$ErrorActionPreference = 'Stop'
$Server = $Server.TrimEnd('/')

function Find-Python {
  foreach ($t in 'py -3', 'python', 'python3') {
    try {
      $parts = $t.Split(' ')
      $rest = @($parts | Select-Object -Skip 1) + @('-c', 'import sys; print(sys.executable)')
      # the "python" Windows ships only opens the Store: it prints nothing
      $exe = & $parts[0] @rest 2>$null
      if ($LASTEXITCODE -eq 0 -and $exe -and (Test-Path "$exe".Trim())) { return "$exe".Trim() }
    } catch { }
  }
  $found = Get-ChildItem "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
  if ($found) { return $found.FullName }
  return $null
}

$python = Find-Python
if (-not $python) {
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    $yes = Read-Host 'Python is needed and was not found. Install it now with winget, for this user only? (y/n)'
    if ($yes -match '^[yY]') {
      winget install -e --id Python.Python.3.13 --scope user --accept-package-agreements --accept-source-agreements
      $python = Find-Python
    }
  }
  if (-not $python) { throw 'Python 3 is needed. Install it from https://www.python.org/downloads/ and run this again.' }
}
Write-Host "Python: $python"

$dir = Join-Path $env:LOCALAPPDATA 'grimsim-sync'
$script = Join-Path $dir 'grimsim_sync.py'
$config = Join-Path $env:USERPROFILE '.config\grimsim-sync.json'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Invoke-WebRequest -UseBasicParsing "$Server/download/grimsim_sync.py" -OutFile "$script.new"
& $python -c "import ast,sys; ast.parse(open(sys.argv[1], encoding='utf-8').read())" "$script.new"
if ($LASTEXITCODE -ne 0) { throw 'The download is not the sync program.' }
Move-Item -Force "$script.new" $script
Write-Host "The program is at $script"

# one that already runs is stopped first: two would write the same saves. Only the one installed here, by its full path.
Get-CimInstance Win32_Process -Filter "Name like 'python%'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($script) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 1

if (-not $Key -and -not (Test-Path $config)) { $Key = Read-Host 'Sync key (gs_..., from the Sync program page)' }
if ($Key -or -not (Test-Path $config)) {
  # the key goes by the environment, not the command line; what was set before is put back
  $was = @{ server = $env:GRIMSIM_SERVER; key = $env:GRIMSIM_KEY }
  try {
    $env:GRIMSIM_SERVER = $Server
    $env:GRIMSIM_KEY = $Key.Trim()
    # (with several save folders on this PC, it asks which one)
    & $python $script --init
    if ($LASTEXITCODE -ne 0) { throw 'The settings could not be written (see above).' }
  } finally {
    $env:GRIMSIM_SERVER = $was.server
    $env:GRIMSIM_KEY = $was.key
  }
}

Write-Host 'Sending your saves once...'
& $python $script --once
# a save that could not be sent now does not stop the installation: the program tries again by itself
if ($LASTEXITCODE -ne 0) { Write-Host 'Not every save was sent (see above). The program keeps trying.' }

# started with Windows by a shortcut in the Startup folder, without a window
$pythonw = Join-Path (Split-Path $python) 'pythonw.exe'
if (-not (Test-Path $pythonw)) { $pythonw = $python }
$log = Join-Path $dir 'sync.log'
$link = Join-Path ([Environment]::GetFolderPath('Startup')) 'grimsim-sync.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
$s.TargetPath = $pythonw
$s.Arguments = "`"$script`" --log `"$log`""
$s.WorkingDirectory = $dir
$s.Description = 'grimsim sync'
$s.Save()

Start-Process -FilePath $pythonw -ArgumentList "`"$script`" --log `"$log`"" -WorkingDirectory $dir -WindowStyle Hidden

Write-Host ''
Write-Host 'Done. It runs now, and starts by itself when you sign in to Windows.'
Write-Host "  What it does:  Get-Content `"$log`" -Tail 20"
Write-Host "  Take it off:   delete `"$link`" and the folder `"$dir`", then sign out or restart."
