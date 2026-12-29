import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import { Askpass } from '../src/askpass';
import { decodeHost, destination, encodeHost, readHosts, shq } from '../src/config';
import { findWorkspaces, named, parseVirtual, planWindow, readFolders, rootPath, rootsFile, sshRemoteHost, TASKS, virtualList, virtualPath } from '../src/workspace';
import { Pool } from '../src/connection';
import { parsePort, parsePorts, PORTS_SCRIPT, portsReader, servedBy, type Listening } from '../src/ports';
import { readTasks, taskCommand } from '../src/tasks';
import { Flag, isDir, isLink } from '../src/sftp';
import { candidates, fileLinks, markShell, shellCwd, shellPid } from '../src/links';

const step = async (n: string, f: () => unknown) => { try { await f(); console.log('ok   ' + n); } catch (e) { console.log('FAIL ' + n, e); process.exitCode = 1; } };
const B = '/home/tester/essai';
async function main() {
  for (const f of ['known', 'known2']) fs.rmSync('/tmp/t/' + f, { force: true });
  const asked: string[] = [], lost: string[] = []; let pw: (string | undefined)[] = [];
  const askpass = new Askpass();
  const pool = new Pool({ askpass, settings: () => ({ sshPath: 'ssh', configFile: '/tmp/t/config', timeout: 5 }), log: () => {}, changed: () => {}, lost: h => lost.push(h),
    ask: async (h, p) => { asked.push(h + '|' + p); return /yes\/no/.test(p) ? 'yes' : pw.shift(); } });
  await step('config', () => {
    assert.deepEqual(readHosts('/tmp/t/config').map(h => h.name), ['Cle', 'autre', 'mdp', 'rebond', 'mort']);
    for (const h of ['Cle', 'a@b:22', 'été', 'x--00', 'ok.fr']) { const e = encodeHost(h); assert.equal(e, e.toLowerCase()); assert.equal(decodeHost(e), h); }
    assert.throws(() => destination('-oProxyCommand=x')); assert.deepEqual(destination('u@h:22'), ['-p', '22', '--', 'u@h']);
  });
  await step('workspace', () => {
    const f = readFolders('{ // c\n "folders": [{"path":"/opt/app"},{"path":"../services/"},{"path":".","name":"a/b"},{"uri":"vscode-remote://ssh-remote%2Bx/opt/app"},{"path":"C:\\\\x"},], /* http://x */ "settings": {"u":"http://a,}"} }', '/opt/ws/tout.code-workspace');
    assert.deepEqual(f, [{ name: 'app', path: '/opt/app' }, { name: 'services', path: '/opt/services' }, { name: 'a-b', path: '/opt/ws' }, { name: 'app (2)', path: '/opt/app' }]);
    assert.equal(sshRemoteHost('ssh-remote+serveur'), 'serveur'); assert.equal(sshRemoteHost('ssh-remote%2Bapp'), 'app'); assert.equal(sshRemoteHost('ssh-remote+' + Buffer.from('{"hostName":"Srv","user":"u"}').toString('hex')), 'u@Srv'); assert.equal(sshRemoteHost('wsl+Ubuntu'), undefined);
    const l = named([{ path: '/opt/app', name: 'app' }, { path: '/srv/app', name: 'app' }]); assert.deepEqual(l.map(x => x.name), ['app', 'app (2)']); assert.deepEqual(JSON.parse(parseVirtual(virtualList('x', l) + '/app')!.file!), l);
    const v = virtualPath('/opt/é.code-workspace');
    assert.deepEqual(parseVirtual(v), { file: '/opt/é.code-workspace', folder: undefined, rest: '' }); assert.deepEqual(parseVirtual(v + '/app/a/b'), { file: '/opt/é.code-workspace', folder: 'app', rest: '/a/b' }); assert.equal(parseVirtual('/opt'), undefined);
  });
  await step('racines : ordre conservé, chemins réels', () => {
    const l = [{ name: 'HomeUser', path: '/home/user' }, { name: 'Project', path: '/home/user/project' }, { name: 'opt', path: '/opt' }];
    const make = (list = l, old?: string, free = (_: string) => true) => JSON.parse(rootsFile('Srv:22', list, old, free) ?? 'null');
    const a = make(), names = (w: any) => w.folders.map((f: any) => f.name), auth = (f: any) => /^rssh:\/\/([^/]+)(.*)$/.exec(f.uri)!;
    assert.deepEqual(names(a), ['HomeUser', 'Project', 'opt']); assert.equal(decodeHost(auth(a.folders[0])[1]), 'Srv:22');
    assert.deepEqual(a.folders.map((f: any) => rootPath(auth(f)[1], auth(f)[2] + 'x/y')), ['/home/user/x/y', '/home/user/project/x/y', '/opt/x/y']);
    const moved = { settings: { a: 1 }, folders: [a.folders[2], a.folders[0], { path: 'C:/local' }, a.folders[1]] };
    const b = make([...l, { name: 'srv', path: '/srv' }], JSON.stringify(moved));
    assert.deepEqual(names(b), ['opt', 'HomeUser', 'Project', 'srv', undefined]); assert.equal(b.folders[0].uri, a.folders[2].uri); assert.equal(b.settings.a, 1);
    assert.equal(new Set(b.folders.slice(0, 4).map((f: any) => auth(f)[2])).size, 4);
    assert.deepEqual(names(make(l, '{abîmé')), names(a)); assert.equal(make(l, undefined, x => x === 'z'), null);
    assert.equal(rootPath('srv+2f', '/z:/etc'), '/etc'); assert.equal(rootPath('srv+2f', '/z:/'), '/'); assert.equal(rootPath('srv', '/z:/etc'), undefined);
    const w = a.folders.map((f: any) => ({ scheme: 'rssh', authority: auth(f)[1], path: '/z:/', fsPath: 'z:\\', name: f.name })), base = { rscode: true, windows: true, workspace: { scheme: 'file', path: '/c:/x.code-workspace' } };
    assert.equal(planWindow({ ...base, folders: w }).do, 'nothing');
    assert.deepEqual(planWindow({ ...base, folders: [...w, { scheme: 'rssh', authority: encodeHost('Srv:22'), path: '/srv', fsPath: '', name: 'srv' }] }), { do: 'reopen', host: 'Srv:22', list: [...l, { name: 'srv', path: '/srv' }] });
  });
  await step('workspace : réglages et tâches repris du fichier', () => {
    const l = [{ name: 'a', path: '/a' }, { name: 'b', path: '/b' }], tasks = { tasks: [{ label: 't', type: 'shell', command: 'x' }] };
    const make = (old?: object, src?: object) => JSON.parse(rootsFile('srv', l, old && JSON.stringify(old), () => true, src && JSON.stringify(src))!);
    const a = make({ settings: { mine: 1, both: 1 } }, { settings: { both: 2 }, tasks });
    assert.deepEqual(a.settings, { mine: 1, both: 2 }); assert.deepEqual(a[TASKS], tasks); assert.equal(a.tasks, undefined);
    assert.deepEqual(make(a), a); assert.deepEqual(make(a, a), a); assert.equal(make(a, {})[TASKS], undefined);
  });
  await step('fenêtres : RSCode repris, WSL et conteneurs intacts', () => {
    const f = (scheme: string, authority: string, path: string, fsPath = path) => ({ scheme, authority, path, fsPath, name: path.split('/').pop()! });
    const vs = [f('vscode-remote', 'ssh-remote+app', '/opt/app'), f('vscode-remote', 'ssh-remote+app', '/opt/services')], file = { scheme: 'file', path: '/c:/Users/x/app.code-workspace' };
    const w = (o: object) => planWindow({ rscode: false, windows: true, folders: [], ...o });
    assert.deepEqual(w({ rscode: true, workspace: file, folders: vs }), { do: 'reopen', host: 'app', list: [{ name: 'app', path: '/opt/app' }, { name: 'services', path: '/opt/services' }] });
    assert.equal(w({ rscode: true, folders: [f('vscode-remote', 'wsl+Ubuntu', '/home/x')] }).do, 'close');
    assert.equal(w({ rscode: true, folders: [f('rssh', 'serveur', '/home/user')] }).do, 'nothing');
    assert.equal(w({ rscode: true, folders: [f('file', '', '/c:/projet', 'c:\\projet')] }).do, 'nothing');
    for (const [remoteName, a] of [['wsl', 'wsl+Ubuntu'], ['dev-container', 'dev-container+7b7d'], ['ssh-remote', 'ssh-remote+app'], ['codespaces', 'codespaces+x']]) {
      assert.equal(w({ remoteName, folders: [f('vscode-remote', a, '/home/x')] }).do, 'nothing');
      assert.equal(w({ remoteName, workspace: file, folders: [f('file', '', '/home/x', '\\home\\x')] }).do, 'nothing');
    }
    assert.equal(w({ folders: [f('vscode-remote', 'wsl+Ubuntu', '/home/x')] }).do, 'nothing');
  });
  await step('empreinte + clé', async () => { const s = await pool.get('Cle'); assert.equal(await s.realpath('.'), '/home/tester'); assert.match(asked[0], /fingerprint/); });
  await step('tâches : lecture et exécution sur le serveur', async () => {
    const all = readTasks(JSON.stringify({ tasks: { version: '2.0.0', tasks: [
      { label: 'Un', type: 'shell', command: 'pwd', options: { cwd: '/usr' }, icon: { id: 'terminal-bash', color: 'terminal.ansiBlue' }, presentation: { focus: false } },
      { label: 'Deux', type: 'shell', command: 'echo "$V" # fin', args: ['x'], options: { env: { V: "l'été" } } },
      { label: 'Trois', type: 'process', command: 'printf', args: ['%s|', 'a b', '$HOME', '${workspaceFolder:B}'] },
      { label: 'Rate', type: 'shell', command: 'exit 3' }, { label: 'npm', type: 'npm', script: 'x' },
      { label: 'Tout', dependsOn: ['Un', 'Deux', 'absente', 'Tout'], runOptions: { runOn: 'folderOpen' } },
      { label: 'Suite', dependsOn: ['Un', 'Trois'], dependsOrder: 'sequence' }, { label: 'Après', type: 'shell', command: 'echo après', dependsOn: 'Rate' },
      { label: 'b1', dependsOn: 'b2' }, { label: 'b2', dependsOn: 'b1' },
    ] } }), [{ name: 'A', path: '/tmp' }, { name: 'B', path: '/opt' }]);
    const get = (n: string) => all.find(x => x.task.label === n)!.runs, out = async (n: string) => { const { proc, exit } = await pool.spawn('Cle', [], [taskCommand(get(n)[0], 'fin %s')]); let o = ''; proc.stdout!.on('data', d => (o += d)); proc.stdin!.end('\n'); await exit; return o; };
    assert.deepEqual(all.map(x => x.task.label), ['Un', 'Deux', 'Trois', 'Rate', 'Tout', 'Suite', 'Après']); assert.deepEqual(all.filter(x => x.task.auto).map(x => x.task.label), ['Tout']);
    assert.deepEqual(get('Tout').map(r => [r.label, r.icon, r.color, r.show, r.focus]), [['Un', 'terminal-bash', 'terminal.ansiBlue', true, false], ['Deux', undefined, undefined, true, false]]);
    assert.deepEqual(await Promise.all(['Un', 'Deux', 'Trois', 'Suite', 'Après'].map(out)), ['/usr\n\nfin 0', "l'été\n\nfin 0", 'a b|$HOME|/opt|\nfin 0', '/usr\na b|$HOME|/opt|\nfin 0', '\nfin 3']);
  });
  const s = await pool.get('Cle');
  await pool.exec('Cle', `rm -rf ${B}; mkdir ${B}`);
  await step('gros fichier 20 Mo', async () => {
    const d = crypto.randomBytes(20_000_003); const t = Date.now();
    await s.writeFile(B + '/gros', d, Flag.WRITE | Flag.CREAT | Flag.TRUNC); const r = await s.readFile(B + '/gros');
    assert(d.equals(r)); console.log('     ' + (Date.now() - t) + ' ms');
  });
  await step('fichiers vide, 32768 octets et /proc', async () => {
    for (const n of [0, 1, 32768, 65536]) { const d = crypto.randomBytes(n); await s.writeFile(B + '/p', d, 26); assert(d.equals(await s.readFile(B + '/p'))); }
    assert.match((await s.readFile('/proc/version')).toString(), /Linux/);
  });
  await step('droits et liens conservés', async () => {
    await pool.exec('Cle', `cd ${B} && echo long-contenu > a && chmod 750 a && ln -s a lien && mkdir -p d/e && echo x > d/e/f && ln -s /home/tester/.ssh d/danger`);
    await s.writeFile(B + '/lien', Buffer.from('é'), Flag.WRITE | Flag.TRUNC);
    assert.equal((await s.stat(B + '/a')).mode & 0o777, 0o750); assert(isLink(await s.lstat(B + '/lien'))); assert.equal((await s.readFile(B + '/a')).toString(), 'é');
  });
  await step('suppression sans suivre les liens', async () => { await s.remove(B + '/d', true); assert(isDir(await s.stat('/home/tester/.ssh'))); assert((await s.stat('/home/tester/.ssh/authorized_keys')).size > 0); await assert.rejects(s.stat(B + '/d'), { code: 2 }); });
  await step('renommage', async () => { await s.writeFile(B + '/b', Buffer.from('b'), 26); await assert.rejects(s.rename(B + '/b', B + '/a')); await s.rename(B + '/b', B + '/a', true); assert.equal((await s.readFile(B + '/a')).toString(), 'b'); });
  await step('500 entrées, noms spéciaux', async () => { await pool.exec('Cle', `mkdir ${B}/n && cd ${B}/n && touch $(seq 500) "l'é #%?"`); const l = await s.readdir(B + '/n'); assert.equal(l.length, 501); assert(l.some(e => e.name === "l'é #%?")); });
  await step('droits refusés', () => assert.rejects(s.readFile('/etc/shadow'), { code: 3 }));
  await step('exec, code retour et échappement', async () => { assert.deepEqual(await pool.exec('Cle', `printf %s ${shq("a'$(id)")}; exit 3`), { code: 3, out: "a'$(id)" }); });
  await step('exec tronqué', async () => assert((await pool.exec('Cle', 'yes', 100000)).out.length >= 100000));
  await step('espaces de travail du serveur', async () => {
    await pool.exec('Cle', `cd ${B} && mkdir -p w/trop/loin .cache node_modules && touch "w/l'é 1.code-workspace" a.code-workspace w/trop/loin/x.code-workspace .cache/x.code-workspace node_modules/x.code-workspace`);
    assert.deepEqual(await findWorkspaces(pool, 'Cle'), [B + '/a.code-workspace', B + "/w/l'é 1.code-workspace"]);
  });
  await step('terminal : noms de fichiers dans une ligne', () => {
    const c = (l: string) => candidates(l).map(x => { assert.equal(l.slice(x.start, x.start + x.path.length), x.path); return [x.path, x.line, x.column].filter(v => v !== undefined).join('|'); });
    assert.deepEqual(c("a.txt  'mon fichier.txt'  run.sh*"), ['a.txt', 'mon fichier.txt', 'run.sh']);
    assert.deepEqual(c('src/a.ts:12:3 - error (b.ts:4), "c d.ts": https://x.fr/a é.md.'), ['src/a.ts|12|3', '-', 'error', 'b.ts|4', 'c d.ts', 'é.md']);
    assert.deepEqual(c('src/a.ts:12:import x'), ['src/a.ts|12', 'x']); assert.deepEqual(c(' ... :: '), []);
  });
  await step('terminal : dossier courant du shell et fichiers existants', async () => {
    await pool.exec('Cle', `mkdir -p "${B}/t/sous dossier" && cd ${B}/t && touch a.txt "sous dossier/l'é.txt" && touch ~/essai-lien`);
    const { proc, exit } = await pool.spawn('Cle', [], [`cd ${shq(B + '/t')} && ${markShell('abc')} && exec "\${SHELL:-/bin/sh}" -l`]);
    let o = ''; proc.stdout!.on('data', d => (o += d)); const until = async (x: string) => { for (let i = 0; !o.includes(x); i++) { assert(i < 50, o); await new Promise(r => setTimeout(r, 100)); } };
    proc.stdin!.write('echo pret\n'); await until('pret');
    const pid = (await shellPid(s, 'abc'))!; assert.match(pid, /^\d+$/); assert.equal(await shellPid(s, 'autre'), undefined);
    const paths = async (l: string) => (await fileLinks(s, l, await shellCwd(s, pid))).map(x => x.path);
    assert.deepEqual(await paths(`a.txt absent 'sous dossier' ${B}/t/a.txt ~/essai-lien ../t/a.txt`), [B + '/t/a.txt', B + '/t/a.txt', '/home/tester/essai-lien', B + '/t/a.txt']);
    proc.stdin!.write('cd "sous dossier"; echo change\n'); await until('change');
    assert.deepEqual(await paths(`a.txt "l'é.txt"`), [B + "/t/sous dossier/l'é.txt"]);
    assert.deepEqual((await fileLinks(s, `a.txt ${B}/t/a.txt:7`)).map(x => [x.path, x.line]), [[B + '/t/a.txt', 7]]); // dossier inconnu
    proc.stdin!.end('exit\n'); await exit; assert.equal(await shellCwd(s, pid), undefined);
  });
  await step('terminal de tâche : dossier du shell interactif, sinon celui de la tâche', async () => {
    await pool.exec('Cle', `mkdir -p ${B}/t2/sous && cd ${B}/t2 && touch a.txt sous/b.txt`);
    const run = async (id: string, command: string, f: (paths: (l: string) => Promise<string[]>, type: (x: string) => void, until: (x: string) => Promise<void>) => Promise<void>) => {
      const [r] = readTasks(JSON.stringify({ tasks: { tasks: [{ label: 'x', type: 'shell', command, options: { cwd: B + '/t2' } }] } }), [{ name: 'A', path: '/tmp' }])[0].runs;
      const { proc } = await pool.spawn('Cle', ['-tt'], [`${markShell(id)} && ${taskCommand(r, 'fin %s')}`]);
      let o = ''; proc.stdout!.on('data', d => (o += d)); const until = async (x: string) => { for (let i = 0; !o.includes(x); i++) { assert(i < 50, o); await new Promise(r => setTimeout(r, 100)); } };
      try { await f(async l => (await fileLinks(s, l, await shellCwd(s, (await shellPid(s, id))!, r.cwd))).map(x => x.path), x => proc.stdin!.write(x), until); } finally { proc.kill(); }
    };
    await run('t1', 'exec bash', async (paths, type, until) => {
      type('echo pr""et\n'); await until('pret'); assert.deepEqual(await paths('a.txt b.txt'), [B + '/t2/a.txt']);
      type('cd sous; echo chan""ge\n'); await until('change'); assert.deepEqual(await paths('a.txt b.txt'), [B + '/t2/sous/b.txt']);
    });
    await run('t2', 'echo a.txt', async (paths, _, until) => { await until('fin 0'); assert.deepEqual(await paths('a.txt'), [B + '/t2/a.txt']); });
  });
  await step('ProxyJump', async () => assert.equal(await (await pool.get('rebond')).realpath('.'), '/home/tester'));
  await step('mot de passe : erreur, reprise, mémoire', async () => {
    pw = ['faux', "pa ss'w0rd"]; await pool.get('mdp'); assert.equal(pw.length, 0);
    assert.equal((await pool.exec('mdp', 'echo ok')).out, 'ok\n'); // sans nouvelle question
  });
  await step('annulation', async () => {
    await pool.disconnect('mdp'); const n = asked.length; pw = [];
    await assert.rejects(pool.get('mdp')); assert.equal(asked.length, n); // pas de reconnexion toute seule
    await assert.rejects(pool.get('mdp', true)); const m = asked.length; assert(m > n); await assert.rejects(pool.get('mdp')); assert.equal(asked.length, m);
  });
  await step('hôte injoignable', () => assert.rejects(pool.get('mort'), /refused/));
  await step('coupure puis reconnexion', async () => {
    const live = await (pool as any).live.get('Cle'); const slow = pool.exec('Cle', 'sleep 0.1'); live.proc.kill('SIGKILL'); await assert.rejects(s.stat('/')); await slow; assert.deepEqual(lost, ['Cle']); // et pas « mdp », quitté volontairement
    assert(isDir(await (await pool.get('Cle')).stat('/')));
  });
  await step('ports : lecture', () => {
    assert.deepEqual(['3000', ' 10.0.0.1:2000 ', '8080:localhost:80', '8080:80', '0', '70000', '1:x:99999', 'a b', '-x', ''].map(s => { const p = parsePort(s); return p && [p.local, p.target, p.fixed]; }),
      [[3000, 'localhost:3000', false], [2000, '10.0.0.1:2000', false], [8080, 'localhost:80', true], [8080, 'localhost:80', true], ...Array(6).fill(undefined)]);
    const l = parsePorts(['L 0100007F:0BB8 11', 'L 00000000000000000000000000000000:0BB8 12', 'L 00000000:0016 13', 'L 010011AC:1F90 14', 'L 0000000000000000FFFF00000100007F:0050 15', 'L FE800000000000000000000000000001:2000 16', 'P 11 42 node  <b>x</b> ', 'P 11 43 autre'].join('\n'));
    assert.deepEqual(l, [{ port: 80, host: 'localhost', process: '' }, { port: 3000, host: 'localhost', process: 'node  <b>x</b> (42)' }, { port: 8080, host: '172.17.0.1', process: '' }]);
    assert.equal(servedBy('127.0.0.1:3000', l)?.port, 3000); assert.equal(servedBy('localhost:8080', l), undefined); assert.equal(servedBy('172.17.0.1:8080', l)?.port, 8080);
    const seen: number[][] = [], r = portsReader(x => seen.push(x.map(p => p.port)));
    for (const c of 'L 0100007F:0BB8 11\n.\n-\n-\n.\n') r(c); assert.deepEqual(seen, [[3000], []]);
  });
  await step('ports : détection sur le serveur, arrêt avec la connexion', async () => {
    let now: Listening[] = []; const until = async (f: () => boolean) => { for (let i = 0; !f(); i++) { assert(i < 100, JSON.stringify(now)); await new Promise(r => setTimeout(r, 100)); } };
    const { proc, exit } = await pool.spawn('Cle', [], ['sh']);
    proc.stdout!.setEncoding('utf8').on('data', portsReader(x => { now = x; })); proc.stdin!.end(PORTS_SCRIPT);
    await until(() => now.some(l => l.port === 2222)); assert(!now.some(l => l.port === 18333));
    const own = pool.exec('Cle', `exec ${shq(process.execPath)} -e ${shq("require('net').createServer().listen(18333, '127.0.0.1'); setTimeout(() => process.exit(), 6000)")}`);
    await until(() => now.some(l => l.port === 18333)); assert.match(now.find(l => l.port === 18333)!.process, /18333.*\(\d+\)$/);
    await own; await until(() => !now.some(l => l.port === 18333));
    const loops = async () => +(await pool.exec('Cle', "cat /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' ' ' | grep -c '[s]leep 3'")).out;
    const settle = async (n: number) => { for (let i = 0; await loops() !== n; i++) { assert(i < 30, 'script encore là ou absent : ' + n); await new Promise(r => setTimeout(r, 300)); } };
    await settle(1); proc.kill(); await exit; await settle(0);
  });
  await step('redirection de port', async () => {
    const { proc, exit } = await pool.spawn('Cle', ['-s', '-o', 'ExitOnForwardFailure=yes', '-L', '127.0.0.1:18222:localhost:2222'], ['sftp']);
    await new Promise(r => setTimeout(r, 1000));
    const b = await new Promise<string>((ok, ko) => { const c = net.connect(18222, '127.0.0.1'); c.on('data', d => { ok(String(d)); c.destroy(); }); c.on('error', ko); });
    assert.match(b, /^SSH-2/); proc.stdin!.destroy(); // comme si l'éditeur avait planté
    await Promise.race([exit, new Promise((_, ko) => setTimeout(() => ko(new Error('la redirection survit')), 5000))]);
  });
  await step("jeton d'accès exigé", async () => {
    const e = askpass.session(async () => 'secret'); const a = await new Promise<string>(ok => { const c = net.connect(e.env.RSSH_PIPE!); let o = ''; c.on('data', d => (o += d)); c.on('end', () => ok(o)); c.write(JSON.stringify({ t: 'x', s: e.env.RSSH_SESSION, p: '' }) + '\n'); }); assert.equal(a, '{"a":null}');
  });
  pool.dispose(); askpass.dispose();
}
main().then(() => process.exit(), e => { console.error(e); process.exit(1); });
