// Panneau Source Control des dépôts du serveur (voir git.ts). L'extension Git de l'éditeur ne voit que l'ordinateur local.
import { posix } from 'node:path';
import * as vscode from 'vscode';
import type { Pool } from './connection';
import { changedBy, changedSince, commitScript, findRepos, git, history, merging, needsTerminal, parseStatus, Shell, showScript, stageScript, statusScript, unstageScript, withMarkers, type Change, type Result, type Status } from './git';
import { t } from './i18n';
import { hostOf, SCHEME, toUri, type Provider } from './provider';
import { parseVirtual } from './workspace';

/** Contenu d'un fichier dans un commit (`HEAD`, son numéro, ou celui-ci suivi de `^` pour le précédent), dans l'index (`index`) ou absent (`empty`), selon la requête. */
const ORIGINAL = 'rssh-git';
/** Au-delà, le panneau serait illisible et lent. */
const SHOWN = 5000;

type Item = vscode.SourceControlResourceState & { change: Change; repo: Repo };
interface Repo { host: string; root: string; sc: vscode.SourceControl; groups: Record<Change['group'], vscode.SourceControlResourceGroup>; status: Status; raw: string }

const COLORS: Record<string, string> = { A: 'added', D: 'deleted', R: 'renamed', C: 'renamed', U: 'untracked', '!': 'conflicting' };
const label = (letter: string) => ({ A: t('Added'), D: t('Deleted'), R: t('Renamed'), C: t('Copied'), U: t('Untracked'), '!': t('Conflict') }[letter] ?? t('Modified'));

const place = (u: vscode.Uri) => (u.authority && '//' + u.authority) + u.path;

export class Scm implements vscode.Disposable {
  private repos: Repo[] = [];
  private shells = new Map<string, Shell>();
  /** Dossiers ouverts : leur chemin sur le serveur et leur adresse dans l'éditeur. */
  private roots: { host: string; path: string; uri: vscode.Uri }[] = [];
  private badges = new Map<string, string>();
  private originals = new vscode.EventEmitter<vscode.Uri>();
  private decorated = new vscode.EventEmitter<vscode.Uri[] | undefined>();
  private own: vscode.Disposable[];
  private soon?: NodeJS.Timeout;
  private lastError = '';

  constructor(private pool: Pool, private provider: Provider, private log: (s: string) => void, private rscode: boolean) {
    this.own = [
      this.originals, this.decorated,
      vscode.workspace.registerTextDocumentContentProvider(ORIGINAL, { onDidChange: this.originals.event, provideTextDocumentContent: u => this.original(u) }),
      vscode.window.registerFileDecorationProvider({
        onDidChangeFileDecorations: this.decorated.event,
        provideFileDecoration: u => {
          const l = this.letter(u);
          return l ? { badge: l, tooltip: label(l), color: new vscode.ThemeColor(`gitDecoration.${COLORS[l] ?? 'modified'}ResourceForeground`), propagate: l !== 'D' } : undefined;
        },
      }),
      // Enregistrement, création, suppression, ou changement vu sur le serveur.
      provider.onDidChangeFile(() => { clearTimeout(this.soon); this.soon = setTimeout(() => void this.tick(true), 500); }),
      vscode.window.onDidChangeWindowState(s => { if (s.focused) void this.tick(true); }),
    ];
  }

  /** RSCode demande la lettre de rssh://hôte/x sous l'adresse file://hôte/x dans ce panneau, et file:///x dans l'Explorateur (file_decorations.rs). */
  private letter(u: vscode.Uri) { return u.scheme === SCHEME || (this.rscode && u.scheme === 'file') ? this.badges.get(place(u)) : undefined; }

  private shell(host: string) {
    let s = this.shells.get(host);
    if (!s) this.shells.set(host, s = new Shell(this.pool, host));
    return s;
  }

