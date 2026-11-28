# Runs the SSH end-to-end test against a throwaway OpenSSH container.
# Needs Docker. Usage: .\tests\e2e\run.ps1
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$port = 22022
docker build -q -t notley-ssh-e2e $here | Out-Null
docker rm -f notley-ssh-e2e 2>$null | Out-Null
docker run -d --name notley-ssh-e2e -p "127.0.0.1:${port}:22" notley-ssh-e2e | Out-Null
try {
    Start-Sleep -Seconds 2
    $env:NOTLEY_E2E_PORT = "$port"
    Push-Location (Join-Path $here "..\..\src-tauri")
    cargo test e2e -- --ignored --nocapture
    $code = $LASTEXITCODE
    Pop-Location
} finally {
    docker rm -f notley-ssh-e2e | Out-Null
}
exit $code
