; KILLJOY Free installer hooks (Tauri 2 NSIS, bundle.windows.nsis.installerHooks).
; The installer runs per-machine (elevated), so it can register the agent service.

!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Installing the KILLJOY lock service..."
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\agent\install-agent.ps1" -Source "$INSTDIR\agent"'
  Pop $0
  StrCmp $0 "0" +2
    MessageBox MB_ICONEXCLAMATION "The KILLJOY lock service didn't start (code $0). Reinstall, or contact support."
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\agent\install-agent.ps1" -Source "$INSTDIR\agent" -Uninstall'
  Pop $0
  StrCmp $0 "0" +3
    MessageBox MB_ICONSTOP "KILLJOY is locked right now. You can uninstall after the day reset."
    Abort
!macroend
