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

    # PowerShell 7 can turn even an expected native exit code into an exception.
    $PSNativeCommandUseErrorActionPreference = $false
    $required = 24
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

    function Say($de, $en) { if ($german) { Write-Host $de } else { Write-Host $en } }
    function Stop-Install($de, $en) { throw [System.OperationCanceledException]$(if ($german) { $de } else { $en }) }
    function Stop-Damaged {
        Stop-Install "Pr${ue}fsumme oder Signatur ung${ue}ltig. Lade das Programm erneut von consens.io." 'Invalid checksum or signature. Download the program again from consens.io.'
    }
    function Stop-Storage($problem) {
        $errorNumber = 0
        if ($problem) {
            $cause = $problem.Exception.GetBaseException()
            $errorNumber = $cause.HResult -band 0xffff
            Write-Verbose "$($cause.GetType().Name) $errorNumber, line $($problem.InvocationInfo.ScriptLineNumber)"
        }
        if ($errorNumber -in 39,112,1816 -or ($drive -and $drive.AvailableFreeSpace -lt ($required * 1MB))) {
            Stop-Install "Zu wenig Platz. Gib mindestens $required MiB auf dem Laufwerk von $root frei und versuche es erneut." "Not enough space. Free at least $required MiB on the drive containing $root and retry."
        }
        if ($errorNumber -in 32,33,225,226) {
            Stop-Install "Eine Datei in $root ist gesperrt. Warte auf den Virenscan und versuche es erneut. Frage bei einer Sperre die IT." "A file in $root is locked. Wait for the antivirus scan and retry. If blocked, ask IT."
        }
        Stop-Install "Schreiben in $root fehlgeschlagen. Pr${ue}fe deine Schreibrechte. Warte auf den Virenscan oder frage die IT und versuche es erneut." "Cannot write to $root. Check your write permissions. Wait for the antivirus scan or ask IT, then retry."
    }
    function Stop-Blocked {
        Stop-Install "Das Programm startet nicht. Pr${ue}fe die Meldungen des Virenschutzes. Frage bei einer Sperre die IT." 'The program cannot start. Check antivirus notifications. Ask IT if it is blocked.'
    }
    function Get-File($url, $target) {
        try { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $target -TimeoutSec 180 }
        catch {
            $cause = $_.Exception.GetBaseException()
            Write-Verbose "$($cause.GetType().Name) while downloading $url"
            if (($cause.HResult -band 0xffff) -in 5,32,33,39,112,225,226,1816) { Stop-Storage $_ }
            Stop-Install "Download von $url fehlgeschlagen. Pr${ue}fe Netzwerk, Firewall, VPN und Proxy. Bitte im Firmennetz die IT, diese Adresse zu pr${ue}fen." "Download from $url failed. Check your network, firewall, VPN and proxy. On a company network ask IT to check this address."
        }
    }
    function Test-File($file, $sum) {
        # Windows PowerShell may have no Get-FileHash in a clean session.
        $algorithm = [Security.Cryptography.SHA256]::Create()
        try {
            $stream = [IO.File]::OpenRead($file)
            try { $hash = [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '') }
            finally { $stream.Dispose() }
        } finally { $algorithm.Dispose() }
        if ($hash -ne $sum) { Stop-Damaged }
    }
    function Test-Node($file) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return $false }
        try {
            $version = & $file --version
            if ($LASTEXITCODE -ne 0 -or $version -ne "v$nodeVersion") { return $false }
            $arch = & $file -p process.arch
            return ($LASTEXITCODE -eq 0 -and $arch -eq $processor)
        } catch { return $false }
    }
    # Move-Item -Force may delete the destination first. The two files are on the same volume.
    function Set-InstalledFile($source, $target) {
        for ($i = 0; ; $i++) {
            try {
                if ([IO.File]::Exists($target)) { [IO.File]::Replace($source, $target, "$source.backup") }
                else { [IO.File]::Move($source, $target) }
                return
            } catch {
                if ($i -ge 10) { throw }
                Start-Sleep -Milliseconds 150
            }
        }
    }

    if ([Environment]::OSVersion.Version.Build -lt 17763) {
        Stop-Install "Aktualisiere Windows auf Windows 10 ab Version 1809 oder Windows 11." 'Update to Windows 10 version 1809 or later, or Windows 11.'
    }
    $machine = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    # An emulated x64 PowerShell may report AMD64 on ARM64. The system environment is native.
    $native = [Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITECTURE', 'Machine')
    if ($native) { $machine = $native }
    $processor = switch ($machine) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { '' } }
    if (-not $processor -or -not [Environment]::Is64BitOperatingSystem) {
        Stop-Install "Du brauchst die 64-Bit-Fassung von Windows auf einem x64- oder ARM64-PC." 'Use 64-bit Windows on an x64 or ARM64 PC.'
    }
    $root = [IO.Path]::GetFullPath($root)
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($root))
    [IO.Directory]::CreateDirectory($root) | Out-Null
    # Only this user, the system and its administrators, whatever the folder above allows.
    & "$env:SystemRoot\System32\icacls.exe" $root /inheritance:r /grant:r "$([Security.Principal.WindowsIdentity]::GetCurrent().Name):(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE) { Stop-Storage }
    $id = [Guid]::NewGuid().ToString('N')
    $store = Join-Path $root 'node'
    [IO.Directory]::CreateDirectory($store) | Out-Null
    foreach ($old in Get-ChildItem -LiteralPath $store -Directory -Filter 'install.*') {
        if ($old.Name -notmatch '^install\.[0-9a-f]{32}$' -or ($old.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
        $mark = Join-Path $old.FullName '.consens-install'
        if (-not [IO.File]::Exists($mark) -or ([IO.File]::GetAttributes($mark) -band [IO.FileAttributes]::ReparsePoint)) { continue }
        $owner = [IO.File]::ReadAllText($mark)
        if ($owner -notmatch '^install\.[0-9a-f]{32} ([1-9][0-9]{0,8})$' -or $owner -ne "$($old.Name) $($Matches[1])") { continue }
        if (Get-Process -Id ([int]$Matches[1]) -ErrorAction SilentlyContinue) { continue }
        # The ZIP installer writes only files here, never a directory or a junction.
        $ours = '.consens-install', 'node.zip', 'node.exe', 'LICENSE', 'manifest.json', 'consens-connect.mjs', 'launcher', 'candidate', 'choice', 'start.cmd', 'start.cmd.backup'
        if (Get-ChildItem -LiteralPath $old.FullName -Force | Where-Object { $_.Name -notin $ours -or $_.PSIsContainer -or ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) }) { continue }
        Remove-Item -LiteralPath $old.FullName -Recurse -Force -ErrorAction SilentlyContinue
    }
    foreach ($folder in 'node', 'app', 'bin') {
        $dir = Join-Path $root $folder
        [IO.Directory]::CreateDirectory($dir) | Out-Null
        $probe = Join-Path $dir ([Guid]::NewGuid().ToString('N'))
        [IO.File]::Create($probe).Dispose()
        [IO.File]::Delete($probe)
    }
    $work = Join-Path $store "install.$id"
    [IO.Directory]::CreateDirectory($work) | Out-Null
    $oldOptions = $env:NODE_OPTIONS
    $oldPath = $env:NODE_PATH
    $oldHome = $env:CONSENS_HOME
    try {
        [IO.File]::WriteAllText((Join-Path $work '.consens-install'), "install.$id $PID")
        $env:NODE_OPTIONS = $null
        $env:NODE_PATH = $null
        $env:CONSENS_HOME = $root
        $name = "node-v$nodeVersion-win-$processor"
        $runtime = Join-Path $store $name
        $node = Join-Path $runtime 'node.exe'
        if (-not (Test-Node $node)) {
            $existing = @(Get-ChildItem -LiteralPath $store -Directory -Filter "$name.*" | ForEach-Object { Join-Path $_.FullName 'node.exe' })
            $existing += Join-Path $store 'node.exe'
            foreach ($candidate in $existing) {
                if (Test-Node $candidate) { $node = $candidate; break }
            }
        }
        $download = -not (Test-Node $node)
        Say 'consens wird eingerichtet.' 'Setting up consens.'
        if ($download) { $required = 192 }
        if ($drive.AvailableFreeSpace -lt ($required * 1MB)) { Stop-Storage }
        if ($download) {
            $zip = Join-Path $work 'node.zip'
            Get-File "$mirror/v$nodeVersion/$name.zip" $zip
            Test-File $zip $nodeSums[$processor]
            # Windows may keep the directory of a recently started executable locked.
            # Prepare just these files in the private work folder and give them their
            # final names before the first start. The old service still has its own path.
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            $archive = [IO.Compression.ZipFile]::OpenRead($zip)
            try {
                foreach ($part in 'LICENSE', 'node.exe') {
                    $member = $archive.GetEntry("$name/$part")
                    if (-not $member) { $member = $archive.GetEntry("$name\$part") }
                    if (-not $member) { Stop-Damaged }
                    [IO.Compression.ZipFileExtensions]::ExtractToFile($member, (Join-Path $work $part))
                }
            } finally { $archive.Dispose() }
            if (Test-Path -LiteralPath $runtime) { $runtime = "$runtime.$id" }
            [IO.Directory]::CreateDirectory($runtime) | Out-Null
            $node = Join-Path $runtime 'node.exe'
            [IO.File]::Move((Join-Path $work 'LICENSE'), (Join-Path $runtime 'LICENSE'))
            [IO.File]::Move((Join-Path $work 'node.exe'), $node)
            if (-not (Test-Node $node)) { Stop-Blocked }
        }

        $metadata = Join-Path $work 'manifest.json'
        Get-File "$base/static/connect/manifest.json" $metadata
        try { $manifest = Get-Content -Raw -LiteralPath $metadata | ConvertFrom-Json } catch { Stop-Damaged }
        if ($manifest.file -notmatch '^consens-connect-[0-9.]+\.mjs$' -or $manifest.sha256 -notmatch '^[0-9a-f]{64}$') { Stop-Damaged }
        $program = Join-Path $work 'consens-connect.mjs'
        Get-File "$base/static/connect/$($manifest.file)" $program
        Test-File $program $manifest.sha256
        $verify = @'
// BEGIN signature
const fs = require('node:fs'), crypto = require('node:crypto'), path = require('node:path');
const [work, home] = process.argv.slice(2);
const program = path.join(work, 'consens-connect.mjs');
const key = 'gx6qUm1vMJdLW3GSgPNOSSbLGm+vz0Y5/VhXT6QGk3Q=';
let release;
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
try {
  const {version, size, file, sha256, signature} = JSON.parse(fs.readFileSync(path.join(work, 'manifest.json')));
  const publicKey = crypto.createPublicKey({type:'spki', format:'der', key:Buffer.concat([
    Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key, 'base64')])});
  const signed = Buffer.from(['consens-connect', version, sha256, size, ''].join('\n'));
  if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) || file !== 'consens-connect-' + version + '.mjs'
    || !size || size > 10485760 || fs.statSync(program).size !== size || digest(fs.readFileSync(program)) !== sha256
    || !crypto.verify(null, signed, publicKey, Buffer.from(signature, 'base64'))) process.exit(2);
  release = { version, sha256 };
  const started = require('node:child_process').spawnSync(process.execPath, [program, '--version'], {encoding:'utf8', timeout:20000, windowsHide:true});
  if (started.status !== 0 || started.stdout.trim() !== version) process.exit(3);
} catch { process.exit(2); }
function read(name) {
  try { return JSON.parse(fs.readFileSync(path.join(home, name))); }
  catch (error) { if (error.code !== 'ENOENT') process.exit(4); }
}
const token = read('device.json')?.token;
const paired = token && digest(token) !== read('left.json')?.token;
// An active worker manages its own update, including the rollback choice.
// This is the same local address as in control.mjs. Send it no command.
function stopped() {
  const root = path.resolve(home);
  const id = digest(root).slice(0, 16);
  const file = path.join(root, 'connect.sock');
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\consens-connect-' + id
    : Buffer.byteLength(file) < 100 ? file : '/tmp/consens-' + id + '.sock';
  return new Promise(resolve => {
    const socket = require('node:net').connect(address);
    const finish = free => { socket.destroy(); resolve(free); };
    socket.setTimeout(3000, () => finish(false));
    socket.on('connect', () => finish(false));
    socket.on('error', error => finish(['ENOENT', 'ECONNREFUSED', 'ENOTSOCK'].includes(error.code)));
  });
}
async function install() {
  const app = path.join(home, 'app');
  const current = path.join(app, 'current.json');
  const entry = path.join(app, 'consens-connect.mjs');
  const bytes = file => {
    try { return fs.readFileSync(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  const launcher = bytes(entry);
  let state;
  const selection = paired && bytes(current);
  try { state = paired && JSON.parse(selection || '{}'); }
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
  // A stable older selection can try the verified release at its next idle
  // restart. Leave the working launcher in place for rollback.
  const paused = state?.refused === release.version && !(Date.now() - state.refused_at >= 24 * 60 * 60_000);
  if (keep && !state.trial && !state.pending && !paused) {
    const next = release.version.split('.').map(Number), old = state.version.split('.').map(Number);
    const i = next.findIndex((part, index) => part !== old[index]);
    if (i >= 0 && next[i] > old[i] && await stopped()) {
      const versions = path.join(app, 'versions');
      fs.mkdirSync(versions, { recursive: true, mode: 0o700 });
      const stage = (name, data, target) => {
        const temp = path.join(work, name);
        fs.writeFileSync(temp, data, { flag: 'wx', mode: 0o600, flush: true });
        fs.renameSync(temp, target);
      };
      stage('candidate', fs.readFileSync(program), path.join(versions, release.version + '.mjs'));
      if (bytes(current)?.equals(selection)) stage('choice', JSON.stringify({
        ...release, previous: state.version, previousSha256: state.sha256, trial: true
      }), current);
    }
  }
  // With no selection the supervisor runs the verified launcher itself.
  if (!keep) fs.rmSync(current, { force: true });
}
install().then(() => console.log(paired ? 'repair' : 'pair'), () => process.exit(4));
// END signature
'@
        $action = $verify | & $node --input-type=commonjs - $work $root
        if ($LASTEXITCODE -eq 2) { Stop-Damaged }
        if ($LASTEXITCODE -eq 4) { Stop-Storage }
        if ($LASTEXITCODE -or $action -notin 'repair', 'pair') { Stop-Blocked }

        $relative = $node.Substring($root.Length).TrimStart('\')
        $start = "@echo off`r`nsetlocal DisableDelayedExpansion`r`nfor %%I in (`"%~dp0..`") do set `"CONSENS_HOME=%%~fI`"`r`n`"%CONSENS_HOME%\$relative`" `"%CONSENS_HOME%\app\consens-connect.mjs`" %*`r`n"
        $wrapper = Join-Path $work 'start.cmd'
        [IO.File]::WriteAllText($wrapper, $start, [Text.Encoding]::ASCII)
        $entry = Join-Path $root 'app\consens-connect.mjs'
        Set-InstalledFile $wrapper (Join-Path $root 'bin\consens-connect.cmd')
        if ($action -eq 'repair') {
            & $node $program repair $Code
            if ($LASTEXITCODE -eq 2) { & $node $program status }
        } elseif ($Code) { & $node $entry pair $Code }
        else { & $node $entry pair }
        $global:LASTEXITCODE = $LASTEXITCODE
    } catch [System.OperationCanceledException] { throw }
    catch [System.Management.Automation.PSSecurityException] { throw }
    catch { Stop-Storage $_ }
    finally {
        $env:NODE_OPTIONS = $oldOptions
        $env:NODE_PATH = $oldPath
        $env:CONSENS_HOME = $oldHome
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue -LiteralPath $work
    }
}

if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
    Write-Host 'PowerShell ist durch eine Richtlinie eingeschraenkt. Nutze den Microsoft Store oder frage die IT.'
    Write-Host 'PowerShell is restricted by policy. Use the Microsoft Store or ask IT.'
    $global:LASTEXITCODE = 1
    return
}
try { Install-ConsensConnect $Code }
catch [System.OperationCanceledException] { Write-Host $_.Exception.Message; $global:LASTEXITCODE = 1 }
catch [System.Management.Automation.PSSecurityException] {
    Write-Host 'Eine Richtlinie blockiert PowerShell. Nutze den Microsoft Store oder frage die IT.'
    Write-Host 'Policy blocks PowerShell. Use the Microsoft Store or ask IT.'
    $global:LASTEXITCODE = 1
}
catch {
    Write-Host 'Oeffne PowerShell statt cmd. Pruefe Schreibrechte und freien Platz. Warte bei einer Dateisperre auf den Virenscan oder frage die IT.'
    Write-Host 'Open PowerShell instead of cmd. Check write access and free space. If a file is locked, wait for the antivirus scan or ask IT.'
    $global:LASTEXITCODE = 1
}
