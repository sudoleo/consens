#requires -Version 5.1
<#
.SYNOPSIS
Run the project's existing local checks. See docs/testing.md for setup.
.EXAMPLE
.\dev.ps1 check changed
.EXAMPLE
.\dev.ps1 check frontend
.EXAMPLE
.\dev.ps1 check backend -TestPath tests/test_streaming.py
.EXAMPLE
.\dev.ps1 check browser
.EXAMPLE
.\dev.ps1 check browser -TestPath tests/e2e/test_example.py -OnGitHub
.EXAMPLE
.\dev.ps1 check ios
.EXAMPLE
.\dev.ps1 update
#>
# What it does not know it refuses: a stray word would otherwise start a whole run.
[CmdletBinding(PositionalBinding = $false)]
param(
    [Parameter(Position = 0)]
    [ValidateSet('check', 'update', 'help')]
    [string]$Command = 'help',
    [Parameter(Position = 1)]
    [ValidateSet('changed', 'frontend', 'backend', 'browser', 'rules', 'ios', 'windows-plans')]
    [string]$Target,
    [string[]]$TestPath,
    [string]$Base = 'origin/main',
    [switch]$OnGitHub,
    [long]$Run,
    [switch]$NoWait
)

if ($Command -eq 'help') {
    Write-Host 'Usage: .\dev.ps1 check changed [-Base <commit>]'
    Write-Host '       .\dev.ps1 check <frontend|backend|browser|rules> [-TestPath <test file or directory>[,<more>]]'
    Write-Host '       .\dev.ps1 check browser -TestPath <files> -OnGitHub [-NoWait]   then: check browser -OnGitHub -Run <id>'
    Write-Host '       .\dev.ps1 check ios'
    Write-Host '       .\dev.ps1 check windows-plans (disposable Windows runner only)'
    Write-Host '       .\dev.ps1 update'
    Write-Host 'update:   bring main up to date with origin/main (fast-forward only) and install changed dependencies'
    Write-Host 'changed:  the tests for what differs from origin/main, picked by scripts/check_changed.py, which says why;'
    Write-Host '          the check before a push. It names the browser tests to start and does not start them.'
    Write-Host 'frontend: JavaScript tests + build:check (run npm run build to rebuild)'
    Write-Host 'backend:  isolated pytest suite; browser tests excluded'
    Write-Host 'browser:  build:check + Playwright using a disposable Firestore emulator'
    Write-Host 'rules:    client SDK access checks using a disposable Firestore emulator'
    Write-Host '          browser and rules queue behind each other machine-wide (fixed ports): start, then wait'
    Write-Host '          -OnGitHub runs chosen files of the pushed commit on GitHub instead: no queue here, exit 0 only when green'
    Write-Host 'ios:      the iPhone app on a Mac with Xcode: swift format, ConsensKit tests, app and UI tests in the simulator'
    Write-Host '          Runs on the same Mac queue for the simulator, including check changed.'
    Write-Host '          GitHub Actions waits for the simulator to finish booting before starting the app tests.'
    Write-Host 'CI: pushes run backend/frontend and the dependency audit, and ios when a change reaches the app;'
    Write-Host '    browser-and-rules and Windows run nightly or by manual selection.'
    Write-Host 'Mac packages: desktop.yml checks the universal test DMG on both processors. See docs/connect.md for local signing.'
    Write-Host 'Setup and maintenance: docs/testing.md'
    exit 0
}

$ErrorActionPreference = 'Stop'
# Native exit codes are checked explicitly on both Windows PowerShell and pwsh.
$PSNativeCommandUseErrorActionPreference = $false
$devExitCode = 0
$savedEnvironment = @{}
$locationPushed = $false
# On Windows npm and Firebase start through .cmd shims and the venv keeps its
# interpreter under Scripts; pwsh on macOS runs the plain executables.
$onWindows = $env:OS -eq 'Windows_NT'
$venvPython = if ($onWindows) { 'venv/Scripts/python.exe' } else { 'venv/bin/python' }
$shim = if ($onWindows) { '.cmd' } else { '' }

function Set-DevEnvironment([string]$Name, $Value) {
    if (-not $savedEnvironment.ContainsKey($Name)) {
        $savedEnvironment[$Name] = [Environment]::GetEnvironmentVariable($Name, 'Process')
    }
    if ($null -eq $Value) {
        # PowerShell's .NET argument binder can turn null into an empty string;
        # newer runtimes preserve that as an environment entry. Remove it explicitly.
        Remove-Item -LiteralPath "Env:$Name" -ErrorAction SilentlyContinue
    }
    else {
        [Environment]::SetEnvironmentVariable($Name, $Value, 'Process')
    }
}

function Find-DevCommand([string]$Name, [string]$Hint) {
    $found = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $found) { throw "Missing $Name. $Hint" }
    return $found.Source
}

# .python-version is the one place that names the project's Python version;
# Render, CI and Dependabot read it. A venv built with another version is
# rebuilt (docs/testing.md), never patched with pip.
function Assert-VenvPython([string]$Python, [string]$Expected) {
    if (-not $Expected.Trim()) { return }
    $wanted = (($Expected.Trim() -split '\.')[0..1]) -join '.'
    $actual = "$(& $Python -c 'import sys; print(*sys.version_info[:2], sep=chr(46))')".Trim()
    if ($actual -ne $wanted) {
        throw "venv uses Python $actual, the project expects $wanted (.python-version). Rebuild the venv as described in docs/testing.md."
    }
}