  /** Cherche les dépôts des dossiers ouverts. Un dépôt peut lancer ses propres programmes : rien sans approbation du workspace. */
  async scan() {
    if (!vscode.workspace.isTrusted) return;
    const roots: typeof this.roots = [];
    for (const f of vscode.workspace.workspaceFolders ?? []) {
      const host = f.uri.scheme === SCHEME ? hostOf(f.uri) : undefined;
      if (!host || !this.pool.connected(host)) continue;
      const v = parseVirtual(f.uri.path);
      if (v?.file && !v.folder) for (const x of await this.provider.folders(host, v.file)) roots.push({ host, path: x.path, uri: vscode.Uri.joinPath(f.uri, x.name) });
      else { const path = await this.provider.real(f.uri); if (path) roots.push({ host, path: path.replace(/(.)\/$/, '$1'), uri: f.uri }); }
    }
    const found: { host: string; root: string }[] = [];
    for (const host of new Set(roots.map(r => r.host))) for (const root of await findRepos(this.shell(host), roots.filter(r => r.host === host).map(r => r.path))) found.push({ host, root });
    // L'hôte a pu être quitté pendant la recherche.
    const kept = found.filter(f => this.pool.connected(f.host));
    this.roots = roots.sort((a, b) => b.path.length - a.path.length);
    this.keep(r => kept.some(f => f.host === r.host && f.root === r.root));
    for (const f of kept) if (!this.repos.some(r => f.host === r.host && f.root === r.root)) this.repos.push(this.create(f.host, f.root));
    void vscode.commands.executeCommand('setContext', 'sshRscode.git', this.repos.length > 0);
    await this.update();
  }

  /** Hôte quitté : ses dépôts disparaissent du panneau. */
  close(host: string) {
    this.shells.get(host)?.close();
    this.shells.delete(host);
    this.keep(r => r.host !== host);
    void vscode.commands.executeCommand('setContext', 'sshRscode.git', this.repos.length > 0);
  }
  private keep(f: (r: Repo) => boolean) {
    for (const r of this.repos) if (!f(r)) r.sc.dispose();
    this.repos = this.repos.filter(f);
    this.decorate();
  }

  private uri(host: string, path: string) {
    const r = this.roots.find(r => r.host === host && (path === r.path || path.startsWith(r.path.replace(/\/$/, '') + '/')));
    return r ? vscode.Uri.joinPath(r.uri, path.slice(r.path.length)) : toUri(host, path);
  }

  private create(host: string, root: string): Repo {
    // RSCode n'affiche que ce nom pour une racine en z:/ ; les autres éditeurs y ajoutent celui du dossier.
    const sc = vscode.scm.createSourceControl(ORIGINAL, this.rscode ? posix.basename(root) || '/' : 'Git', this.uri(host, root));
    const groups = { merge: sc.createResourceGroup('merge', t('Merge Changes')), index: sc.createResourceGroup('index', t('Staged Changes')), work: sc.createResourceGroup('work', t('Changes')) };
    groups.merge.hideWhenEmpty = groups.index.hideWhenEmpty = true;
    const r: Repo = { host, root, sc, groups, raw: '', status: { ahead: 0, behind: 0, changes: [] } };
    sc.inputBox.placeholder = t('Message (Ctrl+Enter to commit)');
    sc.acceptInputCommand = { command: 'sshRscode.gitCommit', title: t('Commit'), arguments: [this.key(r)] };
    // Marques dans la marge. RSCode ne les demande que pour les fichiers locaux.
    sc.quickDiffProvider = {
      provideOriginalResource: async u => {
        const path = u.scheme === SCHEME && hostOf(u) === host ? await this.provider.real(u) : undefined;
        return path && this.of(host, path) === r && this.letter(u) !== 'U' ? this.at(host, path, 'index') : undefined;
      },
    };
    return r;
  }
  private key = (r: Repo) => `${r.host}:${r.root}`;
  private of(host: string, path: string) {
    return this.repos.filter(r => r.host === host && path.startsWith(r.root.replace(/\/$/, '') + '/')).sort((a, b) => b.root.length - a.root.length)[0];
  }
  private at = (host: string, path: string, ref: string) => toUri(host, path).with({ scheme: ORIGINAL, query: ref });

  private async original(u: vscode.Uri): Promise<string> {
    if (u.query === 'empty') return '';
    const host = hostOf(u), r = this.of(host, u.path);
    if (!r) throw new Error(t('No Git repository for {0}', u.path));
    const x = await this.shell(host).run(showScript(r.root, /^(HEAD|[0-9a-f]{40,64}\^?)$/.test(u.query) ? u.query : 'index', posix.relative(r.root, u.path)));
    if (x.code) throw new Error(x.err);
    return x.out.toString();
  }

