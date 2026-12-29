/** Redirections de ports : une seule connexion ssh par hôte (`ssh -D`) les porte toutes, chaque port local y passe par SOCKS 5. */
import type { ChildProcess } from 'node:child_process';
import * as net from 'node:net';
import type { Pool } from './connection';

/** Libre sur la boucle locale. 0 : un port libre au hasard. */
export const freePort = (wanted: number) => new Promise<number | undefined>(ok => {
  const s = net.createServer();
  s.once('error', () => ok(undefined));
  s.listen(wanted, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => ok(port)); });
});

/** Demande à ssh de joindre `target` (hôte:port) depuis le serveur, puis relie les deux côtés. */
function relay(client: net.Socket, socks: number, target: string) {
  const [, host, port] = /^(.*):(\d+)$/.exec(target)!, name = Buffer.from(host);
  const up = net.connect({ port: socks, host: '127.0.0.1', allowHalfOpen: true });
  for (const [a, b] of [[client, up], [up, client]]) { a.on('error', () => b.destroy()); a.on('close', () => b.destroy()); }
  let got = Buffer.alloc(0), asked = false;
  // Refus du serveur : ssh ferme avant d'avoir répondu.
  const refused = () => up.destroy();
  up.on('end', refused);
  up.write(Buffer.from([5, 1, 0]));
  up.on('data', function answer(d: Buffer) {
    got = Buffer.concat([got, d]);
    if (!asked) {
      if (got.length < 2) return;
      if (got[0] !== 5 || got[1] !== 0) return void up.destroy();
      asked = true; got = got.subarray(2);
      // Le nom part tel quel : c'est le serveur qui le résout.
      up.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([+port >> 8, +port & 255])]));
    }
    if (got.length < 5) return;
    const end = got[3] === 1 ? 10 : got[3] === 4 ? 22 : 7 + got[4];
    if (got[1] !== 0) return void up.destroy();
    if (got.length < end) return;
    up.off('data', answer); up.off('end', refused); up.pause();
    if (got.length > end) up.unshift(got.subarray(end));
    up.pipe(client); client.pipe(up);
  });
}

export interface Link { close(): void }
interface Tunnel { proc: ChildProcess; socks: number }

export class Tunnels {
  private all = new Map<string, Promise<Tunnel>>();
  /** `lost` : la connexion d'un hôte est tombée, et ses redirections avec elle. */
  constructor(private pool: Pool, private lost: (host: string, e: Error) => void) {}

  private get(host: string): Promise<Tunnel> {
    let p = this.all.get(host);
    if (!p) {
      this.all.set(host, p = this.start(host, () => this.all.get(host) === p));
      p.catch(() => { if (this.all.get(host) === p) this.all.delete(host); });
    }
    return p;
  }

  private async start(host: string, current: () => boolean): Promise<Tunnel> {
    const socks = (await freePort(0))!;
    // Pas de -N : la session sftp, inutilisée, s'arrête quand l'éditeur disparaît, même s'il plante. Le port est alors libéré.
    const { proc, exit } = await this.pool.spawn(host, ['-s', '-o', 'ExitOnForwardFailure=yes', '-D', `127.0.0.1:${socks}`], ['sftp']);
    let up = false, ended: Error | undefined;
    exit.then(e => { ended = e; if (up && current()) { this.all.delete(host); if (!proc.killed) this.lost(host, e); } });
    // Le port répond quand la connexion est établie.
    while (!ended && await freePort(socks)) {
      if (!current()) proc.kill(); // annulé ou quitté entre-temps
      await new Promise(r => setTimeout(r, 100));
    }
    if (ended) throw ended;
    up = true;
    return { proc, socks };
  }

  /** Redirige 127.0.0.1:`local` vers `target`. Échoue si le port local est pris. */
  async listen(host: string, local: number, target: string): Promise<Link> {
    const { socks } = await this.get(host), open = new Set<net.Socket>();
    const server = net.createServer({ allowHalfOpen: true, pauseOnConnect: true }, c => { open.add(c); c.once('close', () => open.delete(c)); relay(c, socks, target); });
    await new Promise<void>((ok, ko) => { server.once('error', ko); server.listen(local, '127.0.0.1', ok); });
    return { close: () => { server.close(); for (const c of open) c.destroy(); } };
  }

  /** Coupe la connexion de l'hôte, établie ou en cours. */
  close(host: string) {
    const p = this.all.get(host);
    this.all.delete(host);
    p?.then(t => t.proc.kill(), () => {});
  }
}