function Find-Npm {
    $null = Find-DevCommand 'node' 'Install Node.js and add it to PATH.'
    $found = Find-DevCommand "npm$shim" 'Install Node.js including npm.'
    if (-not (Test-Path -LiteralPath 'node_modules/vitest/vitest.mjs') -or
        -not (Test-Path -LiteralPath 'node_modules/esbuild/package.json') -or
        -not (Test-Path -LiteralPath 'node_modules/@jorastechnologies/silvero-vad-js/weights/silero_vad_v5.bin')) {
        throw 'Frontend dependencies are missing. Run npm ci.'
    }
    return $found
}

# npm.cmd is a batch file and Firebase emulators:exec takes a shell command:
# only a repository path of these characters is ever handed to either.
function Assert-TestPathCharacters([string]$Path) {
    if ($Path -notmatch '^[a-zA-Z0-9_./-]+$') {
        throw 'TestPath must use letters, digits, underscores, hyphens, dots and path separators.'
    }
}

function Invoke-DevStep([string]$Label, [string]$Executable, [string[]]$Arguments) {
    Write-Host "[dev] $Label"
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) {
        $script:devExitCode = $LASTEXITCODE
        throw "$Label failed (exit $LASTEXITCODE)."
    }
}

# Test files run side by side, each whole in one process (--dist loadfile): a
# file may rely on its order, never on another file. A share of the cores stays
# free for the sessions working next to this one. A browser process also has a
# server and a Chromium beside it, so there are fewer of them.
$cores = [Environment]::ProcessorCount
$backendWorkers = [Math]::Max(1, [Math]::Min(8, [Math]::Floor($cores * 2 / 3)))
$browserWorkers = [Math]::Max(1, [Math]::Min(6, [Math]::Floor($cores / 2)))

function Get-ParallelOption([string[]]$Paths, [int]$Workers) {
    $whole = $Paths | Where-Object { Test-Path -LiteralPath $_ -PathType Container }
    if (-not $whole) { $Workers = [Math]::Min($Workers, $Paths.Count) }
    if ($Workers -gt 1) { return @('-n', "$Workers", '--dist', 'loadfile') }
    return @()
}

# Tests that measure time (marker tempo) fail beside busy processes, so their
# files run alone, after the others.
function Invoke-BackendTests([string[]]$Paths) {
    $timed = @(Get-ChildItem -LiteralPath $Paths -Recurse -Filter 'test_*.py' |
        Where-Object { Select-String -LiteralPath $_.FullName -Pattern '^(pytestmark = |\s*@)pytest\.mark\.tempo\b' -Quiet } |
        ForEach-Object { $_.FullName.Substring($PSScriptRoot.Length + 1).Replace('\', '/') })
    $others = @($Paths | Where-Object { $_ -notin $timed })
    if ($others) {
        $options = @('-q') + @(Get-ParallelOption $others $backendWorkers)
        if ($timed) { $options += @('-m', 'not tempo') }
        Invoke-DevStep 'Backend tests' $python (@('-m', 'pytest') + $others + $options)
    }
    if ($timed) { Invoke-DevStep 'Backend tests that measure time' $python (@('-m', 'pytest') + $timed + @('-q', '-m', 'tempo')) }
}

# Keep the per-port mutex for other checkouts. On macOS even Global\
# mutexes are separate across TMPDIRs. Firebase also shares its hub and
# logging ports across configurations with different Firestore ports.
$queueMutex = $null
$queueLock = $null
$queueOwnerFiles = @()
$queueTicket = $null
$queueTicketPath = $null
# Without any movement in the line: many runs ahead are no reason to give up.
$queueMaxMinutes = 120
$stallMinutes = 20
$runGuard = $null

function Test-DevPortBusy([int]$Port) {
    # A listener can be invisible to lsof and GetActiveTcpListeners. Test
    # binding locally without opening a connection to another process.
    $addresses = @([Net.IPAddress]::Loopback)
    if ([Net.Sockets.Socket]::OSSupportsIPv6) { $addresses += [Net.IPAddress]::IPv6Loopback }
    foreach ($address in $addresses) {
        $socket = [Net.Sockets.Socket]::new($address.AddressFamily, 'Stream', 'Tcp')
        try {
            if ($onWindows) { $socket.ExclusiveAddressUse = $true }
            $socket.Bind([Net.IPEndPoint]::new($address, $Port))
        }
        catch [Net.Sockets.SocketException] {
            if ($_.Exception.SocketErrorCode -notin @('AddressAlreadyInUse', 'AccessDenied')) { throw }
            return $true
        }
        finally { $socket.Dispose() }
    }
    return $false
}

function Get-PortListener([int[]]$Ports) {
    $Port = $Ports | Where-Object { Test-DevPortBusy $_ } | Select-Object -First 1
    if (-not $Port) { return $null }
    $busy = "port $port is in use outside dev.ps1"
    if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
        $listener = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $listener) { return $busy }
        $owner = $listener.OwningProcess
        $process = Get-CimInstance Win32_Process -Filter "ProcessId = $owner" -ErrorAction SilentlyContinue
        $name = if ($process) { $process.Name } else { 'a process' }
    }
    else {
        # macOS has no Get-NetTCPConnection; lsof names the listener ("+c 0": full command name).
        $lsof = Get-Command lsof -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $lsof) { return $busy }
        $fields = @(& $lsof.Source '+c' '0' '-nP' "-iTCP:$Port" '-sTCP:LISTEN' '-Fpc' 2>$null)
        $pidField = $fields | Where-Object { $_ -like 'p*' } | Select-Object -First 1
        if (-not $pidField) { return $busy }
        $owner = $pidField.Substring(1)
        $commandField = $fields | Where-Object { $_ -like 'c*' } | Select-Object -First 1
        $name = if ($commandField) { $commandField.Substring(1) } else { 'a process' }
    }
    return "port $Port is held by $name (PID $owner) outside dev.ps1"
}

