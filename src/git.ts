// Dépôts Git du serveur : `git` y est lancé dans un shell gardé ouvert, un par hôte.
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { shq } from './config';
import type { Pool } from './connection';
import { t } from './i18n';

export interface Result { code: number; out: Buffer; err: string }

/** Rien ne doit attendre une saisie : personne ne la verrait. */
const SETUP = 'export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=false SSH_ASKPASS=false SSH_ASKPASS_REQUIRE=never GIT_EDITOR=true GIT_OPTIONAL_LOCKS=0 LC_MESSAGES=C\nexec 3>&1\n';
const MAX = 64 << 20;

/** Exécute des commandes l'une après l'autre par une seule connexion : ni attente ni mot de passe à chaque lecture. */
export class Shell {
  private live?: Promise<{ proc: ChildProcess; exit: Promise<Error> }>;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private pool: Pool, private host: string) {}

  get alive() { return !!this.live; }

  // shortcut: un push long retarde les lectures de l'hôte ; à revoir avec un second shell si cela gêne.
  run(script: string): Promise<Result> {
    const r = this.queue.then(() => this.one(script));
    this.queue = r.catch(() => {});
    return r;
  }

  private async one(script: string): Promise<Result> {
    if (!this.pool.connected(this.host)) throw new Error(t('Disconnected from {0}', this.host));
    if (!this.live) {
      const live = this.live = this.pool.spawn(this.host, [], ['sh']);
      const gone = () => { if (this.live === live) this.live = undefined; };
      live.then(l => { l.proc.stdin!.on('error', () => {}).write(SETUP); void l.exit.then(gone); }, gone);
    }
    const { proc, exit } = await this.live, mark = randomUUID(), end = `\n${mark}\n`;
    const parts: Buffer[] = []; let size = 0, tail = '';
    let onData!: (d: Buffer) => void;
    const done = new Promise<void>((ok, ko) => {
      onData = d => {
        parts.push(d); size += d.length; tail = (tail + d.toString('latin1')).slice(-end.length);
        if (tail === end) ok();
        else if (size > MAX) { this.live = undefined; proc.kill(); ko(new Error(t('Git returned too much data.'))); }
      };
    });
    proc.stdout!.on('data', onData);
    try {
      // La sortie passe telle quelle, puis viennent le code et les erreurs entre deux marques.
      proc.stdin!.write(`e=$( (\n${script}\n) 2>&1 >&3 3>&- </dev/null ); c=$?; printf '\\n%s\\n%s\\n%s\\n%s\\n' ${mark} "$c" "$e" ${mark}\n`);
      await Promise.race([done, exit.then(e => { throw e; })]);
    } finally { proc.stdout!.off('data', onData); }
    const all = Buffer.concat(parts), at = all.indexOf(end), rest = all.subarray(at + end.length, all.length - end.length).toString(), nl = rest.indexOf('\n');
    return { code: +rest.slice(0, nl), out: all.subarray(0, at), err: rest.slice(nl + 1).trim() };
  }

  /** Arrête la commande en cours et ferme la connexion. La suivante en ouvre une autre. */
  close() { void this.live?.then(l => l.proc.kill(), () => {}); }
}

export const git = (root: string, ...args: string[]) => ['git', '-C', root, ...args].map(shq).join(' ');

/** Dépôts de chaque dossier et de ses sous-dossiers directs, sans doublon. */
export async function findRepos(sh: Shell, dirs: string[]): Promise<string[]> {
  const { out, err } = await sh.run(`command -v git >/dev/null || { echo 'git: not found' >&2; exit 127; }
look() { r=$(git -C "$1" rev-parse --show-cdup --show-toplevel) && printf '%s\\0%s\\0' "$1" "$r"; }
for d in ${dirs.map(shq).join(' ')}; do
  if [ -e "$d/.git" ]; then look "$d"; else look "$d" 2>/dev/null; fi
  for g in "\${d%/}"/*/.git; do [ -e "$g" ] && look "\${g%/.git}"; done
done
true`);
  const f = out.toString().split('\0'), roots = new Set<string>();
  // --show-toplevel suit les liens symboliques : à la racine d'un dépôt, on garde le chemin ouvert dans l'éditeur.
  for (let i = 0; i + 1 < f.length; i += 2) { const nl = f[i + 1].indexOf('\n'); roots.add(nl > 0 ? f[i + 1].slice(nl + 1) : posix.normalize(f[i]).replace(/(.)\/$/, '$1')); }
  if (!roots.size && err) throw new Error(err);
  return [...roots].sort();
}

/** Une ligne du panneau. Un fichier modifié dans l'index puis à nouveau dans le dossier en a deux. */
export interface Change { group: 'merge' | 'index' | 'work'; letter: string; path: string; orig?: string; sub?: boolean }
export interface Status { branch?: string; upstream?: string; ahead: number; behind: number; changes: Change[] }

/** Le réglage `status.showUntrackedFiles=no` est respecté : il évite de parcourir tout un dossier personnel. */
export const statusScript = (root: string) =>
  `u=all; [ "$(${git(root, 'config', 'status.showUntrackedFiles')})" = no ] && u=no\n${git(root, 'status', '--porcelain=v2', '--branch', '-z')} --untracked-files=$u | head -c 8000000`;

