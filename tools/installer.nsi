; Charles installer: installs for the current user, no admin needed.
Unicode true
SetCompressor /SOLID lzma
RequestExecutionLevel user
!include "MUI2.nsh"
Name "Charles"
OutFile "..\dist\Charles-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\Charles"
!define MUI_ICON "..\dist\.icon-ico\icon.ico"
!define MUI_UNICON "..\dist\.icon-ico\icon.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\Charles.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start Charles now"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Charles"

Section "Install"
  nsExec::Exec 'taskkill /IM Charles.exe /F'
  SetOutPath "$INSTDIR"
  File /r "..\dist\win-unpacked\*.*"
  WriteUninstaller "$INSTDIR\Uninstall Charles.exe"
  CreateShortCut "$DESKTOP\Charles.lnk" "$INSTDIR\Charles.exe"
  CreateShortCut "$SMPROGRAMS\Charles.lnk" "$INSTDIR\Charles.exe"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "Charles"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\Charles.exe"
  WriteRegStr HKCU "${UNKEY}" "Publisher" "Charles"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "1.3.2"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall Charles.exe"'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /IM Charles.exe /F'
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.charles.assistant"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Charles"
  Delete "$DESKTOP\Charles.lnk"
  Delete "$SMPROGRAMS\Charles.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNKEY}"
SectionEnd