# Whoever joined first starts first. Each waiting run holds a file named after
# the moment it joined; the lock on it ends with the process, so a run that was
# stopped does not hold up the ones after it. Every checkout brings its own
# version of this script to the same line: folder, file names and locks are a
# contract between them.
#
# Called at every look: a file that is gone comes back under its old name, and
# with it the run's place.
function Join-QueueLine([string]$Folder) {
    if ($script:queueTicket) {
        if ([IO.File]::Exists($script:queueTicketPath)) { return }
        $script:queueTicket.Dispose()
        $script:queueTicket = $null
    }
    if (-not $script:queueTicketPath) {
        $script:queueTicketPath = Join-Path $Folder ('{0:D20}-{1}.ticket' -f [DateTime]::UtcNow.Ticks, $PID)
    }
    try {
        $null = [IO.Directory]::CreateDirectory($Folder)
        if ($onWindows) {
            $script:queueTicket = [IO.File]::Open($script:queueTicketPath, 'OpenOrCreate', 'ReadWrite', 'None')
            return
        }
        # Here a file exists before it is locked, and another run's look in
        # between fails one of the two. So it joins the line already locked.
        $script:queueTicket = [IO.File]::Open("$($script:queueTicketPath).new", 'OpenOrCreate', 'ReadWrite', 'None')
        [IO.File]::Move("$($script:queueTicketPath).new", $script:queueTicketPath, $true)
    }
    # The next look tries again. Until then the run still knows its place.
    catch [IO.IOException] { }
    catch [UnauthorizedAccessException] { }
}

# Remove-Item throws in spite of SilentlyContinue when another run removes the
# same file at that moment. This takes a missing file as done.
function Remove-QueueFile([string]$Path) {
    for ($try = 0; $try -lt 5; $try++) {
        try { [IO.File]::Delete($Path); return }
        # Windows: another run is looking at it.
        catch { Start-Sleep -Milliseconds 50 }
    }
}

function Exit-QueueLine {
    if ($script:queueTicket) { $script:queueTicket.Dispose() }
    $script:queueTicket = $null
    if ($script:queueTicketPath) { Remove-QueueFile $script:queueTicketPath }
}

# A process number is given out again: the run with this ticket began before it joined.
function Test-TicketOwner([string]$Name) {
    if ($Name -notmatch '^(\d+)-(\d+)\.ticket$') { return $false }
    $joined = [long]$Matches[1]
    try { $process = [Diagnostics.Process]::GetProcessById([int]$Matches[2]) }
    catch { return $false }
    try { return $process.StartTime.ToUniversalTime().Ticks -le $joined + [TimeSpan]::TicksPerSecond * 5 }
    # It ended just now, or belongs to another user, who has a line of their own.
    catch { return $false }
    finally { $process.Dispose() }
}

function Get-RunsAhead([string]$Folder) {
    $own = Split-Path -Leaf $script:queueTicketPath
    $ahead = 0
    try { $tickets = [IO.Directory]::GetFiles($Folder, '*.ticket') }
    catch [IO.IOException] { return 0 }
    foreach ($path in $tickets) {
        $name = Split-Path -Leaf $path
        if ([string]::CompareOrdinal($name, $own) -ge 0) { continue }
        try { [IO.File]::Open($path, 'Open', 'ReadWrite', 'None').Dispose() }
        catch [IO.FileNotFoundException] { continue }
        catch [IO.IOException] { $ahead++; continue }
        catch [UnauthorizedAccessException] { $ahead++; continue }
        if (-not (Test-TicketOwner $name)) { Remove-QueueFile $path }
        # Its run lives and is joining or leaving this moment. A file left
        # behind by a shell that stays open must not hold up the line for good.
        elseif (([DateTime]::UtcNow - [IO.File]::GetLastWriteTimeUtc($path)).TotalSeconds -lt 120) { $ahead++ }
    }
    return $ahead
}

# What the running one says of itself: machine-wide, or from an older version
# of this script only in a temp folder, which each chat has of its own.
function Get-QueueHolder([string[]]$Files) {
    foreach ($file in $Files) {
        try { $note = [IO.File]::ReadAllText($file).Trim() }
        catch { continue }
        if (-not $note) { continue }
        # Left over from a run that was killed.
        if ($note -match '\(PID (\d+), since [0-9:]+\)$' -and -not (Get-Process -Id $Matches[1] -ErrorAction SilentlyContinue)) { continue }
        # Forty file names help nobody; folder, PID and start stand at the end.
        if ($note.Length -gt 260) { $note = $note.Substring(0, 120) + ' ... ' + $note.Substring($note.Length - 130) }
        return $note
    }
    return 'another browser or rules run'
}

