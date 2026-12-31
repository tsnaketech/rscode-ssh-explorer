// Éléments visés par « Copy Path » et adresse distante de chacun. Sans vscode, pour être testé.
import { encodeHost } from './config';

export interface Address { scheme: string; authority: string; path: string }

/** Arguments d'un menu : l'Explorateur envoie la sélection en second, un onglet { groupId, editorIndex }. */
export function picked<T extends { path: string }>(u?: T, all?: unknown): T[] {
  if (!u?.path) return [];
  return Array.isArray(all) && all.some(x => String(x) === String(u)) ? all : [u];
}

/** Adresse d'une ligne copiée par RSCode sous la forme \\hôte\chemin, comme pour un onglet. Undefined pour un autre hôte. */
export function hostLine(line: string, host?: string): { authority: string; path: string } | undefined {
  const m = /^\\\\([^\\]+)(\\.*)$/.exec(line);
  return m && host && m[1].split('+')[0] === encodeHost(host) ? { authority: m[1], path: m[2].replace(/\\/g, '/') } : undefined;
}

/** RSCode donne file:///x pour rssh://hôte/x, sauf pour une racine (explorer_actions.rs) : le dossier ouvert qui le contient dit l'hôte. */
export function locate(u: Address, folders: readonly Address[]): Address | undefined {
  if (u.scheme === 'rssh') return u;
  const inside = (f: Address) => (u.path + '/').startsWith(f.path.replace(/\/$/, '') + '/');
  const f = folders.filter(f => f.scheme === 'rssh' && inside(f)).sort((a, b) => b.path.length - a.path.length)[0];
  return f && { scheme: f.scheme, authority: f.authority, path: u.path };
}
