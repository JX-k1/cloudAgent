#define MyAppName "JxAgent 小助手"
#ifndef MyAppVersion
  #define MyAppVersion "0.0.0"
#endif
#ifndef MyPayload
  #define MyPayload "..\dist\payload"
#endif
#ifndef MyOutputDir
  #define MyOutputDir "..\dist"
#endif
#ifndef MyIcon
  #define MyIcon "jxagent.ico"
#endif

[Setup]
AppId={{8E6F0C2A-7B1D-4A6B-9E2C-3F5D7A9B1C4E}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher=JxAgent
DefaultDirName={localappdata}\JxAgent\KiCadConnector
DefaultGroupName=JxAgent
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir={#MyOutputDir}
OutputBaseFilename=JxAgent-Setup-{#MyAppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
VersionInfoVersion={#MyAppVersion}

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "快捷方式："
Name: "startup"; Description: "开机自动启动小助手"; GroupDescription: "启动："; Flags: unchecked

[Files]
Source: "{#MyPayload}\*"; DestDir: "{app}\versions\{#MyAppVersion}"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#MyPayload}\启动小助手.cmd"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#MyPayload}\jxagent-kicad.cmd"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#MyIcon}"; DestDir: "{app}"; DestName: "jxagent.ico"; Flags: ignoreversion

[Icons]
Name: "{group}\JxAgent 小助手"; Filename: "{app}\启动小助手.cmd"; IconFilename: "{app}\jxagent.ico"; WorkingDir: "{app}"
Name: "{group}\卸载 JxAgent 小助手"; Filename: "{uninstallexe}"
Name: "{autodesktop}\JxAgent 小助手"; Filename: "{app}\启动小助手.cmd"; IconFilename: "{app}\jxagent.ico"; WorkingDir: "{app}"; Tasks: desktopicon
Name: "{userstartup}\JxAgent 小助手"; Filename: "{app}\启动小助手.cmd"; WorkingDir: "{app}"; Tasks: startup

[Run]
Filename: "{app}\启动小助手.cmd"; Description: "立即启动小助手"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Code]
procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    SaveStringToFile(ExpandConstant('{app}\current.txt'), '{#MyAppVersion}', False);
  end;
end;
