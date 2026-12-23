# Windows PowerShell runs the UI driver inside a fresh standard user's profile.
param([Parameter(Mandatory)][ValidateSet('Start','Run','Results')][string]$Phase, [switch]$CustomDirectory)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = 'C:\ProgramData\DesktopQA'
$user = 'Desktop QA'
$checks = @(
    'Standard user with a space in the profile path',
    'Public download page and Windows manifest',
    'Install verified public v0.2.2006',
    'First launch and measured 150 percent Chromium scale',
    'Desktop waits for ChatGPT and a new browser window opens',
    'Cancel and continue without AI',
    'Find StackEdit in Store',
    'Open StackEdit',
    'Enable Check anchors and open its report',
    'Clean quit',
    'Reopen without onboarding',
    'Inspect update control in About',
    'Upgrade to public v0.2.2007 and reopen',
    'Uninstall and remove program files'
)

# Only the runner renders these labels. Never relay worker errors, URLs or window text.
enum QaStep {
    InitializeProfileFolders
    LoadAutomation
    CompileWindowCapture
    ReadReleaseLinks
    DownloadInstaller
    ReadInstaller
    HashInstaller
    VerifyDigest
    RunInstaller
    InstallerExit
    LocateRegistration
    CheckProfilePath
    CheckCustomTarget
    LocateExecutable
    VerifyInstalledVersion
    LaunchWindow
    FindWelcome
    CheckWelcomeContent
    CaptureWindow
    VerifyScale
    SelectPlan
    WaitForDesktop
    WaitForBrowser
    CancelHandoff
    EnterStore
    FindStore
    OpenAppsTab
    SearchCatalog
    VerifySearch
    FindAppAction
    OpenEditor
    OpenModList
    FindModAction
    EnableMod
    ReturnToEditor
    FocusEditor
    VerifyMod
    ReopenShell
    OpenSettings
    SelectAbout
    FindUpdateAction
    ReopenUpgrade
    LocateUninstaller
    RunUninstaller
    RemoveExecutable
    RemoveDirectory
}

function Step([QaStep]$Name, [scriptblock]$Action) {
    Mark "$Name.active"
    & $Action
    Remove-Item -LiteralPath "$root\$Name.active"
}

enum Observation {
    LocalFolderInitiallyMissing
    LocalFolderInitiallyOutsideProfile
    SetupStillVisible
    ManagedCodexInstalled
    BrowserOpened
    OnboardingReturned
    UpgradeOnboardingReturned
    StoreNoResults
    EditorListed
    SettingsVisible
    DesktopProcessRemaining
    InstallerWindow
    OldVersionRemovalFailed
    InstallerBlockedByRunningApp
    InstallerTimedOut
    ProgramFileInUse
    ProgramFileAccessDenied
    ProgramFileReadableExclusively
    RuntimeStillInstalled
    UninstallerStillPresent
    UninstallRegistrationRemaining
    ModListVisible
    ModLoadError
    RemovalErrorAcknowledged
    NSISRemovalErrorExit
    UninstallingOriginalVersion
    ModEnabled
    UninstallerTimedOut
    FeedFileAbsent
    MissingFeedReported
    UpdateCurrent
    UpdateAvailable
}

function Observe([Observation]$State) { Mark "$State.observed" }

function Wait-For([scriptblock]$Probe, $Seconds = 30) {
    $end = [DateTime]::UtcNow.AddSeconds($Seconds)
    do {
        $value = & $Probe
        if ($value) { return $value }
        Start-Sleep -Milliseconds 400
    } while ([DateTime]::UtcNow -lt $end)
    throw 'Expected state was not reached'
}

