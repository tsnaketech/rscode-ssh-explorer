// RSCode ne sait pas ouvrir un .code-workspace distant : il perd l'hôte et plante au premier clic.
// Sous Windows, il reçoit de vraies racines par un fichier local (voir rootsFile). Ailleurs, un workspace à plusieurs
// dossiers est présenté comme un seul dossier virtuel qui les regroupe :
//   /.rssh-workspace/<chemin du fichier en hexadécimal>/<nom>/<dossier>/…
import { posix, resolve } from 'node:path';
import { decodeHost, encodeHost } from './config';
import type { Pool } from './connection';

export interface Folder { name: string; path: string }
const ROOT = '/.rssh-workspace';
/** Clé des tâches dans le fichier local. Sous `tasks`, l'éditeur les lancerait sur l'ordinateur au lieu du serveur. */
export const TASKS = 'sshRscode.tasks';

/** JSON avec commentaires et virgules finales, comme l'accepte VS Code. */
export function parseJsonc(text: string): any {
  const clean = text.replace(/^\uFEFF/, '').replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, s) => s ?? ' ');
  return JSON.parse(clean.replace(/("(?:[^"\\]|\\.)*")|,(\s*[}\]])/g, (_, s, e) => s ?? e));
}

export function readFolders(text: string, file: string): Folder[] {
  const list = parseJsonc(text)?.folders, used = new Set<string>(), out: Folder[] = [];
  for (const f of Array.isArray(list) ? list : []) {
    let p: string | undefined;
    if (typeof f?.path === 'string') p = f.path;
    else if (typeof f?.uri === 'string') { const m = /^(vscode-remote|file):\/\/[^/]*(\/.*)$/.exec(f.uri); if (m) p = decodeURIComponent(m[2]); }
    if (!p || /^[A-Za-z]:[\\/]/.test(p)) continue;
    p = posix.resolve(posix.dirname(file), p);
    const base = (typeof f.name === 'string' && f.name.replace(/\//g, '-').trim()) || posix.basename(p) || 'racine';
    let name = base === '.' || base === '..' ? 'dossier' : base;
    for (let i = 2; used.has(name); i++) name = `${base} (${i})`;
    used.add(name); out.push({ name, path: p });
  }
  return out;
}

/** Même dossier virtuel quand la liste est connue mais que le fichier n'est pas sur le serveur. */
export const virtualList = (name: string, list: Folder[]) => `${ROOT}/${Buffer.from(JSON.stringify(list)).toString('hex')}/${name.replace(/\//g, '-') || 'workspace'}`;

/** Donne à chaque chemin un nom unique. */
export function named(paths: { path: string; name?: string }[]): Folder[] {
  return readFolders(JSON.stringify({ folders: paths }), '/');
}

/** Hôte d'une adresse VS Code « ssh-remote+hôte », dont le nom est parfois codé en hexadécimal. */
export function sshRemoteHost(authority: string): string | undefined {
  const m = /^ssh-remote\+(.+)$/.exec(decodeURIComponent(authority));
  if (!m) return;
  if (/^(?:[0-9a-f]{2})+$/i.test(m[1])) try {
    const j = JSON.parse(Buffer.from(m[1], 'hex').toString());
    if (typeof j?.hostName === 'string') return (j.user ? j.user + '@' : '') + j.hostName + (j.port ? ':' + j.port : '');
  } catch { /* nom ordinaire */ }
  return m[1];
}

export const virtualPath = (file: string) => `${ROOT}/${Buffer.from(file).toString('hex')}/${posix.basename(file, '.code-workspace') || 'workspace'}`;

// Un clic ou un glisser sur une racine distante fait planter RSCode (jusqu'à 1.151.0.5) s'il lui trouve un dossier parent.
// Une lettre de lecteur n'en a pas : rssh://<hôte>+<chemin réel en hexadécimal>/z:/…
const ROOT_URI = /^rssh:\/\/([^/]+)\/([a-z])(?::|%3A)\/?$/i;
const rootBase = (authority: string) => { const m = /^[^+]+\+((?:[0-9a-f]{2})+)$/i.exec(authority); return m ? Buffer.from(m[1], 'hex').toString() : undefined; };
/** Chemin réel sous une racine de ce type, undefined pour toute autre adresse. */
export function rootPath(authority: string, p: string): string | undefined {
  const base = rootBase(authority), m = /^\/[a-z]:(\/.*)?$/i.exec(p);
  return base && m ? posix.join(base, m[1] ?? '').replace(/(.)\/$/, '$1') : undefined;
}

/**
 * Contenu du .code-workspace local qui présente `list` comme de vraies racines, que RSCode sait réordonner.
 * `old` est sa version précédente : elle garde l'ordre choisi par l'utilisateur. Undefined s'il manque des lettres.
 * `source` est le fichier d'origine : ses réglages passent avant ceux de `old`, ses tâches les remplacent.
 */
export function rootsFile(host: string, list: Folder[], old: string | undefined, free: (letter: string) => boolean, source?: string): string | undefined {
  let ws: any = {};
  try { if (old) ws = parseJsonc(old) ?? {}; } catch { /* fichier abîmé : on le refait */ }
  try {
    const from = source && parseJsonc(source);
    if (from) ws = { ...ws, settings: { ...ws.settings, ...from.settings }, [TASKS]: from[TASKS] ?? from.tasks };
  } catch { /* illisible : on garde la version précédente */ }
  const entries: any[] = Array.isArray(ws.folders) ? ws.folders : [];
  const known = entries.flatMap(f => { const m = ROOT_URI.exec(f?.uri ?? ''), p = m && rootBase(decodeURIComponent(m[1])); return p ? [{ path: p, letter: m[2].toLowerCase() }] : []; });
  const letters = new Set([...'zyxwvutsrqponmlkjihgfedcba'].filter(free));
  if (list.length > letters.size) return;
  const rank = (f: Folder) => { const i = known.findIndex(k => k.path === f.path); return i < 0 ? known.length : i; };
  const kept = new Map<Folder, string>();
  for (const f of list) { const l = known.find(k => k.path === f.path)?.letter; if (l && letters.delete(l)) kept.set(f, l); }
  const spare = [...letters];
  const folders = [...list].sort((a, b) => rank(a) - rank(b)).map(f => ({ name: f.name, uri: `rssh://${encodeHost(host)}+${Buffer.from(f.path).toString('hex')}/${kept.get(f) ?? spare.shift()}:/` }));
  // Les dossiers locaux ajoutés à la main restent.
  return JSON.stringify({ ...ws, folders: [...folders, ...entries.filter(f => !/^rssh:/i.test(f?.uri ?? ''))] }, null, 2) + '\n';
}

/** Dossiers locaux d'un .code-workspace en chemins absolus : relatifs, ils se perdraient dans une copie rangée ailleurs que `dir`. */
export function absoluteFolders(text: string, dir: string): string {
  const ws = parseJsonc(text);
  return JSON.stringify({ ...ws, folders: ws.folders.map((f: any) => typeof f?.path === 'string' ? { ...f, path: resolve(dir, f.path) } : f) });
}

export type Virtual = { file?: string; folder?: string; rest: string };
/** Undefined pour un chemin ordinaire. Sans `file`, c'est un dossier intermédiaire vide. */
export function parseVirtual(p: string): Virtual | undefined {
  if (p !== ROOT && !p.startsWith(ROOT + '/')) return;
  const m = /^\/\.rssh-workspace\/((?:[0-9a-f]{2})+)\/[^/]+(?:\/([^/]+)(\/.*)?)?\/?$/.exec(p);
  return m ? { file: Buffer.from(m[1], 'hex').toString(), folder: m[2], rest: m[3] ?? '' } : { rest: '' };
}

/** Fichiers .code-workspace du dossier personnel distant, sur trois niveaux, sans les dossiers cachés. */
export async function findWorkspaces(pool: Pool, host: string): Promise<string[]> {
  const home = await (await pool.get(host)).realpath('.');
  const { out } = await pool.exec(host, "find . -maxdepth 3 \\( -name '.?*' -o -name node_modules \\) -prune -o -type f -name '*.code-workspace' -print 2>/dev/null | head -n 50");
  return out.split('\n').filter(l => l.startsWith('./')).map(l => posix.join(home, l)).sort();
}

export interface WindowState {
  rscode: boolean;
  remoteName?: string;
  windows: boolean;
  workspace?: { scheme: string; path: string };
  folders: { scheme: string; authority: string; path: string; fsPath: string; name: string }[];
}
export type Plan = { do: 'nothing' | 'close' } | { do: 'reopen'; host: string; list: Folder[] };

/**
 * RSCode ouvre de lui-même (récents, restauration, fichier local créé par VS Code) des workspaces dont les
 * dossiers sont distants, sans savoir les lire, et plante au premier clic dans l'explorateur. On rouvre alors
 * les mêmes dossiers sous une forme qu'il accepte.
 * Ailleurs, une fenêtre WSL, conteneur ou Remote-SSH appartient à l'éditeur : on n'y touche jamais.
 */
export function planWindow(w: WindowState): Plan {
  if (!w.rscode && w.remoteName) return { do: 'nothing' };
  const own = (s?: string) => s === 'rssh';
  const lost = w.folders.some(f => f.scheme === 'vscode-remote' || (w.windows && f.scheme === 'file' && /^[\\/](?![\\/])/.test(f.fsPath)));
  const grouped = w.folders.some(f => own(f.scheme) && rootPath(f.authority, f.path) === undefined) && (w.folders.length > 1 || !!w.workspace);
  if (!lost && !grouped && !own(w.workspace?.scheme)) return { do: 'nothing' };
  const remote = w.folders.flatMap(f => {
    const host = own(f.scheme) ? decodeHost(f.authority) : f.scheme === 'vscode-remote' ? sshRemoteHost(f.authority) : undefined;
    return host ? [{ host, path: rootPath(f.authority, f.path) ?? f.path, name: f.name }] : [];
  });
  const host = remote[0]?.host, list = named(remote.filter(f => f.host === host));
  if (host && list.length) return { do: 'reopen', host, list };
  return { do: w.rscode ? 'close' : 'nothing' };
}
