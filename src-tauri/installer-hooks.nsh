; XANAX Cinema NSIS hooks (referenced from tauri.conf.json bundle.windows.nsis.installerHooks).
; Goal: standard Windows uninstall always succeeds cleanly — no
; "file in use" failures from a running app/tray instance or from
; the TorrServer process the app started itself.

!macro NSIS_HOOK_PREUNINSTALL
    ; App + its auto-started TorrServer must die before files are
    ; removed, otherwise the uninstaller fails on locked files.
    ; The Tauri binary is xanax-cinema.exe; older manual copies used
    ; the product name — kill both spellings.
    nsExec::ExecToLog 'taskkill /F /IM "xanax-cinema.exe"'
    nsExec::ExecToLog 'taskkill /F /IM "XANAX Cinema.exe"'
    nsExec::ExecToLog 'taskkill /F /IM TorrServer.exe'
!macroend

!macro NSIS_HOOK_PREINSTALL
    ; Reinstall/update over a running instance (incl. tray): stop it
    ; first so the new binaries can replace the old ones.
    nsExec::ExecToLog 'taskkill /F /IM "xanax-cinema.exe"'
    nsExec::ExecToLog 'taskkill /F /IM "XANAX Cinema.exe"'
    nsExec::ExecToLog 'taskkill /F /IM TorrServer.exe'
!macroend