  private item(repo: Repo, change: Change): Item {
    const { host, root } = repo, { letter, group } = change, abs = posix.join(root, change.path), from = change.orig ? posix.join(root, change.orig) : abs;
    const file = this.uri(host, abs), name = posix.basename(abs);
    const open = { command: 'vscode.open', title: t('Open') }, diff = (a: vscode.Uri, b: vscode.Uri, where: string) => ({ ...open, command: 'vscode.diff', arguments: [a, b, `${name} (${where})`] });
    const command = change.sub ? undefined
      : group === 'index' ? diff(this.at(host, from, letter === 'A' ? 'empty' : 'HEAD'), this.at(host, abs, letter === 'D' ? 'empty' : 'index'), t('Staged'))
      : group === 'merge' || letter === 'U' || letter === 'A' ? { ...open, arguments: [file] }
      : diff(this.at(host, from, 'index'), letter === 'D' ? this.at(host, abs, 'empty') : file, t('Changes'));
    return { resourceUri: file, command, contextValue: group, decorations: { tooltip: label(letter), strikeThrough: letter === 'D' }, change, repo };
  }

  private decorate() {
    this.badges.clear();
    const uris: vscode.Uri[] = [];
    // Le dossier de travail passe après l'index : c'est l'état le plus récent.
    for (const r of this.repos) for (const g of ['index', 'work', 'merge'] as const) for (const i of r.groups[g].resourceStates as Item[]) {
      this.badges.set(place(i.resourceUri), i.change.letter);
      if (this.rscode) this.badges.set(i.resourceUri.path, i.change.letter);
      uris.push(this.rscode ? vscode.Uri.from({ scheme: 'file', path: i.resourceUri.path }) : i.resourceUri);
    }
    this.decorated.fire(undefined);
    // Citer les fichiers : un dossier replié ne montre sinon rien de ce qu'il contient.
    // shortcut: au-delà de 250, l'éditeur n'en garde qu'une partie ; à découper si des dossiers repliés restent sans point.
    if (uris.length) this.decorated.fire(uris);
  }

  // --- Lecture de l'état --------------------------------------------------
  private running?: Promise<void>;
  private again = false;
  private next = 0;
  /** Relit l'état des dépôts. Un appel pendant une lecture en demande une autre à la suite. */
  update(alive = false): Promise<void> {
    if (this.running) { this.again = true; return this.running; }
    return this.running = (async () => {
      const start = Date.now();
      try {
        do {
          this.again = false;
          // Connexion fermée : seule une action de l'utilisateur la rouvre, car elle peut redemander un mot de passe.
          for (const r of [...this.repos]) if (!alive || this.shell(r.host).alive) await this.read(r);
        } while (this.again);
      } finally { this.running = undefined; const now = Date.now(); this.next = now + 10 * (now - start); }
    })();
  }
  /** Relecture de fond, espacée si le dépôt est lent. */
  async tick(now = false) { if (this.repos.length && (now || Date.now() > this.next)) await this.update(true); }

  private async read(r: Repo) {
    try {
      const x = await this.shell(r.host).run(statusScript(r.root)), raw = x.out.toString();
      if (!raw.startsWith('# ')) throw new Error(x.err || 'git status');
      this.lastError = '';
      if (raw === r.raw || !this.repos.includes(r)) return;
      const s = r.status = parseStatus(raw);
      for (const g of ['merge', 'index', 'work'] as const) r.groups[g].resourceStates = s.changes.filter(c => c.group === g).slice(0, SHOWN).map(c => this.item(r, c));
      r.sc.count = s.changes.length;
      const move = [s.behind && `↓${s.behind}`, s.ahead && `↑${s.ahead}`].filter(Boolean).join(' ');
      r.sc.statusBarCommands = [{ command: 'sshRscode.gitRefresh', title: `$(git-branch) ${s.branch ?? t('detached')}${move && ' ' + move}`, tooltip: s.upstream ? `${s.branch} → ${s.upstream}` : t('Refresh') }];
      r.raw = raw;
      this.decorate();
      for (const d of vscode.workspace.textDocuments) if (d.uri.scheme === ORIGINAL && d.uri.query !== 'empty' && this.of(hostOf(d.uri), d.uri.path) === r) this.originals.fire(d.uri);
    } catch (e) {
      const m = `[${r.host}] ${r.root} : ${e instanceof Error ? e.message : e}`;
      if (m !== this.lastError) this.log(this.lastError = m);
    }
  }

