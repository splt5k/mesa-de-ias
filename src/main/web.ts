import { BaseWindow, BrowserWindow, WebContentsView, type WebContents } from 'electron';
import type { AcaoProposta, WebState, WebTabInfo } from '../shared/types';
import type { WebBounds } from '../shared/api';
import type { WebBridge } from './services';
import { addressToUrl, buildWebScript, EXTRACT_PAGE_SCRIPT, validateWebUrl } from '../core/resources/webActions';

interface Tab { id: number; view: WebContentsView }

/** Navegador interno compartilhado: partition persistente DENTRO do pendrive (userData), isolado do navegador do PC. */
export class WebManager implements WebBridge {
  private tabs: Tab[] = [];
  private active = 0;
  private seq = 1;
  private bounds: WebBounds | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private win: () => BrowserWindow | null, private onState: (s: WebState) => void, private onPageChanged: () => void) {}

  private cur(): Tab | undefined {
    return this.tabs.find((t) => t.id === this.active);
  }
  private info(t: Tab): WebTabInfo {
    const w = t.view.webContents;
    return { id: t.id, title: w.getTitle() || 'Nova aba', url: w.getURL(), loading: w.isLoading(), canBack: w.navigationHistory.canGoBack(), canForward: w.navigationHistory.canGoForward() };
  }
  state(): WebState {
    return { tabs: this.tabs.map((t) => this.info(t)), active: this.active };
  }
  private emit() {
    this.onState(this.state());
  }

  open(): WebState {
    if (!this.tabs.length) this.newTab('https://duckduckgo.com');
    return this.state();
  }
  newTab(url?: string): WebState {
    const view = new WebContentsView({ webPreferences: { partition: 'persist:mesa-web', contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const t: Tab = { id: this.seq++, view };
    const w: WebContents = view.webContents;
    // popups viram novas abas; nunca janelas soltas
    w.setWindowOpenHandler(({ url: u }) => {
      try {
        this.newTab(validateWebUrl(u));
      } catch { /* ignora */ }
      return { action: 'deny' };
    });
    w.on('will-navigate', (e, u) => {
      try { validateWebUrl(u); } catch { e.preventDefault(); }
    });
    for (const ev of ['did-start-loading', 'did-stop-loading', 'page-title-updated', 'did-navigate', 'did-navigate-in-page'] as const) w.on(ev as 'did-stop-loading', () => this.emit());
    w.on('did-finish-load', () => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => this.onPageChanged(), 1500);
    });
    this.tabs.push(t);
    this.activate(t.id);
    if (url) void w.loadURL(validateWebUrl(url)).catch(() => undefined);
    return this.state();
  }
  closeTab(id: number): WebState {
    const t = this.tabs.find((x) => x.id === id);
    if (t) {
      this.win()?.contentView.removeChildView(t.view);
      t.view.webContents.close();
      this.tabs = this.tabs.filter((x) => x.id !== id);
      if (this.active === id) this.active = this.tabs[this.tabs.length - 1]?.id ?? 0;
      this.applyBounds();
    }
    this.emit();
    return this.state();
  }
  activate(id: number): WebState {
    this.active = id;
    this.applyBounds();
    this.emit();
    return this.state();
  }
  navigate(input: string) {
    const t = this.cur() ?? this.tabs[0];
    if (!t) { this.newTab(addressToUrl(input)); return; }
    void t.view.webContents.loadURL(addressToUrl(input)).catch(() => undefined);
  }
  back() { this.cur()?.view.webContents.navigationHistory.goBack(); }
  forward() { this.cur()?.view.webContents.navigationHistory.goForward(); }
  reload() { this.cur()?.view.webContents.reload(); }

  setBounds(b: WebBounds | null) {
    this.bounds = b;
    this.applyBounds();
  }
  private applyBounds() {
    const win = this.win();
    if (!win) return;
    for (const t of this.tabs) {
      const show = !!this.bounds && t.id === this.active && this.bounds.width > 4 && this.bounds.height > 4;
      if (show) {
        if (!win.contentView.children.includes(t.view)) win.contentView.addChildView(t.view);
        t.view.setBounds({ x: Math.round(this.bounds!.x), y: Math.round(this.bounds!.y), width: Math.round(this.bounds!.width), height: Math.round(this.bounds!.height) });
      } else if (win.contentView.children.includes(t.view)) win.contentView.removeChildView(t.view);
    }
  }
  hide() {
    this.setBounds(null);
  }

  async extractPage() {
    const t = this.cur();
    if (!t) return null;
    const w = t.view.webContents;
    if (!w.getURL()) throw new Error('A aba ativa está vazia: abra uma página primeiro.');
    const r = (await Promise.race([w.executeJavaScript(EXTRACT_PAGE_SCRIPT), new Promise((_, rej) => setTimeout(() => rej(new Error('A página não respondeu em 8s.')), 8000))])) as { title: string; url: string; text: string; selection: string };
    let shot = '';
    // screenshot é opcional: só com a view visível; nunca pode travar o envio da página
    const tmo = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
    if (this.win()?.contentView.children.includes(t.view)) {
      try {
        const img = await tmo(w.capturePage(), 3000);
        if (!img.isEmpty()) shot = img.toPNG().toString('base64');
      } catch { /* sem screenshot */ }
    }
    return { ...r, screenshotBase64: shot };
  }

  async runAction(a: AcaoProposta, opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<string> {
    const { runWithAbort } = await import('../core/resources/webActions');
    return runWithAbort(async () => {
      if (a.acao_web === 'navegar') {
        const url = validateWebUrl(a.url);
        if (!this.cur()) this.newTab();
        await this.cur()!.view.webContents.loadURL(url);
        return `Navegou para ${url}`;
      }
      const t = this.cur();
      if (!t) throw new Error('Nenhuma página aberta no navegador interno.');
      if (a.url) await t.view.webContents.loadURL(validateWebUrl(a.url));
      return String(await t.view.webContents.executeJavaScript(buildWebScript(a)));
    }, { timeoutMs: opts?.timeoutMs ?? 30_000, signal: opts?.signal });
  }

  destroy() {
    for (const t of this.tabs) { try { t.view.webContents.close(); } catch { /* ok */ } }
    this.tabs = [];
  }
}
export type { BaseWindow };
