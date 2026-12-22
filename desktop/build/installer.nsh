; Removes the "Whole laptop" service together with the app. Updates leave it alone.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ${if} ${FileExists} "$PROGRAMFILES64\Node Connect Engine\node-connect-engine.exe"
      ExecShellWait "runas" "$PROGRAMFILES64\Node Connect Engine\node-connect-engine.exe" "uninstall" SW_HIDE
    ${endIf}
  ${endIf}
!macroend
