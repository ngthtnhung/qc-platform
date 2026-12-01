# Cài Host Runner (Chrome Windows hiển thị) tự chạy ẩn mỗi khi đăng nhập Windows.
# Chạy một lần:  powershell -ExecutionPolicy Bypass -File .\install-host-runner-autostart.ps1
# Gỡ:            powershell -ExecutionPolicy Bypass -File .\install-host-runner-autostart.ps1 -Remove
param([switch]$Remove)
$startup = [Environment]::GetFolderPath('Startup')
$lnk = Join-Path $startup 'QC Host Runner.lnk'
if ($Remove) { Remove-Item $lnk -ErrorAction SilentlyContinue; Write-Host "Đã gỡ $lnk"; exit }
$vbs = Join-Path $PSScriptRoot 'start-chrome-bg.vbs'
$ws = New-Object -ComObject WScript.Shell
$s = $ws.CreateShortcut($lnk)
$s.TargetPath = 'wscript.exe'
$s.Arguments = '"' + $vbs + '"'
$s.WorkingDirectory = $PSScriptRoot
$s.Save()
Write-Host "Đã tạo $lnk. Host Runner sẽ tự chạy ẩn từ lần đăng nhập Windows sau."
