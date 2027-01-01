$ErrorActionPreference = 'Stop'
$directory = Join-Path $env:RUNNER_TEMP 'client-smoke'
$zip = "clients/dist/EzChatPulse-$env:CLIENT_VERSION-windows-x64.zip"
Expand-Archive -LiteralPath $zip -DestinationPath $directory -Force
foreach ($file in @('EzChatPulse.exe', 'EzChatPulse.exe.config', 'Microsoft.Web.WebView2.Core.dll',
                    'Microsoft.Web.WebView2.WinForms.dll', 'runtimes/win-x64/native/WebView2Loader.dll',
                    'WebView2/LICENSE.txt', 'WebView2/NOTICE.txt', 'LICENSE.txt')) {
    if (!(Test-Path -LiteralPath (Join-Path $directory $file) -PathType Leaf)) { throw "Missing $file" }
}
$exe = Join-Path $directory 'EzChatPulse.exe'
$application = [Reflection.Assembly]::LoadFrom($exe)
if ($application.GetName().Version.ToString(3) -ne $env:CLIENT_VERSION) { throw 'Incorrect assembly version' }
$policy = $application.GetType('EzChatPulse.Navigation', $true)
$flags = [Reflection.BindingFlags]'Static,NonPublic'
$trusted = $policy.GetMethod('Trusted', $flags)
foreach ($address in @($env:CLIENT_ORIGIN, "$env:CLIENT_ORIGIN/", "$env:CLIENT_ORIGIN/?open=42")) {
    if (!$trusted.Invoke($null, @($address))) { throw 'Application root rejected' }
}
foreach ($address in @("$env:CLIENT_ORIGIN/admin", "$env:CLIENT_ORIGIN.invalid/", "$env:CLIENT_ORIGIN@evil.invalid/",
                        "$env:CLIENT_ORIGIN//", "$env:CLIENT_ORIGIN/reset", "blob:$env:CLIENT_ORIGIN/test",
                        'http://localhost/', 'file:///local', 'javascript:void(0)', 'data:text/plain,abc')) {
    if ($trusted.Invoke($null, @($address))) { throw "Unexpected navigation allowed: $address" }
}
$attachment = $policy.GetMethod('Attachment', $flags)
$blob = "blob:$env:CLIENT_ORIGIN/test"
if (!$attachment.Invoke($null, @("$env:CLIENT_ORIGIN/", $blob)) -or
    $attachment.Invoke($null, @('https://other.invalid/', $blob)) -or
    $attachment.Invoke($null, @("$env:CLIENT_ORIGIN/", "$env:CLIENT_ORIGIN/test")) -or
    $attachment.Invoke($null, @("$env:CLIENT_ORIGIN/", 'blob:https://other.invalid/test'))) {
    throw 'Unexpected attachment policy'
}
$suggest = $policy.GetMethod('SuggestedName', $flags)
if ($suggest.Invoke($null, @("..\folder/test$([char]0x202e).txt")) -ne 'test.txt' -or
    $suggest.Invoke($null, @('..')) -ne 'download') { throw 'Unsafe suggested filename' }
Write-Output 'Verified Windows archive, version, navigation and attachment policies'

# Smoke-test only a preview with a reserved placeholder. Never open a deployment from CI.
if ($env:OS -ne 'Windows_NT' -or $env:CLIENT_ORIGIN -ne 'https://chat.example.invalid') { exit 0 }
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--no-proxy-server --host-resolver-rules="MAP * ~NOTFOUND"'
$first = Start-Process $exe -ArgumentList '--background' -PassThru
try {
    if (!$first.WaitForInputIdle(15000)) { throw 'No message loop' }
    $second = Start-Process $exe -PassThru
    if (!$second.WaitForExit(10000) -or $second.ExitCode -ne 0) { throw 'Second instance did not hand off' }
    # A missing runtime dialog also has an idle message loop. Wait for the
    # real WebView2 navigation failure and the restored top-level window.
    $deadline = [DateTime]::UtcNow.AddSeconds(35)
    do {
        $first.Refresh()
        if ($first.HasExited) { throw 'First instance exited' }
        if ($first.MainWindowTitle -eq 'EzChatPulse - Connection failed') { break }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($first.MainWindowTitle -ne 'EzChatPulse - Connection failed') { throw 'No WebView2 retry window' }
    Write-Output 'Verified WebView2 startup, background launch, single-instance handoff and connection retry UI'
} finally {
    if (!$first.HasExited) { Stop-Process -Id $first.Id -Force }
}