function Enter-EmulatorQueue([int]$Port, [int[]]$SharedPorts, [string]$Description) {
    # Unprefixed names are session-scoped. On Windows that session is the whole
    # desktop logon; .NET on macOS uses the Unix session, which each terminal or
    # task run has of its own, so the queue needs Global\ there.
    $mutexName = if ($onWindows) { "consensio-dev-emulator-$Port" } else { "Global\consensio-dev-emulator-$Port" }
    $script:queueMutex = New-Object System.Threading.Mutex($false, $mutexName)
    $ownerFile = Join-Path ([IO.Path]::GetTempPath()) "consensio-dev-emulator-$Port.txt"
    $folder = if ($onWindows) { Join-Path $env:LOCALAPPDATA 'consens' } else { Join-Path $HOME 'Library/Caches/consens' }
    $null = [IO.Directory]::CreateDirectory($folder)
    $lockPath = Join-Path $folder 'check-firebase.lock'
    $started = Get-Date
    $moved = $started
    $lastState = $null
    $lastNotice = $null
    $notice = $null
    $wait = 0
    $line = Join-Path $folder 'check-firebase-queue'
    $elsewhere = if ($Target -eq 'browser' -and $TestPath) { ' Without waiting here, for a pushed commit: the same call with -OnGitHub.' } else { '' }
    while ($true) {
        $owned = $false
        Join-QueueLine $line
        $ahead = Get-RunsAhead $line
        if (-not $ahead) {
            try { $owned = $script:queueMutex.WaitOne($wait) }
            catch [System.Threading.AbandonedMutexException] { $owned = $true }
            $wait = 2000
        }
        $holder = $null
        if ($owned) {
            try {
                $script:queueLock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
            }
            catch [IO.IOException] {
                # Sharing violation (Windows) or EWOULDBLOCK (macOS, Linux).
                if (($_.Exception.HResult -band 0xffff) -notin @(32, 35, 11)) { throw }
            }
            if ($script:queueLock) {
                $holder = Get-PortListener (@($Port) + $SharedPorts)
                if (-not $holder) { break }
                $script:queueLock.Dispose()
                $script:queueLock = $null
            }
            $script:queueMutex.ReleaseMutex()
        }
        if (-not $holder) { $holder = Get-QueueHolder @("$lockPath.txt", $ownerFile) }
        $now = Get-Date
        $state = "$ahead $holder"
        if ($state -ne $lastState) {
            $moved = $now
            $lastState = $state
        }
        if (($now - $moved).TotalMinutes -ge $queueMaxMinutes) {
            throw "Gave up after $queueMaxMinutes minutes without any movement in the emulator queue: $holder. Never stop other sessions' processes; ask the user."
        }
        # Once per change, and now and then a sign of life.
        $quiet = if ($lastNotice) { ($now - $lastNotice).TotalSeconds } else { [double]::MaxValue }
        if (($state -ne $notice -and $quiet -ge 15) -or $quiet -ge 600) {
            $earlier = if ($ahead) { " ($ahead earlier run(s) waiting too)" } else { ' (next in line)' }
            $waited = if ($lastNotice) { ' Waiting for {0:N0} min.' -f ($now - $started).TotalMinutes } else { " This run keeps its place and starts by itself.$elsewhere" }
            Write-Host "[dev] Queued behind: $holder$earlier.$waited"
            $lastNotice = $now
            $notice = $state
        }
        if ($owned -or $ahead) { Start-Sleep -Seconds 1 }
    }
    Exit-QueueLine
    $script:queueOwnerFiles = @($ownerFile, "$lockPath.txt")
    foreach ($file in $script:queueOwnerFiles) {
        # Only what the others read while they wait.
        try { [IO.File]::WriteAllText($file, "$Description in $PSScriptRoot (PID $PID, since $((Get-Date).ToString('HH:mm')))") }
        catch { }
    }
    if ($lastNotice) { Write-Host ('[dev] Started after {0:N0} s in the emulator queue.' -f ((Get-Date) - $started).TotalSeconds) }
}

function Exit-EmulatorQueue([switch]$KeepPlace) {
    if (-not $KeepPlace) { Exit-QueueLine }
    if (-not $script:queueMutex) { return }
    foreach ($file in $script:queueOwnerFiles) { Remove-QueueFile $file }
    # The lock file stays in place so every process opens the same inode.
    if ($script:queueLock) { $script:queueLock.Dispose() }
    try { $script:queueMutex.ReleaseMutex() } catch { }
    $script:queueMutex.Dispose()
    $script:queueMutex = $null
    $script:queueLock = $null
    $script:queueOwnerFiles = @()
}

