import { posix } from 'node:path';
import * as vscode from 'vscode';
import { decodeHost, encodeHost } from './config';
import type { Pool } from './connection';
import { parseVirtual, readFolders, rootPath, type Folder } from './workspace';
import { Flag, isDir, isFile, isLink, SftpError, type Attrs } from './sftp';
import { t } from './i18n';

export const SCHEME = 'rssh';
export const toUri = (host: string, path: string) => vscode.Uri.from({ scheme: SCHEME, authority: encodeHost(host), path: path.startsWith('/') ? path : '/' + path });
export const hostOf = (u: vscode.Uri) => decodeHost(u.authority);

const kind = (a: Attrs) => isDir(a) ? vscode.FileType.Directory : isFile(a) ? vscode.FileType.File : vscode.FileType.Unknown;

export class Provider implements vscode.FileSystemProvider {
  private em = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.em.event;
  private seen = new Map<string, number>();
  constructor(private pool: Pool) {}

  private workspaces = new Map<string, { at: number; folders: Promise<Folder[]> }>();

  /** Dossiers réels d'un .code-workspace du serveur. */
  folders(host: string, file: string): Promise<Folder[]> {
    if (file.startsWith('[')) return Promise.resolve(JSON.parse(file) as Folder[]);
    const key = host + '\0' + file, old = this.workspaces.get(key);
    if (old && Date.now() - old.at < 30_000) return old.folders;
    const folders = this.pool.get(host).then(s => s.readFile(file)).then(b => readFolders(b.toString(), file));
    this.workspaces.set(key, { at: Date.now(), folders });
    folders.catch(() => this.workspaces.delete(key));
    return folders;
  }

  /** Chemin réel sur le serveur, ou undefined pour un niveau purement virtuel. */
  async real(uri: vscode.Uri): Promise<string | undefined> {
    if (uri.authority.includes('+')) return rootPath(uri.authority, uri.path);
    const v = parseVirtual(uri.path);
    if (!v) return uri.path;
    if (!v.file || !v.folder) return undefined;
    const f = (await this.folders(hostOf(uri), v.file)).find(x => x.name === v.folder);
    if (!f) throw vscode.FileSystemError.FileNotFound(uri);
    return posix.join(f.path, v.rest);
  }

  private async run<T>(uri: vscode.Uri, f: (s: Awaited<ReturnType<Pool['get']>>, path: string) => Promise<T>, virtual?: () => Promise<T>): Promise<T> {
    try {
      const p = await this.real(uri);
      if (p === undefined) { if (virtual) return await virtual(); throw vscode.FileSystemError.NoPermissions(uri); }
      return await f(await this.pool.get(hostOf(uri)), p);
    }
    catch (e) {
      if (e instanceof vscode.FileSystemError) throw e;
      if (e instanceof SftpError) {
        if (e.code === 2) throw vscode.FileSystemError.FileNotFound(uri);
        if (e.code === 3) throw vscode.FileSystemError.NoPermissions(uri);
        throw new Error(e.message);
      }
      throw vscode.FileSystemError.Unavailable((e as Error).message);
    }
  }

  /** Détecte les modifications faites sur le serveur pour les fichiers ouverts. */
  async poll(uris: vscode.Uri[]) {
    const keys = new Set(uris.map(String));
    for (const k of this.seen.keys()) if (!keys.has(k)) this.seen.delete(k);
    for (const u of uris) {
      if (!this.pool.connected(hostOf(u))) continue;
      try {
        const a = await this.run(u, (s, p) => s.stat(p)), k = u.toString(), old = this.seen.get(k), now = a.mtime * 1e6 + (a.size % 1e6);
        this.seen.set(k, now);
        if (old !== undefined && old !== now) this.em.fire([{ type: vscode.FileChangeType.Changed, uri: u }]);
      } catch { /* nouvelle tentative au prochain passage */ }
    }
  }

  /** Fichiers modifiés sur le serveur par une commande : l'éditeur relit les siens et son explorateur. */
  changed(events: vscode.FileChangeEvent[]) { this.em.fire(events); }

  watch() { return new vscode.Disposable(() => {}); }

