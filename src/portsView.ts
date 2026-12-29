import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { t } from './i18n';

export interface Row { port: string; local: number; address: string; https: boolean; label: string; process: string; origin: string; active: boolean }
export type Action = { cmd: 'add'; value: string } | { cmd: 'open' | 'preview' | 'copy' | 'stop' | 'protocol'; local: number } | { cmd: 'label' | 'local'; local: number; value: string };

/** Onglet Ports. Une arborescence n'a pas de colonnes : c'est donc une page, sans autre ressource que son propre script. */
export class PortsView implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  constructor(private rows: () => Row[], private act: (a: Action) => void) {}

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    view.webview.onDidReceiveMessage((m: { cmd: string }) => { if (m.cmd === 'ready') this.refresh(); else this.act(m as Action); });
    view.onDidDispose(() => { this.view = undefined; });
    view.webview.html = page();
  }

  refresh() {
    if (!this.view) return;
    const rows = this.rows(), n = rows.length;
    this.view.badge = n ? { value: n, tooltip: t('Forwarded ports: {0}', n) } : undefined;
    void this.view.webview.postMessage({ rows });
  }

  /** Réponse à une saisie : ferme le champ, ou y montre l'erreur. */
  added(error?: string) { void this.view?.webview.postMessage({ error: error ?? '' }); }
}

const icon = (d: string) => `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" aria-hidden="true"><path d="${d}"/></svg>`;

