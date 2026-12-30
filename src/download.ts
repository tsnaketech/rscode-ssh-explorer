// Copie de fichiers et de dossiers du serveur vers l'ordinateur local. Rien n'y est jamais écrasé.
import * as fs from 'node:fs/promises';
import { join, posix } from 'node:path';
import { isDir, isFile, isLink, SftpError, type Sftp } from './sftp';

/** Nom utilisable ici : le serveur le choisit, il ne doit ni sortir du dossier d'arrivée ni désigner un périphérique de Windows. */
export function localName(name: string, windows = process.platform === 'win32'): string {
  if (!windows) return name.replace(/\//g, '-');
  const n = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/, m => '-'.repeat(m.length));
  return /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³]) *(\.|$)/i.test(n) ? '_' + n : n;
}

/** Crée `name` dans `dir` avec `make`, sous le premier nom libre : « a.txt », puis « a (2).txt ». */
async function place(dir: string, name: string, make: (path: string) => Promise<unknown>): Promise<string> {
  const { name: base, ext } = posix.parse(localName(name));
  for (let i = 1; ; i++) {
    const path = join(dir, i > 1 ? `${base} (${i})${ext}` : base + ext);
    try { await make(path); return path; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  }
}

/** Télécharge `from` dans le dossier local `to`. Renvoie ce qui n'a pas pu être lu, les liens vers des dossiers et les fichiers spéciaux. */
export async function download(s: Sftp, from: string, to: string, stop: () => boolean, seen: (path: string) => void): Promise<string[]> {
  const skipped: string[] = [];
  const copy = async (path: string, into: string, link = false): Promise<void> => {
    if (stop()) return;
    seen(path);
    const name = posix.basename(path) || 'root';
    try {
      const a = await s.stat(path);
      if (isFile(a)) {
        // shortcut: fichier entier en mémoire, comme à l'ouverture ; à lire par morceaux si de très gros fichiers échouent.
        const data = await s.readFile(path);
        await place(into, name, async p => {
          // Un fichier incomplet (disque plein) passerait pour bon.
          try { await fs.writeFile(p, data, { flag: 'wx' }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') await fs.rm(p, { force: true }); throw e; }
        });
      } else if (isDir(a) && !link) { // un lien vers un dossier peut boucler
        const list = await s.readdir(path), dir = await place(into, name, p => fs.mkdir(p));
        const files = list.filter(e => !isDir(e.attrs)), next = (e: (typeof list)[number]) => copy(posix.join(path, e.name), dir, isLink(e.attrs));
        for (let i = 0; i < files.length; i += 8) await Promise.all(files.slice(i, i + 8).map(next));
        for (const e of list) if (isDir(e.attrs)) await next(e);
      } else skipped.push(path);
    } catch (e) { if (!(e instanceof SftpError)) throw e; skipped.push(path); }
  };
  await copy(from, to);
  return skipped;
}
