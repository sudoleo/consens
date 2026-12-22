# Installs consens connect for the current user, into .consens in the user's
# folder. Needs no administrator. Running it again repairs or updates it.
#
#   & ([scriptblock]::Create((irm https://www.consens.io/static/connect/install.ps1))) CODE
#
# ASCII only: Windows PowerShell 5 may read this file in a legacy charset.
param([string]$Code = '')

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Install-ConsensConnect([string]$Code) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $nodeVersion = '26.15.1'
    $nodeSums = @{
        'x64' = 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e'
        'arm64' = '41319cc1ed09ff2ec785fcc23343867d03e9479c5ebed3546a7fa50fb220729a'
    }
    $base = if ($env:CONSENS_BASE) { $env:CONSENS_BASE } else { 'https://www.consens.io' }
    $mirror = if ($env:CONSENS_NODE_MIRROR) { $env:CONSENS_NODE_MIRROR } else { 'https://nodejs.org/dist' }
    $root = if ($env:CONSENS_HOME) { $env:CONSENS_HOME } else { Join-Path $env:USERPROFILE '.consens' }
    $german = (Get-UICulture).Name -like 'de*'
    $ue = [string][char]0xFC
    $ae = [string][char]0xE4

    function Say($de, $en) { if ($german) { Write-Host $de } else { Write-Host $en } }
    function Stop-Install($de, $en) { throw [System.OperationCanceledException]$(if ($german) { $de } else { $en }) }
    function Get-File($url, $target) {
        try { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $target }
        catch { Stop-Install "Der Download hat nicht geklappt. Pr${ue}fe die Internetverbindung und versuche es noch einmal." 'The download did not work. Check the internet connection and try again.' }
    }
    function Test-File($file, $sum) {
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash -ne $sum) {
            Stop-Install "Der Download war fehlerhaft. Es wurde nichts ver${ae}ndert. Bitte versuche es noch einmal." 'The download was damaged. Nothing was changed. Please try again.'
        }
    }

    if ([Environment]::OSVersion.Version.Build -lt 17763) {
        Stop-Install "Daf${ue}r braucht es Windows 10 ab Version 1809 oder Windows 11." 'This needs Windows 10 version 1809 or later, or Windows 11.'
    }
    $machine = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    $processor = switch ($machine) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { '' } }
    if (-not $processor) { Stop-Install "Dieser Prozessor wird nicht unterst${ue}tzt." 'This processor is not supported.' }

    New-Item -ItemType Directory -Force -Path $root | Out-Null
    # Only this user, the system and its administrators, whatever the folder above allows.
    & icacls.exe $root /inheritance:r /grant:r "$([Security.Principal.WindowsIdentity]::GetCurrent().Name):(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    $work = Join-Path $root ('install.' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $work | Out-Null
    try {
        $node = Join-Path $root 'node\node.exe'
        $present = if (Test-Path -LiteralPath $node) { & $node --version } else { '' }
        $name = "node-v$nodeVersion-win-$processor"
        if ($present -ne "v$nodeVersion") {
            Say 'Node wird geladen, etwa 35 MB.' 'Downloading Node, about 35 MB.'
            Get-File "$mirror/v$nodeVersion/$name.zip" (Join-Path $work 'node.zip')
            Test-File (Join-Path $work 'node.zip') $nodeSums[$processor]
            Expand-Archive -LiteralPath (Join-Path $work 'node.zip') -DestinationPath $work
        }

        Say 'consens connect wird installiert.' 'Installing consens connect.'
        Get-File "$base/static/connect/manifest.json" (Join-Path $work 'manifest.json')
        $manifest = Get-Content -Raw -LiteralPath (Join-Path $work 'manifest.json') | ConvertFrom-Json
        if ($manifest.file -notmatch '^consens-connect-[0-9.]+\.mjs$' -or $manifest.sha256 -notmatch '^[0-9a-f]{64}$') {
            Stop-Install 'Der Download war fehlerhaft. Bitte versuche es noch einmal.' 'The download was damaged. Please try again.'
        }
        $program = Join-Path $work 'consens-connect.mjs'
        Get-File "$base/static/connect/$($manifest.file)" $program
        Test-File $program $manifest.sha256

        if ($present -ne "v$nodeVersion") {
            if ($present) {
                # Windows does not replace a program that is running. cmd swallows the
                # complaint about a missing task, which PowerShell 5 would stop at.
                & cmd.exe /c 'schtasks /End /TN consens-connect >nul 2>nul'
                Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $node } | Stop-Process -Force
                Start-Sleep -Seconds 1
                Move-Item -LiteralPath (Join-Path $root 'node') -Destination (Join-Path $work 'old')
            }
            Move-Item -LiteralPath (Join-Path $work $name) -Destination (Join-Path $root 'node')
        }
        foreach ($folder in 'app', 'bin') { New-Item -ItemType Directory -Force -Path (Join-Path $root $folder) | Out-Null }
        Move-Item -Force -LiteralPath $program -Destination (Join-Path $root 'app\consens-connect.mjs')
        # What an earlier update chose no longer counts.
        Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath (Join-Path $root 'app\current.json')
        $start = "@echo off`r`nsetlocal`r`nfor %%I in (`"%~dp0..`") do set `"CONSENS_HOME=%%~fI`"`r`n`"%CONSENS_HOME%\node\node.exe`" `"%CONSENS_HOME%\app\consens-connect.mjs`" %*`r`n"
        [IO.File]::WriteAllText((Join-Path $root 'bin\consens-connect.cmd'), $start, [Text.Encoding]::ASCII)
    } finally {
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue -LiteralPath $work
    }
    $env:CONSENS_HOME = $root
    $words = @((Join-Path $root 'app\consens-connect.mjs'), 'pair')
    if ($Code) { $words += $Code }
    & $node @words
}

try { Install-ConsensConnect $Code }
catch [System.OperationCanceledException] { Write-Host $_.Exception.Message }
