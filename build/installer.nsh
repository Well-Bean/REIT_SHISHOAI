; Windows のインストーラに足す手順（electron-builder.yml の nsis.include）。
; 専用モードの入口の印（FR-40、D-70④）：このインストーラのファイルの名前を、アプリの横に残す。読み取りは apps/desktop/src/entry-mark.ts
!macro customInstall
  Push $0
  ClearErrors
  FileOpen $0 "$INSTDIR\resources\entry.txt" w
  IfErrors +3
  FileWrite $0 "$EXEFILE"
  FileClose $0
  ClearErrors
  Pop $0
!macroend

; アンインストールのときに、インストーラの写し（%LOCALAPPDATA%\shishoai-updater\installer.exe、約114MB）も消す。
; electron-builder が自動更新のために残すもので、SHISHOAI は自動更新をしない（F-UPD-02）ので使わない。
; 消すのはその1つと、空になったフォルダだけ。会話・設定・資格情報には触れない。新しい版への入れ替え（isUpdated）では消さない
!macro customUnInstall
  ${ifNot} ${isUpdated}
    !searchparse "${APP_INSTALLER_STORE_FILE}" "" SHISHOAI_INSTALLER_CACHE "\"
    ; 写しは、全員用に入れたときも、入れた人の場所に置かれる
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}
    Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
    RMDir "$LOCALAPPDATA\${SHISHOAI_INSTALLER_CACHE}"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
    ClearErrors
  ${endIf}
!macroend
