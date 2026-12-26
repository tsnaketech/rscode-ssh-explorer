import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { t } from './i18n';

/** `local` : port redirigé. `key` : port seulement détecté, à rediriger. */
export interface Row { port: string; local?: number; key?: string; process: string; origin: string; active: boolean }
export type Action = { cmd: 'add'; value: string } | { cmd: 'open' | 'copy' | 'stop'; local: number } | { cmd: 'forward'; key: string };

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
    const rows = this.rows(), n = rows.filter(r => r.local).length;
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
    port: t('Port'), address: t('Forwarded Address'), process: t('Running Process'), origin: t('Origin'), add: t('Add Port'), hint: t('Port number or address (e.g. 3000 or 10.10.10.10:2000)'), forward: t('Forward Port'),
    open: t('Open in Browser'), copy: t('Copy Local Address'), stop: t('Stop Forwarding Port'), on: t('In use on the server'), off: t('Not forwarded, or not in use on the server'),
  }).replace(/</g, '\\u003c');
  const icons = JSON.stringify({ open: icon('M8 1.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13M1.5 8h13M8 1.5c-4 4-4 9 0 13c4-4 4-9 0-13'), copy: icon('M5.5 4.5h7v9h-7zM3.5 11.5v-9h7'), stop: icon('M3.5 3.5l9 9M12.5 3.5l-9 9') }).replace(/</g, '\\u003c');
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
.s { width: 44px; } .p { width: 17%; } .a { width: 24%; } .o { width: 24%; }
td.s { text-align: center; }
.dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; border: 1.5px solid var(--vscode-descriptionForeground); }
.on { background: var(--vscode-ports-iconRunningProcessForeground, #369432); border-color: transparent; }
.cell { display: flex; align-items: center; }
.cell > :first-child { flex: 1; overflow: hidden; text-overflow: ellipsis; text-align: left; }
button { font: inherit; border: 0; background: none; color: inherit; padding: 0; cursor: pointer; }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.link { color: var(--vscode-textLink-foreground); } .link:hover { text-decoration: underline; }
.i { opacity: 0; display: flex; padding: 1px 3px; border-radius: 4px; }
tr:hover .i, tr:focus-within .i { opacity: 1; } .i:hover { background: var(--vscode-toolbar-hoverBackground); }
.add { background: var(--vscode-button-background); color: var(--vscode-button-foreground); padding: 1px 14px; border-radius: 4px; }
input { font: inherit; width: 100%; height: 20px; box-sizing: border-box; padding: 0 5px; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-focusBorder); border-radius: 3px; outline: none; }
input::placeholder { color: var(--vscode-input-placeholderForeground); }
input[aria-invalid=true] { border-color: var(--vscode-inputValidation-errorBorder, #be1100); }
tfoot td.p { padding: 0 6px 0 11px; } #error { color: var(--vscode-errorForeground); }
[hidden] { display: none; }
.add:hover { background: var(--vscode-button-hoverBackground); }
</style></head><body><table><thead><tr id="head"></tr></thead><tbody id="body"></tbody>
<tfoot><tr><td class="s"></td><td class="p"><button class="add" id="add"></button><input id="new" hidden></td><td id="error" colspan="3" role="alert"></td></tr></tfoot></table>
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
addEventListener('message', ({ data }) => {
  if (data.error !== undefined) { if (data.error) invalid(data.error); else { edit(false); add.focus(); } return; }
  const body = document.getElementById('body'), focus = document.activeElement?.dataset?.id;
  body.replaceChildren(...data.rows.map(r => {
    const tr = el('tr'), s = el('td', 's'), dot = el('span', r.active ? 'dot on' : 'dot'), a = el('td', 'a'), c = el('div', 'cell');
    dot.title = r.active ? T.on : T.off; dot.setAttribute('role', 'img'); dot.setAttribute('aria-label', dot.title); s.append(dot);
    if (r.local) {
      const at = 'localhost:' + r.local;
      c.append(button('link', at, T.open + ' (' + at + ')', 'link' + r.local, { cmd: 'open', local: r.local }));
      for (const k of ['open', 'copy', 'stop']) { const b = button('i', '', T[k], k + r.local, { cmd: k, local: r.local }); b.innerHTML = I[k]; c.append(b); }
    } else c.append(button('link', T.forward, T.forward + ' ' + r.port, 'forward' + r.key, { cmd: 'forward', key: r.key }));
    a.append(c);
    const p = el('td', 'r', r.process); p.title = r.process;
    tr.append(s, el('td', 'p', r.port), a, p, el('td', 'o', r.origin));
    return tr;
  }));
  if (focus) body.querySelector('[data-id="' + CSS.escape(focus) + '"]')?.focus();
});
api.postMessage({ cmd: 'ready' });
</script></body></html>`;
}