if ($Phase -ne 'Run') {
    if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
        $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or (Get-CimInstance Win32_OperatingSystem).Caption -notmatch 'Server 2025') {
        throw 'Requires a manual hosted Server 2025 run'
    }
    $stage = 'Prepare runner'
    trap {
        Write-Host "::error::QA stopped at $stage"
        exit 1
    }
    if ($Phase -eq 'Start') {
        $stage = 'Configure browser privacy policies'
        New-Item -Type Directory $root | Out-Null
        Copy-Item $PSCommandPath "$root\qa.ps1"
        # Standard users cannot provision browser policies. The hosted VM is disposable.
        foreach ($policy in @('Microsoft\Edge','Google\Chrome')) {
            $path = "HKLM:\Software\Policies\$policy"
            if (!(Test-Path $path)) { New-Item $path -Force | Out-Null }
            $mode = if ($policy -like '*Edge') { 'InPrivateModeAvailability' } else { 'IncognitoModeAvailability' }
            New-ItemProperty $path $mode -PropertyType DWord -Value 2 -Force | Out-Null
            New-ItemProperty $path SavingBrowserHistoryDisabled -PropertyType DWord -Value 1 -Force | Out-Null
        }
        Write-Host 'PASS - Browser privacy policies'
        if ($env:QA_CUSTOM_DIRECTORY -eq 'true') { Write-Host 'Testing custom directory' }
        else { Write-Host 'Testing default per-user directory' }
        $stage = 'Create standard account'
        # Never pass local account material in arguments, environment variables or files.
        $key = [Security.SecureString]::new()
        try {
            foreach ($c in ('Aa1!' + [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))).ToCharArray()) {
                $key.AppendChar($c)
            }
            $account = New-LocalUser -Name $user -Password $key
            Add-LocalGroupMember -SID S-1-5-32-545 -Member $account
            $acl = Get-Acl $root
            $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($account.SID,'Modify','ContainerInherit,ObjectInherit','None','Allow'))
            Set-Acl $root $acl
            $login = [pscredential]::new("$env:COMPUTERNAME\$user",$key)
            $stage = 'Start standard account worker'
            $option = if ($env:QA_CUSTOM_DIRECTORY -eq 'true') { '-CustomDirectory' } else { '' }
            $worker = Start-Process powershell.exe -Credential $login -LoadUserProfile -WorkingDirectory $root -WindowStyle Hidden -PassThru -ArgumentList "-NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File $root\qa.ps1 Run $option"
        } finally { $key.Dispose() }
        $stage = 'Wait for pre-login evidence'
        Wait-For { $worker.HasExited -or (Test-Path "$root\ready") } 360 | Out-Null
        if (!(Test-Path "$root\ready")) { throw 'No pre-login evidence' }
        return
    }
    $stage = 'Collect worker checks'
    try {
        if (Test-Path "$root\ready") { Wait-For { Test-Path "$root\done" } 900 | Out-Null }
    } finally {
        # Only predefined labels cross the account boundary, even on failure.
        $failed = !(Test-Path "$root\done")
        for ($i = 0; $i -lt $checks.Count; $i++) {
            $state = if (Test-Path "$root\$i.pass") { 'PASS' }
                elseif (Test-Path "$root\$i.gated") { 'SKIP (requires AI)' }
                elseif (Test-Path "$root\$i.started") { $failed = $true; 'FAIL' }
                else { $failed = $true; 'NOT RUN' }
            "$state - $($checks[$i])" | Tee-Object -FilePath $env:GITHUB_STEP_SUMMARY -Append
        }
        foreach ($step in [Enum]::GetNames([QaStep])) {
            if (Test-Path "$root\$step.active") { Write-Host "FAIL - $step" }
        }
        foreach ($state in [Enum]::GetNames([Observation])) {
            if (Test-Path "$root\$state.observed") { Write-Host "Observed - $state" }
        }
        if (Test-Path "$root\retry") { Write-Warning 'Provider setup offered a retry before handoff' }
        if (Test-Path "$root\moved") { Write-Warning 'Latest differs from 0.2.2006. Used the archived public release.' }
        if (Test-Path "$root\disabled") { Write-Warning 'In-app updates disabled. Installer upgrade tested separately.' }
    }
    if ($failed) { exit 1 }
    return
}

function Mark($Name) { New-Item -Type File -Path "$root\$Name" -Force | Out-Null }
function Check($Index, [scriptblock]$Test) {
    Mark "$Index.started"
    & $Test
    Mark "$Index.pass"
}

