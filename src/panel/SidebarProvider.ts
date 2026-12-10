import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { AIProviderManager } from '../providers/AIProviderManager';
import { SpecManager } from '../core/SpecManager';
import { GENERATE_SPEC_LOCAL } from '../local/GenerateSpecLocal';

const ALLOWED_COMMANDS = new Set<string>([
  'alpaquitay-ai.open',
  'alpaquitay-ai.showMenu',
  'alpaquitay-ai.configureProvider',
  'alpaquitay-ai.newSpecification',
  'alpaquitay-ai.generateFromSpec',
  'alpaquitay-ai.validateAgainstSpec',
  'alpaquitay-ai.verifyPullRequest',
  'alpaquitay-ai.providerMetrics',
  'alpaquitay-ai.show-agent-changes',
  GENERATE_SPEC_LOCAL,
]);

export interface SidebarState {
  providerName: string;
  modelName: string;
  hasProvider: boolean;
  specExists: boolean;
  specFile: string;
  totalTasks: number;
  doneTasks: number;
}

interface SidebarInboundMessage {
  type?: unknown;
  command?: unknown;
}

/**
 * Activity Bar sidebar provider for Alpaquitay AI.
 * Renders a compact control surface with active provider status, spec progress,
 * one-click Hub launch, and quick actions for all core commands.
 */
export class SidebarProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  public static readonly viewId = 'alpaquitay-ai.sidebar';

  private _view: vscode.WebviewView | undefined;
  private _disposables: vscode.Disposable[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly aiManager: AIProviderManager,
    private readonly specManager: SpecManager,
    private readonly onOpenChanges: () => void = () => {
      void vscode.commands.executeCommand('alpaquitay-ai.show-agent-changes');
    }
  ) {}

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this._disposeViewListeners();
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };
    webviewView.webview.html = this._html(webviewView.webview);

    this._disposables.push(
      webviewView.webview.onDidReceiveMessage((msg: SidebarInboundMessage) => {
        void this._handleMessage(msg);
      }),
      webviewView.onDidChangeVisibility(() => {
        if (webviewView.visible) {
          void this.refresh();
        }
      }),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('alpaquitay-ai')) {
          void this.refresh();
        }
      }),
      webviewView.onDidDispose(() => {
        if (this._view === webviewView) {
          this._view = undefined;
        }
        this._disposeViewListeners();
      })
    );

    void this.refresh();
  }

  public async refresh(): Promise<void> {
    if (!this._view) { return; }
    const state = await this._collectState();
    await this._view.webview.postMessage({ type: 'state', state });
  }

  private async _collectState(): Promise<SidebarState> {
    const active = this.aiManager.getActive();
    let specExists = false;
    let specFile = 'spec.md';
    let totalTasks = 0;
    let doneTasks = 0;
    try {
      const spec = await this.specManager.load();
      specExists = spec.exists;
      specFile = spec.specFile ?? 'spec.md';
      totalTasks = spec.tasks.length;
      doneTasks = spec.tasks.filter(t => t.done || t.status === 'done').length;
    } catch {
      /* ignore non-fatal spec load errors */
    }
    return {
      providerName: active?.name ?? '',
      modelName: active?.modelName ?? '',
      hasProvider: Boolean(active),
      specExists,
      specFile,
      totalTasks,
      doneTasks,
    };
  }

  private async _handleMessage(msg: SidebarInboundMessage): Promise<void> {
    if (!msg || typeof msg.type !== 'string') { return; }
    switch (msg.type) {
      case 'refresh':
        await this.refresh();
        return;
      case 'open-changes':
        this.onOpenChanges();
        return;
      case 'run-command':
        if (typeof msg.command === 'string' && ALLOWED_COMMANDS.has(msg.command)) {
          await vscode.commands.executeCommand(msg.command);
        }
        return;
    }
  }

  private _disposeViewListeners(): void {
    for (const d of this._disposables) {
      d.dispose();
    }
    this._disposables = [];
  }

  public dispose(): void {
    this._disposeViewListeners();
    this._view = undefined;
  }

  public _html(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('hex');
    const iconUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'resources', 'activitybar-icon.svg')).toString();
    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Alpaquitay AI</title>