  stat(uri: vscode.Uri) {
    return this.run(uri, async (s, p) => {
      const l = await s.lstat(p);
      const a = isLink(l) ? await s.stat(p).catch(() => undefined) : l;
      const t = a ? kind(a) : vscode.FileType.Unknown;
      return { type: isLink(l) ? t | vscode.FileType.SymbolicLink : t, ctime: 0, mtime: (a ?? l).mtime * 1000, size: (a ?? l).size };
    }, async () => ({ type: vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0 }));
  }

  readDirectory(uri: vscode.Uri) {
    return this.run(uri, async (s, p) => Promise.all((await s.readdir(p)).map(async ({ name, attrs }): Promise<[string, vscode.FileType]> => {
      if (!isLink(attrs)) return [name, kind(attrs)];
      const a = await s.stat(p.replace(/\/$/, '') + '/' + name).catch(() => undefined);
      return [name, (a ? kind(a) : vscode.FileType.Unknown) | vscode.FileType.SymbolicLink];
    })), async () => {
      const v = parseVirtual(uri.path);
      return v?.file ? (await this.folders(hostOf(uri), v.file)).map((f): [string, vscode.FileType] => [f.name, vscode.FileType.Directory]) : [];
    });
  }

  readFile(uri: vscode.Uri): Promise<Uint8Array> { return this.run(uri, (s, p) => s.readFile(p)); }

  async writeFile(uri: vscode.Uri, data: Uint8Array, o: { create: boolean; overwrite: boolean }) {
    await this.run(uri, async (s, p) => {
      const exists = await s.stat(p).then(a => a, e => { if (e instanceof SftpError && e.code === 2) return undefined; throw e; });
      if (!exists && !o.create) throw vscode.FileSystemError.FileNotFound(uri);
      if (exists && isDir(exists)) throw vscode.FileSystemError.FileIsADirectory(uri);
      if (exists && o.create && !o.overwrite) throw vscode.FileSystemError.FileExists(uri);
      await s.writeFile(p, data, Flag.WRITE | (exists ? Flag.TRUNC : Flag.CREAT | Flag.TRUNC));
      this.seen.delete(uri.toString());
      this.em.fire([{ type: exists ? vscode.FileChangeType.Changed : vscode.FileChangeType.Created, uri }]);
    });
  }

  async createDirectory(uri: vscode.Uri) {
    await this.run(uri, (s, p) => s.mkdir(p));
    this.em.fire([{ type: vscode.FileChangeType.Created, uri }]);
  }

  /** Les dossiers réunis par un workspace ne se suppriment ni ne se renomment depuis la vue. */
  private guard(uri: vscode.Uri) { if (uri.authority.includes('+') && !/^\/[^/]+\/./.test(uri.path)) throw vscode.FileSystemError.NoPermissions(uri); const v = parseVirtual(uri.path); if (v && !v.rest.replace(/\/$/, '')) throw vscode.FileSystemError.NoPermissions(uri); }

  async delete(uri: vscode.Uri, o: { recursive: boolean }) {
    this.guard(uri);
    if (uri.path === '/' || uri.path === '') throw vscode.FileSystemError.NoPermissions(uri);
    await this.run(uri, (s, p) => s.remove(p, o.recursive));
    this.em.fire([{ type: vscode.FileChangeType.Deleted, uri }]);
  }

  async rename(a: vscode.Uri, b: vscode.Uri, o: { overwrite: boolean }) {
    this.guard(a); this.guard(b);
    if (hostOf(a) !== hostOf(b)) throw new Error(t('Cannot move files between two hosts.'));
    await this.run(a, async (s, from) => {
      const to = await this.real(b);
      if (to === undefined) throw vscode.FileSystemError.NoPermissions(b);
      const exists = await s.lstat(to).then(() => true, e => { if (e instanceof SftpError && e.code === 2) return false; throw e; });
      if (exists && !o.overwrite) throw vscode.FileSystemError.FileExists(b);
      await s.rename(from, to, exists);
    });
    this.em.fire([{ type: vscode.FileChangeType.Deleted, uri: a }, { type: vscode.FileChangeType.Created, uri: b }]);
  }
}
