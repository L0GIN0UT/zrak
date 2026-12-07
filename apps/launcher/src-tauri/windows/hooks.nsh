; Zrak: extra steps of the NSIS uninstaller (the bundler's hook points; see docs/release.md).
;
; What the standard uninstaller already does, per the generated script: stops the running program
; (Restart Manager, with a question unless the uninstall is silent), removes the "Zrak" value from
; HKCU\...\Run (not when updating) and removes %APPDATA%\dev.zrak.app only when the user ticks
; "Delete the application data".

!macro NSIS_HOOK_PREUNINSTALL
  ; Ask the running copy to quit the normal way first: its exit handler puts the wallpaper windows
  ; back, and its WebView and ffmpeg child processes end with it. The standard check that follows
  ; still stops anything that did not listen (an older build, a hung program).
  ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --quit-running' $0
    ; The early start is a task of the Windows scheduler: the program removes its own.
    ${If} $UpdateMode <> 1
      ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --remove-autostart' $0
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Task Manager keeps its own on/off byte for a startup entry; leave nothing of ours behind.
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${PRODUCTNAME}"
  ${EndIf}
!macroend
