// Lecture de la liste des hôtes. Les options elles-mêmes sont interprétées par ssh.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { t } from './i18n';

export interface Host { name: string; hostName?: string; user?: string }

export const defaultConfig = () => path.join(os.homedir(), '.ssh', 'config');

function words(s: string): string[] {
  return [...s.matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]);
}

function expand(pattern: string, base: string): string[] {
  if (pattern.startsWith('~')) pattern = path.join(os.homedir(), pattern.slice(1));
  if (!path.isAbsolute(pattern)) pattern = path.join(base, pattern);
  const dir = path.dirname(pattern), leaf = path.basename(pattern);
  if (!/[*?]/.test(leaf)) return [pattern];
  const re = new RegExp('^' + leaf.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
  try {
    return fs.readdirSync(dir).filter(f => re.test(f) && (leaf.startsWith('.') || !f.startsWith('.'))).sort().map(f => path.join(dir, f));
  } catch { return []; }
}

export function readHosts(file = defaultConfig()): Host[] {
  const hosts = new Map<string, Host>();
  const base = path.join(os.homedir(), '.ssh');
  const visit = (f: string, depth: number) => {
    let text: string;
    try { text = fs.readFileSync(f, 'utf8'); } catch { return; }
    let current: Host[] = [];
    for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const line = raw.trim();
      const m = /^([A-Za-z]+)(?:\s*=\s*|\s+)(.+)$/.exec(line);
      if (!m) continue;
      const key = m[1].toLowerCase();
      let args = words(m[2]);
      const comment = args.findIndex(a => a.startsWith('#'));
      if (comment >= 0) args = args.slice(0, comment);
      if (key === 'host') {
        current = args.filter(a => !/[*?!]/.test(a) && !a.startsWith('-')).map(name => {
          if (!hosts.has(name)) hosts.set(name, { name });
          return hosts.get(name)!;
        });
      } else if (key === 'match') current = [];
      else if (key === 'hostname') current.forEach(h => (h.hostName ??= args[0]));
      else if (key === 'user') current.forEach(h => (h.user ??= args[0]));
      else if (key === 'include' && depth < 16) args.forEach(p => expand(p, base).forEach(i => visit(i, depth + 1)));
    }
  };
  visit(file, 0);
  return [...hosts.values()];
}

/** Une autorité d'URI est insensible à la casse : on code les noms qui n'y survivraient pas. */
export function encodeHost(h: string): string {
  return /^[a-z0-9._-]+$/.test(h) && !h.startsWith('x--') ? h : 'x--' + Buffer.from(h).toString('hex');
}
export function decodeHost(a: string): string {
  a = a.split('+')[0]; // la suite désigne une racine de workspace (voir rootPath)
  return /^x--([0-9a-f]{2})+$/i.test(a) ? Buffer.from(a.slice(3), 'hex').toString() : a;
}

/** Accepte « alias », « user@hote » et « user@hote:port ». */
export function destination(host: string): string[] {
  if (!host || /^-|[\s\0]/.test(host)) throw new Error(t('Invalid host name: {0}', host));
  const m = /^((?:[^@]+@)?[^:@]+):(\d+)$/.exec(host);
  return m ? ['-p', m[2], '--', m[1]] : ['--', host];
}

export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