<style>${this._styles()}</style>
</head>
<body>
${this._body(iconUri)}
<script nonce="${nonce}">${this._script()}</script>
</body>
</html>`;
  }

  private _styles(): string {
    return `
:root{
  --alp-bg:var(--vscode-sideBar-background,#0d1117);
  --alp-card:var(--vscode-editorWidget-background,#161b22);
  --alp-border:var(--vscode-panel-border,rgba(255,255,255,.1));
  --alp-text:var(--vscode-foreground,#e6edf3);
  --alp-muted:var(--vscode-descriptionForeground,#9ca3af);
  --alp-accent:#00e5a0;
  --alp-accent-fg:#041510;
  --alp-btn:var(--vscode-button-secondaryBackground,#21262d);
  --alp-btn-hover:var(--vscode-button-secondaryHoverBackground,#30363d);
}
*{box-sizing:border-box;margin:0;padding:0}
body{
  font-family:var(--vscode-font-family,'Segoe UI',system-ui,sans-serif);
  font-size:12px;
  color:var(--alp-text);
  background:var(--alp-bg);
  padding:12px;
  display:flex;
  flex-direction:column;
  gap:12px;
}
.hero{
  display:flex;
  align-items:center;
  gap:10px;
  padding:10px;
  background:var(--alp-card);
  border:1px solid var(--alp-border);
  border-radius:8px;
}
.hero-logo{
  width:34px;
  height:34px;
  flex-shrink:0;
  background:var(--alp-accent);
  -webkit-mask:var(--logo) center/contain no-repeat;
  mask:var(--logo) center/contain no-repeat;
}
.hero-meta{min-width:0;flex:1}
.hero-title{font-weight:700;font-size:13px;letter-spacing:.02em}
.hero-sub{
  font-size:11px;
  color:var(--alp-muted);
  white-space:nowrap;
  overflow:hidden;
  text-overflow:ellipsis;
  margin-top:2px;
}
.hero-sub.ok{color:var(--alp-accent)}
.cta{
  width:100%;
  border:none;
  border-radius:6px;
  padding:9px 12px;
  background:var(--alp-accent);
  color:var(--alp-accent-fg);
  font-weight:700;
  font-size:12px;
  cursor:pointer;
  display:flex;
  align-items:center;
  justify-content:space-between;
  transition:opacity .15s;
}
.cta:hover{opacity:.9}
.cta kbd{
  font-family:var(--vscode-editor-font-family,monospace);
  font-size:10px;
  padding:2px 5px;
  border-radius:4px;
  background:rgba(0,0,0,.18);
}
.card{
  background:var(--alp-card);
  border:1px solid var(--alp-border);
  border-radius:8px;
  padding:10px;
  display:flex;
  flex-direction:column;
  gap:8px;
}
.card-hd{
  display:flex;
  align-items:center;
  justify-content:space-between;
  font-size:10px;
  font-weight:700;
  text-transform:uppercase;
  letter-spacing:.08em;
  color:var(--alp-muted);
}
.spec-row{
  display:flex;
  align-items:center;
  justify-content:space-between;
  font-size:11px;
  gap:8px;
}
.spec-name{
  font-family:var(--vscode-editor-font-family,monospace);
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
}
.spec-count{color:var(--alp-accent);font-weight:600;flex-shrink:0}
.bar{height:5px;border-radius:99px;background:rgba(255,255,255,.08);overflow:hidden}
.bar>i{display:block;height:100%;width:0;background:var(--alp-accent);transition:width .25s}
.actions{display:flex;flex-direction:column;gap:5px}
.act{
  width:100%;
  text-align:left;
  background:var(--alp-btn);
  color:var(--alp-text);
  border:1px solid var(--alp-border);
  border-radius:6px;
  padding:7px 10px;
  font-size:11.5px;
  cursor:pointer;
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:8px;
}
.act:hover{background:var(--alp-btn-hover);border-color:rgba(0,229,160,.4)}
.act small{color:var(--alp-muted);font-size:10px}
.link-btn{
  background:none;
  border:none;
  color:var(--alp-accent);
  font-size:10.5px;
  cursor:pointer;
  padding:0;
}
.link-btn:hover{text-decoration:underline}
`;
  }

  private _body(iconUri: string): string {
    return `
<section class="hero">
  <div class="hero-logo" style="--logo:url('${iconUri}')" role="img" aria-label="Alpaquitay AI"></div>
  <div class="hero-meta">
    <div class="hero-title">Alpaquitay AI</div>
    <div class="hero-sub" id="providerLabel">Detectando proveedor&hellip;</div>
  </div>
</section>
<button class="cta" type="button" data-cmd="alpaquitay-ai.open">
  <span>Abrir Alpaquitay Hub</span>
  <kbd>Ctrl+Alt+A</kbd>
</button>
<section class="card">
  <div class="card-hd">
    <span>Especificaci&oacute;n</span>
    <button class="link-btn" type="button" id="refreshBtn">Actualizar</button>
  </div>
  <div class="spec-row">
    <span class="spec-name" id="specName">spec.md</span>
    <span class="spec-count" id="specCount">0/0</span>
  </div>
  <div class="bar"><i id="specBar"></i></div>
</section>
<section class="card">
  <div class="card-hd"><span>Acciones r&aacute;pidas</span></div>
  <div class="actions">
    <button class="act" type="button" data-cmd="alpaquitay-ai.newSpecification"><span>Nueva especificaci&oacute;n</span><small>SDD</small></button>
    <button class="act" type="button" data-cmd="alpaquitay-ai.generateFromSpec"><span>Generar desde Spec</span><small>Build</small></button>
    <button class="act" type="button" data-cmd="alpaquitay-ai.validateAgainstSpec"><span>Validar contra Spec</span><small>Gates</small></button>
    <button class="act" type="button" data-cmd="alpaquitay-ai.verifyPullRequest"><span>Verificar Pull Request</span><small>Diff</small></button>
    <button class="act" type="button" data-cmd="${GENERATE_SPEC_LOCAL}"><span>Spec con modelo local</span><small>WebGPU</small></button>
    <button class="act" type="button" id="changesBtn"><span>Cambios en vivo</span><small>Agent</small></button>
    <button class="act" type="button" data-cmd="alpaquitay-ai.configureProvider"><span>Configurar proveedor AI</span><small>Setup</small></button>
    <button class="act" type="button" data-cmd="alpaquitay-ai.providerMetrics"><span>M&eacute;tricas de proveedores</span><small>Stats</small></button>
  </div>
</section>
`;
  }

  public _script(): string {
    return `
(function(){
  const vscode = acquireVsCodeApi();
  const providerEl = document.getElementById('providerLabel');
  const specNameEl = document.getElementById('specName');
  const specCountEl = document.getElementById('specCount');
  const specBarEl = document.getElementById('specBar');

  document.addEventListener('click', function(ev){
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-cmd]') : null;
    if (btn) {
      const cmd = btn.getAttribute('data-cmd');
      if (cmd) { vscode.postMessage({ type: 'run-command', command: cmd }); }
      return;
    }
    if (ev.target && ev.target.id === 'refreshBtn') {
      vscode.postMessage({ type: 'refresh' });
      return;
    }
    const changesBtn = ev.target && ev.target.closest ? ev.target.closest('#changesBtn') : null;
    if (changesBtn) {
      vscode.postMessage({ type: 'open-changes' });
    }
  });

  window.addEventListener('message', function(ev){
    const msg = ev.data;
    if (!msg || msg.type !== 'state' || !msg.state) { return; }
    const s = msg.state;
    if (providerEl) {
      if (s.hasProvider) {
        providerEl.textContent = s.modelName ? s.providerName + ' · ' + s.modelName : s.providerName;
        providerEl.classList.add('ok');
      } else {
        providerEl.textContent = 'Sin proveedor configurado';
        providerEl.classList.remove('ok');
      }
    }
    if (specNameEl) {
      specNameEl.textContent = s.specExists ? s.specFile : 'Sin spec activo';
    }
    if (specCountEl && specBarEl) {
      const total = Number(s.totalTasks) || 0;
      const done = Number(s.doneTasks) || 0;
      specCountEl.textContent = total ? done + '/' + total : '—';
      const pct = total ? Math.round((done / total) * 100) : 0;
      specBarEl.style.width = pct + '%';
    }
  });

  vscode.postMessage({ type: 'refresh' });
})();
`;
  }
}