# scripts/emulator_guard.py ends what is left of this run when this script is
# killed, and the run when its tests stand still. It learns of both from the
# pipe held here.
function Start-RunGuard([string]$Python, [string]$Progress) {
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = $Python
    $start.Arguments = 'scripts/emulator_guard.py {0} {1} "{2}"' -f $PID, $stallMinutes.ToString([Globalization.CultureInfo]::InvariantCulture), $Progress
    $start.WorkingDirectory = $PSScriptRoot
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $script:runGuard = [Diagnostics.Process]::Start($start)
}

# Returns why the guard ended the run, if it did.
function Stop-RunGuard {
    if (-not $script:runGuard) { return '' }
    try {
        $script:runGuard.StandardInput.Write('done')
        $script:runGuard.StandardInput.Close()
    }
    catch { }
    $said = $script:runGuard.StandardOutput.ReadToEnd().Trim()
    $script:runGuard.Dispose()
    $script:runGuard = $null
    return $said
}

# Bring the local main checkout up to date with origin/main. Dependencies
# that changed are installed BEFORE the new code lands, because a running
# "uvicorn --reload" server restarts as soon as the pulled files change.
function Update-DevCheckout {
    $git = Find-DevCommand 'git' 'Install Git and add it to PATH.'
    $branch = "$(& $git rev-parse --abbrev-ref HEAD)".Trim()
    if ($LASTEXITCODE -ne 0) { throw 'This folder is not a Git checkout.' }
    # Set before the branch and dirt checks so every update turns it on; worktrees share this config.
    if ("$(& $git config --get core.hooksPath)".Trim() -ne '.githooks') {
        Invoke-DevStep 'Enable the pre-commit checks (.githooks)' $git @('config', 'core.hooksPath', '.githooks')
    }
    if ($branch -ne 'main') { throw "The checked out branch is $branch. Switch to main first: git checkout main" }
    $dirty = & $git status --porcelain --untracked-files=no
    if ($dirty) { throw 'Local changes found. Commit or stash them first (git stash), then run .\dev.ps1 update again.' }
    Invoke-DevStep 'Fetch origin/main' $git @('fetch', 'origin', 'main')
    $before = "$(& $git rev-parse HEAD)".Trim()
    $after = "$(& $git rev-parse FETCH_HEAD)".Trim()
    if ($before -eq $after) {
        Write-Host '[dev] Already up to date.'
        return
    }
    & $git merge-base --is-ancestor $before $after
    if ($LASTEXITCODE -ne 0) { throw 'Local main has commits that are not on origin/main. Push or rebase them first.' }
    $changed = @(& $git diff --name-only $before $after)

    if ($changed -contains 'requirements.txt' -or $changed -contains '.python-version') {
        $python = Join-Path $PSScriptRoot $venvPython
        if (-not (Test-Path -LiteralPath $python)) { throw "Missing $venvPython. Create it with python -m venv venv; see docs/testing.md." }
        # Checked against the incoming version, before anything is installed.
        $versionFile = "$(& $git ls-tree --name-only $after -- .python-version)".Trim()
        if ($versionFile) { Assert-VenvPython $python "$(& $git show "${after}:.python-version")" }
    }
    if ($changed -contains 'requirements.txt') {
        $temporary = Join-Path ([IO.Path]::GetTempPath()) 'consens-requirements.txt'
        [IO.File]::WriteAllLines($temporary, [string[]](& $git show "${after}:requirements.txt"))
        try {
            Invoke-DevStep 'Python dependencies (requirements.txt)' $python @('-m', 'pip', 'install', '--disable-pip-version-check', '-q', '-r', $temporary)
        }
        finally { Remove-Item -LiteralPath $temporary -ErrorAction SilentlyContinue }
    }

    Invoke-DevStep 'Fast-forward to origin/main' $git @('merge', '--ff-only', '--quiet', $after)

    if ($changed -contains 'package-lock.json') {
        if (Test-Path -LiteralPath 'node_modules') {
            $npm = Find-DevCommand "npm$shim" 'Install Node.js including npm.'
            Invoke-DevStep 'Frontend dependencies (npm ci)' $npm @('ci', '--no-audit', '--no-fund')
        }
        else {
            Write-Host '[dev] Frontend dependencies changed. Run npm ci before running frontend tests or builds.'
        }
    }
    foreach ($file in @('requirements-test.txt', 'requirements-e2e.txt')) {
        if ($changed -contains $file) { Write-Host "[dev] $file changed. For local tests run: $venvPython -m pip install -r $file" }
    }
    Write-Host "[dev] Updated $($before.Substring(0, 7)) -> $($after.Substring(0, 7)):"
    & $git log --oneline --no-decorate "$before..$after"
    Write-Host '[dev] A running "uvicorn --reload" server restarts by itself. Reload the browser with Ctrl+Shift+R.'
}

if ($Command -eq 'update') {
    try {
        Push-Location -LiteralPath $PSScriptRoot
        $locationPushed = $true
        Update-DevCheckout
        Write-Host '[dev] OK: update'
    }
    catch {
        if ($devExitCode -eq 0) { $devExitCode = 1 }
        [Console]::Error.WriteLine("[dev] ERROR: $($_.Exception.Message)")
    }
    finally {
        if ($locationPushed) { Pop-Location }
    }
    exit $devExitCode
}