function Wait-Installer($Process) {
    $limit = [DateTime]::UtcNow.AddMinutes(4)
    while (!$Process.WaitForExit(2000)) {
        if ([DateTime]::UtcNow -ge $limit) {
            Observe InstallerTimedOut
            throw 'Installer still running'
        }
        $Process.Refresh()
        if ($Process.MainWindowHandle -ne 0) {
            Observe InstallerWindow
            # NSIS can show an error even under /S. Acknowledge only its known failure dialog.
            $handle = [Capture]::GetLastActivePopup($Process.MainWindowHandle)
            $dialog = [Windows.Automation.AutomationElement]::FromHandle($handle)
            if ($dialog.Current.ProcessId -ne $Process.Id) { continue }
            if (Find-Control '^Failed to uninstall old application files' -InWindow $dialog) {
                Observe OldVersionRemovalFailed
                # NSIS's MB_OK error is modal even in silent mode. Close it to collect the nonzero exit.
                if ([Capture]::PostMessage($handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) {
                    Observe RemovalErrorAcknowledged
                }
                continue
            }
            if (Find-Control 'cannot be closed' -InWindow $dialog) { Observe InstallerBlockedByRunningApp }
        }
    }
    if ($Process.ExitCode -eq 2) { Observe NSISRemovalErrorExit }
    if ($Process.ExitCode -ne 0) { throw 'Installer failed' }
}

function Test-ProgramFile {
    if (![IO.File]::Exists($exe)) { return }
    try {
        $stream = [IO.File]::Open($exe, 'Open', 'Read', 'None')
        $stream.Dispose()
        Observe ProgramFileReadableExclusively
    } catch [UnauthorizedAccessException] { Observe ProgramFileAccessDenied }
      catch [IO.IOException] { if (($_.Exception.HResult -band 0xffff) -eq 32) { Observe ProgramFileInUse } }
}

function Install-Release($Version, $Digest) {
    $base = 'https://github.com/BuilderIO/agent-native-desktop-releases/releases'
    $name = "Agent-Native-$Version-x64.exe"
    $url = "$base/download/v$Version/$name"
    Step ReadReleaseLinks {
        $assets = Invoke-WebRequest -UseBasicParsing "$base/expanded_assets/v$Version"
        if ($assets.Links.href -notcontains ([uri]$url).AbsolutePath) { throw 'Missing public link' }
    }
    $file = "$root\$name"
    Step DownloadInstaller {
        curl.exe -fsSL --max-time 180 -o $file $url 2>$null
        if ($LASTEXITCODE -ne 0) { throw 'Download failed' }
    }
    $stream = Step ReadInstaller { [IO.File]::OpenRead($file) }
    try {
        $actual = Step HashInstaller {
            $sha = [Security.Cryptography.SHA256]::Create()
            try { [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
            finally { $sha.Dispose() }
        }
    } finally { $stream.Dispose() }
    Step VerifyDigest {
        if ($actual -ne $Digest) { throw 'Download failed verification' }
    }
    # Start-Process -Wait also waits for unrelated long-lived descendants of NSIS.
    if ($exe -and (Get-Process -Name Agent-Native -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })) {
        Observe DesktopProcessRemaining
        Wait-For { !(Get-Process -Name Agent-Native -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }) } | Out-Null
    }
    if ($exe) { Test-ProgramFile }
    $setup = Step RunInstaller {
        # NSIS treats everything after /D= as the directory, including spaces.
        $flags = if ($CustomDirectory) { "/S /D=$env:LOCALAPPDATA\Programs\Agent Native" } else { '/S' }
        Start-Process $file -ArgumentList $flags -PassThru
    }
    try { Step InstallerExit { Wait-Installer $setup } }
    finally { $script:installPending = !$setup.HasExited }
    # Take the location from the per-user NSIS entry. Never execute registry command text.
    $target = Step LocateRegistration {
        $entries = @(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' |
            Where-Object { $_.DisplayName -like 'Agent-Native*' -and $_.DisplayVersion -eq $Version })
        if ($entries.Count -ne 1 -or
            $entries[0].QuietUninstallString -notmatch '^"([^"]+)\\Uninstall Agent-Native\.exe" /currentuser /S$') {
            throw 'Missing per-user registration'
        }
        [IO.Path]::GetFullPath($Matches[1])
    }
    Step CheckProfilePath {
        if (!$target.StartsWith("$env:USERPROFILE\", [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Unexpected profile'
        }
    }
    if ($CustomDirectory) {
        Step CheckCustomTarget {
            if ($target -ne "$env:LOCALAPPDATA\Programs\Agent Native") { throw 'Wrong target' }
        }
    }
    Step LocateExecutable {
        $installed = "$target\Agent-Native.exe"
        if (![IO.File]::Exists($installed) -or ($exe -and $installed -ne $exe)) { throw 'Unexpected installation' }
        $script:exe = $installed
    }
    Step VerifyInstalledVersion {
        $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
        if (($info.FileMajorPart,$info.FileMinorPart,$info.FileBuildPart -join '.') -ne $Version) {
            throw 'Wrong installed version'
        }
    }
}

function Start-Desktop($Scale = '1.5') {
    Step LaunchWindow {
        $script:desktop = Start-Process $exe -ArgumentList "--force-renderer-accessibility --force-device-scale-factor=$Scale" -PassThru
        Wait-For { $desktop.Refresh(); $desktop.MainWindowHandle -ne 0 } 90 | Out-Null
        $script:window = [Windows.Automation.AutomationElement]::FromHandle($desktop.MainWindowHandle)
    }
}

function Close-Desktop {
    if (!$desktop.CloseMainWindow() -or !$desktop.WaitForExit(30000) -or $desktop.ExitCode -ne 0) { throw 'Unclean exit' }
    $script:window = $null
    $desktop.Dispose()
    $script:desktop = $null
}

function Find-Control($Pattern, $Role = '', [switch]$Scroll, $InWindow = $window) {
    $condition = [Windows.Automation.Condition]::TrueCondition
    if ($Role) {
        $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::$Role)
    }
    foreach ($item in $InWindow.FindAll([Windows.Automation.TreeScope]::Descendants,$condition)) {
        try {
            if ($item.Current.Name -notmatch $Pattern) { continue }
            if ($Scroll -and $item.Current.IsOffscreen) {
                $scrollItem = $null
                if ($item.TryGetCurrentPattern([Windows.Automation.ScrollItemPattern]::Pattern, [ref]$scrollItem)) {
                    $scrollItem.ScrollIntoView()
                }
            }
            if (!$item.Current.IsOffscreen) { return $item }
        } catch [Windows.Automation.ElementNotAvailableException] {}
    }
}

function Press-Control($Pattern, $Role = 'Button') {
    $item = Wait-For { Find-Control $Pattern $Role -Scroll }
    if (!$item.Current.IsEnabled) { throw 'Control disabled' }
    if ($Role -eq 'TabItem') {
        $item.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
        return
    }
    $action = $null
    if ($item.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$action)) {
        $action.Invoke()
    } elseif ($item.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$action)) {
        $action.Expand()
    } else {
        $item.SetFocus()
        if (!$item.Current.HasKeyboardFocus) { throw 'Button did not take focus' }
        Send-Keys '{ENTER}'
    }
}

