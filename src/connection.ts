import { spawn, type ChildProcess } from 'node:child_process';
import type { Ask, Askpass } from './askpass';
import { destination } from './config';
import { Sftp } from './sftp';
import { t } from './i18n';

export interface Settings { sshPath: string; configFile?: string; timeout: number }
export interface Deps {
  askpass: Askpass;
  settings(): Settings;
  ask(host: string, prompt: string, hint: string): Promise<string | undefined>;
  log(s: string): void;
  changed(): void;
  /** Connexion perdue sans que personne ne l'ait demandé. */
  lost(host: string, e: Error): void;
}
const RETRY_AFTER = 20_000;

export function sshArgs(s: Settings, host: string, opts: string[] = []): string[] {
  return [...(s.configFile ? ['-F', s.configFile] : []), ...opts, ...destination(host)];
}

interface Live { proc: ChildProcess; sftp: Sftp }

export class Pool {
  private live = new Map<string, Promise<Live>>();
  private up = new Set<string>();
  private failed = new Map<string, { at: number; e: Error }>();
  /** Hôtes quittés volontairement : seule une demande explicite les rouvre. */
  private left = new Set<string>();
  private secrets = new Map<string, string>();
  private procs = new Set<ChildProcess>();
  constructor(private d: Deps) {}

  connected(host: string) { return this.up.has(host); }
  /** Connexion établie ou en cours. */
  busy(host: string) { return this.live.has(host); }

  /** Les mots de passe restent en mémoire, le temps de la session, pour ne pas les redemander. */
  private asker(host: string): Ask {
    const used = new Set<string>();
    return async (prompt, hint) => {
      const reusable = /pass(word|phrase)|mot de passe/i.test(prompt) && !/one-?time|otp|code|token/i.test(prompt);
      const key = host + '\0' + prompt;
      if (reusable && !used.has(key) && this.secrets.has(key)) { used.add(key); return this.secrets.get(key); }
      this.secrets.delete(key);
      const a = await this.d.ask(host, prompt, hint);
      if (reusable && a !== undefined) { used.add(key); this.secrets.set(key, a); }
      return a;
    };
  }

  async spawn(host: string, opts: string[], command: string[], input: 'pipe' | 'ignore' = 'pipe') {
    await this.d.askpass.ready;
    const s = this.d.settings();
    const session = this.d.askpass.session(this.asker(host));
    const base = ['-T', '-o', `ConnectTimeout=${s.timeout}`, '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-o', 'RemoteCommand=none', '-o', 'RequestTTY=no'];
    // Sous Windows l'assistant est un .cmd : on n'y fait jamais passer un texte choisi par le serveur.
    if (process.platform === 'win32') base.push('-o', 'KbdInteractiveAuthentication=no');
    const args = [...sshArgs(s, host, [...base, ...opts]), ...command];
    const proc = spawn(s.sshPath, args, { env: session.env, stdio: [input, 'pipe', 'pipe'], windowsHide: true });
    this.procs.add(proc);
    const st = { err: '' };
    proc.stderr!.on('data', d => { st.err = (st.err + d).slice(-8192); this.d.log(`[${host}] ${String(d).trimEnd()}`); });
    const exit = new Promise<Error>(ok => {
      proc.once('error', e => { done(); ok((e as NodeJS.ErrnoException).code === 'ENOENT' ? new Error(t('ssh program not found ({0}).', s.sshPath)) : e); });
      proc.once('close', code => { done(); ok(Object.assign(new Error(st.err.trim() || t('SSH connection closed (code {0}).', String(code))), { exitCode: code })); });
    });
    const done = () => { session.end(); this.procs.delete(proc); };
    return { proc, exit };
  }

  /**
   * Environnement d'un terminal : si un mot de passe est déjà connu, ssh le demande à l'extension au lieu de
   * le redemander à l'écran. Sinon le terminal garde sa saisie habituelle.
   */
  async terminal(host: string): Promise<{ env?: Record<string, string>; opts: string[]; end(): void }> {
    if (![...this.secrets.keys()].some(k => k.startsWith(host + '\0'))) return { opts: [], end: () => {} };
    await this.d.askpass.ready;
    const s = this.d.askpass.session(this.asker(host)), env: Record<string, string> = {};
    for (const k of ['SSH_ASKPASS', 'SSH_ASKPASS_REQUIRE', 'DISPLAY', 'RSSH_PIPE', 'RSSH_TOKEN', 'RSSH_SESSION', 'ELECTRON_RUN_AS_NODE', 'BUN_BE_BUN']) env[k] = s.env[k]!;
    return { env, opts: process.platform === 'win32' ? ['-o', 'KbdInteractiveAuthentication=no'] : [], end: s.end };
  }

  async get(host: string, explicit = false): Promise<Sftp> {
    if (explicit) { this.failed.delete(host); this.left.delete(host); }
    if (this.left.has(host)) throw new Error(t('Disconnected from {0}', host));
    const f = this.failed.get(host);
    // Sans ce délai, l'explorateur redemanderait le mot de passe en boucle après une annulation.
    if (f && Date.now() - f.at < RETRY_AFTER) throw f.e;
    let p = this.live.get(host);
    if (!p) {
      p = this.open(host);
      this.live.set(host, p);
      p.catch(e => { this.live.delete(host); this.failed.set(host, { at: Date.now(), e }); });
    }
    return (await p).sftp;
  }

  private async open(host: string): Promise<Live> {
    this.d.log(t('Connecting to {0}', host));
    const { proc, exit } = await this.spawn(host, ['-s'], ['sftp']);
    const sftp = new Sftp(proc.stdout!, proc.stdin!);
    let mine: Promise<Live> | undefined;
    exit.then(e => {
      sftp.fail(e);
      if (mine && this.live.get(host) !== mine) return;
      this.live.delete(host);
      if (this.up.delete(host)) { this.d.log(t('Disconnected from {0}', host)); this.d.changed(); this.d.lost(host, e); }
    });
    try { await Promise.race([sftp.ready, exit.then(e => { throw e; })]); }
    catch (e) { proc.kill(); throw e; }
    mine = this.live.get(host);
    this.up.add(host); this.failed.delete(host); this.d.changed();
    return { proc, sftp };
  }

  async exec(host: string, command: string, max = 4 << 20): Promise<{ code: number; out: string }> {
    const { proc, exit } = await this.spawn(host, [], [command], 'ignore');
    const parts: Buffer[] = []; let n = 0, cut = false;
    proc.stdout!.on('data', (d: Buffer) => { if (n < max) parts.push(d); n += d.length; if (n >= max && !cut) { cut = true; proc.kill(); } });
    const e = await exit as Error & { exitCode?: number | null };
    if (!cut && (e.exitCode === undefined || e.exitCode === null || e.exitCode === 255)) throw e;
    return { code: cut ? 0 : e.exitCode!, out: Buffer.concat(parts).toString() };
  }

  async disconnect(host: string) {
    this.left.add(host);
    const l = await this.live.get(host)?.catch(() => undefined);
    for (const k of this.secrets.keys()) if (k.startsWith(host + '\0')) this.secrets.delete(k);
    this.live.delete(host);
    if (this.up.delete(host)) this.d.changed();
    l?.proc.kill();
  }

  // Vidée d'abord : fermer la fenêtre n'est pas une perte de connexion.
  dispose() { this.live.clear(); for (const p of this.procs) p.kill(); this.secrets.clear(); }
}
