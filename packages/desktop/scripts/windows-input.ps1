# Input and window styles for smoke-windows.mjs: a hotkey held for 400 ms, then
# the mouse inside and outside a click region. It moves the mouse.
param([long]$Window, [int]$InsideX, [int]$InsideY, [int]$OutsideX, [int]$OutsideY, [string]$Out)
Add-Type -Namespace Smoke -Name User -MemberDefinition @'
[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, System.UIntPtr extra);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] public static extern System.IntPtr GetWindowLongPtr(System.IntPtr window, int index);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
'@
[Smoke.User]::SetProcessDPIAware() | Out-Null
$keys = 0x11, 0x12, 0x78 # Ctrl, Alt, F9
foreach ($key in $keys) { [Smoke.User]::keybd_event($key, 0, 0, [UIntPtr]::Zero) }
Start-Sleep -Milliseconds 400
foreach ($key in $keys) { [Smoke.User]::keybd_event($key, 0, 2, [UIntPtr]::Zero) }
function Test-Through([int]$X, [int]$Y) {
  [Smoke.User]::SetCursorPos($X, $Y) | Out-Null
  Start-Sleep -Milliseconds 300
  return ([Smoke.User]::GetWindowLongPtr([IntPtr]$Window, -20).ToInt64() -band 0x20) -ne 0 # WS_EX_TRANSPARENT
}
$inside = Test-Through $InsideX $InsideY
$outside = Test-Through $OutsideX $OutsideY
"inside=$inside outside=$outside" | Set-Content -Path "$Out.part" -Encoding ascii
Move-Item "$Out.part" $Out
