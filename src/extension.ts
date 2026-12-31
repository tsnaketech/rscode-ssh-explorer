import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Askpass } from './askpass';
import { decodeHost, defaultConfig, destination, encodeHost, readHosts, shq, type Host } from './config';
import { Pool, sshArgs, type Settings } from './connection';
import { download } from './download';
import { setTranslator, t } from './i18n';
import { fileLinks, markShell, shellCwd, shellPid, type FileLink } from './links';
import { readTasks, taskCommand, type Run } from './tasks';
import { findWorkspaces, named, parseVirtual, planWindow, rootPath, rootsFile, virtualList, virtualPath } from './workspace';
import { editorServer, localUrls, parsePort, portAttributes, PORTS_SCRIPT, portsReader, servedBy, type Listening } from './ports';
import { PortsView, type Action, type Row } from './portsView';
import { hostOf, Provider, SCHEME, toUri } from './provider';
import { Scm } from './scm';
import { freePort, Tunnels, type Link } from './tunnel';

/** Consigne pour la fenêtre suivante : se connecter à `host`, ou rester en local s'il est vide. */
interface Pending { host: string; at: number }
interface Recent { host: string; path: string }
/** Port redirigé dans ce workspace, à rétablir à la prochaine connexion. */
interface Saved { host: string; local: number; target: string; auto: boolean; label?: string; https?: boolean }
interface Forward extends Saved { link: Link }
type Node = { k: 'host'; host: Host } | { k: 'recent'; r: Recent } | { k: 'workspace'; host: string; file: string };

const rscode = /rs\s?code/i.test(vscode.env.appName);