function Send-Keys($Keys) {
    [Capture]::SetForegroundWindow($desktop.MainWindowHandle) | Out-Null
    if ([Capture]::GetForegroundWindow() -ne $desktop.MainWindowHandle) { throw 'Wrong foreground window' }
    [Windows.Forms.SendKeys]::SendWait($Keys)
}

function Save-Welcome {
    # Print only this window, before any auth action. Never sample the desktop or an error screen.
    Step CheckWelcomeContent {
        if (Find-Control 'https?://|password|token|secret|@|[A-Za-z0-9_-]{32,}') { throw 'Unexpected onboarding content' }
    }
    $bounds = $window.Current.BoundingRectangle
    $image = [Drawing.Bitmap]::new([int]$bounds.Width,[int]$bounds.Height)
    $graphics = [Drawing.Graphics]::FromImage($image)
    $dc = $graphics.GetHdc()
    try {
        if (![Capture]::PrintWindow($desktop.MainWindowHandle,$dc,2)) { throw 'Window capture failed' }
    } finally { $graphics.ReleaseHdc($dc); $graphics.Dispose() }
    try {
        $colors = @{}
        for ($y=0; $y -lt $image.Height; $y+=9) {
            for ($x=0; $x -lt $image.Width; $x+=9) { $colors[$image.GetPixel($x,$y).ToArgb()] = 1 }
        }
        if ($colors.Count -lt 12) { throw 'Blank capture' }
        $image.Save("$root\welcome.png",[Drawing.Imaging.ImageFormat]::Png)
        Mark ready
    } finally { $image.Dispose() }
}

function Browser-Windows {
    Get-Process -Name msedge,chrome,firefox -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne 0 -and $_.SessionId -eq $desktop.SessionId } |
        ForEach-Object { $_.MainWindowHandle.ToInt64() }
}

