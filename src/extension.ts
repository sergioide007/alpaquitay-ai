import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import * as path from 'path';
import { SecretManager } from './core/SecretManager';
import { PrivacyManager } from './core/PrivacyManager';
import { AlpaquitayConfig } from './core/config';
import { AIProviderManager } from './providers/AIProviderManager';
import { MCPManager } from './mcp/MCPManager';
import { FilesystemMCP } from './mcp/FilesystemMCP';
import { GitMCP } from './mcp/GitMCP';
import { SkillRegistry } from './skills/SkillRegistry';
import { CreateFileSkill } from './skills/built-in/CreateFileSkill';
import { RefactorSkill } from './skills/built-in/RefactorSkill';
import { GenerateTestsSkill } from './skills/built-in/GenerateTestsSkill';
import { DailyStandupSkill } from './skills/built-in/DailyStandupSkill';
import { ProjectBuilderSkill } from './skills/built-in/ProjectBuilderSkill';
import { NewSpecificationSkill } from './skills/built-in/NewSpecificationSkill';
import { GenerateFromSpecSkill } from './skills/built-in/GenerateFromSpecSkill';
import { ValidateAgainstSpecSkill } from './skills/built-in/ValidateAgainstSpecSkill';
import { SPEC_TEMPLATES } from './prompts/SpecTemplates';
import { MainPanel } from './panel/MainPanel';
import { SidebarProvider } from './panel/SidebarProvider';
import { SpecManager } from './core/SpecManager';
import { GitIntegration } from './core/GitIntegration';
import { LocalEngineHost } from './local/LocalEngineHost';
import { registerLocalEngineCommands, GENERATE_SPEC_LOCAL } from './local/GenerateSpecLocal';
import { pickWorkspaceRoot, workspaceRootHelp, isUsableRoot, friendlyFsError } from './core/WorkspaceRoot';
import { verifyPullRequestDiff, pullRequestVerificationMarkdown } from './core/harness/PrVerification';
import { HolisticPrContextAssembler, createHolisticPrDeps } from './core/harness/HolisticPrContext';

