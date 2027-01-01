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
        if ($manifest.file -notmatch '^consens-connect-[0-9]+\.[0-9]+\.[0-9]+\.mjs$' -or $manifest.sha256 -notmatch '^[0-9a-f]{64}$') {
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
        $verify = @'
// BEGIN signature
const fs = require('node:fs'), crypto = require('node:crypto'), path = require('node:path');
const [work, home] = process.argv.slice(2);
const program = path.join(work, 'consens-connect.mjs');
const key = 'gx6qUm1vMJdLW3GSgPNOSSbLGm+vz0Y5/VhXT6QGk3Q=';
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
try {
  const {version, size, file, sha256, signature} = JSON.parse(fs.readFileSync(path.join(work, 'manifest.json')));
  const publicKey = crypto.createPublicKey({type:'spki', format:'der', key:Buffer.concat([
    Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key, 'base64')])});
  const signed = Buffer.from(['consens-connect', version, sha256, size, ''].join('\n'));
  if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) || file !== 'consens-connect-' + version + '.mjs'
    || !size || size > 10485760 || fs.statSync(program).size !== size || digest(fs.readFileSync(program)) !== sha256
    || !crypto.verify(null, signed, publicKey, Buffer.from(signature, 'base64'))) process.exit(2);
  const started = require('node:child_process').spawnSync(process.execPath, [program, '--version'], {encoding:'utf8', timeout:20000, windowsHide:true});
  if (started.status !== 0 || started.stdout.trim() !== version) process.exit(3);
} catch { process.exit(2); }
function read(name) {
  try { return JSON.parse(fs.readFileSync(path.join(home, name))); }
  catch (error) { if (error.code !== 'ENOENT') process.exit(4); }
}
const token = read('device.json')?.token;
const paired = token && digest(token) !== read('left.json')?.token;
try {
  const app = path.join(home, 'app');
  const current = path.join(app, 'current.json');
  const entry = path.join(app, 'consens-connect.mjs');
  const bytes = file => {
    try { return fs.readFileSync(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  const launcher = bytes(entry);
  let state;
  try { state = paired && JSON.parse(bytes(current) || '{}'); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  const matches = (file, sum) => file?.length && digest(file) === sum;
  const valid = state && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(state.version) && /^[a-f0-9]{64}$/.test(state.sha256);
  const selected = valid && bytes(path.join(app, 'versions', state.version + '.mjs'));
  const keep = valid && (matches(selected, state.sha256) || matches(launcher, state.sha256));
  // A trial still needs the old launcher for rollback. Never run a damaged file to identify it.
  const previous = keep && (state.trial || state.pending) && matches(launcher, state.previousSha256);
  const ready = keep ? (previous || matches(launcher, state.sha256) ? launcher : selected) : fs.readFileSync(program);
  if (!launcher?.equals(ready)) {
    const staged = path.join(work, 'launcher');
    fs.writeFileSync(staged, ready, { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(staged, entry);
  }
  // With no selection the supervisor runs the verified launcher itself.
  if (!keep) fs.rmSync(current, { force: true });
} catch { process.exit(4); }
console.log(paired ? 'repair' : 'pair');
// END signature
'@
        $action = $verify | & $node --input-type=commonjs - $work $root
        if ($LASTEXITCODE -or $action -notin 'repair', 'pair') {
            Stop-Install 'Das Programm konnte nicht geprueft oder installiert werden.' 'The program could not be verified or installed.'
        }
        $start = "@echo off`r`nsetlocal`r`nfor %%I in (`"%~dp0..`") do set `"CONSENS_HOME=%%~fI`"`r`n`"%CONSENS_HOME%\node\node.exe`" `"%CONSENS_HOME%\app\consens-connect.mjs`" %*`r`n"
        [IO.File]::WriteAllText((Join-Path $root 'bin\consens-connect.cmd'), $start, [Text.Encoding]::ASCII)
        # A previous launcher may be pinned for rollback. Pair with the verified download.
        $env:CONSENS_HOME = $root
        $words = @($program, 'pair')
        if ($Code) { $words += $Code }
        & $node @words
    } finally {
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue -LiteralPath $work
    }
}

try { Install-ConsensConnect $Code }
catch [System.OperationCanceledException] { Write-Host $_.Exception.Message }