function Wait-Shell([switch]$Reopen, [switch]$Upgrade) {
    Wait-For {
        if (($Reopen -or $Upgrade) -and (Find-Control '^Continue without AI$' Button)) {
            if ($Upgrade) { Observe UpgradeOnboardingReturned } else { Observe OnboardingReturned }
            throw 'Onboarding returned'
        }
        (Find-Control '^(My Apps|Store)$' Button) -or (Find-Control '^(Discover|Apps|Installed)$' TabItem) -or
            (Find-Control '^(Browse Store|Create new app)$' Button)
    } 60 | Out-Null
}

function Test-Store {
    Check 6 {
        Step OpenAppsTab {
            if (!(Find-Control '^Apps$' TabItem)) { Press-Control '^Store$' }
            Press-Control '^Apps$' TabItem
        }
        $inputValue = Step SearchCatalog {
            # Changing tabs remounts the search field. Wait for the selected tab first.
            Wait-For {
                $apps = Find-Control '^Apps$' TabItem
                $apps -and $apps.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected
            } | Out-Null
            $search = Wait-For { Find-Control '^Search$' Edit }
            $value = $search.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
            $value.SetValue('StackEdit')
            $value
        }
        Step VerifySearch { Wait-For { $inputValue.Current.Value -eq 'StackEdit' } | Out-Null }
        Step FindAppAction {
            try { Wait-For { Find-Control '^(Get|Open) StackEdit$' Button -Scroll } | Out-Null }
            catch {
                if (Find-Control 'No results|No matches|No apps found') { Observe StoreNoResults }
                if (Find-Control 'StackEdit' Button) { Observe EditorListed }
                throw
            }
        }
    }
    Mark '7.started'
    if (Find-Control '^Get StackEdit$' Button) { Press-Control '^Get StackEdit$' }
    $gate = '^Connect AI to finish installing StackEdit$'
    Step OpenEditor {
        Wait-For {
            (Find-Control $gate) -or (Find-Control '^Open StackEdit$' Button) -or (Find-Control 'StackEdit' Document)
        } 180 | Out-Null
    }
    if (Find-Control $gate) { Mark '7.gated'; Mark '8.gated'; return }
    if (Find-Control '^Open StackEdit$' Button) { Press-Control '^Open StackEdit$' }
    Wait-For { Find-Control 'StackEdit' Document } 90 | Out-Null
    Mark '7.pass'
    Mark '8.started'
    # The editor can briefly mount behind the full-pane mod picker during first setup.
    $actions = '^(Get|Manage) (Check anchors|Paste table)$'
    Step OpenModList {
        Wait-For {
            (Find-Control $actions Button -Scroll) -or (Find-Control '^Go to app$' Button) -or
                ((Find-Control 'StackEdit' Document) -and (Find-Control '^Mods$' Button))
        } 60 | Out-Null
        if (!(Find-Control $actions Button -Scroll) -and !(Find-Control '^Go to app$' Button)) {
            Press-Control '^Mods$'
        }
    }
    Step FindModAction {
        try { Wait-For { Find-Control $actions Button -Scroll } | Out-Null }
        catch {
            if (Find-Control '^Go to app$|^Custom mods$|^Check anchors$') { Observe ModListVisible }
            if (Find-Control 'Could not load mods|^Refresh$') { Observe ModLoadError }
            throw
        }
    }
    $modGate = '^Connect AI to add mods$|^Choose an account to add .*Check anchors.*StackEdit'
    Step EnableMod {
        if (Find-Control '^Get Check anchors$' Button -Scroll) { Press-Control '^Get Check anchors$' }
        Wait-For { (Find-Control $modGate) -or (Find-Control '^Manage Check anchors$' Button -Scroll) } 90 | Out-Null
    }
    if (Find-Control $modGate) { Mark '8.gated'; return }
    Observe ModEnabled
    Step ReturnToEditor {
        if (Find-Control '^(Go to app|Close mods)$' Button -Scroll) { Press-Control '^(Go to app|Close mods)$' }
        Wait-For { Find-Control 'StackEdit' Document } | Out-Null
    }
    Step FocusEditor {
        $editor = Find-Control 'StackEdit' Document
        $editor.SetFocus()
        Send-Keys '^%k'
    }
    Step VerifyMod {
        Wait-For {
            (Find-Control '^Check anchors$') -and
                (Find-Control '^(Every local heading link has a destination|Choose a broken link to jump)')
        } | Out-Null
    }
    Mark '8.pass'
}

