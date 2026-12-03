// Windows Script Host starts without a console. Wait for the worker so Task
// Scheduler can track its lifetime and restart it on a nonzero exit.
var scripts = { workflow: "run-workflow.ps1", dashboard: "serve.ps1" };
var mode = WScript.Arguments.length === 1 ? WScript.Arguments.Item(0) : "";
if (mode !== "workflow" && mode !== "dashboard") WScript.Quit(2);

var shell = new ActiveXObject("WScript.Shell");
var files = new ActiveXObject("Scripting.FileSystemObject");
var script = files.BuildPath(
  files.GetParentFolderName(WScript.ScriptFullName),
  scripts[mode],
);
var powershell = shell.ExpandEnvironmentStrings(
  "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
);
var command =
  '"' +
  powershell +
  '" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' +
  script +
  '"';
WScript.Quit(shell.Run(command, 0, true));
