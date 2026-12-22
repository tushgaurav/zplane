; Included by the Windows installer (nsis.include in electron-builder.yml).
;
; Lists Zplane under "Open with" for models and G-code without making it their default app.
; Windows offers an app for a file type through the ProgIDs named under the extension's
; OpenWithProgids key, while the extension's own default value picks the default app.
; Electron Builder's file associations set both, so they are used for .zplane only.
; SHELL_CONTEXT is HKCU for this per-user installer.

!macro zplaneOpenWith EXT PROGID DESCRIPTION
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}" "" "${DESCRIPTION}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}\DefaultIcon" "" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}\shell\open\command" "" '"$appExe" "%1"'
  WriteRegNone SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids" "${PROGID}"
!macroend

!macro zplaneRemoveOpenWith EXT PROGID
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids" "${PROGID}"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\${PROGID}"
!macroend

!macro customInstall
  !insertmacro zplaneOpenWith "stl" "Zplane.stl" "STL Model"
  !insertmacro zplaneOpenWith "3mf" "Zplane.3mf" "3MF Model"
  !insertmacro zplaneOpenWith "obj" "Zplane.obj" "OBJ Model"
  !insertmacro zplaneOpenWith "gcode" "Zplane.gcode" "G-code"
  !insertmacro zplaneOpenWith "gco" "Zplane.gcode" "G-code"
  !insertmacro zplaneOpenWith "g" "Zplane.gcode" "G-code"
  ; Tells Explorer the associations changed so the menu is right without signing out.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
  !insertmacro zplaneRemoveOpenWith "stl" "Zplane.stl"
  !insertmacro zplaneRemoveOpenWith "3mf" "Zplane.3mf"
  !insertmacro zplaneRemoveOpenWith "obj" "Zplane.obj"
  ; The three G-code extensions share one ProgID. Its key goes with the last of them.
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.gco\OpenWithProgids" "Zplane.gcode"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.g\OpenWithProgids" "Zplane.gcode"
  !insertmacro zplaneRemoveOpenWith "gcode" "Zplane.gcode"
!macroend