try {
    Check 0 {
        $env:USERPROFILE = [Environment]::GetFolderPath('UserProfile')
        $env:USERNAME = $user
        $env:HOMEDRIVE = $env:USERPROFILE.Substring(0,2)
        $env:HOMEPATH = $env:USERPROFILE.Substring(2)
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        if ($identity.Name -ne "$env:COMPUTERNAME\$user" -or
            $identity.Groups.Value -contains 'S-1-5-32-544' -or
            [Environment]::GetFolderPath('UserProfile') -notlike "*\$user") { throw 'Unexpected profile' }
    }
    # A secondary logon can start before Explorer creates the profile's known folders.
    Step InitializeProfileFolders {
        $initial = [Environment]::GetFolderPath('LocalApplicationData')
        if (!$initial) { Observe LocalFolderInitiallyMissing }
        elseif (!$initial.StartsWith("$env:USERPROFILE\", [StringComparison]::OrdinalIgnoreCase)) {
            Observe LocalFolderInitiallyOutsideProfile
        }
        $env:LOCALAPPDATA = [Environment]::GetFolderPath('LocalApplicationData', 'Create')
        $env:APPDATA = [Environment]::GetFolderPath('ApplicationData', 'Create')
        foreach ($folder in @($env:LOCALAPPDATA, $env:APPDATA)) {
            if (!$folder -or !$folder.StartsWith("$env:USERPROFILE\", [StringComparison]::OrdinalIgnoreCase)) {
                throw 'Application data outside test profile'
            }
        }
        $env:TEMP = $env:TMP = "$env:LOCALAPPDATA\Temp"
        New-Item -Type Directory -Force $env:TEMP | Out-Null
    }
    Step LoadAutomation {
        Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Windows.Forms,System.Drawing
    }
    Step CompileWindowCapture {
        Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Capture {
    [DllImport("user32.dll")] public static extern IntPtr GetLastActivePopup(IntPtr window);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
    }
    try {
        Check 1 {
            $site = 'https://www.agent-native.com'
            $page = Invoke-WebRequest -UseBasicParsing "$site/download/"
            $manifest = Invoke-RestMethod "$site/api/desktop-latest.json"
            $link = ($manifest.assets | Where-Object kind -eq 'windows-x64').url
            if (!$page.Content.Contains('id="windows"') -or !$link) { throw 'Missing Windows download' }
            if ($link -notlike '*/v0.2.2006/Agent-Native-0.2.2006-x64.exe') { Mark moved }
        }
    } catch {}
    Check 2 { Install-Release '0.2.2006' '0c9960898cdd7bbbe38ff2ad1ff5ea88e5a08f9e9562be7842cc03b4e3226c06' }
    try { Check 3 {
        Start-Desktop
        $scaled = Step FindWelcome { Wait-For { Find-Control '^ChatGPT\b' Button } 90 }
        $height = $scaled.Current.BoundingRectangle.Height
        Step CaptureWindow { Save-Welcome }
        # A registry write cannot change the runner's active Windows session DPI.
        Close-Desktop
        Start-Desktop '1'
        $normal = Wait-For { Find-Control '^ChatGPT\b' Button } 90
        $ratio = $height / $normal.Current.BoundingRectangle.Height
        Close-Desktop
        Start-Desktop
        Wait-For { Find-Control '^ChatGPT\b' Button } 90 | Out-Null
        Step VerifyScale { if ([Math]::Abs($ratio - 1.5) -gt 0.05) { throw 'Unexpected scale' } }
    } } catch { if (!$desktop -or $desktop.HasExited) { throw } }
    try {
        Check 4 {
            $before = @(Browser-Windows)
            Step SelectPlan { Press-Control '^ChatGPT\b' }
            Step WaitForDesktop {
                try { Wait-For {
                    if (Find-Control '^Try again$' Button) { Mark retry; throw 'Setup failed' }
                    Find-Control '^Complete sign-in in your browser\.$'
                } 180 | Out-Null } catch {
                    if (Find-Control '^Setting up ChatGPT') { Observe SetupStillVisible }
                    if (Test-Path "$env:USERPROFILE\.agent-native-desktop\tools\codex\active.json") { Observe ManagedCodexInstalled }
                    if (Browser-Windows | Where-Object { $_ -notin $before }) { Observe BrowserOpened }
                    throw
                }
            }
            Step WaitForBrowser { Wait-For { Browser-Windows | Where-Object { $_ -notin $before } } | Out-Null }
            if (!(Find-Control '^Complete sign-in in your browser\.$') -or !(Find-Control '^Open sign-in page$' Button)) { throw 'No longer waiting' }
        }
    } catch {}
    try {
        Check 5 {
            Step CancelHandoff { Press-Control '^(Cancel|Choose another plan|Back)$' }
            Step EnterStore { Press-Control '^(Continue without AI|Explore without AI|Browse the Store)$' }
            Step FindStore { Wait-Shell }
        }
        Test-Store
    } catch {}
    Check 9 { Close-Desktop }
    try {
        Check 10 {
            Start-Desktop
            Step ReopenShell { Wait-Shell -Reopen }
        }
    } catch {}
    try {
        Check 11 {
            if (Find-Control '^Continue without AI$' Button) {
                Press-Control '^Continue without AI$'
                Wait-Shell
            }
            Step OpenSettings { Send-Keys '^,' }
            Step SelectAbout {
                try { Press-Control '^About$' }
                catch {
                    if (Find-Control '^Settings$|^Search settings$') { Observe SettingsVisible }
                    throw
                }
            }
            $update = Step FindUpdateAction {
                Wait-For { Find-Control '^(Check for Updates|Up to Date|Download|Restart now)$' Button }
            }
            if (!(Test-Path (Join-Path (Split-Path $exe) 'resources\app-update.yml'))) { Observe FeedFileAbsent }
            if (Find-Control 'no update feed is configured') { Observe MissingFeedReported }
            if (!$update.Current.IsEnabled) { Mark disabled }
            elseif ($update.Current.Name -eq 'Check for Updates') {
                Press-Control '^Check for Updates$'
                $update = Wait-For { Find-Control '^(Up to Date|Download|Restart now|Downloading.*)$' Button }
            }
            if ($update.Current.Name -eq 'Up to Date') { Observe UpdateCurrent }
            elseif ($update.Current.Name -match '^(Download|Restart now)') { Observe UpdateAvailable }
        }
    } catch {}
    if ($desktop -and !$desktop.HasExited) { Close-Desktop }
    Check 12 {
        Install-Release '0.2.2007' 'ad45088d3fb02aae53a58e7d1dcd56568f190ca70038152a25d33cb112c5524a'
        Start-Desktop
        Step ReopenUpgrade { Wait-Shell -Upgrade }
        Close-Desktop
    }
} catch {
    # Never forward application, browser, HTTP or exception text to the runner.
} finally {
    if ($desktop -and !$desktop.HasExited) { $desktop.Kill(); $desktop.WaitForExit(10000) | Out-Null }
    if ($exe -and !$installPending) {
        try {
            Check 13 {
                if ([Diagnostics.FileVersionInfo]::GetVersionInfo($exe).FileBuildPart -eq 2006) { Observe UninstallingOriginalVersion }
                $dir = Split-Path $exe
                $uninstaller = "$dir\Uninstall Agent-Native.exe"
                Step LocateUninstaller {
                    if (![IO.File]::Exists($uninstaller)) { throw 'Missing uninstaller' }
                }
                Step RunUninstaller {
                    $remove = Start-Process $uninstaller -ArgumentList '/currentuser /S' -PassThru
                    if (!$remove.WaitForExit(90000)) { Observe UninstallerTimedOut; throw 'Uninstaller still running' }
                    if ($remove.ExitCode -ne 0) { throw 'Uninstall failed' }
                }
                # NSIS copies the uninstaller to a temporary process before removing itself.
                Step RemoveExecutable {
                    try { Wait-For { !(Test-Path $exe) } 90 | Out-Null }
                    catch {
                        Test-ProgramFile
                        if (Test-Path "$dir\resources\app.asar") { Observe RuntimeStillInstalled }
                        if (Test-Path $uninstaller) { Observe UninstallerStillPresent }
                        if (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' |
                            Where-Object { $_.DisplayName -like 'Agent-Native*' }) { Observe UninstallRegistrationRemaining }
                        throw
                    }
                }
                Step RemoveDirectory { Wait-For { !(Test-Path $dir) } 60 | Out-Null }
            }
        } catch {}
    }
    Mark done
}