/** Sortie de `git status --porcelain=v2 --branch -z`. Un dernier élément coupé est ignoré. */
export function parseStatus(text: string): Status {
  const f = text.split('\0').slice(0, -1), s: Status = { ahead: 0, behind: 0, changes: [] };
  for (let i = 0; i < f.length; i++) {
    const l = f[i], k = l[0], rest = (n: number) => l.split(' ').slice(n).join(' ');
    if (k === '#') {
      const [, key, ...v] = l.split(' ');
      if (key === 'branch.head' && v[0] !== '(detached)') s.branch = v[0];
      else if (key === 'branch.upstream') s.upstream = v[0];
      else if (key === 'branch.ab') { s.ahead = +v[0]; s.behind = -v[1]; }
    } else if (k === '?') s.changes.push({ group: 'work', letter: 'U', path: l.slice(2) });
    else if (k === 'u') s.changes.push({ group: 'merge', letter: '!', path: rest(10) });
    else if (k === '1' || k === '2') {
      const path = rest(k === '2' ? 9 : 8), from = k === '2' ? f[++i] : undefined, sub = l[5] === 'S';
      if (from === undefined && k === '2') break;
      for (const [letter, group] of [[l[2], 'index'], [l[3], 'work']] as const) if (letter !== '.') s.changes.push({ group, letter, path, ...(/[RC]/.test(letter) && { orig: from }), ...(sub && { sub }) });
    }
  }
  return s;
}

/** Noms pris tels quels, même avec « * ». Pour ces deux commandes seulement : un hook de commit hériterait de l'option. */
const exact = (root: string, l: Change[], ...args: string[]) => git(root, '--literal-pathspecs', ...args, '--', ...paths(l));
const paths = (l: Change[]) => [...new Set(l.flatMap(c => (c.letter === 'R' && c.orig ? [c.orig, c.path] : [c.path])))];
export const stageScript = (root: string, l: Change[]) => exact(root, l, 'add', '-A');
/** Avec des chemins, toujours : sans eux, `reset` abandonnerait une fusion en cours. */
export const unstageScript = (root: string, l: Change[]) => exact(root, l, 'reset', '-q');
export const commitScript = (root: string, message: string, all?: Change[]) => `${all ? stageScript(root, all) + ' && ' : ''}${git(root, 'commit', '-q', '-m', message)}`;
/** Fichiers en conflit qui contiennent encore les marques laissées par Git. */
export async function withMarkers(sh: Shell, root: string, l: Change[]): Promise<string[]> {
  if (!l.length) return [];
  const x = await sh.run(`cd ${shq(root)} && for f in ${l.map(c => shq(c.path)).join(' ')}; do grep -qE '^(<{7}|>{7}) ' "./$f" 2>/dev/null && printf '%s\\0' "$f"; done; true`);
  if (x.code) throw new Error(x.err);
  return x.out.toString().split('\0').filter(Boolean);
}
/** Une fusion attend son commit, même si son résultat ne change rien au dernier. */
export const merging = async (sh: Shell, root: string) => (await sh.run(git(root, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'))).code === 0;
/** Contenu d'un fichier dans un commit ou dans l'index, avec les conversions du dossier de travail. */
export const showScript = (root: string, ref: string, path: string) => git(root, 'cat-file', '--filters', (ref === 'index' ? ':0' : ref) + ':' + path);

/** Fichiers du dossier de travail qui diffèrent de `commit` : lettre de Git et chemin. */
export async function changedSince(sh: Shell, root: string, commit: string): Promise<{ letter: string; path: string }[]> {
  return nameStatus((await sh.run(git(root, 'diff', '--name-status', '--no-renames', '-z', commit, '--'))).out);
}
function nameStatus(out: Buffer): { letter: string; path: string }[] {
  const f = out.toString().split('\0');
  return f.flatMap((letter, i) => (i % 2 || !f[i + 1] ? [] : [{ letter, path: f[i + 1] }]));
}

export interface Commit { hash: string; author: string; ago: string; subject: string }
/** Derniers commits qui touchent `path`, fichier ou dossier relatif à la racine. */
// shortcut: 200 commits, sans suivre un fichier renommé (--follow) ; à revoir si l'historique paraît trop court.
export async function history(sh: Shell, root: string, path: string): Promise<Commit[]> {
  const x = await sh.run(git(root, '--literal-pathspecs', 'log', '--max-count=200', '--no-merges', '-z', '--format=%H%x00%an%x00%ar%x00%s', '--', path || '.'));
  if (x.code) throw new Error(x.err);
  const f = x.out.toString().split('\0'), l: Commit[] = [];
  for (let i = 0; i + 3 < f.length; i += 4) l.push({ hash: f[i], author: f[i + 1], ago: f[i + 2], subject: f[i + 3] });
  return l;
}
/** Fichiers de `path` changés par un commit. */
export async function changedBy(sh: Shell, root: string, hash: string, path: string) {
  const x = await sh.run(git(root, '--literal-pathspecs', 'diff-tree', '-r', '-z', '--root', '--no-commit-id', '--name-status', '--no-renames', hash, '--', path || '.'));
  if (x.code) throw new Error(x.err);
  return nameStatus(x.out);
}

/** Git ou `ssh` réclame une saisie que seul un terminal permet. */
export const needsTerminal = (err: string) => /terminal prompts disabled|could not read (Username|Password)|unable to read askpass|Permission denied \(|Host key verification failed|gpg failed to sign/i.test(err);
