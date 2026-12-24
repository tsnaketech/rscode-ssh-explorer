// Client SFTP version 3 (draft-ietf-secsh-filexfer-02) au-dessus de deux flux.
import type { Readable, Writable } from 'node:stream';
import { t } from './i18n';

const T = { INIT: 1, VERSION: 2, OPEN: 3, CLOSE: 4, READ: 5, WRITE: 6, LSTAT: 7, SETSTAT: 9, OPENDIR: 11, READDIR: 12, REMOVE: 13, MKDIR: 14, RMDIR: 15, REALPATH: 16, STAT: 17, RENAME: 18, STATUS: 101, HANDLE: 102, DATA: 103, NAME: 104, ATTRS: 105, EXT: 200 };
export const Flag = { READ: 1, WRITE: 2, APPEND: 4, CREAT: 8, TRUNC: 16, EXCL: 32 };
const CHUNK = 32768, WINDOW = 32, MAX_PACKET = 16 << 20;

export interface Attrs { size: number; mode: number; mtime: number; atime: number }
export interface Entry { name: string; attrs: Attrs }
export class SftpError extends Error { constructor(public code: number, msg: string) { super(msg); } }
export const isDir = (a: Attrs) => (a.mode & 0o170000) === 0o040000;
export const isLink = (a: Attrs) => (a.mode & 0o170000) === 0o120000;
export const isFile = (a: Attrs) => (a.mode & 0o170000) === 0o100000;

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const str = (s: string | Uint8Array) => { const b = Buffer.from(s as string); return Buffer.concat([u32(b.length), b]); };

class Reader {
  constructor(private b: Buffer, private p = 0) {}
  u32() { const v = this.b.readUInt32BE(this.p); this.p += 4; return v; }
  u64() { const v = Number(this.b.readBigUInt64BE(this.p)); this.p += 8; return v; }
  bytes() {
    const n = this.u32();
    if (this.p + n > this.b.length) throw new Error(t('Truncated SFTP packet'));
    return this.b.subarray(this.p, (this.p += n));
  }
  str() { return this.bytes().toString(); }
  get more() { return this.p < this.b.length; }
  attrs(): Attrs {
    const f = this.u32(), a: Attrs = { size: 0, mode: 0, mtime: 0, atime: 0 };
    if (f & 1) a.size = this.u64();
    if (f & 2) { this.u32(); this.u32(); }
    if (f & 4) a.mode = this.u32();
    if (f & 8) { a.atime = this.u32(); a.mtime = this.u32(); }
    if (f & 0x80000000) for (let n = this.u32(); n > 0; n--) { this.bytes(); this.bytes(); }
    return a;
  }
}

type Reply = { type: number; r: Reader };
type Waiter = { ok(v: Reply): void; ko(e: Error): void };

export class Sftp {
  private id = 0;
  private waiting = new Map<number, Waiter>();
  private parts: Buffer[] = [];
  private have = 0;
  private dead?: Error;
  private ext = new Set<string>();
  readonly ready: Promise<void>;
  private hello!: { ok(): void; ko(e: Error): void };

  constructor(input: Readable, private out: Writable) {
    this.ready = new Promise((ok, ko) => (this.hello = { ok, ko }));
    this.ready.catch(() => {});
    input.on('data', (d: Buffer) => { try { this.feed(d); } catch (e) { this.fail(e as Error); } });
    out.on('error', e => this.fail(e));
    this.raw(T.INIT, u32(3));
  }

  fail(e: Error) {
    if (this.dead) return;
    this.dead = e;
    this.hello.ko(e);
    for (const w of this.waiting.values()) w.ko(e);
    this.waiting.clear();
  }

  private raw(type: number, ...parts: Buffer[]) {
    const len = 1 + parts.reduce((n, p) => n + p.length, 0);
    this.out.write(Buffer.concat([u32(len), Buffer.from([type]), ...parts]));
  }

  private feed(d: Buffer) {
    if (this.dead) return;
    this.parts.push(d); this.have += d.length;
    while (this.have >= 4) {
      if (this.parts[0].length < 4) this.parts = [Buffer.concat(this.parts)];
      const n = this.parts[0].readUInt32BE(0);
      if (n < 1 || n > MAX_PACKET) throw new Error(t('Invalid SFTP reply. The server shell may be printing text at login (.bashrc, .profile).'));
      if (this.have < 4 + n) return;
      const all = this.parts.length > 1 ? Buffer.concat(this.parts) : this.parts[0];
      const rest = all.subarray(4 + n);
      this.parts = rest.length ? [rest] : []; this.have = rest.length;
      const type = all[4], r = new Reader(all.subarray(5, 4 + n));
      if (type === T.VERSION) {
        r.u32();
        while (r.more) { const k = r.str(); r.bytes(); this.ext.add(k); }
        this.hello.ok();
        continue;
      }
      const id = r.u32(), w = this.waiting.get(id);
      this.waiting.delete(id);
      w?.ok({ type, r });
    }
  }

