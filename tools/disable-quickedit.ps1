# Turn off QuickEdit mode for this console window.
# With QuickEdit on, a stray click in the window starts a text selection and Windows pauses
# every program writing to it: the BOT freezes until you right-click (or press Esc).
$signature = @'
[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int handle);
[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr handle, out uint mode);
[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr handle, uint mode);
'@
$console = Add-Type -MemberDefinition $signature -Name ConsoleMode -Namespace McBot -PassThru
$STD_INPUT_HANDLE = -10
$ENABLE_QUICK_EDIT_MODE = 0x40
$ENABLE_EXTENDED_FLAGS = 0x80
$handle = $console::GetStdHandle($STD_INPUT_HANDLE)
$mode = [uint32]0
if ($console::GetConsoleMode($handle, [ref]$mode)) {
    $newMode = ($mode -band (-bnot $ENABLE_QUICK_EDIT_MODE)) -bor $ENABLE_EXTENDED_FLAGS
    [void]$console::SetConsoleMode($handle, [uint32]$newMode)
}
