; Fluxon's installer, beyond electron-builder's own (picked up as buildResources/installer.nsh).
;
; `fluxon` on the PATH (2026-11-30): the installed app carries a command line, an MCP
; server and the window (scripts/bin/fluxon.cmd, put in resources\bin), as Keylo does.
; Installing adds that folder to the user's PATH, once; uninstalling takes it off again.
; The user PATH only, so no admin rights.
;
; HOW
;   PowerShell edits the list, because NSIS has no list operations; `$$` is a PowerShell
;   `$` that NSIS leaves alone. It writes HKCU\Environment's Path directly, as
;   REG_EXPAND_SZ and with any %VARIABLE% in it left unexpanded. Never through
;   [Environment]::SetEnvironmentVariable: that broadcasts the change and waits for every
;   window to answer, and one that doesn't hangs it for good (seen 2026-11-30, testing
;   this). The broadcast is FLUXON_ANNOUNCE_PATH's, which skips hung windows. A terminal
;   opened afterwards sees the new PATH.

!include "WinMessages.nsh"

!define FLUXON_PATH_EDIT "$$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment'); $$p = [string]$$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames'); $$d = '$INSTDIR\resources\bin'; $$e = @(($$p -split ';') | Where-Object { $$_ -and $$_.TrimEnd('\') -ne $$d.TrimEnd('\') })"

; Tells open windows (Explorer, above all) that the environment changed, so a terminal
; started from them sees the new PATH. SMTO_ABORTIFHUNG skips a window that isn't
; answering at once, and the rest get 200 ms each: a running Android emulator owns ~150
; hidden windows that never answer, and NSIS's own `SendMessage /TIMEOUT=5000` waited 5 s
; on every one, holding the installer up for some 13 minutes (2026-11-30).
!macro FLUXON_ANNOUNCE_PATH
  System::Call 'user32::SendMessageTimeoutW(p ${HWND_BROADCAST}, i ${WM_SETTINGCHANGE}, p 0, w "Environment", i 0x0002, i 200, *p .r0)'
!macroend

!macro customInstall
  nsExec::ExecToLog `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "${FLUXON_PATH_EDIT}; $$k.SetValue('Path', (($$e + $$d) -join ';'), 'ExpandString'); $$k.Close()"`
  !insertmacro FLUXON_ANNOUNCE_PATH
!macroend

!macro customUnInstall
  nsExec::ExecToLog `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "${FLUXON_PATH_EDIT}; $$k.SetValue('Path', ($$e -join ';'), 'ExpandString'); $$k.Close()"`
  !insertmacro FLUXON_ANNOUNCE_PATH
!macroend
