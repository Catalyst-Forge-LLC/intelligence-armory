; Installs for the current person, with no administrator prompt.
; Removing the app never touches an armory: models, books and maps are the person's own files.
Unicode true
SetCompressor /SOLID lzma
!include "MUI2.nsh"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\IntelligenceArmory"

Name "Intelligence Armory"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Intelligence Armory"
RequestExecutionLevel user
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Intelligence Armory"
VIAddVersionKey "FileDescription" "Intelligence Armory setup"
VIAddVersionKey "CompanyName" "Catalyst Forge LLC"
VIAddVersionKey "LegalCopyright" "Catalyst Forge LLC"
VIAddVersionKey "FileVersion" "${VERSION}"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_WELCOMEPAGE_TITLE "Intelligence Armory"
!define MUI_WELCOMEPAGE_TEXT "Keep AI models, a library and maps on a drive you own, and use them with the internet off.$\r$\n$\r$\nThis installs the app. You choose what to download after it opens."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Intelligence Armory.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open Intelligence Armory"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

; The app keeps running for a few minutes after its window closes. Only the copy in this folder is stopped.
; A download picks up where it left off.
!macro CloseApp un
Function ${un}CloseApp
  IfFileExists "$INSTDIR\node.exe" 0 done
  nsExec::Exec `powershell.exe -NoProfile -NonInteractive -Command "Get-Process node -ErrorAction SilentlyContinue | Where-Object { $$_.Path -eq '$INSTDIR\node.exe' } | Stop-Process -Force"`
  Pop $0
  StrCpy $1 0
check:
  ClearErrors
  FileOpen $0 "$INSTDIR\node.exe" a
  IfErrors 0 free
  IntOp $1 $1 + 1
  Sleep 500
  IntCmp $1 10 0 check 0
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Intelligence Armory is still running. Close its window, then choose Retry." /SD IDCANCEL IDRETRY again
  Abort
again:
  StrCpy $1 0
  Goto check
free:
  FileClose $0
done:
FunctionEnd
!macroend
!insertmacro CloseApp ""
!insertmacro CloseApp "un."

Section
  Call CloseApp
  ; A previous version's pages have names this one does not, so clear them out.
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\web"
  SetOutPath "$INSTDIR"
  ClearErrors
  File /r "${APP}\*"
  IfErrors 0 +3
    MessageBox MB_OK|MB_ICONEXCLAMATION "Some files are in use. Close Intelligence Armory and run setup again."
    Abort
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortCut "$SMPROGRAMS\Intelligence Armory.lnk" "$INSTDIR\Intelligence Armory.exe"
  CreateShortCut "$DESKTOP\Intelligence Armory.lnk" "$INSTDIR\Intelligence Armory.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "Intelligence Armory"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "Publisher" "Catalyst Forge LLC"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Intelligence Armory.exe"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${KEY}" "URLInfoAbout" "https://intelligencearmory.com"
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  SectionGetSize 0 $0
  WriteRegDWORD HKCU "${KEY}" "EstimatedSize" $0
SectionEnd

Section "Uninstall"
  Call un.CloseApp
  ; Named parts only. Anything else someone kept in this folder stays.
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\web"
  Delete "$INSTDIR\node.exe"
  Delete "$INSTDIR\Intelligence Armory.exe"
  Delete "$INSTDIR\LICENSE.txt"
  Delete "$INSTDIR\NODE-LICENSE.txt"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\Intelligence Armory.lnk"
  Delete "$DESKTOP\Intelligence Armory.lnk"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