export function activate(ctx: vscode.ExtensionContext) {
  setTranslator((m, ...a) => vscode.l10n.t(m, ...a));
  const out = vscode.window.createOutputChannel('SSH Explorer');
  const cfg = () => vscode.workspace.getConfiguration('sshRscode');
  const settings = (): Settings => ({ sshPath: cfg().get('sshPath') || 'ssh', configFile: cfg().get<string>('configFile') || undefined, timeout: cfg().get('connectTimeout') || 15 });
  const configFile = () => settings().configFile ?? defaultConfig();
  const hosts = () => readHosts(configFile());
  const changed = new vscode.EventEmitter<Node | undefined>();
  const forwards: Forward[] = [];
  /** Ports en écoute sur chaque hôte, et ceux à ne pas rediriger seul : arrêtés à la main, ou en échec. */
  const listening = new Map<string, Listening[]>(), skip = new Map<string, Set<number>>(), watchers = new Map<string, ChildProcess>();
  const saved = () => ctx.workspaceState.get<Saved[]>('forwards', []);
  const save = (f: Saved, on: boolean) => ctx.workspaceState.update('forwards', [...saved().filter(x => x.host !== f.host || x.target !== f.target), ...(on ? [{ host: f.host, local: f.local, target: f.target, auto: f.auto, label: f.label, https: f.https }] : [])]);
  /** Ports arrêtés à la main dans ce workspace : ils ne reviennent pas à la connexion suivante. */
  const stopped = (host: string) => ctx.workspaceState.get<Record<string, number[]>>('stoppedPorts', {})[host] ?? [];
  const setStopped = async (host: string, port: number, on: boolean) => {
    const known = skip.get(host);
    if (on) known?.add(port); else known?.delete(port);
    if (on !== stopped(host).includes(port)) await ctx.workspaceState.update('stoppedPorts', { ...ctx.workspaceState.get('stoppedPorts', {}), [host]: [...stopped(host).filter(p => p !== port), ...(on ? [port] : [])] });
  };
  /** Redirections lancées sans qu'on les demande : une à la fois, sans message en cas d'échec. */
  let queue: Promise<unknown> = Promise.resolve();
  const later = (f: () => Promise<unknown> | undefined) => { queue = queue.then(f).then(() => {}, e => out.appendLine(String(e))); };
  const askpass = new Askpass();
  askpass.ready.catch(e => out.appendLine(t('Password prompts unavailable: {0}', String(e))));

  const pool = new Pool({
    askpass, settings,
    log: s => out.appendLine(s),
    changed: () => { changed.fire(undefined); decorate.fire(undefined); status(); },
    lost: (host, e) => { if (host === currentHost()) offer(host, e).catch(fail); },
    ask: async (host, prompt, hint) => {
      if (/\(yes\/no/i.test(prompt)) {
        const ok = await vscode.window.showWarningMessage(t('First connection to "{0}"', host), { modal: true, detail: prompt.replace(/\s*Are you sure[\s\S]*$/i, '') + '\n\n' + t('Only accept if this fingerprint really belongs to your server.') }, t('Trust'));
        return ok ? 'yes' : 'no';
      }
      if (hint === 'none') { void vscode.window.showInformationMessage(prompt); return ''; }
      if (hint === 'confirm') return (await vscode.window.showWarningMessage(prompt, { modal: true }, t('Allow'))) ? 'yes' : undefined;
      return vscode.window.showInputBox({ title: `SSH: ${host}`, prompt, password: true, ignoreFocusOut: true });
    },
  });

  const provider = new Provider(pool);
  const scm = new Scm(pool, provider, s => out.appendLine(s), rscode);
  const scanGit = () => scm.scan().catch(e => out.appendLine(`Git : ${e instanceof Error ? e.message : e}`));
  const recents = () => ctx.globalState.get<Recent[]>('recents', []);
  const setRecents = async (r: Recent[]) => { await ctx.globalState.update('recents', r); changed.fire(undefined); };
  /** Fichiers .code-workspace trouvés sur chaque hôte à la dernière connexion. */
  const workspaces = () => ctx.globalState.get<Record<string, string[]>>('workspaces', {});
  const link = (host: string) => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t('Connecting to {0}…', host) }, () => pool.get(host, true));
  const fail = (e: unknown) => {
    const m = e instanceof Error ? e.message : String(e);
    out.appendLine(m);
    void vscode.window.showErrorMessage(`SSH: ${m.split('\n').filter(l => !/^(Warning|\*\*)/.test(l)).slice(-3).join(' ')}`, t('Show Log')).then(a => a && out.show());
  };

  // --- Barre d'état -------------------------------------------------------
  const bar = vscode.window.createStatusBarItem('sshRscode.status', vscode.StatusBarAlignment.Left, 10000);
  bar.name = 'SSH'; bar.command = 'sshRscode.menu';
  const currentUri = () => {
    const active = vscode.window.activeTextEditor?.document.uri;
    if (active?.scheme === SCHEME) return vscode.workspace.getWorkspaceFolder(active)?.uri ?? active.with({ path: path.posix.dirname(active.path) });
    return vscode.workspace.workspaceFolders?.find(f => f.uri.scheme === SCHEME)?.uri;
  };
  /** Hôte auquel la fenêtre est reliée sans dossier ouvert. */
  let session: string | undefined;
  const currentHost = () => { const u = currentUri(); return u ? hostOf(u) : session; };
  /**
   * Fenêtre distante : les commandes « Open Folder » et « New Terminal » de l'éditeur (boutons, menus,
   * raccourcis) agissent sur le serveur au lieu de l'ordinateur local.
   */
  const overrides = new Map<string, vscode.Disposable>();
  const remoteCommands: Record<string, (...args: any[]) => unknown> = {
    'workbench.action.files.openFolder': () => browse(),
    'workbench.action.files.openFileFolder': () => browse(),
    addRootFolder: addFolder, // menus Fichier et clic droit
    'workbench.action.addRootFolder': addFolder, // palette
    copyFilePath: (u, all) => copyPath(false, u, all),
    copyRelativeFilePath: (u, all) => copyPath(true, u, all),
    'workbench.action.files.copyPathOfActiveFile': () => { const u = (vscode.window.tabGroups.activeTabGroup.activeTab?.input as { uri?: vscode.Uri } | undefined)?.uri; return u && copyPath(false, u); },
    'workbench.action.terminal.new': () => terminal(),
    'workbench.action.terminal.split': () => terminal(undefined, 'split'),
    'workbench.action.createTerminalEditor': () => terminal(undefined, 'editor'),
    'workbench.action.terminal.toggleTerminal': () => ([...terminals.values()].includes(currentHost()!) ? builtin('workbench.action.terminal.toggleTerminal') : terminal()),
    'workbench.action.terminal.newWithProfile': pickTerminal,
  };
  const override = (id: string) => overrides.set(id, vscode.commands.registerCommand(id, async (...a) => { try { await remoteCommands[id](...a); } catch (e) { fail(e); } }));
  /** Exécute la commande d'origine de l'éditeur, sans notre remplacement. */
  async function builtin(id: string) {
    const had = overrides.get(id);
    had?.dispose(); overrides.delete(id);
    try { await vscode.commands.executeCommand(id); }
    finally { if (had && currentHost() && !overrides.has(id)) override(id); }
  }
  function remoteMode(on: boolean) {
    if (on === overrides.size > 0) return;
    if (on) Object.keys(remoteCommands).forEach(override);
    else { overrides.forEach(d => d.dispose()); overrides.clear(); }
  }
  const autoPorts = new Set<string>();
  function status() {
    const h = currentHost(), on = !!h && pool.connected(h);
    bar.text = !h ? '$(remote) SSH' : `$(remote) ${on ? `SSH: ${h}` : t('SSH: {0} (disconnected)', h)}`;
    // L'API n'accepte que deux fonds ; le manifeste donne à celui-ci le bleu des boutons du thème.
    bar.backgroundColor = on ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    remoteMode(!!h);
    if (on && !autoPorts.has(h)) {
      autoPorts.add(h);
      watchPorts(h).catch(fail);
      autoTasks(h).catch(fail);
      void scanGit();
      for (const x of cfg().get<unknown[]>('forwardOnConnect', [])) {
        const p = parsePort(String(x));
        if (p && forwards.some(f => f.host === h && f.local === p.local)) continue; // a survécu à la coupure
        if (p) startForward(h, p, { quiet: true, keep: false }).catch(fail); else fail(new Error(t('Invalid port in settings: {0}', String(x))));
      }
      // Ceux redirigés à la main dans ce workspace. watchPorts s'occupe des autres.
      const fixed = cfg().get<unknown[]>('forwardOnConnect', []).map(x => parsePort(String(x))?.target);
      for (const s of saved()) if (s.host === h && !s.auto && !fixed.includes(s.target)) later(async () => {
        if (pool.connected(h) && !forwards.some(f => f.host === h && f.target === s.target)) await startForward(h, await place({ ...s, fixed: false }), { quiet: true, keep: false, background: true });
      });
    }
    bar.tooltip = !h ? t('Open the SSH menu') : on ? t('Connected to {0}. Click for the SSH menu.', h) : t('Disconnected from {0}. Click for the SSH menu.', h);
    bar.show();
  }

  // --- Choix d'un hôte et d'un dossier ------------------------------------
  async function pickHost(): Promise<string | undefined> {
    const qp = vscode.window.createQuickPick<vscode.QuickPickItem & { host?: string; add?: boolean }>();
    qp.title = t('Connect to an SSH host'); qp.placeholder = t('Select a host or type user@host');
    const known = hosts();
    const base = [
      ...known.map(h => ({ label: `$(vm) ${h.name}`, description: describe(h), host: h.name })),
      { label: '$(add) ' + t('Add a host…'), add: true, alwaysShow: true },
    ];
    qp.items = base;
    qp.onDidChangeValue(v => {
      v = v.trim();
      qp.items = v && !/\s|^-/.test(v) && !known.some(h => h.name === v) ? [...base, { label: `$(plug) ${v}`, description: t('Connect directly'), host: v, alwaysShow: true }] : base;
    });
    const r = await new Promise<(typeof base)[number] | undefined>(ok => {
      qp.onDidAccept(() => ok(qp.selectedItems[0] as any)); qp.onDidHide(() => ok(undefined)); qp.show();
    });
    qp.dispose();
    if (r && 'add' in r && r.add) return addHost();
    return (r as { host?: string } | undefined)?.host;
  }

  /** `local` : ouvre le sélecteur de l'ordinateur, proposé en plus, comme « Show Local » dans VS Code. */
  async function pickFolder(host: string, local?: () => unknown, accept = t('Open this folder')): Promise<string | undefined> {
    const sftp = await link(host);
    let dir = await sftp.realpath('.');
    for (;;) {
      const qp = vscode.window.createQuickPick<vscode.QuickPickItem & { go?: string; open?: string; local?: boolean }>();
      qp.title = `${host}: ${dir}`; qp.placeholder = t('Select a folder or type a full path'); qp.busy = true;
      const head = [{ label: '$(check) ' + accept, description: dir, open: dir, alwaysShow: true }, ...(dir === '/' ? [] : [{ label: '$(arrow-up) ..', go: path.posix.dirname(dir) }]), ...(local ? [{ label: '$(device-desktop) ' + t('Show Local'), local: true }] : [])];
      let items: (vscode.QuickPickItem & { go?: string; open?: string; local?: boolean })[] = head;
      qp.items = items;
      provider.readDirectory(toUri(host, dir)).then(l => {
        items = [...head, ...l.filter(([, ty]) => ty & vscode.FileType.Directory).map(([n]) => n).sort((a, b) => a.localeCompare(b)).map(n => ({ label: `$(folder) ${n}`, go: path.posix.join(dir, n) }))];
        qp.items = items;
      }, fail).finally(() => (qp.busy = false));
      qp.onDidChangeValue(v => { qp.items = v.startsWith('/') ? [{ label: `$(check) ${v}`, open: path.posix.normalize(v), alwaysShow: true }] : items; });
      const r = await new Promise<{ go?: string; open?: string; local?: boolean } | undefined>(ok => { qp.onDidAccept(() => ok(qp.selectedItems[0])); qp.onDidHide(() => ok(undefined)); qp.show(); });
      qp.dispose();
      if (!r) return undefined;
      if (r.local) { await local!(); return undefined; }
      if (r.go) { dir = r.go; continue; }
      const p = r.open!.length > 1 ? r.open!.replace(/\/$/, '') : r.open!;
      const st = await provider.stat(toUri(host, p));
      if (st.type & vscode.FileType.Directory) return p;
      void vscode.window.showErrorMessage(t('{0} is not a folder.', p));
    }
  }

  async function remember(r: Recent) { await setRecents([r, ...recents().filter(x => x.host !== r.host || x.path !== r.path)].slice(0, 30)); }

  /** RSCode sous Windows : fichier local dont les racines se réordonnent à la souris. Undefined pour un dossier ordinaire. `current` : fichier de la fenêtre, à compléter. */
  async function rootsUri(r: Recent, source?: string, current?: string): Promise<vscode.Uri | undefined> {
    const v = parseVirtual(r.path);
    if (!rscode || process.platform !== 'win32' || !v?.file || v.folder) return;
    if (!v.file.startsWith('[')) source = (await (await link(r.host)).readFile(v.file)).toString();
    const list = await provider.folders(r.host, v.file);
    const dir = path.join(ctx.globalStorageUri.fsPath, 'workspaces', createHash('sha256').update(r.host + '\0' + v.file).digest('hex').slice(0, 16));
    const file = path.join(dir, path.posix.basename(r.path).replace(/[<>:"\\|?*\x00-\x1f]/g, '-') + '.code-workspace');
    const old = current ?? await fs.promises.readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return undefined; throw e; });
    const text = rootsFile(r.host, list, old, l => !fs.existsSync(l + ':\\'), source);
    if (!text) return;
    await fs.promises.mkdir(dir, { recursive: true });
    if (current || text !== old) await fs.promises.writeFile(file, text);
    return vscode.Uri.file(file);
  }

  async function openFolder(r: Recent, how: 'reuse' | 'new', source?: string, current?: string) {
    const roots = await rootsUri(r, source, current);
    await remember(r);
    await ctx.workspaceState.update('session', undefined);
    // Lu par la fenêtre qui s'ouvre : ce dossier vient d'être demandé, elle se connecte sans question.
    await ctx.globalState.update('pending', { host: r.host, at: Date.now() } satisfies Pending);
    const uri = roots ?? toUri(r.host, r.path);
    await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: how === 'new', forceReuseWindow: how === 'reuse' });
  }

  /** Choix d'un dossier, dans un second temps, sur l'hôte de l'élément cliqué ou de la fenêtre. */
  async function browse(n?: Node) {
    if (n?.k === 'recent') return openFolder(n.r, 'reuse');
    if (n?.k === 'workspace') return openWorkspace(n.host, n.file, 'reuse');
    const host = n?.k === 'host' ? n.host.name : currentHost() ?? await pickHost();
    const p = host && await pickFolder(host, () => vscode.commands.executeCommand('vscode.openFolder'));
    if (p) await openFolder({ host, path: p }, 'reuse');
  }

  const folders = () => vscode.workspace.workspaceFolders ?? [];

  /**
   * « Add Folder to Workspace » : rouvre la fenêtre avec un dossier du serveur en plus. Pas de
   * `updateWorkspaceFolders` : une seconde racine rssh:// ordinaire fait planter RSCode.
   * shortcut: hors RSCode sous Windows, les tâches du .code-workspace distant ne suivent pas ; à reprendre si on les demande.
   */
  async function addFolder() {
    const host = currentHost();
    if (!host) return;
    const mine = folders().filter(f => f.uri.scheme === SCHEME && hostOf(f.uri) === host), ws = vscode.workspace.workspaceFile;
    const rooted = ws?.scheme === 'file' && mine.some(f => rootPath(f.uri.authority, f.uri.path));
    const p = await pickFolder(host, rooted ? () => builtin('workbench.action.addRootFolder') : undefined, t('Add this folder'));
    if (!p) return;
    const list = (await Promise.all(mine.map(async f => {
      const v = parseVirtual(f.uri.path);
      return v?.file && !v.folder ? provider.folders(host, v.file) : [{ name: f.name, path: (await provider.real(f.uri))! }];
    }))).flat();
    if (list.some(f => f.path === p)) return void vscode.window.showInformationMessage(t('{0} is already in the workspace.', p));
    if (!list.length) return openFolder({ host, path: p }, 'reuse');
    const name = path.posix.basename((ws ?? mine[0].uri).path, '.code-workspace');
    // Le fichier de la fenêtre garde ses réglages, ses tâches et ses dossiers locaux.
    await openFolder({ host, path: virtualList(name, named([...list, { path: p }])) }, 'reuse', undefined, rooted ? await fs.promises.readFile(ws.fsPath, 'utf8') : undefined);
  }

  /** Un seul dossier : on l'ouvre. Plusieurs : un dossier virtuel les réunit (voir workspace.ts). */
  async function openWorkspace(host: string, file: string, how: 'reuse' | 'new') {
    await link(host);
    const list = await provider.folders(host, file);
    if (!list.length) throw new Error(t('{0} contains no folder on this server.', file));
    await openFolder({ host, path: list.length === 1 ? list[0].path : virtualPath(file) }, how);
  }

  /** Reprend une fenêtre que l'éditeur ne sait pas afficher (voir planWindow). */
  let healing = false;
  async function heal(): Promise<boolean> {
    if (healing) return true;
    const all = folders(), ws = vscode.workspace.workspaceFile, { appName, remoteName } = vscode.env;
    out.appendLine(`SSH Explorer ${ctx.extension.packageJSON.version}, ${appName}${remoteName ? ` (${remoteName})` : ''}, workspace : ${ws ?? 'aucun'}, dossiers : ${all.map(f => f.uri).join(' ') || 'aucun'}`);
    const plan = planWindow({
      rscode, remoteName, windows: process.platform === 'win32',
      workspace: ws, folders: all.map(f => ({ scheme: f.uri.scheme, authority: f.uri.authority, path: f.uri.path, fsPath: f.uri.fsPath, name: f.name })),
    });
    if (plan.do === 'nothing') return false;
    healing = true;
    setTimeout(() => (healing = false), 5000);
    if (plan.do !== 'reopen') {
      out.appendLine('Workspace illisible refermé.');
      await vscode.commands.executeCommand('workbench.action.closeFolder');
      return true;
    }
    const { host, list } = plan;
    const target = list.length === 1 ? list[0].path : virtualList(path.posix.basename(ws?.path ?? 'workspace').replace(/\.code-workspace$/, ''), list);
    out.appendLine(`Dossiers rouverts sur ${host} : ${list.map(f => f.path).join(' ')}`);
    // Le fichier d'origine porte aussi des réglages et des tâches.
    const source = ws?.scheme === 'file' ? await fs.promises.readFile(ws.fsPath, 'utf8').catch(() => undefined) : undefined;
    await openFolder({ host, path: target }, 'reuse', source);
    return true;
  }

  /** Relie la fenêtre à l'hôte sans rien ouvrir ni proposer. */
  async function attach(host: string) {
    if (session && session !== host) await pool.disconnect(session);
    session = host;
    try { await link(host); }
    catch (e) { session = undefined; throw e; }
    finally { status(); }
    await ctx.workspaceState.update('session', host);
    void scan(host);
  }

  /** Cherche les espaces de travail du serveur pour l'arborescence. Un échec garde la liste connue. */
  async function scan(host: string) {
    try {
      const files = await findWorkspaces(pool, host);
      await ctx.globalState.update('workspaces', { ...workspaces(), [host]: files });
      changed.fire(undefined);
    } catch (e) { out.appendLine(`[${host}] ${e instanceof Error ? e.message : e}`); }
  }

  /** Connexion perdue, ou fenêtre rouverte sans elle : se reconnecter ou revenir en local. Annuler laisse tout ouvert. */
  let offering = false;
  async function offer(host: string, e?: unknown) {
    if (offering) return;
    offering = true;
    try {
      const again = t('Reconnect'), local = t('Return to Local');
      for (;;) {
        const a = await vscode.window.showWarningMessage(t('Disconnected from {0}', host), { modal: true, detail: e instanceof Error ? e.message : undefined }, again, local);
        if (a === local) return await disconnect({ k: 'host', host: { name: host } });
        if (a !== again) return;
        try { return await reconnect(host); } catch (x) { e = x; }
      }
    } finally { offering = false; }
  }
  async function reconnect(host = currentHost()) {
    if (!host) return;
    if (!pool.connected(host)) autoPorts.delete(host);
    await link(host);
    status();
    // L'explorateur a pu garder une erreur de lecture.
    if (folders().length) await vscode.commands.executeCommand('workbench.files.action.refreshFilesExplorer');
  }

  /** Au démarrage : suit la connexion demandée dans la fenêtre précédente, ou propose de rétablir celle d'une fenêtre rouverte. */
  async function resume() {
    const p = ctx.globalState.get<Pending>('pending'), open = folders().find(f => f.uri.scheme === SCHEME)?.uri;
    const host = open && hostOf(open), asked = !!p && Date.now() - p.at < 30_000;
    if (p && (host ? host === p.host : !folders().length)) await ctx.globalState.update('pending', undefined);
    if (!host) {
      if (folders().length) return;
      if (asked) return p.host ? attach(p.host) : void await ctx.workspaceState.update('session', undefined);
      const last = ctx.workspaceState.get<string>('session');
      if (last) { session = last; status(); await offer(last); }
      return;
    }
    try {
      if (asked && host === p.host) return void await link(host);
      // L'éditeur se connecte parfois de lui-même, en lisant le dossier.
      await new Promise(ok => setTimeout(ok, 2000));
      if (pool.busy(host)) return void await pool.get(host);
    } catch (e) { return offer(host, e); }
    if (currentHost() === host) await offer(host);
  }

  async function connect(n: Node | undefined, how: 'reuse' | 'new') {
    if (n?.k === 'recent') return openFolder(n.r, how);
    if (n?.k === 'workspace') return openWorkspace(n.host, n.file, how);
    const host = n?.k === 'host' ? n.host.name : await pickHost();
    if (!host) return;
    if (how === 'reuse' && !folders().length) return attach(host);
    await ctx.globalState.update('pending', { host, at: Date.now() } satisfies Pending);
    if (how === 'new') return void await vscode.commands.executeCommand('workbench.action.newWindow');
    await vscode.commands.executeCommand('workbench.action.closeFolder');
    // L'éditeur recharge en général l'extension. Sinon, on continue ici.
    await new Promise(ok => setTimeout(ok, 1500));
    if (folders().length) await ctx.globalState.update('pending', undefined); else await resume();
  }

  /** Coupe tout ce qui touche l'hôte, puis rend la fenêtre à l'ordinateur local. */
  async function disconnect(n?: Node) {
    const host = n?.k === 'host' ? n.host.name : currentHost();
    if (!host) return;
    const mine = (u?: vscode.Uri) => u?.scheme === SCHEME && hostOf(u) === host;
    const dirty = vscode.workspace.textDocuments.filter(d => d.isDirty && mine(d.uri));
    if (dirty.length) {
      const save = t('Save and Disconnect');
      if (await vscode.window.showWarningMessage(t('Unsaved files on {0}: {1}', host, dirty.length), { modal: true }, save) !== save) return;
      for (const d of dirty) if (!(await d.save())) throw new Error(t('{0} could not be saved. Nothing was closed.', d.uri.path));
    }
    forwards.filter(f => f.host === host).forEach(stopForward); tunnels.close(host);
    for (const [term, h] of terminals) if (h === host) term.dispose();
    await vscode.window.tabGroups.close(vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(x => mine((x.input as { uri?: vscode.Uri } | undefined)?.uri)));
    autoPorts.delete(host); watchers.get(host)?.kill(); scm.close(host);
    for (const m of [watchers, listening, skip]) m.delete(host);
    portsView.refresh();
    if (session === host) session = undefined;
    await ctx.workspaceState.update('session', undefined);
    await pool.disconnect(host);
    const all = folders();
    if (mine(vscode.workspace.workspaceFile) || (all.length && all.every(f => mine(f.uri)))) {
      await ctx.globalState.update('pending', { host: '', at: Date.now() } satisfies Pending);
      await vscode.commands.executeCommand('workbench.action.closeFolder');
    }
    else for (const f of all.filter(f => mine(f.uri)).reverse()) { const i = folders().findIndex(x => x.uri.toString() === f.uri.toString()); if (i >= 0) vscode.workspace.updateWorkspaceFolders(i, 1); }
    status();
  }

  /** Hôte et dossier d'une action : l'élément cliqué, sinon le dossier ouvert, sinon une question. */
  async function context(n?: Node): Promise<{ host: string; path?: string; dirs?: string[]; open?: (abs: string) => vscode.Uri } | undefined> {
    const u = n ? undefined : currentUri(), here = u && rootPath(u.authority, u.path);
    if (u && here) {
      const roots = folders().flatMap(f => { const p = hostOf(f.uri) === hostOf(u) && rootPath(f.uri.authority, f.uri.path); return p ? [{ p, uri: f.uri }] : []; }).sort((a, b) => b.p.length - a.p.length);
      const open = (abs: string) => { const r = roots.find(r => abs.startsWith(r.p.replace(/\/$/, '') + '/')); return r ? vscode.Uri.joinPath(r.uri, abs.slice(r.p.length)) : toUri(hostOf(u), abs); };
      return { host: hostOf(u), path: here, dirs: roots.length ? roots.map(r => r.p) : undefined, open };
    }
    const c = await rawContext(n), v = c?.path && parseVirtual(c.path);
    if (!c || !v) return c;
    if (v.file && !v.folder) {
      if (n) await link(c.host); // élément cliqué : l'hôte a pu être quitté
      const list = await provider.folders(c.host, v.file), root = v.file.startsWith('[') ? virtualList(path.posix.basename(c.path!), list) : virtualPath(v.file);
      // Un résultat s'ouvre sous le dossier virtuel, pour ne pas afficher deux fois le même fichier.
      const open = (abs: string) => { const f = list.find(f => abs.startsWith(f.path.replace(/\/$/, '') + '/')); return toUri(c.host, f ? path.posix.join(root, f.name, abs.slice(f.path.length)) : abs); };
      return { host: c.host, path: v.file.startsWith('[') ? list[0].path : path.posix.dirname(v.file), dirs: list.map(f => f.path), open };
    }
    return { host: c.host, path: await provider.real(toUri(c.host, c.path!)) };
  }
  async function rawContext(n?: Node): Promise<{ host: string; path?: string } | undefined> {
    if (n?.k === 'recent') return n.r;
    if (n?.k === 'workspace') return { host: n.host, path: virtualPath(n.file) };
    if (n?.k === 'host') return { host: n.host.name };
    const u = currentUri();
    if (u) return { host: hostOf(u), path: u.path };
    if (session) return { host: session };
    const host = await pickHost();
    return host ? { host } : undefined;
  }

  const terminals = new Map<vscode.Terminal, string>();
  /** Terminaux ouverts dans un dossier ou par une tâche (`dir`) : leur marque, puis le numéro de leur shell une fois trouvé. */
  const shells = new WeakMap<vscode.Terminal, { id: string; pid?: string; dir?: string }>();
  /** Ctrl+clic sur une adresse « localhost » d'un terminal distant : le port est redirigé d'abord. */
  const urls: vscode.TerminalLinkProvider<vscode.TerminalLink & { host: string; port: number; scheme: string; rest: string }> = {
    provideTerminalLinks({ terminal, line }) {
      const host = terminals.get(terminal);
      return host && pool.connected(host) ? localUrls(line).map(({ start, ...u }) => ({ ...u, startIndex: start, host, tooltip: t('Forward the port and open') })) : [];
    },
    async handleTerminalLink({ host, port, scheme, rest }) {
      try {
        const l = (listening.get(host) ?? []).find(l => l.port === port) ?? { port, host: 'localhost', process: '' };
        const f = forwards.find(f => f.host === host && servedBy(f.target, [l])) ?? await forwardDetected(host, l);
        if (f) await openUrl(`${scheme}://localhost:${f.local}${rest}`);
      } catch (e) { fail(e); }
    },
  };
  /** Ctrl+clic sur un fichier cité dans un terminal distant. */
  const links: vscode.TerminalLinkProvider<vscode.TerminalLink & { host: string; file: FileLink }> = {
    async provideTerminalLinks({ terminal, line }) {
      const host = terminals.get(terminal), shell = shells.get(terminal);
      if (!host || !pool.connected(host)) return [];
      try {
        const s = await pool.get(host);
        if (shell) shell.pid ??= await shellPid(s, shell.id);
        const cwd = shell?.pid ? await shellCwd(s, shell.pid, shell.dir) : shell?.dir;
        return (await fileLinks(s, line, cwd)).map(file => ({ startIndex: file.start, length: file.length, tooltip: t('Open remote file'), host, file }));
      } catch (e) { out.appendLine(String(e)); return []; }
    },
    async handleTerminalLink({ host, file }) {
      try {
        const open = currentHost() === host ? (await context())?.open : undefined;
        const at = new vscode.Position((file.line || 1) - 1, (file.column || 1) - 1);
        await vscode.commands.executeCommand('vscode.open', open?.(file.path) ?? toUri(host, file.path), file.line ? { selection: new vscode.Range(at, at) } : undefined);
      } catch (e) { fail(e); }
    },
  };
  async function terminal(n?: Node, where?: 'split' | 'editor', quiet = false) {
    const c = await context(n);
    return c && openTerminal(c.host, c.path, where, quiet);
  }
  async function openTerminal(host: string, dir?: string, where?: 'split' | 'editor', quiet = false) {
    const active = vscode.window.activeTerminal;
    const location = where === 'editor' ? vscode.TerminalLocation.Editor : where === 'split' && active ? { parentTerminal: active } : undefined;
    const id = randomUUID();
    const term = await sshTerminal(host, dir && `cd ${shq(dir)} && ${markShell(id)} && exec "\${SHELL:-/bin/sh}" -l`, { location });
    if (dir) shells.set(term, { id });
    term.show(quiet);
    return term;
  }
  async function sshTerminal(host: string, command?: string, options?: vscode.TerminalOptions) {
    const s = settings(), auth = await pool.terminal(host);
    const args = command ? [...sshArgs(s, host, [...auth.opts, '-t']), command] : sshArgs(s, host, auth.opts);
    // Sous Windows, RSCode affiche après le nom ce qui suit le dernier / de cwd : avec un / final, rien.
    const term = vscode.window.createTerminal({ name: `SSH: ${host}`, cwd: os.homedir() + '/', shellPath: s.sshPath, shellArgs: args, env: auth.env, isTransient: true, iconPath: new vscode.ThemeIcon('remote'), ...options });
    terminals.set(term, host); ends.set(term, auth.end);
    return term;
  }

  // --- Tâches du workspace ------------------------------------------------
  async function tasks(host: string) {
    const ws = vscode.workspace.workspaceFile, all = folders().filter(f => f.uri.scheme === SCHEME && hostOf(f.uri) === host);
    if (ws?.scheme === 'file') return readTasks(await fs.promises.readFile(ws.fsPath, 'utf8'), all.map(f => ({ name: f.name, path: rootPath(f.uri.authority, f.uri.path) ?? f.uri.path })));
    const file = all.map(f => parseVirtual(f.uri.path)?.file).find(f => f && !f.startsWith('['));
    return file ? readTasks((await (await pool.get(host)).readFile(file)).toString(), await provider.folders(host, file)) : [];
  }
  async function runTask(host: string, runs: Run[]) {
    for (const r of runs) {
      const id = randomUUID();
      const term = await sshTerminal(host, `${markShell(id)} && ` + taskCommand(r, t('Task ended (code {0}). Press Enter to close.', '%s')), { name: r.label, ...(r.icon && { iconPath: new vscode.ThemeIcon(r.icon) }), ...(r.color && { color: new vscode.ThemeColor(r.color) }) });
      shells.set(term, { id, dir: r.cwd });
      if (r.show) term.show(!r.focus);
    }
  }
  /**
   * Tâches `runOn: folderOpen`, une fois par fenêtre et seulement si le workspace est approuvé. L'éditeur ignore
   * `task.allowAutomaticTasks` dans un workspace : sans réglage de l'utilisateur, on demande, et de nouveau si elles changent.
   */
  let autoRan = false;
  async function autoTasks(host: string) {
    const mode = vscode.workspace.getConfiguration('task').inspect('allowAutomaticTasks')?.globalValue;
    if (autoRan || healing || !vscode.workspace.isTrusted || mode === 'off') return;
    autoRan = true;
    const runs = (await tasks(host)).flatMap(x => (x.task.auto ? x.runs : []));
    if (!runs.length) return;
    const key = JSON.stringify([host, runs]), known = ctx.workspaceState.get<{ key: string; ok: boolean }>('autoTasks');
    let ok = mode === 'on' ? true : known?.key === key ? known.ok : undefined;
    if (ok === undefined) {
      const yes = t('Allow'), no = t("Don't Allow");
      const a = await vscode.window.showWarningMessage(t('Allow this workspace to run tasks on {0} each time it opens?', host), { modal: true, detail: runs.map(r => r.label).join('\n') }, yes, no);
      if (!a) return;
      await ctx.workspaceState.update('autoTasks', { key, ok: ok = a === yes });
    }
    if (!ok || !pool.connected(host)) return;
    tasksAt = Date.now();
    await runTask(host, runs);
    if (spare && !spare.state.isInteractedWith) spare.dispose();
  }
  async function pickTask() {
    const host = currentHost(), list = host ? await tasks(host) : [];
    if (!host || !list.length) return void vscode.window.showInformationMessage(t('This workspace has no task to run on the server.'));
    const r = await vscode.window.showQuickPick(list.map(x => ({ label: x.task.label, runs: x.runs })), { title: t('Run a task on {0}', host) });
    if (r) await runTask(host, r.runs);
  }
  const ends = new Map<vscode.Terminal, () => void>();

  /** Terminal de l'ordinateur local, demandé explicitement dans une fenêtre distante. */
  let localUntil = 0;
  async function localTerminal(profile = false) {
    localUntil = Date.now() + (profile ? 60_000 : 5_000);
    await builtin(profile ? 'workbench.action.terminal.newWithProfile' : 'workbench.action.terminal.new');
  }
  async function pickTerminal() {
    const r = await vscode.window.showQuickPick([
      { label: `$(remote) SSH: ${currentHost()}`, run: () => terminal() },
      { label: '$(device-desktop) ' + t('Local terminal'), run: () => localTerminal() },
      { label: '$(list-selection) ' + t('Local terminal with a profile…'), run: () => localTerminal(true) },
    ], { title: t('New terminal') });
    await new Promise(ok => setTimeout(ok, 150)); // la liste rend d'abord le curseur
    await r?.run();
  }

  /** Terminal mis à la place de celui de l'éditeur, et heure de lancement des tâches, qui le rendent inutile. */
  let spare: vscode.Terminal | undefined, tasksAt = 0;
  /** L'éditeur crée seul un terminal local quand on affiche un panneau vide : on le remplace s'il est intact. */
  async function replaceLocal(term: vscode.Terminal, quiet = false) {
    if (!currentHost() || terminals.has(term)) return;
    await new Promise(ok => setTimeout(ok, 50)); // laisse createTerminal enregistrer les nôtres
    const o = term.creationOptions as vscode.TerminalOptions;
    out.appendLine(`Terminal ouvert par l'éditeur : nom=${o.name ?? '-'} programme=${o.shellPath ?? '-'}`);
    if (terminals.has(term) || Date.now() < localUntil || term.state.isInteractedWith || 'pty' in o || o.name || o.hideFromUser) return;
    if (Date.now() - tasksAt > 5000) spare = await terminal(undefined, undefined, quiet);
    term.dispose();
  }

  // --- Clic droit dans l'Explorateur ----------------------------------------
  /** Adresse de l'élément cliqué. RSCode donne file:///x pour rssh://hôte/x, sauf pour une racine (explorer_actions.rs) : le dossier ouvert qui le contient dit l'hôte. */
  function clicked(u?: vscode.Uri): vscode.Uri {
    const inside = (f: vscode.Uri) => (u!.path + '/').startsWith(f.path.replace(/\/$/, '') + '/');
    const at = !u ? undefined : u.scheme === SCHEME ? u : folders().map(f => f.uri).filter(f => f.scheme === SCHEME && inside(f)).sort((a, b) => b.path.length - a.path.length)[0]?.with({ path: u.path });
    if (!at) throw new Error(t('Select a remote file or folder in the Explorer.'));
    return at;
  }
  /** Sous Windows, une écriture se perd sans erreur si un autre programme tient le presse-papiers : on vérifie. */
  async function toClipboard(text: string) {
    for (let i = 0; i < 5; i++) {
      await vscode.env.clipboard.writeText(text);
      await new Promise(ok => setTimeout(ok, 50));
      if (await vscode.env.clipboard.readText() === text) return;
    }
  }
  /** « Copy Path » et « Copy Relative Path » : RSCode sous Windows copie \home\x, z:\x ou \\hôte\home\x, ou rien. */
  async function copyPath(relative: boolean, u?: vscode.Uri, all?: vscode.Uri[]) {
    let uris = u?.path ? (all?.some(x => x.toString() === u.toString()) ? all : [u]) : [];
    if (!uris.length) {
      // Au clavier, seul l'éditeur connaît la sélection de l'Explorateur : on part de ce qu'il copie.
      const before = await vscode.env.clipboard.readText();
      await toClipboard('');
      let text = '';
      for (let i = 0; i < 5 && !text; i++) {
        await builtin('copyFilePath');
        await new Promise(ok => setTimeout(ok, 50));
        text = await vscode.env.clipboard.readText();
      }
      if (!text) return toClipboard(before);
      uris = text.split(/\r?\n/).map(l => vscode.Uri.file(l));
    }
    const lines = await Promise.all(uris.map(async x => {
      let at = x, real: string | undefined;
      try { at = clicked(x); real = await provider.real(at); } catch { /* fichier local */ }
      const f = relative && vscode.workspace.getWorkspaceFolder(at);
      if (f) return path.posix.relative(f.uri.path, at.path) || '.';
      return real ?? (at.scheme === SCHEME ? shown(at.path) : at.fsPath);
    }));
    await toClipboard(lines.join('\n'));
  }
  async function terminalAt(u?: vscode.Uri) {
    const at = clicked(u), p = await provider.real(at);
    if (!p) return terminal(); // dossier virtuel d'un workspace
    await openTerminal(hostOf(at), (await provider.stat(at)).type & vscode.FileType.Directory ? p : path.posix.dirname(p));
  }
  async function downloadFiles(u?: vscode.Uri, all?: vscode.Uri[]) {
    const items: Recent[] = [];
    for (const at of (all && all.length > 1 ? all : [u]).map(clicked)) {
      const host = hostOf(at), p = await provider.real(at), file = parseVirtual(at.path)?.file;
      items.push(...(p ? [{ host, path: p }] : file ? (await provider.folders(host, file)).map(f => ({ host, path: f.path })) : []));
    }
    const home = path.join(os.homedir(), 'Downloads');
    const to = (await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, title: t('Download to…'), openLabel: t('Download Here'), defaultUri: vscode.Uri.file(fs.existsSync(home) ? home : os.homedir()) }))?.[0];
    if (!to) return;
    const skipped: string[] = [];
    const done = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t('Downloading…'), cancellable: true }, async (p, tok) => {
      for (const i of items) skipped.push(...await download(await pool.get(i.host), i.path, to.fsPath, () => tok.isCancellationRequested, message => p.report({ message })));
      return !tok.isCancellationRequested;
    });
    for (const s of skipped) out.appendLine(`${t('Not downloaded')}: ${s}`);
    if (skipped.length) void vscode.window.showWarningMessage(t('Not downloaded (unreadable, special files or links to folders): {0}', skipped.length), t('Show Log')).then(a => a && out.show());
    else if (done) void vscode.window.showInformationMessage(t('Downloaded to {0}', to.fsPath));
  }

  async function search(n?: Node) {
    const c = await context(n);
    if (!c) return;
    const dir = c.path ?? await pickFolder(c.host);
    if (!dir) return;
    const q = await vscode.window.showInputBox({ title: t('Search in {0}', `${c.host}:${(c.dirs ?? [dir]).join(', ')}`), prompt: t('Exact text, case-insensitive'), ignoreFocusOut: true });
    if (!q) return;
    const roots = c.dirs ? c.dirs.map(shq).join(' ') : '.';
    const cmd = `cd ${shq(dir)} && { if command -v rg >/dev/null 2>&1; then rg -n -i -F --no-heading --color never --null --max-columns 400 -e ${shq(q)} -- ${roots} ; else grep -rnIiF --null --exclude-dir=.git --exclude-dir=node_modules -e ${shq(q)} -- ${roots} ; fi; } 2>/dev/null | head -n 2000`;
    const { out: text } = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t('Searching {0}…', c.host) }, () => pool.exec(c.host, cmd));
    const items = text.split('\n').flatMap(l => {
      const m = /^(?:\.\/)?([^\0]+)\0(\d+):(.*)$/.exec(l);
      return m ? [{ label: m[3].trim().slice(0, 200) || t('(empty line)'), description: `${m[1]}:${m[2]}`, file: m[1], line: +m[2] - 1 }] : [];
    });
    if (!items.length) return void vscode.window.showInformationMessage(t('No results for "{0}".', q));
    const r = await vscode.window.showQuickPick(items, { title: items.length >= 2000 ? t('{0} results, list truncated', items.length) : t('Results: {0}', items.length), matchOnDescription: true });
    if (r) await vscode.window.showTextDocument((c.open ?? (x => toUri(c.host, x)))(path.posix.resolve(dir, r.file)), { selection: new vscode.Range(r.line, 0, r.line, 0) });
  }

  async function forward(n?: Node) {
    const c = await context(n);
    if (!c) return;
    const v = await vscode.window.showInputBox({
      title: t('Forward a port from {0}', c.host), prompt: t('Remote port, or local port:host:remote port'), placeHolder: '3000', ignoreFocusOut: true,
      validateInput: s => (!s || parsePort(s) ? undefined : t('Examples: {0}', '3000, 8080:localhost:80')),
    });
    const p = v && parsePort(v);
    if (p) await startForward(c.host, await place(p));
  }

  async function startForward(host: string, p: { local: number; target: string }, { quiet = false, auto = false, keep = true, background = auto }: { quiet?: boolean; auto?: boolean; keep?: boolean; background?: boolean } = {}): Promise<Forward | undefined> {
    if (!(await freePort(p.local))) throw new Error(t('Local port {0} is already in use. Specify another one, for example {1}.', p.local, `${p.local + 1}:${p.target}`));
    let cancelled = false;
    const link = await vscode.window.withProgress({ location: background ? vscode.ProgressLocation.Window : vscode.ProgressLocation.Notification, title: t('Forwarding port {0}…', p.local), cancellable: true }, async (_p, tok) => {
      // Annuler n'arrête la connexion que si aucun autre port n'en dépend.
      tok.onCancellationRequested(() => { cancelled = true; if (!forwards.some(f => f.host === host)) tunnels.close(host); });
      return tunnels.listen(host, p.local, p.target).catch(e => { if (!cancelled) throw e; });
    });
    if (cancelled || !link) return void link?.close();
    const old = saved().find(s => s.host === host && s.target === p.target);
    const f: Forward = { host, local: p.local, target: p.target, link, auto, label: old?.label, https: old?.https ?? attributes(served(host, p.target)).protocol === 'https' };
    forwards.push(f); portsView.refresh();
    // Une redirection automatique revient d'elle-même : rien à retenir tant que rien n'y est changé.
    if (keep && !auto) await save(f, true);
    if (!auto) await setStopped(host, served(host, p.target).port, false);
    if (!quiet) void vscode.window.showInformationMessage(t('{0} on {1} is available at {2}.', p.target, host, address(f)), t('Open in Browser')).then(a => (a ? openPort(f) : undefined));
    return f;
  }

  /** Port du serveur auquel mène `target`, avec son programme s'il est connu. */
  const served = (host: string, target: string): Listening => {
    const [, at, port] = /^(.*):(\d+)$/.exec(target)!;
    return servedBy(target, listening.get(host) ?? []) ?? { port: +port, host: at === '127.0.0.1' ? 'localhost' : at, process: '' };
  };
  const attributes = (l: Listening) => portAttributes(cfg().get('portsAttributes') ?? {}, l);
  const address = (f: Forward) => `${f.https ? 'https://' : ''}localhost:${f.local}`;
  const url = (f: Forward) => `http${f.https ? 's' : ''}://localhost:${f.local}`;
  // Une chaîne : passée en Uri, l'adresse serait recodée et `?token=x` deviendrait `?token%3Dx`.
  const openUrl = (u: string) => vscode.env.openExternal(u as unknown as vscode.Uri);
  const openPort = (f: Forward) => openUrl(url(f));
  const previewPort = (f: Forward) => vscode.commands.executeCommand('simpleBrowser.api.open', vscode.Uri.parse(url(f)), { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true });
  function stopForward(f: Forward) {
    const i = forwards.indexOf(f);
    if (i >= 0) forwards.splice(i, 1);
    f.link.close(); portsView.refresh();
  }
  /** Enregistre un nom, un protocole ou un port local changé dans le tableau. */
  const keepChange = async (f: Forward) => { portsView.refresh(); await save(f, true); };

  /** Le même port local que sur le serveur, ou le premier libre ensuite, sauf s'il a été choisi. */
  async function place(p: { local: number; target: string; fixed: boolean }) {
    let local = p.local;
    if (!p.fixed) while (local < p.local + 20 && !(await freePort(local))) local++;
    return { local, target: p.target };
  }
  const forwardDetected = async (host: string, l: Listening, auto = false) => {
    const old = saved().find(s => s.host === host && servedBy(s.target, [l]));
    return startForward(host, await place({ local: old?.local ?? l.port, target: `${l.host}:${l.port}`, fixed: false }), { quiet: true, auto });
  };

  const opened = new Set<string>();
  /** Un programme vient d'ouvrir un port, redirigé seul : le dire, ou l'ouvrir, selon les réglages. */
  async function announce(f: Forward) {
    const l = served(f.host, f.target), key = `${f.host}/${f.target}`;
    let act = attributes(l).onAutoForward ?? 'notify';
    if (act === 'openBrowserOnce') { act = opened.has(key) ? 'silent' : 'openBrowser'; opened.add(key); }
    if (act === 'openBrowser') return void await openPort(f);
    if (act === 'openPreview') return void await previewPort(f);
    if (act !== 'notify') return;
    const open = t('Open in Browser'), preview = t('Preview in Editor');
    void vscode.window.showInformationMessage(t('Your application on port {0} is available at {1}.', name(f), address(f)), open, preview)
      .then(a => { if (forwards.includes(f)) return a === open ? openPort(f) : a === preview ? previewPort(f) : undefined; }).then(undefined, fail);
  }
  /** Nom donné dans le tableau, sinon celui des réglages, et port. */
  const name = (f: Forward) => { const l = served(f.host, f.target), port = l.host === 'localhost' ? String(l.port) : f.target, label = f.label ?? attributes(l).label; return label ? `${label} (${port})` : port; };

  /** Suit les ports du serveur. Tous sont redirigés, un à la fois ; ceux ouverts après la connexion sont aussi annoncés. */
  async function watchPorts(host: string) {
    const mode = cfg().get<string>('detectPorts', 'forward');
    if (mode === 'off') return;
    watchers.get(host)?.kill();
    const { proc, exit } = await pool.spawn(host, [], ['sh']);
    watchers.set(host, proc);
    // Ceux-là sont déjà lancés par status().
    const fixed = cfg().get<unknown[]>('forwardOnConnect', []).flatMap(x => parsePort(String(x))?.target ?? []);
    const waiting = (l: Listening) => {
      const now = listening.get(host)?.find(x => x.port === l.port);
      return watchers.get(host) === proc && !!now && !skip.get(host)?.has(l.port) && !editorServer(now.process) && !fixed.some(x => servedBy(x, [now])) && attributes(now).onAutoForward !== 'ignore' && !forwards.some(f => f.host === host && servedBy(f.target, [now]));
    };
    proc.stdout!.setEncoding('utf8').on('data', portsReader(found => {
      if (watchers.get(host) !== proc) return;
      listening.set(host, found);
      const known = skip.get(host);
      if (!known) skip.set(host, new Set(stopped(host)));
      else for (const p of [...known]) if (!found.some(l => l.port === p)) setStopped(host, p, false).catch(fail);
      portsView.refresh();
      if (mode !== 'forward') return;
      // Programme terminé : la redirection automatique s'arrête, sauf s'il ne faisait que redémarrer. Elle reste retenue pour ce workspace.
      const over = (f: Forward) => f.auto && f.host === host && !servedBy(f.target, listening.get(host) ?? []);
      for (const f of forwards.filter(over)) setTimeout(() => { if (watchers.get(host) === proc && forwards.includes(f) && over(f)) stopForward(f); }, 10_000);
      // Un port de passage, ouvert quelques secondes, ne mérite pas de redirection.
      for (const l of found.filter(waiting)) setTimeout(() => {
        later(() => (waiting(l) ? forwardDetected(host, l, true).then(f => { if (f && known) announce(f).catch(fail); }).catch(e => { skip.get(host)?.add(l.port); throw e; }) : undefined));
      }, known ? 4000 : 0);
    }));
    proc.stdin!.on('error', () => {}).end(PORTS_SCRIPT);
    const e = await exit;
    if (watchers.get(host) !== proc) return;
    watchers.delete(host); listening.delete(host); portsView.refresh();
    if (pool.connected(host)) out.appendLine(`${t('Port detection unavailable on {0}', host)} (${e.message})`);
  }

  function portRows(): Row[] {
    return forwards.map((f): Row & { n: number } => {
      const by = servedBy(f.target, listening.get(f.host) ?? []);
      return { n: served(f.host, f.target).port, port: name(f), local: f.local, address: address(f), https: !!f.https, label: f.label ?? '', process: by?.process ?? '', origin: f.auto ? t('Auto Forwarded') : t('User Forwarded'), active: !!by };
    }).sort((a, b) => a.n - b.n);
  }

  async function setLocalPort(f: Forward, local: number) {
    if (local === f.local || !(local > 0 && local < 65536)) return;
    if (!(await freePort(local))) throw new Error(t('Local port {0} is already in use.', local));
    // Le nouveau d'abord : en cas d'échec, l'ancien reste.
    const link = await tunnels.listen(f.host, local, f.target);
    if (!forwards.includes(f)) return link.close();
    f.link.close(); f.link = link; f.local = local;
    await keepChange(f);
  }

  async function portAction(a: Action) {
    if (a.cmd === 'add') {
      const p = parsePort(a.value);
      portsView.added(p ? undefined : t('Examples: {0}', '3000, 10.10.10.10:2000, 8080:localhost:80'));
      const h = p && (currentHost() ?? (await context())?.host);
      if (!h || (!p.fixed && forwards.some(f => f.host === h && f.target === p.target))) return; // déjà dans le tableau
      await startForward(h, await place(p), { quiet: true });
      return;
    }
    const f = forwards.find(f => f.local === a.local);
    if (!f) return;
    if (a.cmd === 'open') await openPort(f);
    else if (a.cmd === 'copy') await vscode.env.clipboard.writeText(address(f));
    else if (a.cmd === 'preview') await previewPort(f);
    else if (a.cmd === 'label') { f.label = a.value.trim() || undefined; await keepChange(f); }
    else if (a.cmd === 'local') await setLocalPort(f, +a.value);
    else if (a.cmd === 'protocol') { f.https = !f.https; await keepChange(f); }
    else { const l = servedBy(f.target, listening.get(f.host) ?? []); if (l) await setStopped(f.host, l.port, true); await save(f, false); stopForward(f); }
  }
  const tunnels = new Tunnels(pool, (host, e) => { forwards.filter(f => f.host === host).forEach(stopForward); fail(e); });
  const portsView = new PortsView(portRows, a => { portAction(a).catch(fail); });

  async function addHost(): Promise<string | undefined> {
    const v = await vscode.window.showInputBox({ title: t('Add an SSH host'), prompt: t('Server address'), placeHolder: t('user@server.example.com or user@server:2222'), ignoreFocusOut: true, validateInput: s => (parseHost(s) ? undefined : t('Expected format: user@server[:port]')) });
    const h = v && parseHost(v);
    if (!h) return;
    const taken = new Set(hosts().map(x => x.name));
    const name = await vscode.window.showInputBox({ title: t('Add an SSH host'), prompt: t('Display name'), value: h.host, ignoreFocusOut: true, validateInput: s => (!/^[\w.][\w.-]*$/.test(s) ? t('Letters, digits, dots and dashes only') : taken.has(s) ? t('This name already exists') : undefined) });
    if (!name) return;
    const file = configFile();
    await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const old = await fs.promises.readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
    // Ajout en fin de fichier : le contenu existant n'est jamais réécrit.
    await fs.promises.appendFile(file, `${old && !old.endsWith('\n') ? '\n' : ''}${old ? '\n' : ''}Host ${name}\n    HostName ${h.host}\n${h.user ? `    User ${h.user}\n` : ''}${h.port ? `    Port ${h.port}\n` : ''}`, { mode: 0o600 });
    changed.fire(undefined);
    return name;
  }

  async function openConfig() {
    const file = configFile();
    if (!fs.existsSync(file)) { await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 }); await fs.promises.writeFile(file, '', { mode: 0o600, flag: 'a' }); }
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  }

  async function menu() {
    const h = currentHost();
    const items: (vscode.QuickPickItem & { cmd?: string })[] = [
      ...(h && !pool.connected(h) ? [{ label: '$(debug-restart) ' + t('Reconnect to {0}', h), cmd: 'reconnect' }] : []),
      { label: '$(arrow-right) ' + t('Connect in Current Window…'), cmd: 'connect' }, { label: '$(empty-window) ' + t('Connect in New Window…'), cmd: 'connectNew' },
      ...(h ? [{ label: '$(folder-opened) ' + t('Open a remote folder…'), cmd: 'openFolder' }] : []),
      { label: '$(terminal) ' + t('Open Remote Terminal'), cmd: 'terminal' },
      ...(h ? [{ label: '$(device-desktop) ' + t('Open Local Terminal'), cmd: 'localTerminal' }, { label: '$(multiple-windows) ' + t('New window on {0}', h), cmd: 'sameHost' }] : []),
      ...(h ? [{ label: '$(play) ' + t('Run a workspace task…'), cmd: 'runTask' }] : []),
      { label: '$(search) ' + t('Search in remote files…'), cmd: 'search' }, { label: '$(plug) ' + t('Forward a port…'), cmd: 'forward' },
      { label: '$(add) ' + t('Add a host…'), cmd: 'addHost' }, { label: '$(gear) ' + t('Open the SSH configuration'), cmd: 'openConfig' }, { label: '$(settings) ' + t('Settings'), cmd: 'settings' }, { label: '$(output) ' + t('Show Log'), cmd: 'log' },
      ...(h ? [{ label: '$(debug-disconnect) ' + t('Disconnect from {0}', h), cmd: 'disconnect' }] : []),
    ];
    const r = await vscode.window.showQuickPick(items, { title: 'SSH' });
    if (r?.cmd) await vscode.commands.executeCommand('sshRscode.' + r.cmd);
  }

  // --- Vues ---------------------------------------------------------------
  const hostUri = (h: string) => vscode.Uri.from({ scheme: 'rssh-host', authority: encodeHost(h), path: '/' });
  /** Infobulle d'une ligne : l'état, puis le rôle des trois boutons. */
  const help = (title: string, lines: string[] = []) => {
    const m = new vscode.MarkdownString('**', true).appendText(title).appendMarkdown('**\n\n');
    const l = lines.filter(Boolean).join(' · ');
    if (l) m.appendMarkdown('`' + l.replace(/`/g, '') + '`').appendMarkdown('\n\n');
    return m.appendMarkdown(`---\n\n$(arrow-right) ${t('Connect in Current Window…')}\n\n$(empty-window) ${t('Connect in New Window…')}\n\n$(terminal) ${t('Open Remote Terminal')}`);
  };
  const icon = (theme: string) => vscode.Uri.joinPath(ctx.extensionUri, 'media', `connected-${theme}.png`);
  const decorate = new vscode.EventEmitter<undefined>();
  const decorations: vscode.FileDecorationProvider = {
    onDidChangeFileDecorations: decorate.event,
    provideFileDecoration: u => (u.scheme === 'rssh-host' && pool.connected(decodeHost(u.authority)) ? { color: new vscode.ThemeColor('sshRscode.connectedForeground') } : undefined),
  };
  /** Espaces de travail puis dossiers récents d'un hôte, sans montrer deux fois le même espace. */
  const entries = (host: string, files = workspaces()[host] ?? []): Node[] => [
    ...files.map((file): Node => ({ k: 'workspace', host, file })),
    ...recents().filter(r => r.host === host && !files.includes(parseVirtual(r.path)?.file ?? '')).map((r): Node => ({ k: 'recent', r })),
  ];
  const tree: vscode.TreeDataProvider<Node> = {
    onDidChangeTreeData: changed.event,
    async getChildren(n) {
      if (n) return n.k === 'host' ? entries(n.host.name) : [];
      const known = hosts(), all = new Set([...Object.keys(workspaces()).filter(h => pool.connected(h)), ...recents().map(r => r.host)]);
      // Hôte tapé à la main, absent de la configuration : ses espaces de travail n'apparaissent que connecté.
      return [...known.map((host): Node => ({ k: 'host', host })), ...[...all].filter(h => !known.some(k => k.name === h)).flatMap(h => entries(h, pool.connected(h) ? undefined : []))];
    },
    getTreeItem(n) {
      const C = vscode.TreeItemCollapsibleState;
      if (n.k === 'host') {
        const h = n.host, on = pool.connected(h.name), it = new vscode.TreeItem(h.name, entries(h.name).length ? C.Expanded : C.None);
        it.id = 'h:' + h.name; it.contextValue = on ? 'host.on' : 'host';
        it.description = [on && t('connected'), describe(h)].filter(Boolean).join(' · ');
        // Image déjà verte : la couleur d'un ThemeIcon n'est pas respectée par tous les éditeurs.
        it.iconPath = on ? { light: icon('light'), dark: icon('dark') } : new vscode.ThemeIcon('vm');
        it.resourceUri = hostUri(h.name); it.tooltip = help(h.name, [on ? t('Connected') : t('Not connected'), describe(h)]);
        return it;
      }
      if (n.k === 'workspace') {
        const it = new vscode.TreeItem(path.posix.basename(n.file, '.code-workspace'), C.None);
        it.id = `w:${n.host}:${n.file}`; it.contextValue = 'workspace'; it.iconPath = new vscode.ThemeIcon('file-code');
        it.description = hosts().some(h => h.name === n.host) ? n.file : `${n.host} ${n.file}`; it.tooltip = help(`${n.host}:${n.file}`);
        return it;
      }
      const it = new vscode.TreeItem(path.posix.basename(n.r.path) || '/', C.None);
        it.tooltip = help(`${n.r.host}:${shown(n.r.path)}`); it.id = `r:${n.r.host}:${n.r.path}`; it.description = hosts().some(h => h.name === n.r.host) ? shown(n.r.path) : `${n.r.host} ${shown(n.r.path)}`; it.contextValue = 'recent'; it.iconPath = new vscode.ThemeIcon('folder'); return it;
    },
  };

  const cmd = (id: string, f: (n?: any, ...more: any[]) => unknown) => vscode.commands.registerCommand('sshRscode.' + id, async (n?: any, ...more: any[]) => { try { await f(n, ...more); } catch (e) { fail(e); } });
  const timer = setInterval(() => {
    if (vscode.window.state.focused) { void provider.poll(vscode.workspace.textDocuments.map(d => d.uri).filter(u => u.scheme === SCHEME)); void scm.tick(); }
  }, 8000);

  ctx.subscriptions.push(
    out, bar, new vscode.Disposable(() => overrides.forEach(d => d.dispose())), decorate, vscode.window.registerFileDecorationProvider(decorations), changed, askpass, scm, pool, new vscode.Disposable(() => clearInterval(timer)),
    vscode.workspace.registerFileSystemProvider(SCHEME, provider, { isCaseSensitive: true }),
    vscode.window.registerTreeDataProvider('sshRscode.hosts', tree), vscode.window.registerWebviewViewProvider('sshRscode.ports', portsView),
    vscode.window.onDidChangeActiveTextEditor(status), vscode.workspace.onDidChangeWorkspaceFolders(() => { status(); heal().catch(fail); void scanGit(); }),
    vscode.workspace.onDidSaveTextDocument(d => { if (d.uri.fsPath === vscode.Uri.file(configFile()).fsPath) changed.fire(undefined); }),
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('sshRscode')) changed.fire(undefined); }),
    cmd('menu', menu), cmd('connect', n => connect(n, 'reuse')), cmd('connectNew', n => connect(n, 'new')), cmd('openFolder', browse),
    vscode.window.onDidOpenTerminal(x => { replaceLocal(x).catch(fail); }),
    vscode.window.onDidCloseTerminal(x => { terminals.delete(x); ends.get(x)?.(); ends.delete(x); }),
    vscode.window.registerTerminalLinkProvider(links), vscode.window.registerTerminalLinkProvider(urls),
    cmd('terminal', n => terminal(n)), cmd('localTerminal', () => localTerminal()),
    cmd('sameHost', () => { const name = currentHost(); return name ? connect({ k: 'host', host: { name } }, 'new') : connect(undefined, 'new'); }),
    cmd('settings', () => vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${ctx.extension.id}`)), cmd('search', search), cmd('forward', forward), cmd('runTask', pickTask),
    vscode.workspace.onDidGrantWorkspaceTrust(() => { const h = currentHost(); if (h && pool.connected(h)) autoTasks(h).catch(fail); void scanGit(); }),
    cmd('gitCommit', a => scm.commit(a)), cmd('gitPull', a => scm.pull(a)), cmd('gitPush', a => scm.push(a)), cmd('gitRefresh', () => scm.scan()),
    cmd('gitStage', (...a) => scm.stage(true, a)), cmd('gitUnstage', (...a) => scm.stage(false, a)),
    cmd('openInTerminal', terminalAt), cmd('download', downloadFiles), cmd('gitHistory', u => scm.history(clicked(u))),
    cmd('addHost', addHost), cmd('openConfig', openConfig), cmd('refresh', () => { changed.fire(undefined); for (const h of new Set([...hosts().map(h => h.name), currentHost()])) if (h && pool.connected(h)) void scan(h); }),
    cmd('disconnect', disconnect), cmd('reconnect', () => reconnect()),
    cmd('forget', n => setRecents(recents().filter(r => r.host !== n?.r?.host || r.path !== n?.r?.path))), cmd('log', () => out.show()),
  );
  status();
  if (currentUri()) vscode.window.terminals.forEach(x => { replaceLocal(x, true).catch(fail); });
  heal().then(closed => closed ? undefined : resume()).catch(fail);
}

/** Chemin lisible : le fichier .code-workspace plutôt que son dossier virtuel. */
const shown = (p: string) => { const f = parseVirtual(p)?.file; return !f ? p : f.startsWith('[') ? (JSON.parse(f) as { path: string }[]).map(x => x.path).join(', ') : f; };

function describe(h: Host) { const a = [h.user, h.hostName].filter(Boolean).join('@'); return a === h.name ? '' : a; }

export function parseHost(s: string): { user?: string; host: string; port?: string } | undefined {
  const m = /^(?:ssh\s+)?(?:([\w.][\w.-]*)@)?([\w.][\w.-]*)(?::(\d{1,5}))?$/.exec(s.trim());
  if (!m) return;
  try { destination(m[2]); } catch { return; }
  return { user: m[1], host: m[2], port: m[3] };
}

export function deactivate() {}
