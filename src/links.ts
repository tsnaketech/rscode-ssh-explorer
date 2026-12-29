// Fichiers cités dans un terminal distant : l'éditeur, lui, cherche ces chemins sur l'ordinateur local.
import { posix } from 'node:path';
import { isFile, type Sftp } from './sftp';

export interface FileLink { start: number; length: number; path: string; line?: number; column?: number }

/** Noms possibles d'une ligne : entre guillemets (`ls` y met les espaces) ou sans espace, avec `:ligne:colonne`. */
export function candidates(line: string): FileLink[] {
  return [...line.matchAll(/(["'])(.+?)\1(?=\s|[:,;.)]|$)|\S+/g)].flatMap(m => {
    if (m[2]) return [{ start: m.index + 1, length: m[2].length, path: m[2] }];
    if (m[0].includes('://')) return [];
    const lead = /^[([{<"'`]*/.exec(m[0])![0].length;
    // Sans la ponctuation qui suit, ni les marques de `ls -F`.
    const word = m[0].slice(lead).replace(/[)\]}>"'`,;:.*@=|]+$/, '');
    // shortcut: un nom contenant « : » n'est reconnu qu'entre guillemets ; à revoir si le cas se présente.
    const p = /^([^:]+)(?::(\d+)(?::(\d+))?)?/.exec(word);
    return p ? [{ start: m.index + lead, length: p[0].length, path: p[1], line: p[2] ? +p[2] : undefined, column: p[3] ? +p[3] : undefined }] : [];
  });
}

/** Ceux qui existent sur le serveur, en chemin absolu. Sans `cwd`, un nom relatif est ignoré : il désignerait un autre fichier. */
export async function fileLinks(s: Sftp, line: string, cwd?: string): Promise<FileLink[]> {
  const list = candidates(line), home = list.some(l => l.path.startsWith('~/')) ? await s.realpath('.') : '';
  const found = await Promise.all(list.map(async l => {
    const p = l.path.startsWith('~/') ? posix.join(home, l.path.slice(2)) : l.path.startsWith('/') ? posix.normalize(l.path) : cwd && posix.join(cwd, l.path);
    return p && await s.stat(p).then(isFile, () => false) ? [{ ...l, path: p }] : [];
  }));
  return found.flat();
}

const MARK = 'SSH_EXPLORER_TERMINAL';
/** À placer avant le `exec` du shell, qui garde son numéro de processus : ses enfants héritent de la variable. */
export const markShell = (id: string) => `export ${MARK}=${id}:$$`;

/** Numéro du shell marqué `id`. Undefined sans `/proc` (serveur autre que Linux) ou avant la fin de la connexion. */
export async function shellPid(s: Sftp, id: string): Promise<string | undefined> {
  const pids = (await s.readdir('/proc').catch(() => [])).map(e => e.name).filter(n => /^\d+$/.test(n)).sort((a, b) => +b - +a);
  const re = new RegExp(`(?:^|\\0)${MARK}=${id}:(\\d+)\\0`);
  for (let i = 0; i < pids.length; i += 50) {
    const all = await Promise.all(pids.slice(i, i + 50).map(p => s.readFile(`/proc/${p}/environ`).then(b => re.exec(b.toString())?.[1], () => undefined)));
    const pid = all.find(Boolean);
    if (pid) return pid;
  }
}

/**
 * Dossier du programme au premier plan du terminal, par exemple un `bash` lancé par une tâche. Si c'est le shell marqué
 * lui-même ou s'il est illisible (`sudo -i`) : `dir`, le dossier de la tâche, sinon celui du shell.
 */
export async function shellCwd(s: Sftp, pid: string, dir?: string): Promise<string | undefined> {
  const cwd = (p: string) => s.realpath(`/proc/${p}/cwd`).catch(() => undefined);
  // Après le nom, entre parenthèses : état, parent, groupe, session, terminal, groupe au premier plan.
  const front = await s.readFile(`/proc/${pid}/stat`).then(b => b.toString().replace(/^.*\) /s, '').split(' ')[5], () => undefined);
  return (front && +front > 0 && front !== pid ? await cwd(front) : undefined) ?? dir ?? cwd(pid);
}