let mcpManager: MCPManager;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const outputChannel = vscode.window.createOutputChannel('Alpaquitay AI');
  const secrets = new SecretManager(context.secrets);
  const privacy = new PrivacyManager(context.globalState, outputChannel);
  const config = new AlpaquitayConfig();
  const aiManager = new AIProviderManager(secrets, config);
  aiManager.setLogger(msg => outputChannel.appendLine(msg));
  const localEngine = new LocalEngineHost(context.extensionUri, context.globalState);
  context.subscriptions.push(localEngine);
  aiManager.setLocalEngine(localEngine);
  // Fix EROFS: la raiz se valida (absoluta, no raiz de FS) antes de usarla.
  // Antes: `?? process.cwd()` -> en el extension host puede ser `/` (FS de solo lectura)
  // y `path.join('/', 'spec.md')` fallaba con `EROFS: read-only file system, open 'spec.md'`.
  const folderUri = vscode.workspace.workspaceFolders?.[0]?.uri;
  const fileUri = vscode.workspace.workspaceFile;
  const resolved = pickWorkspaceRoot([
    { source: 'workspaceFolders', path: folderUri?.fsPath ?? folderUri?.path ?? '' },
    { source: 'workspaceFile', path: fileUri && fileUri.scheme === 'file' ? path.dirname(fileUri.fsPath) : '' },
    { source: 'cwd', path: process.cwd() },
  ]);
  const workspaceRoot = resolved.root;
  if (!resolved.writable) {
    void vscode.window.showWarningMessage(
      'Alpaquitay AI: no hay carpeta de trabajo escribible. Se activa el modo chat (sin escritura).',
      'Abrir carpeta'
    ).then(pick => {
      if (pick) { void vscode.commands.executeCommand('vscode.openFolder'); }
    });
    outputChannel.appendLine(workspaceRootHelp().replace(/^> ?/gm, ''));
  }
  mcpManager = new MCPManager();

  const skillRegistry = new SkillRegistry(config);
  skillRegistry.register(new CreateFileSkill());
  skillRegistry.register(new RefactorSkill());
  skillRegistry.register(new GenerateTestsSkill());
  skillRegistry.register(DailyStandupSkill);
  skillRegistry.register(ProjectBuilderSkill);
  skillRegistry.register(new NewSpecificationSkill());
  skillRegistry.register(GenerateFromSpecSkill);
  skillRegistry.register(ValidateAgainstSpecSkill);

  const specManager = new SpecManager(workspaceRoot, config);
  const git = new GitIntegration(workspaceRoot);
  let pullRequestOutput: vscode.OutputChannel | undefined;

  const openHub = () => {
    MainPanel.show(context, aiManager, skillRegistry, specManager, git, mcpManager, secrets, workspaceRoot);
    privacy.recordEvent('command.open');
  };

  const sidebarProvider = new SidebarProvider(context.extensionUri, aiManager, specManager, () => {
    if (!MainPanel.current) { openHub(); }
    MainPanel.current?.activateChangesTab();
  });

  context.subscriptions.push(
    sidebarProvider,
    vscode.window.registerWebviewViewProvider(SidebarProvider.viewId, sidebarProvider),
    vscode.commands.registerCommand('alpaquitay-ai.open', openHub),

    vscode.commands.registerCommand('alpaquitay-ai.showMenu', async () => {
      type MenuItem = { label: string; description?: string; cmd: string; args?: unknown[] };
      const items: MenuItem[] = [
        { label: '$(comment-discussion)  Open Alpaquitay Hub',      description: 'Ctrl+Alt+A',  cmd: 'alpaquitay-ai.open' },
        { label: '$(file-add)           New Specification',          description: 'Create a new spec file', cmd: 'alpaquitay-ai.newSpecification' },
        { label: '$(sparkle)            Generate from Spec',         description: 'AI generates code from a spec file', cmd: 'alpaquitay-ai.generateFromSpec' },
        { label: '$(pass-filled)        Validate Against Spec',      description: 'Check code compliance with spec', cmd: 'alpaquitay-ai.validateAgainstSpec' },
        { label: '$(git-compare)        Verify Pull Request',        description: 'Compare and review PR diff', cmd: 'alpaquitay-ai.verifyPullRequest' },
        { label: '$(chip)               Generate Spec (local model)', description: 'WebGPU/Wasm on this machine, $0 backend', cmd: GENERATE_SPEC_LOCAL },
        { label: '$(settings-gear)      Configure AI Provider',      description: 'Set API keys or local models', cmd: 'alpaquitay-ai.configureProvider' },
        { label: '$(extensions)         GitHub Copilot Chat',        description: 'Open Copilot agent panel', cmd: 'workbench.action.chat.open' },
      ];
      const pick = await vscode.window.showQuickPick(items, {
        placeHolder: 'Alpaquitay AI  ·  Ctrl+Shift+A',
        matchOnDescription: true,
      });
      if (pick) {
        vscode.commands.executeCommand(pick.cmd);
      }
    }),

    vscode.commands.registerCommand('alpaquitay-ai.configureProvider', async () => {
      const provider = await vscode.window.showQuickPick([
        { label: '$(device-desktop) Alpaquitay AI · Qwen 2.5 Coder (local)', id: 'local-wasm', isLocal: true },
        { label: '$(desktop-download) LM Studio (local)', id: 'lmstudio', isLocal: true },
        { label: '$(desktop-download) Ollama (local)', id: 'ollama', isLocal: true },
        { label: '$(cloud) Anthropic Claude', id: 'anthropic', isLocal: false },
        { label: '$(cloud) OpenAI GPT', id: 'openai', isLocal: false },
        { label: '$(cloud) Alibaba Qwen (Model Studio)', id: 'qwen', isLocal: false },
        { label: '$(cloud) Google Gemini (AI Studio)', id: 'gemini', isLocal: false },
        { label: '$(cloud) Moonshot Kimi', id: 'kimi', isLocal: false },
        { label: '$(cloud) Z.ai / Zhipu GLM', id: 'zhipu', isLocal: false },
        { label: '$(cloud) OpenRouter (free tier)', id: 'openrouter', isLocal: false },
        { label: '$(cloud) GitHub Models (free tier)', id: 'github-models', isLocal: false },
        { label: '$(cloud) Cloudflare Workers AI (free tier)', id: 'workers-ai', isLocal: false }
      ], { placeHolder: 'Seleccionar proveedor AI' });
      if (!provider) { return; }
      if (provider.isLocal) {
        if (provider.id === 'local-wasm') {
          await vscode.workspace.getConfiguration('alpaquitay-ai').update(
            'localEngine.enabled', true, vscode.ConfigurationTarget.Global
          );
        }
        await vscode.workspace.getConfiguration('alpaquitay-ai').update(
          'preferredProvider', provider.id, vscode.ConfigurationTarget.Global
        );
        await aiManager.initialize();
        const active = aiManager.getActive();
        if (active) {
          vscode.window.showInformationMessage(`Alpaquitay AI: ${active.name} activado.`);
        } else {
          vscode.window.showWarningMessage(`Alpaquitay AI: ${provider.id} no disponible. ¿Está corriendo el servidor local?`);
        }
      } else {
        const key = await vscode.window.showInputBox({
          prompt: `API key para ${provider.label.replace(/\$\(\S+\)\s*/, '')}`,
          password: true
        });
        if (!key) { return; }
        await secrets.setApiKey(provider.id, key);
        await aiManager.initialize();
        vscode.window.showInformationMessage('Alpaquitay AI: API key guardada en OS keychain.');
      }
      MainPanel.current?.refreshProviders();
      void sidebarProvider.refresh();
    }),

    vscode.commands.registerCommand('alpaquitay-ai.providerMetrics', () => {
      const { summary, recent } = aiManager.getProviderMetrics();
      outputChannel.show(true);
      outputChannel.appendLine('── Alpaquitay AI · Provider metrics ──────────────────────────');
      outputChannel.appendLine(`calls=${summary.calls} errors=${summary.errors} avgLatency=${summary.avgLatencyMs}ms ` +
        `promptTokens=${summary.totalPromptTokens} completionTokens=${summary.totalCompletionTokens} cachedTokens=${summary.totalCachedTokens}`);
      for (const m of recent.slice(-30)) {
        outputChannel.appendLine(`${new Date(m.at).toISOString()} ${m.provider}/${m.model} ok=${m.ok} ` +
          `${m.latencyMs}ms in=${m.promptTokens} out=${m.completionTokens} cached=${m.cachedTokens ?? 0}${m.error ? ` error=${m.error}` : ''}`);
      }
      vscode.window.showInformationMessage(
        `Alpaquitay AI: ${summary.calls} calls, ${summary.errors} errors, avg ${summary.avgLatencyMs}ms — see the "Alpaquitay AI" output channel.`
      );
    }),

    vscode.commands.registerCommand('alpaquitay-ai.verifyPullRequest', async () => {
      if (!isUsableRoot(workspaceRoot)) {
        vscode.window.showErrorMessage('Alpaquitay AI: abre una carpeta de trabajo para verificar un PR.');
        return;
      }
      const head = await vscode.window.showInputBox({
        prompt: 'Rama o ref del PR (ej. origin/feature/widget o feature/widget)',
        value: '',
        ignoreFocusOut: true,
      });
      if (!head?.trim()) { return; }
      const base = await vscode.window.showInputBox({
        prompt: 'Rama base del PR (por defecto origin/main)',
        value: 'origin/main',
        ignoreFocusOut: true,
      });
      if (!base?.trim()) { return; }
      if (!MainPanel.current) { openHub(); }
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Alpaquitay AI: Verificando PR…', cancellable: false },
        async () => {
          try {
            const assembler = new HolisticPrContextAssembler(
              createHolisticPrDeps(workspaceRoot, specManager)
            );
            const result = await verifyPullRequestDiff(workspaceRoot, base.trim(), head.trim(), undefined, {
              assembler,
              branchName: head.trim(),
            });
            if (result.holistic) {
              const provider = aiManager.getActive();
              if (provider) {
                const { reviewPullRequestWithArchitect } = await import('./domains/software-architect/PrArchitectReview');
                result.aiReview = (await reviewPullRequestWithArchitect(provider, workspaceRoot, result.holistic)) ?? undefined;
              }
            }
            const report = pullRequestVerificationMarkdown(result);
            if (!pullRequestOutput) {
              pullRequestOutput = vscode.window.createOutputChannel('Alpaquitay PR Review');
              context.subscriptions.push(pullRequestOutput);
            }
            pullRequestOutput.show(true);
            pullRequestOutput.clear();
            pullRequestOutput.appendLine(report);
            MainPanel.current?.postMessage({ type: 'chat-chunk', content: `_PR verificado. Reporte completo en **Alpaquitay PR Review**: \`${base.trim()}...${head.trim()}\`._` });
            MainPanel.current?.postMessage({ type: 'chat-done', model: 'local' });
            vscode.window.showInformationMessage(result.pass
              ? 'Alpaquitay AI: PR verificado; revisa el reporte en el editor.'
              : 'Alpaquitay AI: el PR tiene bloqueos; revisa el reporte en el editor.');
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Alpaquitay AI: no pude verificar el PR — ${detail}`);
          }
        }
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('alpaquitay-ai.newSpecification', async () => {
      const templatePick = await vscode.window.showQuickPick(
        SPEC_TEMPLATES.map(t => ({ label: t.label, description: t.description, id: t.id })),
        { placeHolder: 'Select a specification template' }
      );
      if (!templatePick) { return; }

      const name = await vscode.window.showInputBox({
        prompt: 'Feature or component name (e.g. "User Authentication")',
        placeHolder: 'My Feature'
      });
      if (!name?.trim()) { return; }

      // Fix EROFS: sin carpeta de trabajo valida no se escribe `specs/<file>` (evita
      // resolver la ruta contra el cwd del extension host, que puede ser de solo lectura).
      if (!isUsableRoot(workspaceRoot)) {
        vscode.window.showErrorMessage('Alpaquitay: abre una carpeta de trabajo escribible antes de crear una especificacion.');
        return;
      }
      const tmpl = SPEC_TEMPLATES.find(t => t.id === templatePick.id)!;
      const slug = name.trim().toLowerCase().replace(/\s+/g, '-');
      const fileName = slug + tmpl.extension;
      const specsDir = path.join(workspaceRoot, 'specs');
      const filePath = path.join(specsDir, fileName);

      try {
        await fs.mkdir(specsDir, { recursive: true });
        await fs.writeFile(filePath, tmpl.content(name.trim()), 'utf-8');
        const doc = await vscode.workspace.openTextDocument(filePath);
        await vscode.window.showTextDocument(doc);
        vscode.window.showInformationMessage(`Alpaquitay: Specification created at specs/${fileName}`);
      } catch (err) {
        // Fix EROFS: mensaje accionable en vez del stack crudo de Node.
        vscode.window.showErrorMessage(`Alpaquitay: Failed to create spec — ${friendlyFsError(err, filePath)}`);
      }
    }),

    vscode.commands.registerCommand('alpaquitay-ai.generateFromSpec', async () => {
      const activeFile = vscode.window.activeTextEditor?.document.uri.fsPath;
      const specUri = await vscode.window.showOpenDialog({
        defaultUri: activeFile ? vscode.Uri.file(activeFile) : undefined,
        canSelectMany: false,
        openLabel: 'Select Specification File',
        filters: {
          'Specifications': ['yaml', 'yml', 'feature', 'json', 'md']
        }
      });
      if (!specUri?.length) { return; }

      const specPath = specUri[0].fsPath;
      const relPath = path.relative(workspaceRoot, specPath);

      const ai = aiManager.getActive();
      if (!ai) {
        vscode.window.showWarningMessage('Alpaquitay: No AI provider configured. Use "Configure AI Provider" first.');
        return;
      }
      // Fix EROFS: generar escribe archivos -> requiere raiz escribible verificada.
      if (!isUsableRoot(workspaceRoot)) {
        vscode.window.showErrorMessage('Alpaquitay: abre una carpeta de trabajo escribible antes de generar desde el spec.');
        return;
      }

      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Alpaquitay: Generating from spec…', cancellable: false },
        async () => {
          const result = await skillRegistry.execute('generate-from-spec', {
            ai,
            mcp: mcpManager,
            workspace: workspaceRoot,
            parameters: { specPath: relPath }
          });
          if (result.success) {
            const out = result.output as { generated: string[]; errors: string[] };
            const msg = `Generated ${out.generated.length} file(s)` +
              (out.errors.length ? ` (${out.errors.length} error(s))` : '');
            vscode.window.showInformationMessage(`Alpaquitay: ${msg}`);
          } else {
            vscode.window.showErrorMessage(`Alpaquitay: ${result.errors?.join('; ')}`);
          }
        }
      );
    }),

    vscode.commands.registerCommand('alpaquitay-ai.validateAgainstSpec', async () => {
      const activeFile = vscode.window.activeTextEditor?.document.uri.fsPath;
      const specUri = await vscode.window.showOpenDialog({
        defaultUri: activeFile ? vscode.Uri.file(activeFile) : undefined,
        canSelectMany: false,
        openLabel: 'Select Specification to Validate Against',
        filters: {
          'Specifications': ['yaml', 'yml', 'feature', 'json', 'md']
        }
      });
      if (!specUri?.length) { return; }

      const specPath = specUri[0].fsPath;
      const relPath = path.relative(workspaceRoot, specPath);

      const ai = aiManager.getActive();
      if (!ai) {
        vscode.window.showWarningMessage('Alpaquitay: No AI provider configured. Use "Configure AI Provider" first.');
        return;
      }
      // Fix EROFS: la validacion lee el proyecto via MCP (root verificado).
      if (!isUsableRoot(workspaceRoot)) {
        vscode.window.showErrorMessage('Alpaquitay: abre la carpeta de trabajo para validar contra el spec.');
        return;
      }

      const outputChannel = vscode.window.createOutputChannel('Alpaquitay Spec Validation');
      outputChannel.show(true);
      outputChannel.appendLine(`Validating implementation against: ${relPath}\n`);

      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Alpaquitay: Validating spec compliance…', cancellable: false },
        async () => {
          const result = await skillRegistry.execute('validate-against-spec', {
            ai,
            mcp: mcpManager,
            workspace: workspaceRoot,
            parameters: { specPath: relPath }
          });
          if (result.success) {
            outputChannel.appendLine(String(result.output));
            vscode.window.showInformationMessage('Alpaquitay: Spec validation complete — see "Alpaquitay Spec Validation" output.');
          } else {
            outputChannel.appendLine(`Error: ${result.errors?.join('\n')}`);
            vscode.window.showErrorMessage(`Alpaquitay: Validation failed — ${result.errors?.join('; ')}`);
          }
        }
      );
    })
  );

  vscode.commands.registerCommand('alpaquitay-ai.show-agent-changes', () => {
    const panel = MainPanel.current;
    if (!panel) {
      vscode.window.showInformationMessage('Alpaquitay AI: Open the hub (Ctrl+Alt+A) to see live agent changes.');
      return;
    }
    panel.activateChangesTab();
    vscode.window.showInformationMessage('Alpaquitay AI: Live Changes panel activated.');
  });

  registerLocalEngineCommands(context, localEngine, () => config.localEngine, workspaceRoot);

  // Register MCP servers eagerly — connect() is a no-op for both, so this is fast and
  // avoids a race where the user opens the panel before initAsync finishes.
  try {
    await mcpManager.registerServer(new FilesystemMCP(workspaceRoot));
    await mcpManager.registerServer(new GitMCP(workspaceRoot));
  } catch { /* silent */ }

  // Initialize AI providers and show consent dialog in the background.
  initAsync(aiManager, privacy, sidebarProvider);
  vscode.window.setStatusBarMessage('$(comment-discussion) Alpaquitay Hub listo — Ctrl+Shift+A (menú) · Ctrl+Alt+A (hub)', 5000);
}

async function initAsync(
  aiManager: AIProviderManager,
  privacy: PrivacyManager,
  sidebarProvider?: SidebarProvider
): Promise<void> {
  try {
    await aiManager.initialize();
    await sidebarProvider?.refresh();
    await privacy.promptConsentIfNeeded();
  } catch {
    // Silent — init errors don't block the extension
  }
}

export async function deactivate(): Promise<void> {
  await mcpManager?.dispose();
}
