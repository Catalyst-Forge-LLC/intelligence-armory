; The double-click program. It starts the app's own Node with no console window and exits.
; The same file works in the installed folder and at the top of a drive made by "Take it".
Unicode true
Name "Intelligence Armory"
OutFile "${OUT}"
Icon "${ICON}"
RequestExecutionLevel user
SilentInstall silent
AutoCloseWindow true
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Intelligence Armory"
VIAddVersionKey "FileDescription" "Intelligence Armory"
VIAddVersionKey "CompanyName" "Catalyst Forge LLC"
VIAddVersionKey "LegalCopyright" "Catalyst Forge LLC"
VIAddVersionKey "FileVersion" "${VERSION}"

Section
  SetOutPath "$EXEDIR"
  IfFileExists "$EXEDIR\node.exe" installed
  IfFileExists "$EXEDIR\IntelligenceArmoryApp\node.exe" portable
  MessageBox MB_OK|MB_ICONEXCLAMATION "The app’s files are missing. Keep this next to the IntelligenceArmoryApp folder, or install Intelligence Armory again."
  Quit
installed:
  ExecShell "open" "$EXEDIR\node.exe" '"$EXEDIR\app\dist\main.js" app' SW_HIDE
  Quit
portable:
  ExecShell "open" "$EXEDIR\IntelligenceArmoryApp\node.exe" '"$EXEDIR\IntelligenceArmoryApp\app\dist\main.js" app --root "$EXEDIR\IntelligenceArmory"' SW_HIDE
  Quit
SectionEnd
