Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Crate"
Name "Crate"
OutFile "${OUT}"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\Crate"
SetCompressor /SOLID lzma
SetCompressorDictSize 64
BrandingText "Crate ${VER} Early Beta"
VIProductVersion "${VER}.0"
VIAddVersionKey "ProductName" "Crate"
VIAddVersionKey "FileDescription" "Crate Setup"
VIAddVersionKey "FileVersion" "${VER}"
VIAddVersionKey "ProductVersion" "${VER}"
VIAddVersionKey "LegalCopyright" ""

!define MUI_ICON "${STAGE}\resources\app\crate.ico"
!define MUI_UNICON "${STAGE}\resources\app\crate.ico"
!define MUI_WELCOMEPAGE_TITLE "Install Crate"
!define MUI_WELCOMEPAGE_TEXT "This puts Crate on your PC, with a shortcut on your desktop and in the Start menu.$\r$\n$\r$\nIf Crate is open, close it first."
!define MUI_FINISHPAGE_TITLE "Crate is ready"
!define MUI_FINISHPAGE_TEXT "You can open it from your desktop or the Start menu."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Crate.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open Crate now"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

; Windows won't let go of Crate.exe while it runs, so that tells us if it's open
!macro WAITCLOSED
  ${DoWhile} ${FileExists} "$INSTDIR\Crate.exe"
    ClearErrors
    FileOpen $0 "$INSTDIR\Crate.exe" a
    ${IfNot} ${Errors}
      FileClose $0
      ${ExitDo}
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONINFORMATION "Crate is still open. Close it, then choose Retry." /SD IDCANCEL IDRETRY +3
    SetErrorLevel 2
    Quit
  ${Loop}
!macroend

Section
  !insertmacro WAITCLOSED
  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall Crate.exe"
  CreateShortCut "$DESKTOP\Crate.lnk" "$INSTDIR\Crate.exe"
  CreateShortCut "$SMPROGRAMS\Crate.lnk" "$INSTDIR\Crate.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "Crate"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VER}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Crate.exe"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall Crate.exe"'
  WriteRegDWORD HKCU "${KEY}" "EstimatedSize" ${KB}
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  !insertmacro WAITCLOSED
  !include "${LIST}" ; removes only the files this setup added
  Delete "$INSTDIR\Uninstall Crate.exe"
  RMDir "$INSTDIR"
  Delete "$DESKTOP\Crate.lnk"
  Delete "$SMPROGRAMS\Crate.lnk"
  DeleteRegKey HKCU "${KEY}"
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete your playlists, likes, accounts and settings? This can't be undone." /SD IDNO IDNO +2
  RMDir /r "$APPDATA\Crate"
SectionEnd
