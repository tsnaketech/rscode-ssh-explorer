import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import { Askpass } from '../src/askpass';
import { decodeHost, destination, encodeHost, readHosts, shq } from '../src/config';
import { absoluteFolders, findWorkspaces, named, parseVirtual, planWindow, readFolders, rootPath, rootsFile, sshRemoteHost, TASKS, virtualList, virtualPath } from '../src/workspace';
import { hostLine, locate, picked } from '../src/copy';
import { Pool } from '../src/connection';
import { editorServer, localUrls, parsePort, parsePorts, portAttributes, PORTS_SCRIPT, portsReader, servedBy, type Listening } from '../src/ports';
import { freePort, Tunnels } from '../src/tunnel';
import { readTasks, taskCommand } from '../src/tasks';
import { Flag, isDir, isLink } from '../src/sftp';
import { download, localName } from '../src/download';
import { changedBy, changedSince, commitScript, findRepos, git, history, merging, needsTerminal, parseStatus, Shell, showScript, stageScript, statusScript, unstageScript, withMarkers, type Change } from '../src/git';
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
  await step('Copy Path : menus, onglets, hôte', () => {
    const u = (scheme: string, authority: string, path: string) => ({ scheme, authority, path, toString: () => `${scheme}://${authority}${path}` });
    const a = u('file', '', '/opt/app/a'), b = u('file', '', '/opt/app/b'), other = u('file', '', '/opt/app/c');
    assert.deepEqual(picked(a, [a, b]), [a, b]); assert.deepEqual(picked(a, [b, other]), [a]); assert.deepEqual(picked(a), [a]);
    assert.deepEqual(picked(a, { groupId: 0, editorIndex: 1 }), [a]); assert.deepEqual(picked(undefined), []); assert.deepEqual(picked({} as typeof a), []);
    const real = (x?: { authority: string; path: string }) => x && (x.authority.includes('+') ? rootPath(x.authority, x.path) : x.path);
    const one = [u('rssh', 'srv', '/opt/app')], hex = (p: string) => 'srv+' + Buffer.from(p).toString('hex');
    const many = [u('rssh', hex('/opt'), '/z:/'), u('rssh', hex('/opt/app'), '/y:/'), u('file', '', '/c:/local')];
    assert.equal(locate(a, one)?.authority, 'srv'); assert.equal(real(locate(a, one)), '/opt/app/a');
    assert.equal(real(locate(u('file', '', '/y:/d/a'), many)), '/opt/app/d/a'); assert.equal(real(locate(many[0], many)), '/opt');
    assert.equal(locate(u('file', '', '/c:/local/x'), many), undefined); assert.equal(locate(u('file', '', '/opt/application'), one), undefined);
    assert.equal(real(hostLine('\\\\srv\\etc\\hosts', 'srv')), '/etc/hosts'); assert.equal(real(hostLine(`\\\\${hex('/opt')}\\z:\\é a.txt`, 'srv')), '/opt/é a.txt');
    assert.equal(hostLine('\\\\nas\\part\\x', 'srv'), undefined); assert.equal(hostLine('\\home\\x', 'srv'), undefined); assert.equal(hostLine('\\\\srv\\x'), undefined);
    assert.ok(hostLine(`\\\\${encodeHost('Srv:22')}\\x`, 'Srv:22'));
  });
  await step('ajout de dossier : dossiers locaux gardés', () => {
    const ws = JSON.parse(absoluteFolders('{ "folders": [{"uri":"rssh://srv+2f/z:/"},{"path":"../projets/x","name":"x"},{"path":"/abs"}], "settings": {"a":1} }', '/bureau/ws'));
    assert.deepEqual(ws, { folders: [{ uri: 'rssh://srv+2f/z:/' }, { path: '/bureau/projets/x', name: 'x' }, { path: '/abs' }], settings: { a: 1 } });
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
  await step('téléchargement : noms sûrs, rien d’écrasé, liens et fichiers illisibles', async () => {
    for (const [a, b] of [['a.txt', 'a.txt'], ['..\\..\\x', '..-..-x'], ['.. ', '---'], ['a:b?', 'a-b-'], ['NUL', '_NUL'], ['com1.txt', '_com1.txt'], ['nul .x', '_nul .x'], ['console', 'console']]) assert.equal(localName(a, true), b);
    assert.equal(localName('../x', false), '..-x'); assert.equal(localName('a:b', false), 'a:b');
    const D = '/home/tester/dl', to = fs.mkdtempSync('/tmp/dl-'), s = await pool.get('Cle');
    await pool.exec('Cle', `rm -rf ${D}; mkdir -p ${D}/sous/vide && cd ${D} && printf un > a.txt && printf deux > 'sous/é b.txt' && head -c 300000 /dev/zero > gros && ln -s .. boucle && ln -s a.txt lien && ln -s absent mort && mkfifo tube && printf x > secret && chmod 0 secret`);
    const get = (p: string, stop = () => false) => download(s, p, to, stop, () => {});
    assert.deepEqual((await get(D)).sort(), ['boucle', 'mort', 'secret', 'tube'].map(x => `${D}/${x}`));
    assert.deepEqual(fs.readdirSync(to + '/dl').sort(), ['a.txt', 'gros', 'lien', 'sous']); assert.deepEqual(fs.readdirSync(to + '/dl/sous').sort(), ['vide', 'é b.txt'].sort());
    assert.equal(fs.readFileSync(to + '/dl/sous/é b.txt', 'utf8'), 'deux'); assert.equal(fs.statSync(to + '/dl/gros').size, 300000);
    fs.writeFileSync(to + '/a.txt', 'local'); await get(D + '/a.txt'); await get(D + '/sous');
    assert.equal(fs.readFileSync(to + '/a.txt', 'utf8'), 'local'); assert.equal(fs.readFileSync(to + '/a (2).txt', 'utf8'), 'un');
    await get(D, () => true); assert(!fs.existsSync(to + '/dl (2)'));
    await assert.rejects(download(s, D + '/a.txt', to + '/absent', () => false, () => {}), /ENOENT/);
  });
  await step('git : historique d’un fichier et d’un dossier', async () => {
    const R = '/home/tester/histo', sh = new Shell(pool, 'Cle');
    await pool.exec('Cle', `rm -rf ${R}; mkdir -p ${R}/d && cd ${R} && git init -q && git config user.name T && git config user.email t@t && printf 1 > 'd/[a]' && printf 1 > b && git add -A && git commit -qm 'un' && printf 2 > 'd/[a]' && git commit -qam 'deux $(x)' && rm b && git commit -qam trois`);
    const l = await history(sh, R, 'd/[a]'); assert.deepEqual(l.map(c => c.subject), ['deux $(x)', 'un']); assert.equal(l[0].author, 'T'); assert.match(l[0].hash, /^[0-9a-f]{40}$/);
    const all = await history(sh, R, ''); assert.deepEqual(all.map(c => c.subject), ['trois', 'deux $(x)', 'un']); assert.deepEqual((await history(sh, R, 'd')).length, 2); assert.deepEqual(await history(sh, R, 'absent'), []);
    assert.deepEqual(await changedBy(sh, R, all[2].hash, ''), [{ letter: 'A', path: 'b' }, { letter: 'A', path: 'd/[a]' }]); assert.deepEqual(await changedBy(sh, R, all[0].hash, ''), [{ letter: 'D', path: 'b' }]); assert.deepEqual(await changedBy(sh, R, all[2].hash, 'd'), [{ letter: 'A', path: 'd/[a]' }]);
    const show = async (ref: string) => (await sh.run(showScript(R, ref, 'd/[a]'))).out.toString(); assert.equal(await show(l[0].hash), '2'); assert.equal(await show(l[0].hash + '^'), '1'); assert.equal(await show('index'), '2');
    sh.close();
  });
  await step('git : lecture de l’état', () => {
    const z = (...l: string[]) => l.join('\0') + '\0';
    assert.deepEqual(parseStatus(z('# branch.oid abc', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1', '1 MM N... 100644 100644 100644 a a b.ts', '2 R. N... 100644 100644 100644 a a R100 neuf x', 'vieux y', 'u UU N... 1 1 1 1 a a a c d', '1 .M SC.. 160000 160000 160000 a a sub', '? é"1') + '? coup'), {
      branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, changes: [
        { group: 'index', letter: 'M', path: 'b.ts' }, { group: 'work', letter: 'M', path: 'b.ts' }, { group: 'index', letter: 'R', path: 'neuf x', orig: 'vieux y' },
        { group: 'merge', letter: '!', path: 'c d' }, { group: 'work', letter: 'M', path: 'sub', sub: true }, { group: 'work', letter: 'U', path: 'é"1' }] });
    assert.equal(parseStatus(z('# branch.head (detached)')).branch, undefined);
  });
  await step('git : dépôts, index, commit, push, pull et conflit sur le serveur', async () => {
    const G = B + '/g', R = G + '/mon dépôt', R2 = G + '/deux', sh = new Shell(pool, 'Cle');
    const ok = async (x: string) => { const r = await sh.run(x); assert.equal(r.code, 0, r.err); return r.out.toString(); };
    const state = async (r = R) => { const o = await ok(statusScript(r)); assert(o.startsWith('# ')); return parseStatus(o); };
    const short = async (r = R) => (await state(r)).changes.map(c => `${c.group}:${c.letter}:${c.path}`);
    const pick = async (g: Change['group'], r = R) => (await state(r)).changes.filter(c => c.group === g);
    await ok(`export HOME=/home/tester; git config --global user.name T; git config --global user.email t@example.invalid; git config --global init.defaultBranch main; git config --global pull.rebase false
      mkdir -p ${shq(G)}/simple && git init -q --bare ${shq(G + '/loin.git')} && git init -q ${shq(R)}`);
    assert.deepEqual(await findRepos(sh, [G]), [R]); assert.deepEqual(await findRepos(sh, [R, R]), [R]); assert.deepEqual(await findRepos(sh, [G + '/simple']), []);
    await ok(`mkdir ${shq(R + '/sous')}; ln -s ${shq(R)} ${shq(G + '/lien')}`);
    assert.deepEqual(await findRepos(sh, [R + '/sous']), [R]); assert.deepEqual(await findRepos(sh, [G + '/lien']), [G + '/lien']);
    const odd = "l'é $(id) *.txt";
    await ok(`cd ${shq(R)} && printf 'un\\n' > ${shq(odd)} && printf 'x' > autre.txt && printf 'v' > sous/v`);
    assert.deepEqual((await short()).sort(), ['work:U:' + odd, 'work:U:autre.txt', 'work:U:sous/v'].sort());
    await ok(stageScript(R, (await pick('work')).filter(c => c.path === odd))); // pas autre.txt, malgré « * »
    assert.deepEqual((await pick('index')).map(c => c.path), [odd]);
    await ok(unstageScript(R, await pick('index'))); assert.equal((await pick('index')).length, 0); // avant tout commit
    await ok(commitScript(R, "- l'été\n\n$(id) `x`", await pick('work'))); assert.deepEqual(await short(), []);
    assert.equal(await ok(git(R, 'log', '-1', '--format=%B')), "- l'été\n\n$(id) `x`\n\n");
    await ok(`cd ${shq(R)} && printf 'deux\\n' >> ${shq(odd)} && git add . && printf 'trois\\n' >> ${shq(odd)} && git mv autre.txt neuf.txt && rm sous/v`);
    assert.equal(await ok(showScript(R, 'HEAD', odd)), 'un\n'); assert.equal(await ok(showScript(R, 'index', odd)), 'un\ndeux\n'); assert.notEqual((await sh.run(showScript(R, 'HEAD', 'absent'))).code, 0);
    assert.deepEqual((await short()).sort(), ['index:M:' + odd, 'index:R:neuf.txt', 'work:D:sous/v', 'work:M:' + odd].sort());
    await ok(unstageScript(R, (await pick('index')).filter(c => c.letter === 'R'))); assert.deepEqual((await short()).filter(x => /autre|neuf/.test(x)).sort(), ['work:D:autre.txt', 'work:U:neuf.txt']);
    await ok(commitScript(R, 'deux', await pick('work')));
    await ok(`${git(R, 'remote', 'add', 'origin', G + '/loin.git')} && ${git(R, 'push', '-u', '--', 'origin', 'refs/heads/main')} && git clone -q ${shq(G + '/loin.git')} ${shq(R2)}`);
    assert.equal((await state()).upstream, 'origin/main');
    await ok(`cd ${shq(R2)} && echo B > neuf.txt && git commit -qam B && git push -q; cd ${shq(R)} && echo A > neuf.txt && echo n > n && git add n && git commit -qam A`); assert.equal((await state()).ahead, 1);
    assert.match((await sh.run(git(R, 'push'))).err, /rejected/);
    const avant = (await ok(git(R, 'rev-parse', 'HEAD^'))).trim(); assert.deepEqual(await changedSince(sh, R, avant), [{ letter: 'A', path: 'n' }, { letter: 'M', path: 'neuf.txt' }]);
    const p = await sh.run(git(R, 'pull')); assert.notEqual(p.code, 0); assert.match(p.out.toString(), /CONFLICT/); assert.deepEqual(await short(), ['merge:!:neuf.txt']); assert.deepEqual(await withMarkers(sh, R, await pick('merge')), ['neuf.txt']); assert.equal((await state()).behind, 1);
    await ok(`cd ${shq(R)} && echo AB > neuf.txt && echo m > n && git add n`); await ok(unstageScript(R, await pick('index'))); await ok(`test -f ${shq(R + '/.git/MERGE_HEAD')}`); // fusion conservée
    assert.deepEqual(await withMarkers(sh, R, await pick('merge')), []); assert(await merging(sh, R));
    await ok(stageScript(R, await pick('merge'))); await ok(commitScript(R, 'fusion')); await ok(git(R, 'push')); assert.equal((await state()).ahead, 0);
    assert(!await merging(sh, R));
    // Conflit résolu en gardant sa version : rien ne diffère du dernier commit, mais la fusion reste à valider.
    await ok(`cd ${shq(R2)} && git pull -q && echo C > neuf.txt && git commit -qam C && git push -q; cd ${shq(R)} && echo D > neuf.txt && git commit -qam D`); assert.notEqual((await sh.run(git(R, 'pull'))).code, 0);
    await ok(git(R, 'checkout', '--ours', '--', 'neuf.txt')); await ok(stageScript(R, await pick('merge'))); assert.equal((await short()).filter(x => !x.startsWith('work:U')).length, 0); assert(await merging(sh, R));
    await ok(commitScript(R, 'ours')); assert(!await merging(sh, R)); assert.equal((await ok(git(R, 'log', '-1', '--format=%P'))).trim().split(' ').length, 2);
    await ok(git(R, 'config', 'status.showUntrackedFiles', 'no')); await ok(`touch ${shq(R + '/caché')}`); assert(!(await short()).some(x => x.includes('caché')));
    // Un hook garde ses propres motifs, et reçoit les noms ajoutés tels quels.
    await ok(`cd ${shq(R)} && printf '#!/bin/sh\\ngit diff --cached --name-only -- "*.md" > .git/vu\\n' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit && echo m > lu.md && git add lu.md`);
    await ok(commitScript(R, 'hook')); assert.equal(await ok(`cat ${shq(R + '/.git/vu')}`), 'lu.md\n');
    // Une sortie trop grosse échoue sans faire échouer la commande suivante.
    const [gros, apres] = await Promise.allSettled([sh.run('head -c 70000000 /dev/zero'), ok('echo suite')]); assert.equal(gros.status, 'rejected'); assert.deepEqual(apres, { status: 'fulfilled', value: 'suite\n' });
    // Rien n'attend une saisie, et une sortie binaire ou d'erreur reste intacte.
    const auth = await sh.run(`git -c credential.helper= -c 'url.http://127.0.0.1:9/.insteadOf=x:' ls-remote x:a; false`); assert.equal(auth.code, 1);
    assert(needsTerminal("fatal: could not read Username for 'https://x': terminal prompts disabled")); assert(needsTerminal('git@x: Permission denied (publickey).')); assert(!needsTerminal('! [rejected] main -> main'));
    const bin = await sh.run(`printf '\\0\\377\\n'; echo raté >&2; cat; exit 7`); assert.deepEqual([bin.code, [...bin.out], bin.err], [7, [0, 255, 10], 'raté']);
    // Une seule connexion ; arrêtée, la suivante la rouvre.
    const [a, b] = await Promise.all([ok('echo $PPID'), ok('echo $PPID')]); assert.equal(a, b);
    const long = sh.run('sleep 30'); setTimeout(() => sh.close(), 300); await assert.rejects(long); assert(!sh.alive); assert.notEqual(await ok('echo $PPID'), a);
    sh.close();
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
  await step('ports : réglages et adresses locales', () => {
    const at = (port: number, process = '', host = 'localhost') => portAttributes({ '3000': { label: 'App' }, '3000-3010': { label: 'plage', onAutoForward: 'silent' }, 'vite$': { onAutoForward: 'openPreview', label: 'vite' }, 'db:5432': { label: 'Base' }, '(': { label: 'invalide' } }, { port, host, process });
    assert.deepEqual(at(3000), { protocol: 'http', label: 'App', onAutoForward: 'silent' }); assert.deepEqual(at(3001).label, 'plage'); assert.deepEqual(at(3011), { protocol: 'http' });
    assert.deepEqual(at(5173, 'node /x/vite (42)'), { protocol: 'http', onAutoForward: 'openPreview', label: 'vite' }); assert.equal(at(3000, 'vite (1)').label, 'App');
    assert.equal(at(5432, '', 'db').label, 'Base'); assert.equal(at(5432).label, undefined); assert.equal(at(8443).protocol, 'https');
    for (const p of ['/root/.vscode-server/code-5333 --x (1)', 'node /home/a/.vscode-server-insiders/bin/x', '/root/.vscode-server/extensions/codeium.codeium-1.49.2/dist/y', '/u/.cursor-server/z']) assert(editorServer(p), p);
    for (const p of ['', 'node /home/a/projet/server.js', '/usr/bin/docker-proxy -host-port 8888', 'node /home/a/.vscode/x', '/srv/vscode-server/x']) assert(!editorServer(p), p);
    const u = (s: string) => localUrls(s).map(x => [s.slice(x.start, x.start + x.length), x.scheme, x.port, x.rest]);
    assert.deepEqual(u('  Local: http://localhost:5173/ (ou https://127.0.0.1:8443/a?t=b&c=1#d).'), [['http://localhost:5173/', 'http', 5173, '/'], ['https://127.0.0.1:8443/a?t=b&c=1#d', 'https', 8443, '/a?t=b&c=1#d']]);
    assert.deepEqual(u('http://0.0.0.0:8000. http://[::]:80/ http://localhost'), [['http://0.0.0.0:8000', 'http', 8000, ''], ['http://[::]:80/', 'http', 80, '/'], ['http://localhost', 'http', 80, '']]);
    assert.deepEqual(u('http://localhost.example.com:80/ http://localhost:99999/ http://exemple.fr:3000 localhost:3000'), []);
  });
  await step('redirection de ports : une seule connexion', async () => {
    let lost = 0; const tunnels = new Tunnels(pool, () => { lost++; });
    const [a, b] = await Promise.all([tunnels.listen('Cle', 18222, 'localhost:2222'), tunnels.listen('Cle', 18223, '127.0.0.1:18444')]);
    const count = async () => +(await pool.exec('Cle', "cat /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' ' ' | grep -c '[-]D 127.0.0.1'")).out; assert.equal(await count(), 1);
    const hello = await new Promise<string>((ok, ko) => { const c = net.connect(18222, '127.0.0.1'); c.on('data', d => { ok(String(d)); c.destroy(); }); c.on('error', ko); }); assert.match(hello, /^SSH-2/);
    // Gros volume, dans les deux sens, avec une fin d'envoi avant la réponse.
    const echo = net.createServer({ allowHalfOpen: true }, c => { const l: Buffer[] = []; c.on('data', d => l.push(d)); c.on('end', () => c.end(Buffer.concat(l))); }).listen(18444, '127.0.0.1');
    const big = crypto.randomBytes(5_000_000), send = () => new Promise<Buffer>((ok, ko) => { const l: Buffer[] = [], c = net.connect({ port: 18223, host: '127.0.0.1', allowHalfOpen: true }); c.on('data', d => l.push(d)); c.on('end', () => ok(Buffer.concat(l))); c.on('error', ko); c.end(big); });
    for (const r of await Promise.all([send(), send(), send()])) assert(r.equals(big));
    echo.close();
    // Personne au bout : la connexion se ferme, la redirection reste.
    await new Promise<void>(ok => { const c = net.connect(18223, '127.0.0.1'); c.on('error', () => {}); c.on('close', () => ok()); c.resume(); });
    await assert.rejects(tunnels.listen('Cle', 18222, 'localhost:2222'), /EADDRINUSE/);
    a.close(); assert.equal(await freePort(18222), 18222); assert.equal(await freePort(18223), undefined);
    b.close(); tunnels.close('Cle'); for (let i = 0; await count() !== 0; i++) { assert(i < 30, 'la redirection survit'); await new Promise(r => setTimeout(r, 200)); } assert.equal(lost, 0);
    await assert.rejects(tunnels.listen('mort', 18225, 'localhost:1'));
    // Coupure subie : prévenu une fois, et la demande suivante rouvre une connexion.
    const c = await tunnels.listen('Cle', 18224, 'localhost:2222'); execFileSync('sh', ['-c', "for p in /proc/[0-9]*; do tr '\\0' ' ' < $p/cmdline 2>/dev/null | grep -q '[-]D 127.0.0.1' && kill ${p#/proc/}; done; true"]);
    for (let i = 0; !lost; i++) { assert(i < 30, 'coupure non signalée'); await new Promise(r => setTimeout(r, 200)); } c.close(); assert.equal(lost, 1);
    (await tunnels.listen('Cle', 18224, 'localhost:2222')).close(); tunnels.close('Cle');
  });
  await step("redirection de ports : s'arrête avec l'éditeur", async () => {
    const { proc, exit } = await pool.spawn('Cle', ['-s', '-o', 'ExitOnForwardFailure=yes', '-D', '127.0.0.1:18226'], ['sftp']);
    await new Promise(r => setTimeout(r, 1000)); proc.stdin!.destroy(); // comme si l'éditeur avait planté
    await Promise.race([exit, new Promise((_, ko) => setTimeout(() => ko(new Error('la redirection survit')), 5000))]);
  });
  await step("jeton d'accès exigé", async () => {
    const e = askpass.session(async () => 'secret'); const a = await new Promise<string>(ok => { const c = net.connect(e.env.RSSH_PIPE!); let o = ''; c.on('data', d => (o += d)); c.on('end', () => ok(o)); c.write(JSON.stringify({ t: 'x', s: e.env.RSSH_SESSION, p: '' }) + '\n'); }); assert.equal(a, '{"a":null}');
  });
  pool.dispose(); askpass.dispose();
}
main().then(() => process.exit(), e => { console.error(e); process.exit(1); });