try {
    if (-not $Target) { throw 'Choose changed, frontend, backend, browser, rules, ios or windows-plans. Run .\dev.ps1 help.' }
    Push-Location -LiteralPath $PSScriptRoot
    $locationPushed = $true

    # Several paths arrive as an array from PowerShell and as one
    # comma-separated word from any other shell.
    $TestPath = @($TestPath | ForEach-Object { "$_" -split ',' } | Where-Object { $_ })
    if ($Target -eq 'windows-plans') {
        if ($TestPath) { throw 'check windows-plans always checks all three providers.' }
        if (-not $onWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
            throw 'check windows-plans requires a disposable GitHub-hosted Windows runner.'
        }
    }
    if ($Target -eq 'changed' -and $TestPath) {
        throw 'check changed picks the tests itself. -TestPath belongs to the other targets.'
    }
    if ($Target -eq 'ios' -and $TestPath) {
        throw 'check ios runs all of the app''s checks. -TestPath belongs to the other targets.'
    }

    if (($OnGitHub -or $Run -or $NoWait) -and $Target -ne 'browser') { throw '-OnGitHub belongs to check browser.' }
    if (($Run -or $NoWait) -and -not $OnGitHub) { throw '-Run and -NoWait belong to -OnGitHub.' }
    if ($OnGitHub -and [bool]$Run -eq [bool]$TestPath) { throw 'Name the files to run on GitHub with -TestPath, or a run that was started with -Run.' }

    $testRoot = switch ($Target) {
        'frontend' { 'tests/js' }
        'browser' { 'tests/e2e' }
        'rules' { 'tests/rules' }
        default { 'tests' }
    }
    $selectedTests = @($testRoot)
    if ($TestPath) {
        $allowedRoot = (Resolve-Path -LiteralPath $testRoot).ProviderPath
        $selectedTests = @(foreach ($path in $TestPath) {
            $resolvedTest = (Resolve-Path -LiteralPath $path).ProviderPath
            if ($resolvedTest -ne $allowedRoot -and -not $resolvedTest.StartsWith("$allowedRoot$([IO.Path]::DirectorySeparatorChar)", [StringComparison]::OrdinalIgnoreCase)) {
                throw "TestPath must be inside $testRoot."
            }
            $relativeTest = $resolvedTest.Substring($PSScriptRoot.Length + 1).Replace('\', '/')
            Assert-TestPathCharacters $relativeTest
            if ($Target -eq 'backend' -and ($relativeTest -eq 'tests/e2e' -or $relativeTest.StartsWith('tests/e2e/', [StringComparison]::OrdinalIgnoreCase))) {
                throw 'Use check browser for tests/e2e.'
            }
            $relativeTest
        })
    }
    elseif ($Target -eq 'rules') {
        $selectedTests = @('tests/rules/firestore.rules.test.mjs')
    }

    if ($OnGitHub) {
        # Standard library only: neither the venv nor Node is needed.
        $python = Join-Path $PSScriptRoot $venvPython
        if (-not (Test-Path -LiteralPath $python)) { $python = Find-DevCommand 'python3' 'Install Python 3.' }
        $arguments = @('scripts/browser_on_github.py')
        if ($Run) { $arguments += @('--run', "$Run") } else { $arguments += @('--files', ($selectedTests -join ',')) }
        if ($NoWait) { $arguments += '--no-wait' }
        & $python @arguments
        # The script says the result itself. "OK" here would also stand behind a run that only began.
        # Not `return`: that would end this script with 0.
        exit $LASTEXITCODE
    }

    if ($Target -in @('frontend', 'browser', 'rules')) {
        $npm = Find-Npm
    }

    if ($Target -in @('changed', 'backend', 'browser', 'rules')) {
        $python = Join-Path $PSScriptRoot $venvPython
        if (-not (Test-Path -LiteralPath $python)) {
            throw "Missing $venvPython. Create it with python -m venv venv; see docs/testing.md."
        }
        if (Test-Path -LiteralPath '.python-version') {
            Assert-VenvPython $python (Get-Content -LiteralPath '.python-version' -TotalCount 1)
        }
        Invoke-DevStep 'Python test dependencies (setup: python -m pip install -r requirements-test.txt in venv)' $python @('-c', 'import pytest; from app.services.agent_tokens import encoding; encoding()')
        Set-DevEnvironment 'PYTHONUTF8' '1'
        # Do not inherit an E2E run into the backend suite, or UNIT_TEST_MODE
        # into a browser run. Restore the caller's environment in finally.
        Set-DevEnvironment 'RUN_E2E' $(if ($Target -eq 'browser') { '1' } else { $null })
        Set-DevEnvironment 'UNIT_TEST_MODE' $(if ($Target -in @('changed', 'backend')) { '1' } else { $null })
        Set-DevEnvironment 'E2E_TEST_MODE' $(if ($Target -in @('browser', 'rules')) { '1' } else { $null })
    }

    switch ($Target) {
        'changed' {
            # Which tests a change needs is scripts/check_changed.py's answer
            # alone. Its plan runs here with the commands of the targets below.
            $planFile = Join-Path ([IO.Path]::GetTempPath()) "consensio-check-changed-$PID.json"
            try {
                Invoke-DevStep 'Tests for the changed files (scripts/check_changed.py)' $python @('scripts/check_changed.py', '--base', $Base, '--plan', $planFile)
                $plan = Get-Content -LiteralPath $planFile -Raw -Encoding UTF8 | ConvertFrom-Json
            }
            finally { Remove-Item -LiteralPath $planFile -ErrorAction SilentlyContinue }
            $frontendTests = @($plan.frontend.files | Where-Object { $_ })
            $backendTests = @($plan.backend.files | Where-Object { $_ })
            foreach ($path in $frontendTests + $backendTests) { Assert-TestPathCharacters $path }
            if ($plan.frontend.whole -or $frontendTests -or $plan.build_check -or $plan.connect) { $npm = Find-Npm }
            if ($plan.frontend.whole) { Invoke-DevStep 'JavaScript tests' $npm @('test') }
            elseif ($frontendTests) { Invoke-DevStep 'JavaScript tests' $npm (@('test', '--') + $frontendTests) }
            if ($plan.build_check) { Invoke-DevStep 'Frontend build freshness (fix: npm run build)' $npm @('run', 'build:check') }
            if ($plan.desktop -and (Get-Command 'cargo' -ErrorAction SilentlyContinue)) { Invoke-DevStep 'Computer app (desktop/)' 'cargo' @('test', '--locked', '--manifest-path', 'desktop/Cargo.toml') }
            elseif ($plan.desktop) { Write-Host '[dev] Not started here: the computer app needs a Rust compiler; the CI checks it on macOS and Windows (workflow desktop.yml).' }
            if ($plan.backend.whole) { $backendTests = @('tests') }
            if ($backendTests) { Invoke-BackendTests $backendTests }
            # A simulator can fail for reasons of its own: what stands behind it runs all the same.
            $iosFailure = $null
            if ($plan.ios -and $IsMacOS) {
                try { Invoke-DevStep 'iPhone app (scripts/check_ios.py)' $python @('scripts/check_ios.py') }
                catch { $iosFailure = $_ }
            }
            elseif ($plan.ios) { Write-Host '[dev] Not started here: the iPhone app needs a Mac with Xcode; the CI checks it (job ios).' }
            foreach ($call in @($plan.not_started | Where-Object { $_ })) { Write-Host "[dev] Not started here: $call" }
            # Last: without the signature, which only one computer can give, it always fails, and nothing else may go untested for that.
            if ($plan.connect) { Invoke-DevStep 'Program for own plans' $npm @('run', 'test:connect') }
            if ($iosFailure) { throw $iosFailure }
        }
        'frontend' {
            $testArguments = @('test')
            if ($TestPath) { $testArguments += @('--') + $selectedTests }
            Invoke-DevStep 'JavaScript tests' $npm $testArguments
            Invoke-DevStep 'Frontend build freshness (fix: npm run build)' $npm @('run', 'build:check')
        }
        'backend' {
            Invoke-BackendTests $selectedTests
        }
        'windows-plans' {
            & ./desktop/tests/windows-plans.ps1
        }
        'ios' {
            # Standard library only: any Python 3 does, the venv is not needed.
            $iosPython = Join-Path $PSScriptRoot $venvPython
            if (-not (Test-Path -LiteralPath $iosPython)) { $iosPython = Find-DevCommand 'python3' 'Install Python 3.' }
            Invoke-DevStep 'iPhone app (scripts/check_ios.py)' $iosPython @('scripts/check_ios.py')
        }
        { $_ -in @('browser', 'rules') } {
            $firebase = Find-DevCommand "firebase$shim" 'Install the Firebase CLI as documented in tests/e2e/README.md.'
            $javaFile = if ($onWindows) { 'bin/java.exe' } else { 'bin/java' }
            if ($env:JAVA_HOME -and (Test-Path -LiteralPath (Join-Path $env:JAVA_HOME $javaFile))) {
                Set-DevEnvironment 'PATH' ((Join-Path $env:JAVA_HOME 'bin') + [IO.Path]::PathSeparator + $env:PATH)
            }
            $java = Find-DevCommand 'java' 'Install Java 21+ and set JAVA_HOME or PATH.'
            Invoke-DevStep 'Java runtime' $java @('--version')
            if ($Target -eq 'browser') {
              $browserCheck = @'
from pathlib import Path
from playwright.sync_api import sync_playwright
import uvicorn
with sync_playwright() as p:
    if not Path(p.chromium.executable_path).is_file():
        raise SystemExit('Chromium is missing. Run python -m playwright install chromium with the venv interpreter.')
'@
              Invoke-DevStep 'Browser dependencies (setup: requirements-e2e.txt)' $python @('-c', $browserCheck)
              Invoke-DevStep 'Frontend build freshness (fix: npm run build)' $npm @('run', 'build:check')
            }

            # Read the existing configuration and safety contract rather than
            # maintaining a second copy of the emulator project or port here.
            $config = Get-Content -LiteralPath 'firebase.json' -Raw | ConvertFrom-Json
            $firestore = $config.emulators.firestore
            $emulatorHost = '{0}:{1}' -f $firestore.host, $firestore.port
            Set-DevEnvironment 'FIRESTORE_EMULATOR_HOST' $emulatorHost
            $project = & $python -c 'from app.core.e2e_profile import E2E_PROJECT_ID; print(E2E_PROJECT_ID)'
            if ($LASTEXITCODE -ne 0 -or "$project" -notmatch '^demo-[a-z0-9-]+$') {
                throw 'Could not read the demo project from app/core/e2e_profile.py.'
            }
            foreach ($name in @('GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'FIREBASE_PROJECT_ID')) {
                Set-DevEnvironment $name $project
            }
            Set-DevEnvironment 'GOOGLE_APPLICATION_CREDENTIALS' $null
            Invoke-DevStep 'Emulator isolation' $python @('-c', 'from app.core.e2e_profile import assert_safe_e2e_environment; assert_safe_e2e_environment()')

            # Firebase CLI defaults when firebase.json only specifies Firestore.
            $loggingPort = if ($config.emulators.logging.port) { $config.emulators.logging.port } else { 4500 }
            $hubPort = if ($config.emulators.hub.port) { $config.emulators.hub.port } else { 4400 }
            $pytestPython = $venvPython.Replace('/', [IO.Path]::DirectorySeparatorChar)
            $testCommand = if ($Target -eq 'rules') { "node --test $selectedTests" }
            else { "$pytestPython -m pytest $selectedTests -q $(Get-ParallelOption $selectedTests $browserWorkers)".TrimEnd() }
            $testCommand = "$pytestPython scripts/emulator_ready.py && $testCommand"
            $arguments = @(
                'emulators:exec', '--only', 'firestore', '--project', $project,
                '--config', 'firebase.json', '--non-interactive', $testCommand
            )
            # What grows while tests run: the browser suite's own list, for the
            # rules the log of the emulator they talk to.
            $progress = Join-Path $PSScriptRoot 'firestore-debug.log'
            if ($Target -eq 'browser' -and $env:E2E_PROGRESS_LOG) { $progress = $env:E2E_PROGRESS_LOG }
            elseif ($Target -eq 'browser') {
                $progress = Join-Path ([IO.Path]::GetTempPath()) "consens-browser-progress-$PID.log"
                Set-DevEnvironment 'E2E_PROGRESS_LOG' $progress
            }
            # Another launcher can claim the port between our probe and Firebase
            # binding it. Retry only a confirmed collision before any test ran.
            for ($attempt = 0; ; $attempt++) {
                Enter-EmulatorQueue ([int]$firestore.port) @($loggingPort, $hubPort) "$Target $selectedTests"
                Write-Host "[dev] $Target tests with temporary Firestore emulator"
                $started = $false
                $collision = $false
                $lost = $false
                $before = [DateTimeOffset]::UtcNow.AddMilliseconds(-1)
                Start-RunGuard $python $progress
                & $firebase @arguments 2>&1 | ForEach-Object {
                    $line = "$_"
                    if ($line -match 'Running script:|Script exited|Script .* exited') { $started = $true }
                    if ($line -match 'Could not start Firestore Emulator, port taken\.') { $collision = $true }
                    if ($line -match '^\[emulator\] The Firestore port went to another process') { $lost = $true }
                    Write-Host $line
                }
                $code = $LASTEXITCODE
                $ended = Stop-RunGuard
                if ($code -eq 0) { break }
                if ($ended) { throw $ended }
                # The hub prints only "unexpected error". Its own timestamped
                # bind error distinguishes this start from older log entries.
                # The test command ran, but ended before the first test.
                if ($lost) { $started = $false; $collision = $true }
                if (-not $started -and -not $collision) {
                    $log = Get-Content -LiteralPath 'firebase-debug.log' -Tail 60 -ErrorAction SilentlyContinue
                    foreach ($line in $log) {
                        if ($line -match '^\[debug\] \[([0-9T:.-]+Z)\] Error: listen EADDRINUSE: .*:(\d+)\s*$') {
                            $stamp = [DateTimeOffset]::MinValue
                            if (([int]$Matches[2] -in @($hubPort, $loggingPort, $firestore.port)) -and
                                [DateTimeOffset]::TryParse($Matches[1], [ref]$stamp) -and $stamp -ge $before) {
                                $collision = $true
                            }
                        }
                    }
                }
                if ($started -or (-not $collision) -or $attempt -ge 20) {
                    $script:devExitCode = $code
                    throw "$Target tests with temporary Firestore emulator failed (exit $code)."
                }
                # Back in line before the lock is free, so nobody passes.
                Join-QueueLine (Split-Path -Parent $script:queueTicketPath)
                Exit-EmulatorQueue -KeepPlace
                Write-Host '[dev] Firestore port taken before tests started. Waiting on in the same place.'
                Start-Sleep -Seconds 1
            }
        }
    }
    Write-Host "[dev] OK: $Target"
}
catch {
    if ($devExitCode -eq 0) { $devExitCode = 1 }
    [Console]::Error.WriteLine("[dev] ERROR: $($_.Exception.Message)")
}
finally {
    $null = Stop-RunGuard
    Exit-EmulatorQueue
    if ($env:E2E_PROGRESS_LOG -and $savedEnvironment.ContainsKey('E2E_PROGRESS_LOG')) { Remove-QueueFile $env:E2E_PROGRESS_LOG }
    foreach ($name in $savedEnvironment.Keys) {
        Set-DevEnvironment $name $savedEnvironment[$name]
    }
    if ($locationPushed) { Pop-Location }
}
exit $devExitCode
