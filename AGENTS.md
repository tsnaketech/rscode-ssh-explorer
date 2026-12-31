# SSH Explorer for RSCode: rules for coding agents

VS Code compatible extension. It runs the system `ssh` and speaks SFTP; nothing is installed on the server. RSCode is the priority target, and it has no remote support.

## Commands

Use `pnpm`, never `npm`.

- `pnpm install`
- `pnpm run build`: type check, then bundle to `dist/extension.js`
- `pnpm run package`: build, then `rscode-ssh-explorer.vsix`
- `pnpm test`: needs Linux, Bun, Git and the server started by `sudo sh test/server.sh start`. That script creates an account with a public password: run it only in a throwaway container or machine.

## Code

- `src/extension.ts`: views, commands, status bar, terminals, ports
- `src/connection.ts`: one `ssh -s sftp` per host, remote commands, passwords in memory
- `src/sftp.ts`: SFTP v3 client
- `src/tunnel.ts`: one `ssh -D` per host, which carries every forwarded port
- `src/ports.ts`: ports in use on the server, settings by port; `src/portsView.ts`: the Ports tab (webview, server text through `textContent` only; its menu and inputs are drawn in the page, because RSCode hides a webview under any editor menu or input)
- `src/provider.ts`: file system for `rssh://`
- `src/links.ts`: file names in remote terminals (Ctrl+click), current folder of the shell
- `src/copy.ts`: items and remote addresses behind Copy Path
- `src/download.ts`: copies remote files and folders to the local disk, never over an existing file
- `src/git.ts`: Git on the server through one open shell per host; `src/scm.ts`: the Source Control view
- `src/tasks.ts`: tasks of a `.code-workspace` file, turned into remote commands
- `src/workspace.ts`: `.code-workspace` files and windows RSCode cannot read
- `src/askpass.ts`: password and fingerprint prompts
- `src/config.ts`: hosts from `~/.ssh/config`, quoting

Network modules must not import `vscode`, so that they can be tested without an editor. Comments are in French.

## Rules

- Original code only. Never open or copy the compiled code of Microsoft's Remote - SSH.
- Public extension APIs only, no `enabledApiProposals`. No runtime dependency.
- English text is the key in `t('…')`; its French translation goes in `l10n/bundle.l10n.fr.json`. Manifest texts go in both `package.nls.json` and `package.nls.fr.json`.
- Host names go through `destination()`, text sent to the remote shell through `shq()`.
- Git runs only in a trusted workspace, never waits for input, and always gets explicit paths for `add` and `reset` (a bare `reset` drops a merge in progress).
- Passwords never reach the disk or the log. On Windows, keep `KbdInteractiveAuthentication=no`: the prompt helper is a `.cmd` and must not receive text chosen by the server.
- Never touch WSL, container or Remote - SSH windows of other editors (`planWindow`).
- Never pass a remote `.code-workspace` to `vscode.openFolder`, and never add a second plain `rssh://` folder: RSCode crashes. Use `rootsFile` (drive-letter roots, RSCode on Windows) or `virtualPath`.
- Connecting opens and offers nothing, except the server's ports (not those of other editors' servers, nor those the user stopped) and, in a trusted workspace and after asking once, its `folderOpen` tasks. Disconnecting never reconnects by itself. A lost connection asks: reconnect or return to local (`offer`).