function page() {
  const nonce = randomBytes(16).toString('hex');
  const text = JSON.stringify({
    port: t('Port'), address: t('Forwarded Address'), process: t('Running Process'), origin: t('Origin'), add: t('Add Port'), hint: t('Port number or address (e.g. 3000 or 10.10.10.10:2000)'),
    open: t('Open in Browser'), preview: t('Preview in Editor'), more: t('More Actions…'), label: t('Set Port Label…'), local: t('Change Local Port…'), http: t('Open with HTTP'), https: t('Open with HTTPS'), copy: t('Copy Local Address'), stop: t('Stop Forwarding Port'), on: t('In use on the server'), off: t('Not in use on the server'),
  }).replace(/</g, '\\u003c');
  const icons = JSON.stringify({ label: icon('M2.5 2.5h5.5l6 6l-5.5 5.5l-6-6zM5.5 5v1'), open: icon('M8 1.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13M1.5 8h13M8 1.5c-4 4-4 9 0 13c4-4 4-9 0-13'), copy: icon('M5.5 4.5h7v9h-7zM3.5 11.5v-9h7'), stop: icon('M3.5 3.5l9 9M12.5 3.5l-9 9'), preview: icon('M1.5 2.5h13v11h-13zM8.5 2.5v11M10.5 5.5h2M10.5 8h2'), more: icon('M3 7.5v1M8 7.5v1M13 7.5v1') }).replace(/</g, '\\u003c');
  // Les noms de programmes viennent du serveur : ils ne passent que par textContent.
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
body { padding: 0; margin: 0; color: var(--vscode-foreground); font: var(--vscode-font-size) system-ui, var(--vscode-font-family); }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
th, td { text-align: left; height: 22px; padding: 0 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; box-sizing: border-box; }
th { position: sticky; top: 0; z-index: 1; background: var(--vscode-panel-background); box-shadow: inset 0 -1px var(--vscode-panel-border, #8884); }
th + th, td + td { border-left: 1px solid var(--vscode-tree-tableColumnsBorder, #8884); }
tbody tr:nth-child(even), tfoot tr { background: var(--vscode-tree-tableOddRowsBackground, #8881); }
tbody tr:hover, tbody tr:focus-within { background: var(--vscode-list-hoverBackground); }
.s { width: 44px; } .p { width: 18%; } .a { width: 32%; } .o { width: 18%; }
td.s { text-align: center; }
.dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; border: 1.5px solid var(--vscode-descriptionForeground); }
.on { background: var(--vscode-ports-iconRunningProcessForeground, #369432); border-color: transparent; }
.cell { display: flex; align-items: center; }
.cell > :first-child { flex: 1; overflow: hidden; text-overflow: ellipsis; text-align: left; }
button { font: inherit; border: 0; background: none; color: inherit; padding: 0; cursor: pointer; }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.link { color: var(--vscode-textLink-foreground); } .link:hover { text-decoration: underline; }
.i { display: none; padding: 1px 3px; border-radius: 4px; }
tr:hover .i, tr:focus-within .i { display: flex; } .i:hover { background: var(--vscode-toolbar-hoverBackground); }
.add { background: var(--vscode-button-background); color: var(--vscode-button-foreground); padding: 1px 14px; border-radius: 4px; }
input { font: inherit; width: 100%; height: 20px; box-sizing: border-box; padding: 0 5px; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-focusBorder); border-radius: 3px; outline: none; }
input::placeholder { color: var(--vscode-input-placeholderForeground); }
input[aria-invalid=true] { border-color: var(--vscode-inputValidation-errorBorder, #be1100); }
tfoot td.p { padding: 0 6px 0 11px; } #error { color: var(--vscode-errorForeground); }
#menu { position: fixed; z-index: 2; min-width: 200px; max-height: calc(100vh - 4px); overflow-y: auto; box-sizing: border-box; padding: 4px; border-radius: 6px; color: var(--vscode-menu-foreground); background: var(--vscode-menu-background); border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border, #8884)); box-shadow: 0 2px 8px var(--vscode-widget-shadow, #0006); }
#menu button { display: block; width: 100%; padding: 2px 20px; text-align: left; white-space: nowrap; border-radius: 4px; }
#menu button:focus { outline: none; color: var(--vscode-menu-selectionForeground); background: var(--vscode-menu-selectionBackground); }
#menu hr { margin: 3px 0; border: 0; border-top: 1px solid var(--vscode-menu-separatorBackground, #8884); }
[hidden] { display: none; }
.add:hover { background: var(--vscode-button-hoverBackground); }
</style></head><body><table><thead><tr id="head"></tr></thead><tbody id="body"></tbody>
<tfoot><tr><td class="s"></td><td class="p"><button class="add" id="add"></button><input id="new" hidden></td><td id="error" colspan="3" role="alert"></td></tr></tfoot></table><div id="menu" role="menu" hidden></div>
<script nonce="${nonce}">
const api = acquireVsCodeApi(), T = ${text}, I = ${icons};
const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; };
const button = (cls, txt, label, id, msg) => { const b = el('button', cls, txt); b.title = label; b.setAttribute('aria-label', label); b.dataset.id = id; b.onclick = () => api.postMessage(msg); return b; };
for (const [c, x] of [['s', ''], ['p', T.port], ['a', T.address], ['r', T.process], ['o', T.origin]]) { const h = el('th', c, x); h.scope = 'col'; document.getElementById('head').append(h); }
const add = document.getElementById('add'), field = document.getElementById('new'), error = document.getElementById('error');
add.textContent = T.add; field.placeholder = field.title = T.hint; field.setAttribute('aria-label', T.hint);
const invalid = x => { error.textContent = x; field.setAttribute('aria-invalid', String(!!x)); };
const edit = on => { add.hidden = on; field.hidden = !on; field.value = ''; invalid(''); if (on) { field.focus(); field.scrollIntoView({ block: 'nearest' }); } };
add.onclick = () => edit(true);
field.oninput = () => invalid('');
field.onblur = () => { if (!field.value.trim()) edit(false); };
field.onkeydown = e => {
  if (e.isComposing) return;
  if (e.key === 'Escape') { edit(false); add.focus(); }
  if (e.key === 'Enter' && field.value.trim()) api.postMessage({ cmd: 'add', value: field.value });
};
let rows = [], editing = false;
/** Saisie à la place d'une cellule : un champ de l'éditeur ferait disparaître l'onglet dans RSCode. */
const editCell = (r, cmd) => {
  const cell = document.querySelector('tr[data-local="' + r.local + '"] ' + (cmd === 'label' ? 'td.p' : 'td.a'));
  if (!cell) return;
  const input = el('input'), end = () => { if (!editing) return; editing = false; render(); focusOn('link' + r.local); };
  editing = true;
  input.value = cmd === 'label' ? r.label : r.local; input.setAttribute('aria-label', input.title = cmd === 'label' ? T.label : T.local);
  input.oninput = () => input.removeAttribute('aria-invalid');
  input.onblur = end;
  input.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Escape') end();
    if (e.key !== 'Enter') return;
    const value = input.value.trim();
    if (cmd === 'local' && !(/^\\d+$/.test(value) && +value > 0 && +value < 65536)) return input.setAttribute('aria-invalid', 'true');
    api.postMessage({ cmd, local: r.local, value }); end();
  };
  cell.replaceChildren(input); input.focus(); input.select();
};
const menu = document.getElementById('menu'), focusOn = id => document.querySelector('[data-id="' + CSS.escape(id) + '"]')?.focus();
let menuRow;
const closeMenu = back => { if (menu.hidden) return; menu.hidden = true; if (back && menuRow) focusOn('link' + menuRow.local); };
/** Menu dessiné ici, et non par l'éditeur : RSCode masque l'onglet sous les siens. */
const openMenu = (r, x, y) => {
  menuRow = r;
  const send = cmd => () => api.postMessage({ cmd, local: r.local });
  const items = r ? [[T.open, send('open')], [T.preview, send('preview')], 0, [T.label, () => editCell(r, 'label')], 0, [T.copy, send('copy')], [T.local, () => editCell(r, 'local')], [r.https ? T.http : T.https, send('protocol')], 0, [T.stop, send('stop')]] : [];
  menu.replaceChildren(...[...items, [T.add, () => edit(true)]].map(i => {
    if (!i) return el('hr');
    const b = el('button', '', i[0]); b.setAttribute('role', 'menuitem'); b.tabIndex = -1;
    b.onclick = () => { closeMenu(true); i[1](); }; b.onmousemove = () => b.focus();
    return b;
  }));
  menu.hidden = false; menu.scrollTop = 0;
  menu.style.left = Math.max(2, Math.min(x, innerWidth - menu.offsetWidth - 2)) + 'px';
  menu.style.top = Math.max(2, Math.min(y, innerHeight - menu.offsetHeight - 2)) + 'px';
  menu.querySelector('button').focus();
};
menu.onkeydown = e => {
  const all = [...menu.querySelectorAll('button')], at = all.indexOf(document.activeElement), to = { ArrowDown: at + 1, ArrowUp: at - 1 + all.length, Home: 0, End: all.length - 1 }[e.key];
  if (to !== undefined) { e.preventDefault(); all[to % all.length].focus(); }
  if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeMenu(true); }
};
addEventListener('mousedown', e => { if (!menu.contains(e.target)) closeMenu(); }, true);
addEventListener('blur', () => closeMenu());
addEventListener('resize', () => closeMenu());
addEventListener('contextmenu', e => {
  e.preventDefault();
  if (editing || menu.contains(e.target) || e.target === field) return;
  const box = e.target.getBoundingClientRect(), key = !e.clientX && !e.clientY;
  openMenu(rows.find(r => String(r.local) === e.target.closest('tbody tr')?.dataset.local), key ? box.left : e.clientX, key ? box.bottom : e.clientY);
});
function render() {
  if (editing) return;
  const body = document.getElementById('body'), focus = body.contains(document.activeElement) && document.activeElement.dataset.id;
  body.replaceChildren(...rows.map(r => {
    const tr = el('tr'), s = el('td', 's'), dot = el('span', r.active ? 'dot on' : 'dot'), a = el('td', 'a'), c = el('div', 'cell'), q = el('td', 'p'), n = el('div', 'cell');
    const tool = (to, k, run) => { const b = button('i', '', T[k], k + r.local, { cmd: k, local: r.local }); b.innerHTML = I[k]; if (run) b.onclick = () => run(b); to.append(b); };
    tr.dataset.local = r.local;
    dot.title = r.active ? T.on : T.off; dot.setAttribute('role', 'img'); dot.setAttribute('aria-label', dot.title); s.append(dot);
    c.append(button('link', r.address, T.open + ' (' + r.address + ')', 'link' + r.local, { cmd: 'open', local: r.local }));
    for (const k of ['open', 'preview', 'copy']) tool(c, k);
    tool(c, 'more', b => { const x = b.getBoundingClientRect(); openMenu(r, x.left, x.bottom); });
    n.append(el('span', '', r.port)); n.firstChild.title = r.port;
    tool(n, 'label', () => editCell(r, 'label')); tool(n, 'stop'); q.append(n);
    a.append(c);
    const p = el('td', 'r', r.process); p.title = r.process;
    tr.append(s, q, a, p, el('td', 'o', r.origin));
    return tr;
  }));
  if (focus) focusOn(focus);
}
addEventListener('message', ({ data }) => {
  if (data.error !== undefined) { if (data.error) invalid(data.error); else { edit(false); add.focus(); } return; }
  rows = data.rows; render();
});
api.postMessage({ cmd: 'ready' });
</script></body></html>`;
}