  // --- Actions ------------------------------------------------------------
  /** Dépôt d'un bouton (SourceControl), du raccourci de validation (clé), sinon le seul ou celui choisi. */
  private async pick(a?: unknown): Promise<Repo | undefined> {
    const r = this.repos.find(r => r.sc === a || this.key(r) === a);
    if (r || this.repos.length < 2) return r ?? this.repos[0];
    return (await vscode.window.showQuickPick(this.repos.map(r => ({ label: posix.basename(r.root), description: this.key(r), r })), { title: 'Git' }))?.r;
  }

  private async run(r: Repo, script: string, cancel?: string): Promise<boolean> {
    let stopped = false, x: Result;
    try {
      x = await vscode.window.withProgress({ location: cancel ? vscode.ProgressLocation.Notification : vscode.ProgressLocation.SourceControl, title: cancel, cancellable: !!cancel }, (_p, tok) => {
        tok.onCancellationRequested(() => { stopped = true; this.shell(r.host).close(); });
        return this.shell(r.host).run(script);
      });
    } catch (e) { if (stopped) return false; throw e; }
    finally { void this.update(); }
    if (!x.code) return true;
    // Un conflit s'annonce sur la sortie ordinaire, après le détail du téléchargement.
    const m = `${x.err}\n${x.out}`.split('\n').filter(l => l.trim() && !/^hint:/.test(l)).join('\n');
    throw new Error(needsTerminal(m) ? `${m}\n${t('Git needs an answer from you: run this command in the remote terminal.')}` : m || `git: ${x.code}`);
  }

  /** `args` : des fichiers, ou un groupe entier. */
  async stage(on: boolean, args: unknown[]) {
    const items = args.flatMap(a => (a && typeof a === 'object' ? ('resourceStates' in a ? (a as vscode.SourceControlResourceGroup).resourceStates : [a]) : [])).filter((a): a is Item => !!a && 'change' in (a as Item));
    for (const r of new Set(items.map(i => i.repo))) {
      const l = items.filter(i => i.repo === r).map(i => i.change);
      const left = on ? await withMarkers(this.shell(r.host), r.root, l.filter(c => c.group === 'merge')) : [], yes = t('Stage Anyway');
      if (left.length && await vscode.window.showWarningMessage(t('Conflict markers remain. Stage these files as resolved?'), { modal: true, detail: left.join('\n') }, yes) !== yes) continue;
      await this.run(r, (on ? stageScript : unstageScript)(r.root, l));
    }
  }

  async commit(a?: unknown) {
    const r = await this.pick(a);
    if (!r) return;
    const message = r.sc.inputBox.value.trim();
    if (!message) return void vscode.window.showInformationMessage(t('Type a commit message first.'));
    await this.update();
    const of = (g: Change['group']) => r.status.changes.filter(c => c.group === g);
    if (of('merge').length) throw new Error(t('Resolve the conflicts, then stage the files before committing.'));
    if (!await this.saved(r, of('index'))) return;
    let all: Change[] | undefined;
    if (!of('index').length && !await merging(this.shell(r.host), r.root)) {
      all = of('work');
      if (!all.length) return void vscode.window.showInformationMessage(t('There is nothing to commit.'));
      const yes = t('Commit All');
      if (await vscode.window.showWarningMessage(t('No change is staged. Commit all changes?'), { modal: true, detail: t('Files: {0}', all.length) }, yes) !== yes) return;
    }
    if (await this.run(r, commitScript(r.root, message, all)) && r.sc.inputBox.value.trim() === message) r.sc.inputBox.value = '';
  }

