# SSH Explorer for RSCode

Work on remote folders over SSH in [RSCode](https://github.com/rokartur/rscode), with nothing to install on the server.

RSCode does not currently include the remote support that Remote - SSH extensions rely on, so extensions such as Open Remote - SSH cannot connect there. This one does not need it: it uses public extension APIs only and the `ssh` program already on your machine. It should also run in VSCodium and other editors compatible with VS Code 1.90 or later.

Original code, not affiliated with RSCode or Microsoft. [Lire en français](README.fr.md)

## Features

- **Remote Explorer** view with your `~/.ssh/config` hosts, and under each one its workspaces and recent folders. Connected hosts are green.
- Open, edit, create, rename and delete remote files.
- Remote terminal, text search and port forwarding.
- Source Control for the Git repositories on the server.
- Keys, SSH agent, `ProxyJump`, `Include` and `known_hosts` are handled by `ssh` itself.
- English and French.

## Connecting and disconnecting

Connecting opens no folder. Pick one later with the usual **Open Folder** button in the Explorer: while connected, it browses the server, and so does **Add Folder to Workspace**.

`.code-workspace` files in your remote home folder (up to three levels deep) are listed under the host in the Remote Explorer, and stay there after you disconnect. **Refresh** looks for new ones while connected.

Disconnecting closes the host's folder, tabs, terminals and ports, and returns to a local window.

If the connection drops, or when a remote window is reopened without it, a dialog offers to reconnect or to return to a local window. Cancel keeps everything open: `SSH: Reconnect` restores the connection later. A silent network loss takes up to 45 seconds to detect.

## Terminals and ports

While connected, the `+` button, the Terminal menu and the shortcut open a terminal on the server. For one on your machine: `SSH: Open Local Terminal`.
The **Ports** tab, next to the terminal, lists the ports forwarded to your machine. On a Linux server, ports in use are forwarded automatically and stop being forwarded about 10 seconds after their program ends. A message offers to open those opened after connecting. Below 1024, only ports 80 and 443 are forwarded. The ports of other editors' servers, such as VS Code's, never are. To forward nothing automatically, set `sshRscode.detectPorts` to `list` or `off`. The ports you add and those you stop are remembered for each workspace. Only programs of your own account show their name, unless you connect as root.
`sshRscode.forwardOnConnect` forwards ports as soon as you connect.

Point at a forwarded port, or right-click it, to open it in the browser or in the editor, copy its address, or stop it. `…` sets its name, its local port and HTTP or HTTPS. `sshRscode.portsAttributes` does this ahead of time, by port, range or command, and says what happens when a port is forwarded automatically:

```json
"sshRscode.portsAttributes": {
  "3000": { "label": "App", "onAutoForward": "openPreview" },
  "40000-55000": { "onAutoForward": "ignore" },
  ".*": { "onAutoForward": "silent" }
}
```

All the forwarded ports of a host share one connection (`ssh -D`). While it is open, programs on your machine can reach the server's network through a random port of `127.0.0.1`, as with Remote - SSH.

In a remote terminal, Ctrl+click (Cmd+click on macOS) a file name, for example in the output of `ls`, to open the file. `file:12:3` opens at that line and column. On an address such as `http://localhost:3000`, the port is forwarded first.

## Right-click in the Explorer

- **Open in Integrated Terminal** opens a remote terminal in the folder, or in the folder of the file.
- **Download…** copies the selected files and folders to a folder of your machine. Nothing is overwritten: a name already taken gets a number. Links to folders are skipped.
- **Git: View File History** lists the last 200 commits of a file or folder, then shows what the one you pick changed. It stops where a file was renamed.

## Workspace tasks

The tasks of a `.code-workspace` file run on the server, in terminals with their name, icon and color. Those with `"runOn": "folderOpen"` start once you are connected, if the workspace is trusted. You are asked first, once per workspace and again if these tasks change. In your user settings, `task.allowAutomaticTasks` set to `on` or `off` answers for every workspace; the editor ignores it in a workspace file. For the others: `SSH: Run Workspace Task…`.

## Source Control

The repositories of the open folders, and those directly inside them, appear in the Source Control view. Click a file to compare it, stage it with `+`, then commit, pull or push with the buttons above the message. If nothing is staged, you are asked whether to commit all changes. You are also asked before committing while a file has unsaved changes, and before staging a file that still has conflict markers.

`git` runs on the server, with its configuration and credentials there, and only in a trusted workspace: a repository can run programs of its own. The view is read again when you save, when you return to the window and about every 8 seconds. It uses one more SSH connection.

## Requirements

`ssh` on your machine, and SFTP enabled on the server (the OpenSSH default). Source Control also needs Git 2.11 or later and a POSIX shell on the server.

## Files created

Nothing is installed on the server: there is no `.vscode-server` equivalent. On your machine, `ssh` adds the server fingerprint to `known_hosts`, and a temporary `rssh-…` folder handles password prompts while the editor is open.

## Limitations

- In RSCode on Windows, the folders of a `.code-workspace` can be reordered by dragging. The order is kept on your machine; the original file is not changed. Elsewhere they appear as one folder that groups them. With several folders, the file's settings are applied there too, and are read again each time you open the workspace from the original file or from the Remote Explorer.
- Tasks: only `shell` and `process` tasks of the `.code-workspace` file, not those of `tasks.json`. `${workspaceFolder}` is the only variable replaced, and problem matchers are ignored.
- Links in terminals: relative names are resolved from the current folder of the shell. In the output of a task, they are resolved from the folder of the task. This needs a Linux server and a terminal opened in a folder or by a task. Elsewhere, only full paths and `~/…` work. Inside `tmux` or after `sudo -i`, the folder of the first shell is used. `ls some/folder` lists names without their folder: they are not links.
- Language extensions and debuggers do not run on the server. Use the remote terminal.
- Source Control: no branches, stash or discarding of changes. If Git asks for a password or a key passphrase, the action fails: run it in the remote terminal. Commits from others show after a pull only. In RSCode, changed lines are not marked in the editor margin, which it does for local files only.
- The built-in Search view does not cover remote folders. Run `SSH: Search in Remote Files…`.
- Files are rewritten in place to keep permissions and links. If the connection drops during a save, save again.
- Passwords stay in memory only. They are asked again when a folder opens and reused by terminals; a key avoids this.
- On Windows, interactive authentication (one-time codes) is disabled and password sign-in is untested. Prefer a key.

## Windows opened by the editor

WSL, container and Remote - SSH windows are left alone. In RSCode, which cannot read workspaces created by VS Code Remote - SSH, their folders are reopened through this extension.

## Colors

Set `sshRscode.connectedForeground` and `statusBarItem.warningBackground` in `workbench.colorCustomizations`. The second one also applies to other status bar warnings.

## Development

    pnpm install
    pnpm run package

Tests, on Linux with Bun, in a throwaway machine: `sudo sh test/server.sh start`, then `pnpm test`.

## Contributing

Issues and pull requests are welcome on [GitHub](https://github.com/tsnaketech/rscode-ssh-explorer/issues).

- For a bug, give your editor, its version, your system and the log (`SSH: Show Log`). Remove host names and addresses first.
- Before a pull request, run `pnpm run package` and the tests. Discuss large changes in an issue first.
- Write original code only: nothing copied or decompiled from Microsoft's Remote - SSH, whose license forbids it.
- Every new text needs its French translation. [AGENTS.md](AGENTS.md) lists the project rules.

Contributions are accepted under the project license.

## License

[MIT](LICENSE)
