# Changelog

## 0.7.2

- Fixed: while connected, **Copy Path** failed in the right-click menu of a tab, for local files too (since 0.7.1).
- Fixed: in RSCode on Windows, the keyboard shortcut of **Copy Path** gave a Windows path for a remote file outside the open folders.
- Fixed: **Add Folder to Workspace** could lose the local folders of a workspace file saved elsewhere.
- Fixed: **Copy Path** now shows an error when the clipboard is busy or the server does not answer, instead of leaving or copying a wrong path.

## 0.7.1

- Fixed: while connected, **Add Folder to Workspace** browsed your machine instead of the server.
- Fixed: in RSCode on Windows, **Copy Path** and **Copy Relative Path** gave a Windows path for remote files (`\home\me` or `z:\…`).

## 0.7.0

- New in the Explorer's right-click menu, for remote files and folders: **Open in Integrated Terminal**, **Download…** and **Git: View File History**.

## 0.6.2

- New: all forwarded ports of a host share one SSH connection, instead of one each.
- New: a message offers to open the port when a program starts listening on the server.
- New in the **Ports** tab: preview in the editor, name of a port, local port, HTTP or HTTPS. Ports 443 and 8443 open with HTTPS.
- New: right-click menu in the **Ports** tab.
- New: `sshRscode.portsAttributes` sets the name, protocol and behavior of a port, a range or a command.
- New: in a remote terminal, Ctrl+click a `http://localhost:3000` address to forward the port and open it.
- Changed: ports already in use on the server when you connect are forwarded too. Those you stop stay stopped.
- Changed: the ports of other editors' servers, such as VS Code's, are no longer forwarded automatically.
- Changed: the **Ports** tab lists forwarded ports only. To forward another one, use **Add Port**.
- Fixed: a port forwarded automatically stayed forwarded after its program ended. After 20 of them, new ones were no longer forwarded.

## 0.6.1

- Fixed: in RSCode, the Explorer did not show the Git colors and letters of remote files.
- Fixed: a collapsed folder did not show that it contains changed files.

## 0.6.0

- New: **Source Control** for the Git repositories of remote folders: changes, diffs, staging, commit, push and pull. `git` runs on the server, in a trusted workspace only.

## 0.5.6

- Fixed: Ctrl+click on a relative file name did nothing in a terminal opened by a workspace task.

## 0.5.5

- New: in a remote terminal, Ctrl+click (Cmd+click on macOS) a file name to open the file, at the right line for `file:12:3`.

## 0.5.4

- New: tasks of a `.code-workspace` file run on the server. Those with `"runOn": "folderOpen"` start once connected, in a trusted workspace and with your agreement. `SSH: Run Workspace Task…` runs the others.
- New: in RSCode on Windows, the settings of a `.code-workspace` with several folders are applied.
- On Windows, RSCode no longer shows the local home folder over the names of SSH terminals.

## 0.5.3

- New: **Ports** tab next to the terminal, with a table of ports, addresses and processes. It replaces the list in the Remote Explorer.
- New: ports in use on the server (Linux) are detected. Those opened after connecting are forwarded automatically. See `sshRscode.detectPorts`.
- New: ports forwarded in a workspace come back when it is opened again, until you stop them.

## 0.5.2

- New: in RSCode on Windows, the folders of a remote workspace are real workspace folders. Drag them to change their order, which is kept.
- Files can be moved between them.

## 0.5.1

- New: when the connection drops, or a remote window is reopened without it, a dialog offers to reconnect or to return to a local window. `SSH: Reconnect` does it later.
- Fixed: a remote folder restored by RSCode could stay disconnected.

## 0.5.0

- Connecting no longer offers the server's workspaces. They are listed under their host in the Remote Explorer, next to recent folders, with the same actions.

## 0.4.2

- Fixed: WSL and container windows of other editors could be closed by mistake.
- Fixed: forwarded ports stayed open after a crash of the editor.

## 0.4.0

- While connected, New Terminal, Split, the terminal shortcut and the profile list open a terminal on the server. Local terminals stay available.
- A password already typed for the connection is reused by terminals.
- New: ports forwarded on connect, New Window on Active Host, Settings.

## 0.3.5

- Workspaces opened by RSCode itself (recent list, restored window, file created by VS Code Remote - SSH) are reopened through this extension instead of crashing.

## 0.3.4

- Fixed: opening a remote `.code-workspace` crashed RSCode. Its folders are now shown together under one remote folder.
- Fixed: the remote terminal could fail to start when a remote folder was open.
- A broken remote workspace restored at startup is closed automatically.
- Removed "Add Remote Folder to Workspace", which hit the same RSCode limitation.

## 0.3.3

- Status bar item uses the same blue as the buttons of the default themes.

## 0.3.2

- While connected, the built-in Open Folder button, menu and shortcut browse the server, as in VS Code.

## 0.3.1

- Status bar item back to the VS Code blue (#0078D4) while connected.

## 0.3.0

- Connecting no longer asks for a folder. Remote `.code-workspace` files are offered when there are some.
- Disconnecting closes the remote folder, tabs, terminals and ports, and never reconnects by itself.
- Connected icon drawn in green, new status bar color (#E8743F).

## 0.2.0

- Orange status bar item while connected, green connected hosts.
- Arrow icon for connecting in the current window, tooltips on hosts and folders.
- English and French, following the editor language.

## 0.1.0

- First version.