  /**
   * Propose d'enregistrer les fichiers que le commit prendrait dans leur ancienne version : ceux de l'index, ou tous
   * ceux du dépôt si l'index est vide. Faux si l'utilisateur renonce.
   */
  private async saved(r: Repo, index: Change[]): Promise<boolean> {
    const docs: { d: vscode.TextDocument; path: string }[] = [];
    for (const d of vscode.workspace.textDocuments) {
      const path = d.isDirty && d.uri.scheme === SCHEME && hostOf(d.uri) === r.host ? await this.provider.real(d.uri) : undefined;
      if (path && this.of(r.host, path) === r && (!index.length || index.some(c => posix.join(r.root, c.path) === path))) docs.push({ d, path });
    }
    if (!docs.length) return true;
    const save = t('Save All and Commit'), anyway = t('Commit Anyway');
    const a = await vscode.window.showWarningMessage(t('Unsaved changes will not be part of the commit.'), { modal: true, detail: docs.map(x => posix.relative(r.root, x.path)).join('\n') }, save, anyway);
    if (a !== save) return a === anyway;
    for (const { d, path } of docs) if (!await d.save()) throw new Error(t('{0} could not be saved. Nothing was committed.', path));
    // L'index garde la version d'avant l'enregistrement : on y remet ces fichiers.
    if (index.length) await this.run(r, stageScript(r.root, index.filter(c => docs.some(x => x.path === posix.join(r.root, c.path)))));
    await this.update();
    return true;
  }

  async push(a?: unknown) {
    const r = await this.pick(a);
    if (!r) return;
    const { branch, upstream } = r.status, title = t('Pushing {0}…', posix.basename(r.root));
    if (upstream) return void await this.run(r, git(r.root, 'push'), title);
    if (!branch) throw new Error(t('No branch is checked out.'));
    const remotes = (await this.shell(r.host).run(git(r.root, 'remote'))).out.toString().split('\n').filter(Boolean);
    if (!remotes.length) throw new Error(t('This repository has no remote.'));
    const remote = remotes.includes('origin') ? 'origin' : remotes[0], yes = t('Publish');
    if (await vscode.window.showWarningMessage(t('"{0}" is not on the remote yet. Publish it to {1}?', branch, `${remote}/${branch}`), { modal: true }, yes) === yes) await this.run(r, git(r.root, 'push', '-u', '--', remote, `refs/heads/${branch}`), title);
  }

  async pull(a?: unknown) {
    const r = await this.pick(a);
    if (!r) return;
    const sh = this.shell(r.host), before = (await sh.run(git(r.root, 'rev-parse', 'HEAD'))).out.toString().trim();
    try { await this.run(r, git(r.root, 'pull'), t('Pulling {0}…', posix.basename(r.root))); }
    finally {
      // Même après un conflit. Sans connexion, il n'y a plus rien à signaler.
      const T = vscode.FileChangeType, list = await changedSince(sh, r.root, before).catch(() => []);
      this.provider.changed(list.slice(0, SHOWN).map(f => ({ type: f.letter === 'A' ? T.Created : f.letter === 'D' ? T.Deleted : T.Changed, uri: this.uri(r.host, posix.join(r.root, f.path)) })));
    }
  }

  /** Commits d'un fichier ou d'un dossier, puis les différences de celui qui est choisi. */
  async history(u: vscode.Uri) {
    const host = hostOf(u), path = await this.provider.real(u), r = path && this.of(host, path + '/');
    if (!r) throw new Error(t('No Git repository for {0}', path ?? u.path));
    const sh = this.shell(host), rel = posix.relative(r.root, path), title = t('History: {0}', rel || posix.basename(r.root));
    const commits = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title }, () => history(sh, r.root, rel));
    if (!commits.length) return void vscode.window.showInformationMessage(t('No commit for {0}.', path));
    const c = (await vscode.window.showQuickPick(commits.map(c => ({ label: c.subject, description: `${c.author}, ${c.ago}`, detail: c.hash.slice(0, 8), c })), { title, matchOnDescription: true, matchOnDetail: true }))?.c;
    if (!c) return;
    const files = (await changedBy(sh, r.root, c.hash, rel)).map(f => ({ label: f.path, description: label(f.letter), f }));
    const f = (files.length > 1 ? await vscode.window.showQuickPick(files, { title: c.subject }) : files[0])?.f;
    if (!f) return;
    const abs = posix.join(r.root, f.path);
    await vscode.commands.executeCommand('vscode.diff', this.at(host, abs, f.letter === 'A' ? 'empty' : c.hash + '^'), this.at(host, abs, f.letter === 'D' ? 'empty' : c.hash), `${posix.basename(abs)} (${c.hash.slice(0, 8)})`);
  }

  dispose() { clearTimeout(this.soon); this.shells.forEach(s => s.close()); this.repos.forEach(r => r.sc.dispose()); this.own.forEach(d => d.dispose()); }
}
