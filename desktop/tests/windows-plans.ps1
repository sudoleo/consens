# The runner is an administrator. The programs under test get a fresh local
# profile with neither runner credentials nor the checkout in their working tree.
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Only run on a disposable GitHub-hosted Windows machine.'
}

$name = 'consens' + [guid]::NewGuid().ToString('N').Substring(0, 10)
$stage = Join-Path $env:ProgramData $name
$password = ConvertTo-SecureString ('T7!' + [guid]::NewGuid().ToString('N')) -AsPlainText -Force
$user = New-LocalUser -Name $name -Password $password
try {
    $users = Get-LocalGroup -SID 'S-1-5-32-545'
    if ($user.SID.Value -notin (Get-LocalGroupMember -Group $users).SID.Value) {
        Add-LocalGroupMember -Group $users -Member $user
    }
    New-Item -ItemType Directory -Path "$stage\desktop\tests" | Out-Null
    Copy-Item -LiteralPath (Get-Command node.exe).Source -Destination "$stage\node.exe"
    Copy-Item -LiteralPath "$PSScriptRoot\..\..\connect" -Destination $stage -Recurse
    Copy-Item -LiteralPath "$PSScriptRoot\windows-plans.mjs" -Destination "$stage\desktop\tests"

    # Leave Environment untouched so Windows builds it for the new user.
    $start = [System.Diagnostics.ProcessStartInfo]::new()
    $start.FileName = "$stage\node.exe"
    $start.Arguments = "desktop\tests\windows-plans.mjs $($user.SID.Value) $env:RUNNER_ARCH"
    $start.WorkingDirectory = $stage
    $start.UseShellExecute = $false
    $start.UserName = $name
    $start.Domain = $env:COMPUTERNAME
    $start.Password = $password
    $start.LoadUserProfile = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $process = [System.Diagnostics.Process]::Start($start)
    try {
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit(16 * 60 * 1000)) {
            $process.Kill($true)
            throw 'Windows plan setup timed out.'
        }
        Write-Host $stdout.Result
        if ($process.ExitCode -ne 0) {
            Write-Host $stderr.Result
            throw "Windows plan setup failed ($($process.ExitCode))."
        }
    }
    finally { $process.Dispose() }
}
finally {
    Remove-LocalUser -SID $user.SID
    Remove-Item -LiteralPath $stage -Force -Recurse -ErrorAction SilentlyContinue
    $password.Dispose()
}
