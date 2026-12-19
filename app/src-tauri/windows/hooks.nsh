; PWORK NSIS installer hooks: register the Native Messaging host so the
; browser extension pairs automatically (0.1.29). Keep comments pure ASCII.
; NM manifest JSON must stay BOM-free; all content here is ASCII.
; NSIS string escapes used below: $" = literal quote, $\r$\n = CRLF.
; JSON needs doubled backslashes in "path"; tauri's bundled NSIS lacks
; StrFunc.nsh, so the doubling is done with a plain built-in loop below.

!macro NSIS_HOOK_POSTINSTALL
  ; $R0 = $INSTDIR with every \ doubled (for JSON "path" escaping)
  StrCpy $R0 ""
  StrCpy $R1 0
install_doubled_slashes_loop:
  StrCpy $R2 "$INSTDIR" 1 $R1
  StrCmp $R2 "" install_doubled_slashes_done 0
  StrCmp $R2 "\" install_doubled_slashes_slash 0
  StrCpy $R0 "$R0$R2"
  Goto install_doubled_slashes_next
install_doubled_slashes_slash:
  StrCpy $R0 "$R0\\"
install_doubled_slashes_next:
  IntOp $R1 $R1 + 1
  Goto install_doubled_slashes_loop
install_doubled_slashes_done:

  ; Put the NM host at the install root and write the manifest JSON next to it
  CopyFiles /SILENT "$INSTDIR\resources\pwork-nm-host.exe" "$INSTDIR\pwork-nm-host.exe"
  Delete "$INSTDIR\resources\pwork-nm-host.exe"
  ClearErrors
  FileOpen $0 "$INSTDIR\com.pwork.clip.json" w
  ${If} ${Errors}
    MessageBox MB_ICONEXCLAMATION "PWORK: failed to write com.pwork.clip.json in $INSTDIR"
  ${Else}
    FileWrite $0 "{$\r$\n"
    FileWrite $0 "  $\"name$\": $\"com.pwork.clip$\",$\r$\n"
    FileWrite $0 "  $\"description$\": $\"PWORK clip token channel$\",$\r$\n"
    FileWrite $0 "  $\"path$\": $\"$R0\\pwork-nm-host.exe$\",$\r$\n"
    FileWrite $0 "  $\"type$\": $\"stdio$\",$\r$\n"
    FileWrite $0 "  $\"allowed_origins$\": [$\"chrome-extension://hikfglpghelkmcmcofaagcnjgmfjhinc/$\"]$\r$\n"
    FileWrite $0 "}"
    FileClose $0
  ${EndIf}
  ; Point Chromium-based browsers at the manifest (HKCU, no elevation needed)
  WriteRegStr HKCU "Software\Google\Chrome\NativeMessagingHosts\com.pwork.clip" "" "$INSTDIR\com.pwork.clip.json"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.pwork.clip"
  Delete "$INSTDIR\com.pwork.clip.json"
  Delete "$INSTDIR\pwork-nm-host.exe"
!macroend
