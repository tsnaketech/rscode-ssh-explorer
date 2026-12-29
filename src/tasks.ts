// Tâches d'un .code-workspace, lancées sur le serveur : l'éditeur les exécuterait sur l'ordinateur local.
import { posix } from 'node:path';
import { shq } from './config';
import { parseJsonc, TASKS, type Folder } from './workspace';

export interface Run { label: string; script: string; /** Dossier de la tâche. */ cwd: string; icon?: string; color?: string; show: boolean; focus: boolean }
export interface Task extends Run { auto: boolean }

const str = (x: unknown) => (typeof x === 'string' ? x : undefined);

/**
 * Tâches `shell` et `process` du fichier. Une tâche sans commande ouvre un terminal par dépendance ; sinon, ou avec
 * `dependsOrder: sequence`, tout se suit dans un seul terminal.
 */
export function readTasks(text: string, folders: Folder[]): { task: Task; runs: Run[] }[] {
  const ws = parseJsonc(text), root = ws?.[TASKS] ?? ws?.tasks;
  // shortcut: serveur supposé Linux pour les variantes par système ; à revoir pour un serveur macOS.
  const list: any[] = (Array.isArray(root?.tasks) ? root.tasks : []).filter((x: any) => x && typeof x === 'object').map((x: any) => ({ ...x, ...x.linux, options: { ...root.options, ...x.options, ...x.linux?.options } }));
  const home = folders[0]?.path ?? '.';
  const vars = (s: string) => s.replace(/\$\{workspaceFolder(?::([^}]+))?\}/g, (all, name) => (name ? folders.find(f => f.name === name)?.path ?? all : home));
  const label = (x: any) => str(x.label) ?? str(x.taskName) ?? str(x.command) ?? '';

  const dir = (x: any) => posix.resolve(home, vars(str(x.options.cwd) ?? home));
  const own = (x: any): string | undefined => {
    const word = (a: any, quote: boolean) => { const v = vars(String(a?.value ?? a)); return quote || typeof a === 'object' || /\s/.test(v) ? shq(v) : v; };
    const command = str(x.command) ?? str(x.command?.value);
    if (!command || (x.type !== undefined && x.type !== 'shell' && x.type !== 'process')) return;
    const line = [x.type === 'shell' ? vars(command) : shq(vars(command)), ...(Array.isArray(x.args) ? x.args : []).map((a: any) => word(a, x.type !== 'shell'))].join(' ');
    const env = Object.entries(x.options.env ?? {}).filter(([k]) => /^[A-Za-z_]\w*$/.test(k)).map(([k, v]) => `export ${k}=${shq(vars(String(v)))}\n`).join('');
    return `(cd ${shq(dir(x))} || exit\n${env}${line}\n)`;
  };
  const run = (x: any, script: string): Run => ({ label: label(x), script, cwd: dir(x), icon: str(x.icon?.id), color: str(x.icon?.color), show: !['never', 'silent'].includes(x.presentation?.reveal), focus: x.presentation?.focus === true });
  const expand = (x: any, above: any[] = []): Run[] => {
    const deps = [x.dependsOn ?? []].flat().flatMap((d: any) => { const y = list.find(y => label(y) === (str(d) ?? d?.task)); return y && y !== x && !above.includes(y) ? expand(y, [...above, x]) : []; });
    const mine = own(x);
    if (!mine && x.dependsOrder !== 'sequence') return deps;
    const steps = [...deps.map(d => d.script), ...(mine ? [mine] : [])];
    return steps.length ? [run(x, steps.join(' && '))] : [];
  };
  return list.map(x => ({ task: { ...run(x, ''), auto: x.runOptions?.runOn === 'folderOpen' }, runs: expand(x) })).filter(x => x.task.label && x.runs.length);
}

/** Commande distante : l'environnement de connexion, puis une pause pour laisser lire la sortie. `ended` contient %s, le code. */
export const taskCommand = (r: Run, ended: string) => `exec "\${SHELL:-/bin/sh}" -lc ${shq(`trap : INT\n${r.script}\nprintf ${shq(`\\n${ended}`)} "$?"\nread -r _`)}`;
