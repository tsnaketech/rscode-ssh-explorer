/** Ports en écoute sur le serveur (Linux), lus dans /proc par un script qui tourne tant que la connexion est ouverte. */

/** `host` : ce que le serveur doit joindre, `localhost` sauf si le programme n'écoute que sur une autre adresse. */
export interface Listening { port: number; host: string; process: string }

/**
 * Un bloc à chaque changement : `L adresse:port inode`, `P inode pid commande`, puis `.`.
 * Sinon `-`, écrit à chaque tour pour que le script s'arrête quand la connexion n'existe plus.
 * Les programmes des autres comptes n'ont pas de nom : le serveur ne le donne qu'à root.
 */
export const PORTS_SCRIPT = String.raw`
[ -r /proc/net/tcp ] || exit 3
o=x
while :; do
  n=$(grep -h ' 0A ' /proc/net/tcp /proc/net/tcp6 2>/dev/null | while read -r _ l _ s _ _ _ _ _ i _; do [ "$s" = 0A ] && echo "$l $i"; done | sort)
  if [ "$n" != "$o" ]; then
    o=$n
    echo "$n" | while read -r l i; do [ -n "$l" ] && echo "L $l $i"; done
    k=$(echo "$n" | cut -d' ' -f2 | sort -u | tr '\n' '|')
    ls -l /proc/[0-9]*/fd 2>/dev/null | grep -E "^/proc/|socket:\[(${'$'}{k%|})\]" | while read -r a r; do
      case $a in
        /proc/*) p=${'$'}{a#/proc/}; p=${'$'}{p%%/*} ;;
        *) i=${'$'}{r##*\[}; printf 'P %s %s ' "${'$'}{i%]}" "$p"; { tr '\0\n' '  ' < "/proc/$p/cmdline" | cut -c1-300; } 2>/dev/null; echo ;;
      esac
    done
    echo . || exit
  else echo - || exit
  fi
  sleep 3
done
`;

/** Adresse de /proc/net/tcp ou tcp6 : `localhost` si la boucle locale suffit, undefined si elle n'est pas gérée. */
function address(hex: string): string | undefined {
  if (/^0+$/.test(hex) || hex === '00000000000000000000000001000000') return 'localhost';
  const m = /^(?:0{16}FFFF0000)?([0-9A-F]{8})$/i.exec(hex);
  if (!m) return;
  const ip = m[1].match(/../g)!.reverse().map(x => parseInt(x, 16)).join('.');
  return ip === '127.0.0.1' || ip === '0.0.0.0' ? 'localhost' : ip;
}

export function parsePorts(block: string): Listening[] {
  const names = new Map<string, string>(), ports = new Map<number, Listening & { inode: string }>();
  for (const line of block.split('\n')) {
    const p = /^P (\d+) (\d+) (.*)$/.exec(line);
    if (p && p[3].trim() && !names.has(p[1])) names.set(p[1], `${p[3].trim()} (${p[2]})`);
    const l = /^L ([0-9A-F]+):([0-9A-F]+) (\d+)$/i.exec(line), host = l && address(l[1]);
    if (!host) continue;
    const port = parseInt(l[2], 16);
    // Services du système (SSH, DNS, impression…) : seuls les ports web sont utiles ici.
    if (port < 1024 && port !== 80 && port !== 443) continue;
    if (ports.get(port)?.host !== 'localhost') ports.set(port, { port, host, process: '', inode: l[3] });
  }
  return [...ports.values()].sort((a, b) => a.port - b.port).map(({ inode, ...x }) => ({ ...x, process: names.get(inode) ?? '' }));
}

/** Découpe la sortie du script ; `found` reçoit la liste complète à chaque changement. */
export function portsReader(found: (l: Listening[]) => void) {
  let rest = '';
  return (chunk: string) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!;
    let block: string[] = [];
    for (const l of lines) {
      if (l === '.') { found(parsePorts(block.join('\n'))); block = []; }
      else if (l !== '-') block.push(l);
    }
    if (block.length) rest = block.join('\n') + '\n' + rest;
  };
}

/** `3000`, `hôte:3000` ou `port local:hôte:3000`. `fixed` : le port local est imposé. */
export function parsePort(s: string): { local: number; target: string; fixed: boolean } | undefined {
  const m = /^(?:(\d+):)?(?:([\w.-]+):)?(\d+)$/.exec(s.trim());
  if (!m || [m[1] ?? m[3], m[3]].some(p => +p < 1 || +p > 65535)) return;
  return { local: +(m[1] ?? m[3]), target: `${m[2] ?? 'localhost'}:${+m[3]}`, fixed: !!m[1] };
}

/** Le port détecté auquel mène une redirection vers `target`. */
export const servedBy = (target: string, l: Listening[]) => l.find(x => target === `${x.host}:${x.port}` || (x.host === 'localhost' && target === `127.0.0.1:${x.port}`));

/** Programme du serveur qu'un autre éditeur (VS Code, Cursor…) installe pour lui-même, ou d'une de ses extensions. */
export const editorServer = (process: string) => /\/\.(?:vscode|vscodium|cursor|windsurf|antigravity|kiro|trae|positron)[\w-]*-server[\w-]*\//.test(process);

/** Réglages d'un port. `onAutoForward` : que faire quand il est redirigé seul ; `ignore` ne le redirige pas. */
export interface PortAttributes { label?: string; onAutoForward?: 'notify' | 'openBrowser' | 'openBrowserOnce' | 'openPreview' | 'silent' | 'ignore'; protocol?: 'http' | 'https' }

/** Du moins précis au plus précis : expression sur la commande du programme, plage, puis port ou hôte:port. */
export function portAttributes(all: Record<string, PortAttributes>, { port, host, process }: Listening): PortAttributes {
  const found: PortAttributes[][] = [[{ protocol: port === 443 || port === 8443 ? 'https' : 'http' }], [], [], []], command = process.replace(/ \(\d+\)$/, '');
  for (const [key, a] of Object.entries(all)) {
    const range = /^(\d+)-(\d+)$/.exec(key);
    if (range) { if (port >= +range[1] && port <= +range[2]) found[2].push(a); }
    else if (/^(?:[\w.-]+:)?\d+$/.test(key)) { if (key === String(port) || key === `${host}:${port}`) found[3].push(a); }
    else try { if (new RegExp(key).test(command)) found[1].push(a); } catch { /* expression invalide */ }
  }
  return Object.assign({}, ...found.flat());
}

/** Adresses de la machine elle-même citées dans un terminal distant : c'est du serveur qu'elles parlent. */
export function localUrls(line: string): { start: number; length: number; scheme: 'http' | 'https'; port: number; rest: string }[] {
  return [...line.matchAll(/\b(https?):\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::(\d{1,5}))?(?![\w:-]|\.\w)([/?#][^\s"'<>`]*)?/gi)].flatMap(m => {
    const scheme = m[1].toLowerCase() as 'http' | 'https', port = +(m[2] ?? (scheme === 'https' ? 443 : 80)), rest = (m[3] ?? '').replace(/[.,;:!)\]}]+$/, '');
    return port > 0 && port < 65536 ? [{ start: m.index, length: m[0].length - (m[3] ?? '').length + rest.length, scheme, port, rest }] : [];
  });
}
