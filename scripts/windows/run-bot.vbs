Option Explicit

' Hidden launcher used by the Task Scheduler job. It waits for run-bot.cmd so
' the scheduled task stays "Running" for the whole bot lifetime and its exit
' code can trigger the task's restart-on-failure policy.

Dim fso, shell, scriptDir, root, cmd, rc
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
root = fso.GetParentFolderName(fso.GetParentFolderName(scriptDir))

cmd = "cmd.exe /c """ & root & "\scripts\windows\run-bot.cmd"""
shell.CurrentDirectory = root

On Error Resume Next
rc = shell.Run(cmd, 0, True)
If Err.Number <> 0 Then
  WScript.Quit 1
End If
WScript.Quit rc