  private call(type: number, ...parts: Buffer[]): Promise<Reply> {
    if (this.dead) return Promise.reject(this.dead);
    const id = (this.id = (this.id + 1) >>> 0);
    return new Promise<Reply>((ok, ko) => {
      this.waiting.set(id, { ok, ko });
      this.raw(type, u32(id), ...parts);
    }).then(v => {
      if (v.type === T.STATUS) {
        const code = v.r.u32(), msg = v.r.more ? v.r.str() : '';
        if (code !== 0) throw new SftpError(code, msg || t('SFTP error {0}', code));
      }
      return v;
    });
  }

  async realpath(p: string) { const { r } = await this.call(T.REALPATH, str(p)); r.u32(); return r.str(); }
  async stat(p: string) { return (await this.call(T.STAT, str(p))).r.attrs(); }
  async lstat(p: string) { return (await this.call(T.LSTAT, str(p))).r.attrs(); }
  async mkdir(p: string) { await this.call(T.MKDIR, str(p), u32(0)); }
  async rmdir(p: string) { await this.call(T.RMDIR, str(p)); }
  async unlink(p: string) { await this.call(T.REMOVE, str(p)); }

  async rename(a: string, b: string, overwrite = false) {
    if (!overwrite) return void (await this.call(T.RENAME, str(a), str(b)));
    if (!this.ext.has('posix-rename@openssh.com')) throw new SftpError(8, t('This server cannot replace a file by renaming.'));
    await this.call(T.EXT, str('posix-rename@openssh.com'), str(a), str(b));
  }

  private async open(p: string, flags: number) { return Buffer.from((await this.call(T.OPEN, str(p), u32(flags), u32(0))).r.bytes()); }
  private async close(h: Buffer) { await this.call(T.CLOSE, str(h)); }

  async readdir(p: string): Promise<Entry[]> {
    const h = Buffer.from((await this.call(T.OPENDIR, str(p))).r.bytes());
    const out: Entry[] = [];
    try {
      for (;;) {
        const { r } = await this.call(T.READDIR, str(h));
        for (let n = r.u32(); n > 0; n--) {
          const name = r.str(); r.bytes();
          const attrs = r.attrs();
          if (name !== '.' && name !== '..') out.push({ name, attrs });
        }
      }
    } catch (e) { if (!(e instanceof SftpError && e.code === 1)) throw e; }
    finally { await this.close(h).catch(() => {}); }
    return out;
  }

  /** Lit exactement [off, off+len), ou moins si la fin du fichier est atteinte. */
  private async chunk(h: Buffer, off: number, len: number): Promise<Buffer> {
    const got: Buffer[] = []; let n = 0;
    while (n < len) {
      try {
        const b = (await this.call(T.READ, str(h), u64(off + n), u32(len - n))).r.bytes();
        if (!b.length) break;
        got.push(b); n += b.length;
      } catch (e) { if (e instanceof SftpError && e.code === 1) break; throw e; }
    }
    return got.length === 1 ? got[0] : Buffer.concat(got);
  }

  async readFile(p: string): Promise<Buffer> {
    const h = await this.open(p, Flag.READ);
    try {
      const { size } = await this.stat(p);
      const out: Buffer[] = new Array(Math.ceil(size / CHUNK));
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(WINDOW, out.length) }, async () => {
        while (next < out.length) { const i = next++; out[i] = await this.chunk(h, i * CHUNK, CHUNK); }
      }));
      // Fichiers sans taille annoncée (/proc) ou qui ont grandi pendant la lecture.
      let end = out.reduce((n, b) => n + b.length, 0);
      if (end >= size) for (;;) { const b = await this.chunk(h, end, CHUNK); if (!b.length) break; out.push(b); end += b.length; if (b.length < CHUNK) break; }
      return Buffer.concat(out);
    } finally { await this.close(h).catch(() => {}); }
  }

  /** Écrit en place : droits, propriétaire et liens sont conservés. */
  async writeFile(p: string, data: Uint8Array, flags: number) {
    const h = await this.open(p, flags);
    let failed = true;
    try {
      let next = 0;
      await Promise.all(Array.from({ length: WINDOW }, async () => {
        while (next < data.length) {
          const off = next; next += CHUNK;
          await this.call(T.WRITE, str(h), u64(off), str(data.subarray(off, off + CHUNK)));
        }
      }));
      failed = false;
    } finally { if (failed) await this.close(h).catch(() => {}); }
    await this.close(h); // une erreur de quota peut n'apparaître qu'ici
  }

  async remove(p: string, recursive: boolean) {
    // lstat : on supprime un lien, jamais ce qu'il désigne.
    if (!isDir(await this.lstat(p))) return this.unlink(p);
    if (recursive) for (const e of await this.readdir(p)) {
      const c = p.replace(/\/$/, '') + '/' + e.name;
      if (isDir(e.attrs)) await this.remove(c, true); else await this.unlink(c);
    }
    await this.rmdir(p);
  }
}
