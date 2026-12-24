// ssh n'a pas de terminal ici : il appelle SSH_ASKPASS, qui relaie la question à l'extension.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

const HELPER = `const net=require('net');
const c=net.connect(process.env.RSSH_PIPE);let o='';
c.on('connect',()=>c.write(JSON.stringify({t:process.env.RSSH_TOKEN,s:process.env.RSSH_SESSION,h:process.env.SSH_ASKPASS_PROMPT||'',p:process.argv.slice(2).join(' ')})+'\\n'));
c.on('data',d=>o+=d);
c.on('end',()=>{let a;try{a=JSON.parse(o)}catch{}
if(!a||typeof a.a!=='string')process.exit(1);process.stdout.write(a.a+'\\n',()=>process.exit(0))});
c.on('error',()=>process.exit(1));
`;

export type Ask = (prompt: string, hint: string) => Promise<string | undefined>;

export class Askpass {
  private token = crypto.randomBytes(24).toString('hex');
  private sessions = new Map<string, Ask>();
  private server: net.Server;
  private dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rssh-'));
  private pipe: string;
  private script: string;
  readonly ready: Promise<void>;

  constructor(runtime = process.execPath) {
    const win = process.platform === 'win32';
    this.pipe = win ? `\\\\.\\pipe\\rssh-${crypto.randomBytes(12).toString('hex')}` : path.join(this.dir, 's');
    const js = path.join(this.dir, 'askpass.js');
    fs.writeFileSync(js, HELPER, { mode: 0o600 });
    this.script = path.join(this.dir, win ? 'askpass.cmd' : 'askpass.sh');
    fs.writeFileSync(this.script, win ? `@"${runtime}" "${js}" %*\r\n` : `#!/bin/sh\nexec '${runtime.replace(/'/g, `'\\''`)}' '${js}' "$@"\n`, { mode: 0o700 });
    this.server = net.createServer(c => {
      let buf = '';
      c.on('error', () => {});
      c.on('data', async d => {
        buf += d;
        if (!buf.includes('\n')) return;
        let a: string | undefined;
        try {
          const q = JSON.parse(buf);
          if (q.t === this.token) a = await this.sessions.get(q.s)?.(String(q.p), String(q.h));
        } catch { /* refus */ }
        c.end(JSON.stringify({ a: a ?? null }));
      });
    });
    this.ready = new Promise((ok, ko) => { this.server.once('error', ko); this.server.listen(this.pipe, ok); });
    this.ready.catch(() => {});
  }

  session(ask: Ask) {
    const id = crypto.randomBytes(8).toString('hex');
    this.sessions.set(id, ask);
    return {
      env: {
        ...process.env, SSH_ASKPASS: this.script, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: process.env.DISPLAY || ':0',
        RSSH_PIPE: this.pipe, RSSH_TOKEN: this.token, RSSH_SESSION: id,
        // Faire du moteur de l'éditeur un simple interpréteur JavaScript (Electron, Bun).
        ELECTRON_RUN_AS_NODE: '1', BUN_BE_BUN: '1',
      } as NodeJS.ProcessEnv,
      end: () => { this.sessions.delete(id); },
    };
  }

  dispose() { this.server.close(); fs.rmSync(this.dir, { recursive: true, force: true }); }
}
