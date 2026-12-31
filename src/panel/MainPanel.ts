import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as nodePath from 'path';
import { AIProviderManager } from '../providers/AIProviderManager';
import { SkillRegistry } from '../skills/SkillRegistry';
import { SpecManager } from '../core/SpecManager';
import { GitIntegration } from '../core/GitIntegration';
import { MCPManager } from '../mcp/MCPManager';
import { SecretManager } from '../core/SecretManager';
import { SOURCE_CODE_EXTENSIONS, WorkspaceFingerprinter } from '../core/context/WorkspaceFingerprinter';
import { ProjectContextBuilder } from '../core/ProjectContextBuilder';
import { decide } from '../core/reception/Decider';
import { collectEvidence, buildInvestigationPrompt, AnswerCache } from '../core/investigate/LogInvestigator';
import { SpecialistRouter } from '../core/reception/SpecialistRouter';
import { sdlcPhase } from '../core/sdlc/SdlcRouter';
import {
  isPlatformContractVerified, loadOrBuild, readPlatformContract, dodFor,
  PlatformContract,
} from '../core/platform/PlatformContract';
import { computeDoraReport, doraMarkdown, pulseStatusMarkdown, readPulse, savePulse } from '../core/platform/Dora';
import { classifyFailure, postmortemMarkdown } from '../core/platform/Postmortem';
import { dodGateForDone, dodGateMarkdown } from '../core/sdlc/DefinitionOfDone';
import { QualityEvidence, QualityCheck, parseQualityEvidence, zeroTestsRan } from '../core/sdlc/QualityEvidence';
import { nextActionForBlockers } from '../core/sdlc/GateAdvice';
import { emptyDebt, applyDelta, debtMarkdown, DEBT_FILE } from '../core/platform/DebtTracker';
import { onboard } from '../core/platform/Onboard';
import { IdeaInbox } from '../core/reception/IdeaInbox';
import { unifiedDiff, diffMarkdown } from '../core/harness/FileDiff';
import { reviewDiff, reviewMarkdown, debtBlocksBuild, allowsRewrite, shouldRedirectToTestFile, isTestTaskTitle, isReviewableTestFile, resolveTestFallbackStack, detectTaskStack, normalizeTaskPathForStack, stackConstraintPrompt, deterministicTaskPaths, skeletonCodeFor, testSkeletonFor, normalizePackageJsonForNodeEsm, type TaskStackKey, type ReviewReport } from '../core/harness/AgentReview';
import { guardWrite } from '../core/harness/PolicyGuard';
import { logDecision } from '../core/harness/DecisionLog';
import { DocsController } from '../documents/DocsController';
import { cleanDocumentText, documentTitle, nextFreeDocPath, slugify } from '../documents/NewDocument';
import { SUPPORTED_EXTS, detectFormat } from '../documents/Documents';
import { DOCS_CSS, DOCS_HTML, DOCS_JS, DOCS_TAB_BUTTON } from './DocsTab';
import { HUX_CSS, HUX_FLOW_HTML, HUX_QUICK_HTML, HUX_OVERLAY_HTML, HUX_JS } from './HubUx';
import { buildPreview } from '../core/harness/DiffPreview';
import { CheckpointManager } from '../core/harness/CheckpointManager';
import { emptyEcon, recordLlm, recordLocal, econChip, ECON_FILE, EconState } from '../core/platform/Economy';
import { isUsableRoot, friendlyFsError, workspaceRootHelp, assertWritableRoot } from '../core/WorkspaceRoot';
import { resolveSourceDirPlaceholder, toWorkspaceRelative } from '../core/WorkspacePath';
import { verifyPullRequestDiff } from '../core/harness/PrVerification';
import { prReviewModel, PR_REVIEW_CSS, PR_REVIEW_JS } from './PrReviewView';
import { HolisticPrContextAssembler, createHolisticPrDeps, holisticBriefingMarkdown } from '../core/harness/HolisticPrContext';
import { FilesystemMCP } from '../mcp/FilesystemMCP';
import { specPathHints, sourceRule } from '../core/context/PathHints';
import {
  workspaceKind, sanitizeSpec, validateSpec, buildFallbackSpec, carryOverProgress, stampSpec, specVersionOf,
  greenfieldStackPlan, greenfieldSubject, templateTaskTitles,
} from '../core/spec/SpecPipeline';
import type { WorkspaceKind, SpecCheck, SourceLayout } from '../core/spec/SpecPipeline';
import { countSpecHistory, snapshotSpec } from '../core/spec/SpecHistory';
import { detectSourceLayout } from '../core/spec/SourceLayout';
import type { WorkspaceFingerprint } from '../core/context/WorkspaceFingerprinter';
import {
  SystemEvidence, SystemNodeSpec,
  systemNodesFromEvidence, systemNodesFromSpecText, localModuleNodes,
  composeServiceNodes, mergeSystemNodes, epicNodeType, architectureSummary,
  MAX_EPIC_MODULES
} from '../core/context/SystemArchitecture';

import { generateCode, isSmallModel, deduplicateSpecTasks, normalizeSpecContent, isLikelyTruncated } from '../prompts/codeUtils';
import { isLocalAIProvider } from '../providers/PrivacyBoundaryProvider';
import { codegenMaxTokens } from '../providers/modelCapabilities';
import { HierarchicalMemory } from '../core/HierarchicalMemory';
import { WebviewMessage, ModelOption, TaskStatus, SkillContext, SpecTask, ProviderType, ArchDiagram, ArchDiagramPatch, ArchNode, ArchEdge, ArchNodeType, AIProvider } from '../core/interfaces';
import { thoughtStream } from '../core/harness/AgentThoughtStream';
import { AlpaquitayConfig } from '../core/config';
import { MODEL_CATALOG, catalogJson, getModelCapabilities, DEFAULT_ANTHROPIC_MODEL, DEFAULT_GEMINI_MODEL, DEFAULT_GITHUB_MODELS_MODEL, DEFAULT_KIMI_MODEL, DEFAULT_OPENAI_MODEL, DEFAULT_OPENROUTER_MODEL, DEFAULT_QWEN_MODEL, DEFAULT_WORKERS_AI_MODEL, DEFAULT_ZHIPU_MODEL } from '../core/ModelCatalog';

const PATH_SKILLS = new Set(['create-file', 'refactor', 'generate-tests']);
const SPEC_SKILLS = new Set(['generate-from-spec', 'validate-against-spec']);
const GOAL_SKILLS = new Set(['project-builder']);

interface PendingChange {
  before: string;
  after: string;
  taskId?: string;
  taskTitle?: string;
  epicTitle?: string;
  language?: string;
  /** 'document' = a new file proposed by the chat Document lane (reviewed without the source-dir scope rule). */
  kind?: 'document';
}

// ── System evidence parsing (IO-free helpers for _scanSystemEvidence) ────────

function packageJsonDeps(content: string): string[] {
  try {
    const pkg = JSON.parse(content) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    if (!pkg || typeof pkg !== 'object') { return []; }
    return [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
  } catch { return []; }
}

/** Claves de servicios + imágenes base de un docker-compose (en minúscula). */
function parseComposeServices(content: string): string[] {
  const out = new Set<string>();
  let inServices = false;
  for (const line of content.split('\n')) {
    if (/^services:\s*$/.test(line)) { inServices = true; continue; }
    if (inServices && /^\S/.test(line)) { break; }
    if (!inServices) { continue; }
    const key = line.match(/^ {2}([a-zA-Z0-9_-]+):\s*$/);
    if (key) { out.add(key[1].toLowerCase()); }
    const img = line.match(/^\s*image:\s*"?([^\s"]+)/);
    if (img) {
      const base = (img[1].split('/').pop() ?? img[1]).split(':')[0];
      if (base) { out.add(base.toLowerCase()); }
    }
  }
  return [...out];
}

/** A real Maven/Gradle build runs the whole suite: the DoD checks get minutes, not seconds. */
const BUILD_TIMEOUT_MS = 300_000;
const TEST_TIMEOUT_MS = 600_000;

export class MainPanel {
  public static current: MainPanel | undefined;
  private readonly _panel: vscode.WebviewPanel;
  private _disposables: vscode.Disposable[] = [];
  private _workedTasks = new Set<string>();
  /** In-flight spec.md write from the done fast-path; awaitable by flows that must guarantee persisted state. */
  private _lastSpecWrite: Promise<void> = Promise.resolve();
  private _fingerprinter!: WorkspaceFingerprinter;
  private _inbox!: IdeaInbox;
  private readonly _answerCache = new AnswerCache();
  private _checkpoints!: CheckpointManager;
  private _contextBuilder!: ProjectContextBuilder;
  private _specialists!: SpecialistRouter;
  private _memory!: HierarchicalMemory;
  private _memoryReady: Promise<void> = Promise.resolve();
  private _outlineSaveTimer: ReturnType<typeof setTimeout> | undefined;
  private _docs!: DocsController;
  private _econ: EconState = emptyEcon(`s-${Date.now().toString(36)}`);
  private readonly config = new AlpaquitayConfig();

  private constructor(
    panel: vscode.WebviewPanel,
    _context: vscode.ExtensionContext,
    private readonly aiManager: AIProviderManager,
    private readonly skillRegistry: SkillRegistry,
    private readonly specManager: SpecManager,
    private readonly git: GitIntegration,
    private readonly mcpManager: MCPManager,
    _secrets: SecretManager,
    private readonly workspaceRoot: string
  ) {
    this._panel = panel;
    this._fingerprinter = new WorkspaceFingerprinter(mcpManager);
    this._inbox = new IdeaInbox(mcpManager);
    this._checkpoints = new CheckpointManager(workspaceRoot);
    this._contextBuilder = new ProjectContextBuilder(workspaceRoot, mcpManager);
    this._specialists = new SpecialistRouter(mcpManager, workspaceRoot);
    this._memory = new HierarchicalMemory(mcpManager);
    this._memoryReady = this._memory.load().catch(() => {/* non-fatal */ });
    // Smart code reading: every parsed outline feeds HierarchicalMemory so
    // cross-file symbol resolution works without reopening files. Saves are
    // debounced — outlines can arrive in bursts during exploration.
    const fsServer = mcpManager.getServer('filesystem');
    if (fsServer instanceof FilesystemMCP) {
      fsServer.setOutlineIndex({
        recordFileOutline: (rel, outline) => {
          this._memory.recordFileOutline(rel, outline);
          if (this._outlineSaveTimer) { clearTimeout(this._outlineSaveTimer); }
          this._outlineSaveTimer = setTimeout(() => { void this._memory.save(); }, 2000);
        }
      });
    }
    this._docs = new DocsController({
      post: m => this._post(m),
      getProvider: () => this.aiManager.getActive(),
      workspaceRoot,
      econLlm: (p, c) => { void this._econLlm(p, c); },
      trackDebt: r => this._trackDebt(r),
      log: (input, chip, extra) => logDecision(this.mcpManager, input,
        { route: 'docs', lane: 'build', confidence: 1, reasons: ['docs-tab'], needsConfirm: false, chip }, extra),
    });
    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);
    this._panel.onDidChangeViewState(e => {
      if (e.webviewPanel.visible) {
        this._sendSpec().catch(() => {/* non-fatal */ });
      }
    }, null, this._disposables);
    this._panel.webview.onDidReceiveMessage(
      (msg: WebviewMessage) => this._handle(msg),
      null,
      this._disposables
    );
    this._panel.webview.html = this._html();
    this._watchSpecFile();
    this._watchProviderSettings();
    // Proactive spec push: ensures spec is sent even if the webview's
    // initial load-spec message is delayed or missed on first render.
    setImmediate(() => this._sendSpec().catch(() => { }));

    // ── Subscribe to live progress and actual workspace writes ─────────────
    const unsubscribeThought = thoughtStream.subscribe(event => {
      switch (event.type) {
        case 'progress':
          this._post({ type: 'agent-progress', sessionId: event.sessionId, step: event.step, message: event.message, timestamp: Date.now() });
          break;
        case 'step-start':
          this._post({ type: 'agent-step-start', sessionId: event.sessionId, step: event.step, domainId: event.domainId, useCaseId: event.useCaseId, timestamp: Date.now() });
          break;
        case 'step-done':
          this._post({ type: 'agent-step-done', sessionId: event.sessionId, step: event.step, success: event.success, timestamp: Date.now() });
          break;
        case 'file-change':
          this._post({ type: 'agent-file-change', sessionId: event.sessionId, path: event.path, status: event.status, diff: event.diff, added: event.added, removed: event.removed, timestamp: Date.now() });
          break;
      }
    });
    this._disposables.push(new vscode.Disposable(unsubscribeThought));
  }

  static show(
    context: vscode.ExtensionContext,
    aiManager: AIProviderManager,
    skillRegistry: SkillRegistry,
    specManager: SpecManager,
    git: GitIntegration,
    mcpManager: MCPManager,
    secrets: SecretManager,
    workspaceRoot: string
  ): void {
    if (MainPanel.current) {
      MainPanel.current._panel.reveal(vscode.ViewColumn.One);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'alpaquitay-hub',
      'Alpaquitay Hub',
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    MainPanel.current = new MainPanel(
      panel, context, aiManager, skillRegistry,
      specManager, git, mcpManager, secrets, workspaceRoot
    );
  }

  // -- Message dispatcher -----------------------------------------------------

  /**
   * Fix EROFS: wrapper unico del dispatcher. Cualquier fallo del harness (FS de solo
   * lectura, sin carpeta de trabajo, skill que revienta) se reporta en el chat como
   * mensaje accionable en vez de perderse como promesa rechazada.
   */
  private async _handle(msg: WebviewMessage): Promise<void> {
    try {
      await this._dispatch(msg);
    } catch (err) {
      const target = msg.type === 'chat' && (msg as { text?: string }).text
        ? (msg as { text: string }).text.slice(0, 60)
        : msg.type;
      const detail = friendlyFsError(err, target);
      this._post({ type: 'chat-error', error: detail });
      if (!isUsableRoot(this.workspaceRoot)) {
        this._post({ type: 'chat-chunk', content: workspaceRootHelp() });
      }
    }
  }

  private async _dispatch(msg: WebviewMessage): Promise<void> {
    switch (msg.type) {
      case 'docs-init': return this._docsInit();
      case 'docs-pick': return this._docsPick();
      case 'docs-open': return this._docs.open(msg.path);
      case 'docs-run': return this._docs.run({ instruction: msg.instruction, scope: msg.scope, op: msg.op as never, confirmed: msg.confirmed });
      case 'docs-cancel': this._docs.cancel(); return;
      case 'docs-apply': return this._docs.apply({ ids: msg.ids, output: msg.output, trackChanges: msg.trackChanges });
      case 'docs-export': return this._docs.exportAs(msg.format);
      case 'docs-save-report': return this._docs.saveReport();
      case 'docs-reveal': return this._docsReveal(msg.path);
      case 'get-models': return this._sendModels();
      case 'load-spec': return this._sendSpec();
      case 'open-adr': return this._openAdr(msg.path);
      case 'load-git': return this._sendGit();
      case 'load-harness': return this._sendHarnessStatus();
      case 'load-skills': return this._sendSkills();
      case 'switch-provider': return this._handleSwitchProvider(msg.providerType);
      case 'chat': return this._handleChat(msg.text, msg.modelId);
      case 'update-task-status': return this._handleTaskStatus(msg.taskId, msg.status);
      case 'run-skill': return this._handleRunSkill(msg.skillId, {});
      case 'run-skill-with-params': return this._handleRunSkill(msg.skillId, msg.params);
      case 'task-correction': return this._handleTaskCorrection(msg.taskId, msg.correction);
      case 'regenerate-spec': return this._handleRegenSpec(msg.context);
      case 'resolve-gate': return this._handleResolveGate(msg.taskId);
      case 'create-skill': return this._handleCreateSkill(msg.name, msg.description, msg.prompt);
      case 'configure-provider':
        vscode.commands.executeCommand('alpaquitay-ai.configureProvider')
          .then(() => this._sendModels(), () => { /* cancelled */ });
        return;
      case 'open-link': {
        const url = (msg as { url?: string }).url ?? '';
        if (url.startsWith('https://')) {
          void vscode.env.openExternal(vscode.Uri.parse(url));
        }
        return;
      }
      case 'load-settings': return this._handleLoadSettings();
      case 'save-settings': return this._handleSaveSettings((msg as { type: 'save-settings'; settings: Record<string, unknown> }).settings);
      case 'use-spec-file': return this._handleUseSpecFile((msg as { type: 'use-spec-file'; filename: string }).filename);
      case 'convert-spec-file': return this._handleConvertSpecFile((msg as { type: 'convert-spec-file'; sourcePath: string }).sourcePath);
      case 'arch-save': return this._handleArchSave((msg as { type: 'arch-save'; diagram: object }).diagram);
      case 'arch-load': return this._handleArchLoad();
      case 'arch-reinfer': return this._handleArchReinfer();
      case 'arch-export': return this._handleArchExport(
        (msg as { type: 'arch-export'; diagram: ArchDiagram; format: string }).diagram,
        (msg as { type: 'arch-export'; diagram: ArchDiagram; format: string }).format
      );
      case 'arch-chat': return this._handleArchChat(
        (msg as { type: 'arch-chat'; text: string; currentDiagram: ArchDiagram }).text,
        (msg as { type: 'arch-chat'; text: string; currentDiagram: ArchDiagram }).currentDiagram
      );
      case 'run-skill-on-task': return this._handleRunSkillOnTask(
        (msg as { type: 'run-skill-on-task'; skillId: string; taskId: string }).skillId,
        (msg as { type: 'run-skill-on-task'; skillId: string; taskId: string }).taskId
      );
      case 'add-spec-task': return this._handleAddSpecTask(
        (msg as { type: 'add-spec-task'; epicTitle: string; taskTitle: string }).epicTitle,
        (msg as { type: 'add-spec-task'; epicTitle: string; taskTitle: string }).taskTitle
      );
      case 'update-spec-task': return this._handleUpdateSpecTask(
        (msg as { type: 'update-spec-task'; taskId: string; newTitle: string }).taskId,
        (msg as { type: 'update-spec-task'; taskId: string; newTitle: string }).newTitle
      );
      case 'delete-spec-task': return this._handleDeleteSpecTask(
        (msg as { type: 'delete-spec-task'; taskId: string }).taskId
      );
      case 'add-spec-epic': return this._handleAddSpecEpic(
        (msg as { type: 'add-spec-epic'; epicTitle: string }).epicTitle
      );
      case 'update-spec-epic': return this._handleUpdateSpecEpic(
        (msg as { type: 'update-spec-epic'; oldTitle: string; newTitle: string }).oldTitle,
        (msg as { type: 'update-spec-epic'; oldTitle: string; newTitle: string }).newTitle
      );
      case 'delete-spec-epic': return this._handleDeleteSpecEpic(
        (msg as { type: 'delete-spec-epic'; epicTitle: string }).epicTitle
      );
      case 'arch-create-adr': return this._handleCreateAdr(
        (msg as { type: 'arch-create-adr'; context: string; decision: string }).context,
        (msg as { type: 'arch-create-adr'; context: string; decision: string }).decision
      );
      case 'arch-assess': return this._handleArchAssess(
        (msg as { type: 'arch-assess'; context: string }).context
      );
    }
  }

  // -- Data senders -----------------------------------------------------------

  private async _sendModels(): Promise<void> {
    const infos = await this.aiManager.getProviderInfo();
    const models: ModelOption[] = [];
    const activeType = this.aiManager.getActive()?.type;

    for (const info of infos) {
      if (!info.available) { continue; }
      const catalog = MODEL_CATALOG[info.type];
      if (catalog?.length) {
        // Cloud providers: expose every model from the catalog
        const cloudModels: Record<string, string> = {
          anthropic: this.config.anthropicModel,
          openai: this.config.openaiModel,
          qwen: this.config.qwenModel,
          gemini: this.config.geminiModel,
          kimi: this.config.kimiModel,
          zhipu: this.config.zhipuModel,
          openrouter: this.config.openrouterModel,
          'github-models': this.config.githubModelsModel,
          'workers-ai': this.config.workersAiModel,
        };
        const activeModelId = cloudModels[info.type] ?? catalog[0].id;
        for (const m of catalog) {
          models.push({ id: `${info.type}:${m.id}`, label: `${m.label} (${info.name})`, provider: info.type, isLocal: false, active: info.type === activeType, note: getModelCapabilities(info.type, m.id)?.privacyNote });
        }
        // Ensure the currently configured model appears even if not in catalog
        if (!catalog.find(m => m.id === activeModelId)) {
          models.push({ id: `${info.type}:${activeModelId}`, label: `${activeModelId} (${info.name})`, provider: info.type, isLocal: false, active: info.type === activeType });
        }
      } else {
        // Local providers: current configured model
        const modelName = info.type === 'ollama'
          ? this.config.ollamaModel
          : info.type === 'local-wasm' ? this.config.localEngine.modelId : 'local-model';
        models.push({ id: `${info.type}:${modelName}`, label: `${modelName} (${info.name})`, provider: info.type, isLocal: true, active: info.type === activeType });
      }
    }
    this._post({ type: 'models-list', models });
  }

  private async _sendSpec(): Promise<void> {
    const data = await this.specManager.load();
    for (const task of data.tasks) {
      const evidence = parseQualityEvidence(this._memory.get('config', `quality:${task.id}`)?.value);
      const pendingForTask = this._memory.search('pending-diff:').some(entry => {
        try {
          const pending = JSON.parse(entry.value) as Partial<PendingChange> | null;
          return pending?.taskId === task.id && Date.parse(entry.updatedAt) > Date.parse(evidence?.recordedAt ?? '');
        } catch { return false; }
      });
      const blocked = this._memory.get('config', `dod-blockers:${task.id}`);
      if (blocked) {
        try {
          const parsed = JSON.parse(blocked.value);
          if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string')) { task.gateBlockers = parsed; }
        } catch { /* malformed old gate detail is ignored */ }
      }
      if (evidence && evidence.taskId === task.id) {
        const freshness = pendingForTask ? 'stale' : await this._qualityEvidenceFreshness(task.id);
        task.qualityEvidence = {
          build: evidence.build.status,
          tests: evidence.tests.status,
          recordedAt: evidence.recordedAt,
          freshness,
        };
      }
    }
    const adrUris = await Promise.all([
      vscode.workspace.findFiles('**/*ADR*.md', '**/{node_modules,vendor,dist,build,.git}/**', 300),
      vscode.workspace.findFiles('.alpaquitay/adrs/**/*.md', '**/{node_modules,vendor,dist,build,.git}/**', 300),
    ]).then(groups => [...new Map(groups.flat().map(uri => [uri.fsPath, uri])).values()]).catch(() => []);
    for (const task of data.tasks) {
      task.adrLinks = [];
      for (const id of task.adrs ?? []) {
        const match = adrUris.find(uri => nodePath.basename(uri.fsPath).toUpperCase().includes(id));
        const rel = match ? toWorkspaceRelative(match.fsPath, this.workspaceRoot) : null;
        if (rel) { task.adrLinks.push({ id, path: rel }); }
      }
    }
    if (!data.exists) {
      data.candidates = await this.specManager.discover();
    }
    this._post({ type: 'spec-data', data });
  }

  private async _qualityFileHashes(files: string[]): Promise<Record<string, string>> {
    const entries = await Promise.all([...new Set(files)].map(async rawPath => {
      const rel = toWorkspaceRelative(rawPath, this.workspaceRoot);
      if (!rel) { return null; }
      try {
        const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(nodePath.join(this.workspaceRoot, rel)));
        return [rel, crypto.createHash('sha256').update(bytes).digest('hex')] as const;
      } catch { return null; }
    }));
    return Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => entry !== null));
  }

  private async _saveQualityEvidence(evidence: QualityEvidence): Promise<void> {
    const hashes = await this._qualityFileHashes(evidence.files);
    this._memory.set('config', `quality:${evidence.taskId}`, JSON.stringify(evidence), { tags: ['quality', 'evidence', evidence.taskId] });
    this._memory.set('config', `quality-files:${evidence.taskId}`, JSON.stringify(hashes), { tags: ['quality', 'fingerprint', evidence.taskId] });
    await this._memory.save().catch(() => { });
  }

  private async _qualityEvidenceFreshness(taskId: string): Promise<'current' | 'stale' | 'unknown'> {
    const saved = this._memory.get('config', `quality-files:${taskId}`);
    if (!saved) { return 'unknown'; }
    let expected: Record<string, string>;
    try {
      const parsed: unknown = JSON.parse(saved.value);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { return 'unknown'; }
      expected = parsed as Record<string, string>;
      if (!Object.entries(expected).every(([rel, hash]) => typeof rel === 'string' && typeof hash === 'string')) { return 'unknown'; }
    } catch { return 'unknown'; }
    const paths = Object.keys(expected);
    if (!paths.length) { return 'unknown'; }
    const actual = await this._qualityFileHashes(paths);
    return paths.every(rel => actual[rel] === expected[rel]) ? 'current' : 'stale';
  }

  private async _openAdr(relPath: string): Promise<void> {
    const rel = toWorkspaceRelative(relPath, this.workspaceRoot);
    if (!rel || !/\.md$/i.test(rel) || !/(^|\/)ADR[^/]*\.md$/i.test(rel)) {
      throw new Error('La ruta ADR no es válida dentro del workspace.');
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(nodePath.join(this.workspaceRoot, rel)));
    await vscode.window.showTextDocument(doc, { preview: true });
  }

  private async _handleUseSpecFile(filename: string): Promise<void> {
    await vscode.workspace.getConfiguration('alpaquitay-ai').update(
      'specFile', filename, vscode.ConfigurationTarget.Workspace
    );
    await this._sendSpec();
  }

  private async _handleConvertSpecFile(sourcePath: string): Promise<void> {
    try {
      const ext = sourcePath.toLowerCase().split('.').pop() ?? '';
      if (['yaml', 'yml', 'feature'].includes(ext)) {
        await this._convertTechnicalSpec(sourcePath);
      } else {
        await this.specManager.convertAndSave(sourcePath);
      }
      await this._sendSpec();
    } catch (err) {
      this._post({ type: 'chat-error', error: err instanceof Error ? err.message : String(err) });
    }
  }

  private async _convertTechnicalSpec(sourcePath: string): Promise<void> {
    const abs = nodePath.isAbsolute(sourcePath)
      ? sourcePath
      : nodePath.join(this.workspaceRoot, sourcePath);
    const { readFile } = await import('fs/promises');
    const content = await readFile(abs, 'utf-8');
    const provider = this.aiManager.getActive();
    if (!provider) {
      // Fallback: wrap as-is so the spec tab at least shows the file exists
      await this.specManager.create(`# ${nodePath.basename(sourcePath)}\n\n${content}`);
      return;
    }
    const prompt =
      `Convert the following technical specification into a spec.md with epics and checkbox tasks.\n\n` +
      `Rules:\n- Use ## headings for Epics\n- Under each epic, list tasks as checkboxes: - [ ] description\n` +
      `- Be specific and actionable. Include at least 3 epics with 3-5 tasks each.\n\n` +
      `Specification (${nodePath.basename(sourcePath)}):\n${content}\n\nGenerate spec.md:`;
    const specContent = deduplicateSpecTasks(normalizeSpecContent(await provider.complete(prompt)));
    await this.specManager.create(specContent);
  }

  private async _sendGit(): Promise<void> {
    const data = await this.git.getLog();
    this._post({ type: 'git-log', data });
  }

  private async _sendHarnessStatus(): Promise<void> {
    await this._memoryReady;
    const [dora, spec] = await Promise.all([
      computeDoraReport(this.workspaceRoot).catch(() => null),
      this.specManager.load().catch(() => ({ exists: false, markdown: '', tasks: [] })),
    ]);

    let fingerprint: WorkspaceFingerprint | null = null;
    try { fingerprint = await this._fingerprinter.fingerprint(); } catch { /* report unknown */ }

    let debt = emptyDebt();
    try {
      const file = await this.mcpManager.executeTool('filesystem', 'read_file', { path: DEBT_FILE }) as { content: string };
      const parsed = JSON.parse(file.content) as Partial<typeof debt>;
      if (typeof parsed.score === 'number') { debt = { ...debt, ...parsed }; }
    } catch { /* new workspace */ }

    const pending = this._memory.search('pending-diff:').map(entry => {
      const path = entry.key.replace('pending-diff:', '');
      try {
        const change = JSON.parse(entry.value) as PendingChange;
        const diff = unifiedDiff(path, change.before, change.after);
        if (path !== '.alpaquitay' && !path.startsWith('.alpaquitay/')) {
          this._post({
            type: 'agent-file-change',
            sessionId: change.taskId ?? 'pending',
            path,
            status: 'proposed',
            diff: diff.diff,
            added: diff.added,
            removed: diff.removed,
            timestamp: Date.now(),
          });
        }
        return { path, added: diff.added, removed: diff.removed, taskId: change.taskId ?? null };
      } catch {
        return { path, added: 0, removed: 0, taskId: null };
      }
    });

    const active = this.aiManager.getActive();
    const disclosure = this.aiManager.getLastPrivacyDisclosure();
    const done = spec.tasks.filter(task => task.done).length;
    const telemetry = vscode.workspace.getConfiguration('alpaquitay-ai').get<boolean>('enableTelemetry', false);

    this._post({
      type: 'harness-status',
      data: {
        workspace: {
          name: isUsableRoot(this.workspaceRoot) ? nodePath.basename(this.workspaceRoot) : 'No folder open',
          writable: isUsableRoot(this.workspaceRoot),
          stack: fingerprint?.frameworks[0] ?? 'Detecting',
          sources: fingerprint?.sourceDirs ?? [],
        },
        spec: { exists: spec.exists, total: spec.tasks.length, done },
        dora,
        debt: { score: debt.score, ceiling: debt.ceiling, events: debt.events.slice(-5).reverse() },
        pending,
        economy: this._econ,
        privacy: {
          provider: active?.name ?? 'Not configured',
          providerType: active?.type ?? null,
          local: active ? active.type === 'ollama' || active.type === 'lmstudio' || active.type === 'local-wasm' : null,
          telemetry,
          lastDisclosure: disclosure ? {
            operation: disclosure.operation,
            redactions: disclosure.redactionCount,
          } : null,
        },
      },
    });
  }

  private async _sendSkills(): Promise<void> {
    const skills = this.skillRegistry.list().map(s => ({
      id: s.id,
      name: s.name,
      description: s.description,
      needsPath: PATH_SKILLS.has(s.id),
      needsSpecPath: SPEC_SKILLS.has(s.id),
      needsGoal: GOAL_SKILLS.has(s.id)
    }));
    this._post({ type: 'skills-list', skills });
  }

  // -- Provider switching -----------------------------------------------------

  private async _handleSwitchProvider(providerType: ProviderType): Promise<void> {
    try {
      await this.aiManager.switchProvider(providerType);
    } catch { /* provider not available - selector stays, no crash */ }
  }

  // -- Chat: Flash lane con decision visible (harness) --------------------------
  // Uncle Bob (Twitter): "The only way to go fast is to go well."
  // Fowler: small safe steps. Codigo Sintetico Cap.05: el arnes decide y deja traza.

  private async _handleChat(text: string, _modelId: string): Promise<void> {
    const prMatch = text.match(/^\s*(?:verificar|comprobar|compare|verifica)\s+(?:el\s+)?(?:pr|pull request|branch)\s+([^\s]+)(?:\s+(?:de|contra|vs\.?|contra)\s+([^\s]+))?\s*$/i);
    if (prMatch) {
      const provider = this.aiManager.getActive();
      const head = prMatch[1]?.replace(/[`'"]/g, '') || 'HEAD';
      const base = prMatch[2]?.replace(/[`'"]/g, '') || 'origin/main';
      this._post({ type: 'chat-chunk', content: `_Comparando \`${base}...${head}\` y revisando el diff…_` });
      try {
        // Holistic review: deterministic Business+Architecture context first
        // (spec links, ADRs, Clean Architecture gate, blast radius), then the
        // deep AI review on top of that bounded context — never raw files.
        const assembler = new HolisticPrContextAssembler(
          createHolisticPrDeps(this.workspaceRoot, this.specManager)
        );
        const result = await verifyPullRequestDiff(this.workspaceRoot, base, head, undefined, {
          assembler,
          branchName: head,
        });
        if (result.holistic) {
          // Persist the briefing so CentralBrain/RAG sessions inherit the
          // business+architecture rationale of this PR.
          this._memory.set('project', 'pr-briefing', holisticBriefingMarkdown(result.holistic), { tags: ['pr', 'briefing'] });
          void this._memory.save();
          if (provider) {
            const { reviewPullRequestWithArchitect } = await import('../domains/software-architect/PrArchitectReview');
            result.aiReview = (await reviewPullRequestWithArchitect(provider, this.workspaceRoot, result.holistic)) ?? undefined;
          }
        }
        this._post({ type: 'pr-review', model: prReviewModel(result) });
        this._post({ type: 'chat-chunk', content: `Revisión lista en la pestaña **Changes**: ${result.files.length} archivo(s), ${result.blockers.length} bloqueo(s), ${result.warnings.length} aviso(s).` });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        this._post({ type: 'chat-chunk', content: `No pude verificar el PR: ${detail}` });
      }
      this._post({ type: 'chat-done', model: provider?.modelName ?? 'local' });
      return;
    }
    const provider = this.aiManager.getActive();
    if (!provider) {
      this._post({ type: 'chat-error', error: 'No hay proveedor AI disponible. Configura uno en Settings o inicia Ollama/LM Studio.' });
      return;
    }
    // Confirmacion pendiente del harness ("si" continua la ruta propuesta)
    if (/^\s*(si|sí|dale|ok|confirmo|confirmado)\s*[!.]?$/i.test(text)) {
      const pending = this._memory.get('config', 'pending-route');
      if (pending) {
        this._memory.delete('config', 'pending-route');
        const saved = JSON.parse(pending.value) as { text: string; route: string };
        this._post({ type: 'chat-chunk', content: `*Ruta confirmada (${saved.route}) — ejecutando…*` });
        await this._handleChatConfirmed(saved.text, saved.route);
        return;
      }
    }
    let fp = null;
    try { fp = await this._fingerprinter.fingerprint(); } catch { /* chat sigue */ }
    // Experto: `dora` muestra el estado DevOps real del repo (solo git, sin inventos).
    // `postmortem <texto>` clasifica un fallo pegado sin ejecutar nada (triage local).
    if (/^\s*dora\s*$/i.test(text)) {
      const report = await computeDoraReport(this.workspaceRoot);
      const md = doraMarkdown(report);
      this._post({ type: 'chat-chunk', content: `${md}\n\n_Fuentes: git local + gh CLI (si hay auth) + pulso manual. Lo marcado N/D no tiene fuente conectada._` });
      this._post({ type: 'chat-done', model: provider.modelName });
      this._econLocal();
      return;
    }
    // Cap.11: `deuda` muestra el medidor local (sin LLM). Pagar = onboard/aplicar/dones.
    if (/^\s*deuda\s*$/i.test(text)) {
      try {
        const f = await this.mcpManager.executeTool('filesystem', 'read_file', { path: DEBT_FILE }) as { content: string };
        this._post({ type: 'chat-chunk', content: debtMarkdown({ ...emptyDebt(), ...JSON.parse(f.content) }) });
      } catch { this._post({ type: 'chat-chunk', content: '> Deuda agentica: **0/100** sana\n> `(sin eventos aun — el harness la mide desde ahora)`' }); }
      this._post({ type: 'chat-done', model: provider.modelName });
      this._econLocal();
      return;
    }
    // `pulso` muestra o registra el pulso SPACE/DevEx manual (.alpaquitay/pulse.json).
    const pulsoMatch = text.match(/^\s*pulso(?:\s+([\s\S]+))?\s*$/i);
    if (pulsoMatch) {
      try {
        if (pulsoMatch[1]) { await savePulse(this.workspaceRoot, JSON.parse(pulsoMatch[1])); }
        this._post({ type: 'chat-chunk', content: pulseStatusMarkdown(await readPulse(this.workspaceRoot)) });
      } catch (error) {
        this._post({ type: 'chat-chunk', content: `No pude guardar el pulso: ${error instanceof Error ? error.message : String(error)}` });
      }
      this._post({ type: 'chat-done', model: provider.modelName });
      this._econLocal();
      return;
    }
    // Cap.01/18: `economia` muestra el costo de sesion (local gratis vs LLM).
    if (/^\s*econom[ií]a\s*$/i.test(text)) {
      this._post({ type: 'chat-chunk', content: `> Economia de sesion — ${this._econLine()}\n> _Operaciones locales (DORA/deuda/postmortem/diff/review/economía): ${this._econ.localOps}. Cada Build confirmado = 2-4 llamadas LLM._\n> _Ahorra con: preguntas cortas en Flash, \`onboard\` una vez, diffs en lote._` });
      this._post({ type: 'chat-done', model: provider.modelName });
      this._econLocal();
      return;
    }
    const pmMatch = text.match(/^\s*postmortem\s+([\s\S]{5,})$/i);
    if (pmMatch) {
      let testCmd = 'npm test';
      try { if (fp) { testCmd = (await loadOrBuild(this.mcpManager, fp)).commands.test; } } catch { /* default */ }
      this._post({ type: 'chat-chunk', content: postmortemMarkdown('fallo pegado', classifyFailure(pmMatch[1]), testCmd) });
      this._post({ type: 'chat-done', model: provider.modelName });
      this._econLocal();
      return;
    }
    // Experto ambos aspectos:
    // 1) `onboard` — reporte legado en un comando (fingerprint + platform + ADR + DORA).
    // Experto: `diff <ruta>` muestra el diff pendiente o actual vs disco (legible-first).
    const onboardMatch = text.match(/^\s*onboard(?:\s+([\s\S]+?))?\s*$/i);
    if (onboardMatch) {
      this._post({ type: 'chat-chunk', content: '_Generando onboard del proyecto…_' });
      try {
        let commandOverrides: { build: string; test: string } | undefined;
        if (onboardMatch[1]) {
          const parsed: unknown = JSON.parse(onboardMatch[1]);
          if (!parsed || typeof parsed !== 'object' ||
            typeof (parsed as { build?: unknown }).build !== 'string' ||
            typeof (parsed as { test?: unknown }).test !== 'string') {
            throw new Error('Uso para stack sin detectar: `onboard {"build":"...","test":"..."}`.');
          }
          commandOverrides = {
            build: (parsed as { build: string }).build,
            test: (parsed as { test: string }).test,
          };
        }
        const r = await onboard(this.mcpManager, this.git, commandOverrides, this.workspaceRoot);
        this._fingerprinter.invalidate();
        this._post({ type: 'chat-chunk', content: r.markdown });
        await this._clearContractBlockers(r.verified);
      } catch (e) { this._post({ type: 'chat-error', error: e instanceof Error ? e.message : String(e) }); }
      this._post({ type: 'chat-done', model: provider.modelName });
      this._econLocal();
      return;
    }
    // `si aplicar` escribe el pendiente con checkpoint. `no` lo descarta.
    const diffMatch = text.match(/^\s*diff\s+([^\s`'"]+)\s*$/i);
    if (diffMatch) {
      const rel = diffMatch[1].replace(/[`'"]/g, '');
      const pending = this._memory.get('config', `pending-diff:${rel}`);
      if (pending) {
        try {
          const { before, after } = JSON.parse(pending.value) as { before: string; after: string };
          this._post({ type: 'chat-chunk', content: diffMarkdown(unifiedDiff(rel, before, after)) });
        } catch { this._post({ type: 'chat-chunk', content: 'Diff pendiente corrupto. Regenera el archivo.' }); }
      } else {
        this._post({ type: 'chat-chunk', content: `No hay diff pendiente para \`${rel}\`. El proximo Build lo mostrara antes de escribir.` });
      }
      this._post({ type: 'chat-done', model: provider.modelName });
      return;
    }
    if (/^\s*si aplicar\s*$/i.test(text)) {
      // Cap.09 techo real: con deuda rota no hay Build hasta pagar.
      try {
        const f = await this.mcpManager.executeTool('filesystem', 'read_file', { path: DEBT_FILE }) as { content: string };
        const st = { ...emptyDebt(), ...JSON.parse(f.content) };
        if (debtBlocksBuild(st)) {
          this._post({ type: 'chat-chunk', content: `${debtMarkdown(st)}\n\n_Build bloqueado por techo de deuda. Paga con: \`onboard\`, dones verificados, o descarta diffs con \`no\`._` });
          this._post({ type: 'chat-done', model: provider.modelName });
          return;
        }
      } catch { /* sin deuda: sigue */ }
      const pendings = this._memory.search('pending-diff:');
      if (pendings.length === 0) { this._post({ type: 'chat-chunk', content: 'No hay diffs pendientes.' }); this._post({ type: 'chat-done', model: provider.modelName }); return; }
      // Fix EROFS: aplicar = escribir. Preflight antes de checkpoint y loop.
      const applyGuard = this._preflightWrite();
      if (applyGuard) { this._post({ type: 'chat-chunk', content: applyGuard }); this._post({ type: 'chat-done', model: provider.modelName }); return; }
      const cp = await this._checkpoints.save('apply-diffs');
      let fpSources: string[] = [];
      try { fpSources = (await this._fingerprinter.fingerprint()).sourceDirs; } catch { /* review sigue */ }
      const nodeEsm = await this._isNodeEsmProject();
      let ok = 0;
      let blocked = 0;
      let discarded = 0;
      const appliedByTask = new Map<string, { files: string[]; title: string; epicTitle: string }>();
      for (const p of pendings) {
        try {
          const storedRel = p.key.replace('pending-diff:', '');
          const pending = JSON.parse(p.value) as PendingChange;
          const { before, after } = pending;
          const resolvedPath = resolveSourceDirPlaceholder(storedRel, fpSources);
          const rel = toWorkspaceRelative(resolvedPath, this.workspaceRoot);
          if (!rel) {
            this._post({ type: 'chat-chunk', content: `Ruta de diff invalida: \`${storedRel}\`. El diff sigue pendiente; corrige la ruta en la tarea y vuelve a generarlo.` });
            blocked++;
            continue;
          }
          if (resolvedPath !== storedRel) {
            const exists = await this.mcpManager.executeTool('filesystem', 'file_exists', { path: rel }) as { exists: boolean };
            const current = exists.exists
              ? (await this.mcpManager.executeTool('filesystem', 'read_file', { path: rel, full: true }) as { content: string }).content
              : '';
            const rebasedReview = reviewDiff(rel, current, after, fpSources, { allowRewrite: allowsRewrite(pending.taskTitle), nodeEsm, strict: this._strictReview() });
            this._post({ type: 'chat-chunk', content: reviewMarkdown(rel, rebasedReview) });
            if (!rebasedReview.pass) { blocked++; continue; }
            const newKey = `pending-diff:${rel}`;
            if (newKey !== p.key && this._memory.get('config', newKey)) {
              this._post({ type: 'chat-chunk', content: `No pude recuperar \`${storedRel}\` porque ya hay otro diff pendiente para \`${rel}\`. Revisa y aplica cada propuesta por separado.` });
              blocked++;
              continue;
            }
            const rebased: PendingChange = { ...pending, before: current };
            this._memory.delete('config', p.key);
            this._memory.set('config', newKey, JSON.stringify(rebased), { tags: ['diff', 'pending', ...(pending.taskId ? [pending.taskId] : [])] });
            const diff = unifiedDiff(rel, current, after);
            this._post({ type: 'chat-chunk', content: `La ruta del cambio se ajustó. Revisa la vista previa actualizada y confirma desde las acciones del Hub:\n\n${diffMarkdown(diff)}` });
            blocked++;
            continue;
          }
          const v = guardWrite(rel);
          if (v.verdict === 'deny') { this._post({ type: 'chat-chunk', content: `Bloqueado: ${v.reason}` }); blocked++; continue; }
          // Cap.12: review con agente antes de escribir (local, sin LLM).
          const rev = reviewDiff(rel, before, after, pending.kind === 'document' ? [] : fpSources, { allowRewrite: allowsRewrite(pending.taskTitle), nodeEsm, strict: this._strictReview() });
          this._post({ type: 'chat-chunk', content: reviewMarkdown(rel, rev) });
          if (!rev.pass) {
            // One repair pass so a blocked diff is not a dead end: the model rewrites
            // the file against the exact blocking message and we re-review it.
            const repair = await this._repairBlockedDiff(rel, p.key, pending, before, rev, fpSources, nodeEsm);
            if (repair === 'discarded') { discarded++; } else { blocked++; }
            logDecision(this.mcpManager, `review-blocked:${rel}`, { route: 'code', lane: 'build', confidence: 1, reasons: rev.findings.map(f => f.detail), needsConfirm: false, chip: '⛔ review' }, {}).catch(() => { });
            continue;
          }
          const exists = await this.mcpManager.executeTool('filesystem', 'file_exists', { path: rel }) as { exists: boolean };
          if (exists.exists) {
            const current = await this.mcpManager.executeTool('filesystem', 'read_file', { path: rel, full: true }) as { content: string };
            if (current.content !== before) {
              this._post({ type: 'chat-chunk', content: `Diff obsoleto en \`${rel}\`: el archivo cambio desde que se genero la vista previa. No lo sobrescribi; vuelve a ejecutar Build para revisar el contenido actual.` });
              blocked++;
              continue;
            }
          } else if (before !== '') {
            this._post({ type: 'chat-chunk', content: `Diff obsoleto en \`${rel}\`: el archivo original ya no existe. No lo sobrescribi; vuelve a ejecutar Build para revisar el destino actual.` });
            blocked++;
            continue;
          }
          await this.mcpManager.executeTool('filesystem', 'write_file', { path: rel, content: after });
          this._memory.delete('config', p.key);
          if (pending.taskId) {
            const taskChanges = appliedByTask.get(pending.taskId) ?? {
              files: [],
              title: pending.taskTitle ?? pending.taskId,
              epicTitle: pending.epicTitle ?? '',
            };
            taskChanges.files.push(rel);
            appliedByTask.set(pending.taskId, taskChanges);
          }
          ok++;
        } catch (e) {
          blocked++;
          const storedRel = p.key.replace('pending-diff:', '');
          this._post({ type: 'chat-chunk', content: `(!) No se pudo aplicar \`${storedRel}\`: ${friendlyFsError(e, storedRel)}. El diff se conserva para poder reintentarlo.` });
        }
      }
      await this._memory.save().catch(() => { });
      if (ok > 0) { this._fingerprinter.invalidate(); }
      const checkpointNote = cp.startsWith('no-git:') || cp.startsWith('no-checkpoint:')
        ? `Checkpoint de Git no disponible (\`${cp}\`); continué sin él.`
        : `Checkpoint creado: \`${cp}\``;
      this._post({ type: 'chat-chunk', content: `> ${checkpointNote}\n\n**${ok} archivo(s) aplicados${blocked ? `; ${blocked} diff(s) siguen pendientes por resolver` : ''}${discarded ? `; ${discarded} diff(s) de test descartados tras fallo de reparación` : ''}.**` });

      for (const [taskId, taskChanges] of appliedByTask) {
        const remainingForTask = this._pendingDiffCountForTask(taskId);
        const fingerprint = await this._fingerprinter.fingerprint();
        const contract = await this._ensureVerifiedContract(fingerprint);
        const hasCode = await this._isCodeProject(fingerprint);
        let evidence: QualityEvidence | null = null;
        if (hasCode && remainingForTask === 0 && contract && isPlatformContractVerified(contract)) {
          evidence = await this._runBuildAndTestsWithRepair(taskId, taskChanges.files, contract.commands, taskChanges.title);
          await this._saveQualityEvidence(evidence);
        }
        const gate = dodGateForDone(remainingForTask, contract, evidence, hasCode);
        this._post({ type: 'chat-chunk', content: `\n\n${dodGateMarkdown(gate)}` });

        if (gate.pass) {
          await this._storeGateBlockers(taskId, []);
          const latest = await this.specManager.load();
          const task = latest.tasks.find(t => t.id === taskId);
          if (task) {
            this.specManager.setBoardStatus(taskId, 'done');
            await this.specManager.updateTaskDone(task, true);
          }
          this._memory.set(
            'feature',
            taskId,
            `${taskChanges.title} - files: ${taskChanges.files.join(', ')}`,
            { parentKey: taskChanges.epicTitle, tags: ['task', 'completed', 'verified'] }
          );
          this._post({ type: 'task-work-done', taskId, title: taskChanges.title });
          this._trackDebt('done-verificado').catch(() => { });
        } else {
          await this._storeGateBlockers(taskId, gate.blockers);
          this.specManager.setBoardStatus(taskId, 'in-progress');
          if (remainingForTask > 0) {
            this._post({ type: 'task-work-review', taskId, title: taskChanges.title, files: remainingForTask });
          } else {
            this._post({ type: 'task-work-blocked', taskId, title: taskChanges.title, blockers: gate.blockers });
          }
          logDecision(this.mcpManager, `dod-blocked:${taskId}`, {
            route: 'code', lane: 'build', confidence: 1, reasons: gate.blockers,
            needsConfirm: false, chip: 'DoD gate',
          }, { checkpoint: cp }).catch(() => { });
          this._trackDebt(`dod-blocked:${taskId}`).catch(() => { });
        }
      }

      await this._memory.save().catch(() => { });
      if (appliedByTask.size > 0) { await this._sendSpec(); }
      this._post({ type: 'chat-done', model: provider.modelName });
      if (ok > 0) { this._trackDebt('apply').catch(() => { }); }
      return;
    }
    if (/^\s*no\s*$/i.test(text)) {
      const pendings = this._memory.search('pending-diff:');
      for (const p of pendings) {
        try {
          const pending = JSON.parse(p.value) as PendingChange;
          const rel = p.key.replace('pending-diff:', '');
          const diff = unifiedDiff(rel, pending.before, pending.after);
          thoughtStream.fileChange(pending.taskId ?? `discard:${Date.now()}`, rel, 'discarded', diff.diff, diff.added, diff.removed);
        } catch { /* ignore malformed stale preview */ }
        this._memory.delete('config', p.key);
      }
      await this._memory.save().catch(() => { });
      this._post({ type: 'chat-chunk', content: `Diffs descartados (${pendings.length}). Nada se escribio.` });
      this._post({ type: 'chat-done', model: provider.modelName });
      return;
    }
    if (/^\s*promover\s*$/i.test(text)) {
      const ideas = await this._inbox.list();
      const last = [...ideas].reverse().find(i => !i.promoted);
      if (!last) { this._post({ type: 'chat-chunk', content: 'No hay ideas pendientes. Escribe tu idea desordenada primero.' }); this._post({ type: 'chat-done', model: provider.modelName }); return; }
      // Fix EROFS: promover escribe spec.md -> preflight antes de checkpoint y LLM.
      const promoteGuard = this._preflightWrite();
      if (promoteGuard) { this._post({ type: 'chat-chunk', content: promoteGuard }); this._post({ type: 'chat-done', model: provider.modelName }); return; }
      const cp = await this._checkpoints.save('promote-idea');
      await this.specManager.addEpic(`${last.id} ${last.structured?.objetivo ?? last.raw.slice(0, 80)}`);
      last.promoted = true;
      try { await this.mcpManager.executeTool('filesystem', 'write_file', { path: '.alpaquitay/ideas.json', content: JSON.stringify(ideas, null, 2) }); } catch { /* best-effort */ }
      this._post({ type: 'chat-chunk', content: `> checkpoint \`${cp}\`\n\n**${last.id} promovida a spec.md.** Revisa el tablero.` });
      await this._sendSpec();
      this._post({ type: 'chat-done', model: provider.modelName });
      return;
    }
    const d = decide(text, fp);
    // Platform senior: contrato verificado + DoD por fase (golden path, no inventos).
    let platformChip = '';
    let dod = '';
    if (fp) {
      try {
        const c = await loadOrBuild(this.mcpManager, fp);
        const sdlc0 = sdlcPhase(text, fp);
        dod = dodFor(sdlc0.phase, c);
        platformChip = ` · ${c.stack} · \`${c.commands.test}\`${isPlatformContractVerified(c) ? '' : ' (sin verificar — onboard)'}`;
      } catch { /* chat sigue sin plataforma */ }
    }
    // SDLC experto: cada pedido entra a una fase con gate visible (FABLE-5 L/E).
    // Platform: + contrato verificado + DoD ejecutable (senior: pavimentar, no improvisar).
    const sdlc = sdlcPhase(text, fp);
    const sdlcChip = sdlc.phase !== 'ninguna' ? ` · ${sdlc.phase} (comprobación: ${sdlc.gate})` : '';
    const stackChip = (fp ? ` · ${fp.frameworks[0] ?? 'stack?'} · \`${fp.sourceDirs.join(', ') || '.'}\`` : '') + platformChip;
    const dodLine = dod ? `\n> DoD: ${dod}` : '';
    // FABLE-5 (E): toda decision queda en decisions.jsonl (best-effort).
    logDecision(this.mcpManager, text, d, { stack: fp?.frameworks[0], sources: fp?.sourceDirs.join(','), policy: d.needsConfirm ? 'confirm' : 'allow', checkpoint: `sdlc:${sdlc.phase}` }).catch(() => { });
    // Lecturas puras: nunca piden confirmacion y nunca escriben en disco.
    if (d.route === 'investigate') { await this._handleInvestigate(text, provider); return; }
    if (d.route === 'document') { await this._handleDocument(text, provider); return; }
    // Rutas que tocan disco o delegan: piden confirmacion, no ejecutan directo.
    // FABLE-5 (B/L): code muestra preview legible acotado a fuentes evidenciadas.
    // SDLC: el chip incluye fase + gate para que el usuario sepa en que etapa esta.
    if (d.route === 'code' && fp && !d.needsConfirm) {
      const hintPaths = this._extractPathHints(text).filter(p => !p.includes('..')).slice(0, 6);
      const preview = buildPreview(text.slice(0, 120), hintPaths.length ? hintPaths : [`${fp.sourceDirs[0] || '.'}/<nuevo-archivo>`], fp.sourceDirs);
      this._post({ type: 'chat-chunk', content: `> ${d.chip}${stackChip}${sdlcChip}${dodLine}\n\n${preview}` });
      this._memory.set('config', 'pending-route', JSON.stringify({ text, route: d.route, lane: d.lane }), { tags: ['harness'] });
      this._memory.save().catch(() => { });
      this._post({ type: 'chat-done', model: provider.modelName });
      return;
    }
    // Ideate es la excepcion Flash: guarda en inbox y ordena sin tocar codigo.
    if (d.route === 'ideate') {
      const idea = await this._inbox.add(text);
      this._post({ type: 'chat-chunk', content: `> ${d.chip}${stackChip}\n\n${this._inbox.toMarkdown(idea)}` });
      this._post({ type: 'chat-done', model: provider.modelName });
      return;
    }
    if (d.needsConfirm || d.route === 'code' || d.route === 'specialist' || d.route === 'spec') {
      const hint = d.route === 'code'
        ? `Lo implemento en \`${fp?.sourceDirs[0] ?? '.'}\` con preview + checkpoint.`
        : d.route === 'spec' ? 'Lo llevo al flujo spec.md + tablero.'
          : d.route === 'specialist' ? 'Lo derivo al especialista con arnes completo.'
            : 'Te pido un dato mas para no alucinar.';
      this._post({ type: 'chat-chunk', content: `> ${d.chip}${stackChip}${sdlcChip}${dodLine}\n\n**¿Confirmas esta ruta?** ${hint}\n\nResponde \`si\` para continuar o reformula.` });
      this._memory.set('config', 'pending-route', JSON.stringify({ text, route: d.route, lane: d.lane }), { tags: ['harness'] });
      this._memory.save().catch(() => { });
      this._post({ type: 'chat-done', model: provider.modelName });
      return;
    }

    // Detect file-deletion intent before routing to the AI.
    // Matches: "delete src/main.js", "borra el src/main.js", "elimina src/App.tsx", "rm foo.ts"
    const deleteMatch = text.match(
      /^(?:(?:por\s+favor[,\s]+)?(?:borra[r]?|elimina[r]?|delete|remove|rm)\s+(?:el\s+|la\s+|los\s+|las\s+|el\s+archivo\s+|the\s+file\s+)?)([^\s'"`]+\.\w{1,8})\s*$/i
    );
    if (deleteMatch) {
      const rawPath = deleteMatch[1].replace(/[`'"]/g, '').trim();
      const v = guardWrite(rawPath);
      if (v.verdict === 'deny') {
        this._post({ type: 'chat-chunk', content: `Bloqueado por PolicyGuard: ${v.reason}` });
        this._post({ type: 'chat-done', model: provider.modelName });
        return;
      }
      // Fix EROFS: borrar es una mutacion -> preflight antes del checkpoint.
      const delGuard = this._preflightWrite();
      if (delGuard) { this._post({ type: 'chat-chunk', content: delGuard }); this._post({ type: 'chat-done', model: provider.modelName }); return; }
      const cp = await this._checkpoints.save('delete-file');
      try {
        const abs = nodePath.isAbsolute(rawPath) ? rawPath : nodePath.join(this.workspaceRoot, rawPath);
        await this.mcpManager.executeTool('filesystem', 'delete_file', { path: abs });
        this._post({ type: 'chat-chunk', content: `checkpoint \`${cp}\`\n\nArchivo \`${rawPath}\` eliminado correctamente.` });
      } catch (e) {
        this._post({ type: 'chat-chunk', content: `No se pudo eliminar \`${rawPath}\`: ${friendlyFsError(e, rawPath)}` });
      }
      this._post({ type: 'chat-done', model: provider.modelName });
      return;
    }

    try {
      const systemPrompt = await this._contextBuilder.getChatSystemPrompt();
      const fpLine = fp ? `\n\nContexto detectado: ${fp.frameworks.join(', ') || 'stack por detectar'} · fuentes: ${fp.sourceDirs.join(', ') || '.'}.` : '';
      const promptChars = (text + fpLine + systemPrompt).length;
      const messages = [{ role: 'user' as const, content: text + fpLine }];
      const response = provider.type === 'local-wasm'
        ? await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification,
          title: `Alpaquitay AI · ${provider.modelName}`,
          cancellable: false,
        }, progress => {
          let lastPercentage = 0;
          return provider.chat(messages, {
            systemPrompt,
            onProgress: (stage, percentage) => {
              const current = Math.max(lastPercentage, Math.min(100, percentage));
              progress.report({ message: `${stage.slice(0, 80)} · ${current}%`, increment: current - lastPercentage });
              lastPercentage = current;
            },
          });
        })
        : await provider.chat(messages, { systemPrompt });
      this._econLlm(promptChars, response.content.length);
      this._post({ type: 'chat-chunk', content: response.content });
      this._post({ type: 'chat-done', model: response.model });
    } catch (err) {
      this._post({ type: 'chat-error', error: err instanceof Error ? err.message : String(err) });
    }
  }

  // Cap.11: el harness cobra/paga deuda en cada evento (best-effort, nunca bloquea el chat).
  // Cap.01/18: economia de sesion — local gratis vs LLM con costo (best-effort).
  private async _econLocal(): Promise<void> {
    this._econ = recordLocal(this._econ);
    try { await this.mcpManager.executeTool('filesystem', 'write_file', { path: ECON_FILE, content: JSON.stringify(this._econ, null, 2) }); } catch { /* nunca bloquea */ }
  }
  private async _econLlm(promptChars: number, completionChars: number): Promise<void> {
    this._econ = recordLlm(this._econ, promptChars, completionChars);
    try { await this.mcpManager.executeTool('filesystem', 'write_file', { path: ECON_FILE, content: JSON.stringify(this._econ, null, 2) }); } catch { /* nunca bloquea */ }
  }
  private _econLine(): string { return econChip(this._econ); }

  // Fix EROFS: preflight unico. Si no hay carpeta de trabajo escribible, el harness
  // explica como resolverlo y NO ejecuta (modo chat puro, sin escritura).
  private _preflightWrite(): string | null {
    if (isUsableRoot(this.workspaceRoot)) { return null; }
    return workspaceRootHelp();
  }

  /**
   * Fix EROFS: ruta absoluta verificada para escrituras directas a disco.
   * `nodePath.join('', 'infra/main.tf')` devolveria una ruta relativa que Node resuelve
   * contra el cwd del extension host (posible FS de solo lectura).
   */
  private _absWritePath(rel: string): string {
    if (nodePath.isAbsolute(rel)) { return rel; }
    assertWritableRoot(this.workspaceRoot);
    return nodePath.join(this.workspaceRoot, rel);
  }

  // Cap.11: el harness cobra/paga deuda en cada evento (best-effort, nunca bloquea el chat).
  private async _trackDebt(reason: string): Promise<void> {
    try {
      let state = emptyDebt();
      try {
        const f = await this.mcpManager.executeTool('filesystem', 'read_file', { path: DEBT_FILE }) as { content: string };
        const p = JSON.parse(f.content);
        if (typeof p?.score === 'number') { state = { ...emptyDebt(), ...p }; }
      } catch { /* nuevo */ }
      const next = applyDelta(state, reason);
      await this.mcpManager.executeTool('filesystem', 'write_file', { path: DEBT_FILE, content: JSON.stringify(next, null, 2) });
    } catch { /* traza nunca rompe el flujo */ }
  }

  // Continuacion confirmada del harness (Build/Deep): reutiliza el flujo SDD.
  // Checkpoint antes de generar (Fowler: reversible; Cap.05: arnes resiliente).
  private async _handleChatConfirmed(text: string, route: string): Promise<void> {
    if (route === 'code' || route === 'spec') {
      const cp = await this._checkpoints.save(route);
      this._status('Generando especificacion', 'checkpoint ' + cp);
      this._post({ type: 'chat-chunk', content: `> checkpoint \`${cp}\`\n\n_Generando spec y plan desde tu pedido…_` });
      await this._handleRegenSpec(text);
      return;
    }
    // Deep requests execute one real registered specialist. They never silently
    // collapse back into generic chat after specialist routing was approved.
    const provider = this.aiManager.getActive();
    if (!provider) { return; }
    if (route === 'specialist') {
      this._status('Derivando a especialista');
      const result = await this._specialists.route(text, provider);
      if (!result.handled) {
        this._post({
          type: 'chat-chunk',
          content: '> Especialista · derivación detenida de forma segura\n\nNo registered specialist met the confidence threshold. Add the target domain (for example: security, QA, architecture, DORA, or FinOps) and try again.',
        });
        this._post({ type: 'chat-done', model: provider.modelName });
        return;
      }

      const guards = result.guardrailResults
        .map(g => `- ${g.severity === 'pass' ? 'Pass' : g.severity === 'warn' ? 'Aviso' : 'Bloqueo'} ${g.rule}: ${g.message}`)
        .join('\n');
      const receipt = [
        `> Especialista · **${result.specialistName ?? result.specialistId}** · \`${result.useCaseId}\` · ${Math.round(result.confidence * 100)}% confidence`,
        `> ${result.privacyRedacted ? 'PII redacted before routing' : 'privacy boundary checked'}`,
      ].join('\n');
      this._post({
        type: 'chat-chunk',
        content: `${receipt}\n\n${result.answer}${guards ? `\n\n**Guardrails**\n${guards}` : ''}`,
      });
      logDecision(this.mcpManager, `specialist:${result.specialistId}:${result.useCaseId}`, {
        route: 'specialist', lane: 'deep', confidence: result.confidence,
        reasons: result.reasons, needsConfirm: false, chip: `Specialist ${result.specialistName}`,
      }, { checkpoint: 'sdlc:specialist' }).catch(() => { });
      this._econLlm(text.length, result.answer.length).catch(() => { });
      this._post({ type: 'chat-done', model: provider.modelName });
      return;
    }

    // Confirmed non-mutating chat/ideation route.
    try {
      this._status('Consultando modelo', provider.modelName);
      const systemPrompt = await this._contextBuilder.getChatSystemPrompt();
      const response = await provider.chat([{ role: 'user', content: text }], { systemPrompt });
      this._post({ type: 'chat-chunk', content: response.content });
      this._post({ type: 'chat-done', model: response.model });
    } catch (err) {
      this._post({ type: 'chat-error', error: err instanceof Error ? err.message : String(err) });
    }
  }

  // -- Resolve gate: the harness runs the next action itself (no LLM involved) -------------

  /**
   * "Resolve gate" must resolve, not chat: verify the platform contract when needed (onboard), run build and
   * tests, record the evidence and let the same gate that guards the board decide.  Review and quality gates stay
   * intact because the completion goes through `_handleTaskStatus('done')`.
   */
  private async _handleResolveGate(taskId: string): Promise<void> {
    const provider = this.aiManager.getActive();
    const model = provider?.modelName ?? '';
    const data = await this.specManager.load();
    const task = data.tasks.find(t => t.id === taskId);
    if (!task) {
      this._post({ type: 'chat-error', error: `No encuentro la tarea ${taskId} en spec.md.` });
      return;
    }
    const sessionId = `gate-${taskId}-${Date.now().toString(36)}`;
    thoughtStream.stepStart(sessionId, 'gate');
    this._post({ type: 'chat-chunk', content: `**Resolve gate · ${task.id}** — ${task.title}\n` });
    try {
      if (this._pendingDiffCountForTask(taskId) === 0) {
        const fp = await this._fingerprinter.refresh();
        const hasCode = await this._isCodeProject(fp);
        let contract: PlatformContract | null = null;
        try { contract = await readPlatformContract(this.mcpManager, fp); } catch { /* onboard lo reconstruye */ }
        if (hasCode && !(contract && isPlatformContractVerified(contract))) {
          if (fp.pkgManager === 'unknown') {
            this._post({ type: 'chat-chunk', content: '\n\n**Siguiente acción:** el stack no se pudo detectar (falta un manifiesto como `package.json`, `pom.xml`, `go.mod` o `pyproject.toml`). Genera la estructura base o envía `onboard {"build":"comando","test":"comando"}` y pulsa **Resolve gate**.' });
            thoughtStream.stepDone(sessionId, 'gate', false);
            this._post({ type: 'chat-done', model });
            return;
          }
          thoughtStream.progress(sessionId, 'gate', 'Verificando el contrato de plataforma (onboard)');
          this._post({ type: 'chat-chunk', content: '\n_El contrato de plataforma no está verificado: ejecuto `onboard`…_' });
          const report = await onboard(this.mcpManager, this.git, undefined, this.workspaceRoot);
          this._fingerprinter.invalidate();
          this._post({ type: 'chat-chunk', content: `\n> Contrato: \`${report.testCmd}\` ${report.verified ? 'verificado' : 'sin verificar'}` });
          if (!report.verified) {
            this._post({ type: 'chat-chunk', content: '\n\n**Siguiente acción:** envía `onboard {"build":"comando","test":"comando"}` con tus comandos y pulsa **Resolve gate**.' });
            thoughtStream.stepDone(sessionId, 'gate', false);
            this._post({ type: 'chat-done', model });
            return;
          }
          await this._clearContractBlockers(true);
          try { contract = await readPlatformContract(this.mcpManager, await this._fingerprinter.fingerprint()); } catch { contract = null; }
        }
      }
      thoughtStream.progress(sessionId, 'gate', 'Ejecutando build y tests');
      await this._handleTaskStatus(taskId, 'done');
      // The done fast-path writes spec.md in the background — the gate must not report
      // "verified" before that write lands, or the persisted state lags the UI.
      await this._lastSpecWrite;
      const after = (await this.specManager.load()).tasks.find(t => t.id === taskId);
      const passed = !!after && (after.done || after.status === 'done');
      if (passed) {
        this._post({ type: 'chat-chunk', content: `\n\n**${task.id} verificada**: build y tests en verde. Movida a Done.` });
      }
      thoughtStream.stepDone(sessionId, 'gate', passed);
    } catch (err) {
      thoughtStream.stepDone(sessionId, 'gate', false);
      this._post({ type: 'chat-error', error: err instanceof Error ? err.message : String(err) });
    }
    this._post({ type: 'chat-done', model });
  }

  /** After `onboard` the stored "contrato sin verificar" banner of every card is obsolete: remove it and refresh the board. */
  private async _clearContractBlockers(verified: boolean): Promise<void> {
    if (!verified) { return; }
    const data = await this.specManager.load();
    for (const task of data.tasks) {
      const entry = this._memory.get('config', `dod-blockers:${task.id}`);
      if (!entry) { continue; }
      try {
        const parsed: unknown = JSON.parse(entry.value);
        if (!Array.isArray(parsed)) { continue; }
        const remaining = parsed.filter((b): b is string => typeof b === 'string' && !/contrato platform sin verificar/i.test(b));
        if (remaining.length !== parsed.length) { await this._storeGateBlockers(task.id, remaining); }
      } catch { /* malformed gate detail is ignored */ }
    }
    await this._sendSpec();
  }

  // -- Task status - triggers AI work when moved to In Progress ---------------

  private async _handleTaskStatus(taskId: string, status: TaskStatus): Promise<void> {
    const data = await this.specManager.load();
    const task = data.tasks.find(t => t.id === taskId);
    if (!task) { return; }

    const wasAlreadyWorked = this._workedTasks.has(taskId);

    if (status === 'done') {
      const pendingDiffs = this._pendingDiffCountForTask(taskId);
      const fingerprint = await this._fingerprinter.refresh();
      const contract = await this._ensureVerifiedContract(fingerprint);
      const hasCode = await this._isCodeProject(fingerprint);
      let evidence: QualityEvidence | null = null;
      if (hasCode && pendingDiffs === 0 && contract && isPlatformContractVerified(contract)) {
        evidence = await this._runBuildAndTestsWithRepair(task.id, [], contract.commands, task.title);
        await this._saveQualityEvidence(evidence);
      }
      const gate = dodGateForDone(pendingDiffs, contract, evidence, hasCode);
      if (!gate.pass) {
        await this._storeGateBlockers(task.id, gate.blockers);
        if (task.done) { await this.specManager.updateTaskDone(task, false); }
        this.specManager.setBoardStatus(taskId, 'in-progress');
        this._post({ type: 'chat-chunk', content: `${dodGateMarkdown(gate)}\n\n_La tarea **${task.id}** no se marca done._\n\n**Siguiente acción:** ${nextActionForBlockers(gate.blockers)}` });
        if (pendingDiffs > 0) {
          this._post({ type: 'task-work-review', taskId: task.id, title: task.title, files: pendingDiffs });
        } else {
          this._post({ type: 'task-work-blocked', taskId: task.id, title: task.title, blockers: gate.blockers });
        }
        await this._sendSpec();
        logDecision(this.mcpManager, `dod-blocked:${task.id}`, { route: 'spec', lane: 'build', confidence: 1, reasons: gate.blockers, needsConfirm: false, chip: '⛔ DoD gate' }, { checkpoint: 'sdlc:pruebas' }).catch(() => { });
        this._trackDebt(`dod-blocked:${task.id}`).catch(() => { });
        return;
      }
      await this._storeGateBlockers(taskId, []);
      // Fast path: update cached data and send immediately, write disk in background
      const doneTask = data.tasks.find(t => t.id === taskId);
      if (doneTask) { doneTask.done = true; doneTask.status = 'done'; }
      this.specManager.setBoardStatus(taskId, 'done');
      this._post({ type: 'spec-data', data });
      // Tracked, not awaited: the UI is already consistent; callers that need the persisted
      // spec.md (resolve gate before chat-done) await _lastSpecWrite explicitly.
      this._lastSpecWrite = this.specManager.updateTaskDone(task, true).catch(() => { });
      // Without this the card keeps the "DoD blocked" banner of an earlier attempt even though the gate passed.
      this._post({ type: 'task-work-done', taskId, title: task.title });
      this._trackDebt('done-verificado').catch(() => { });
      return;
    }

    if (status === 'in-progress') { await this._storeGateBlockers(taskId, []); }
    this.specManager.setBoardStatus(taskId, status);

    // Moving a done or worked task back to in-progress -> uncheck in spec.md
    if (task.done) {
      await this.specManager.updateTaskDone(task, false);
    }
    await this._sendSpec();

    if (status === 'in-progress') {
      if (wasAlreadyWorked || task.done) {
        // Already worked on: ask user what needs correction
        this._post({ type: 'task-correction-needed', taskId: task.id, title: task.title });
      } else {
        // First time in-progress: start AI work automatically
        this._startTaskWork(task).catch(() => {/* errors handled inside */ });
      }
    }
  }

  // -- AI task work engine ----------------------------------------------------

  // Returns only the epic section containing the task, truncated to ~1200 chars.
  // Keeps prompts within small local model context windows (4096 tokens).
  private _epicExcerpt(markdown: string, epicTitle: string): string {
    const escaped = epicTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = markdown.match(
      new RegExp(`## (?:Epic: )?${escaped}[\\s\\S]*?(?=\\n## |$)`, 'i')
    );
    const section = match ? match[0].trim() : markdown;
    return section.length > 1200 ? section.slice(0, 1200) + '\n...' : section;
  }

  // Read top-level workspace entries for AI context (max 30 entries).
  private async _workspaceTree(): Promise<string> {
    try {
      const entries = await this.mcpManager.executeTool('filesystem', 'list_files', { path: '.' }) as Array<{ name: string; isDirectory: boolean }>;
      return entries.slice(0, 30).map(e => `${e.isDirectory ? 'd' : 'f'} ${e.name}`).join('\n');
    } catch { return ''; }
  }

  // Exported symbols of existing source files, so later tasks import real modules
  // instead of inventing MyClass/YourClass.  Best-effort: empty string on any failure.
  private async _exportedSymbolsSection(): Promise<string> {
    try {
      const uris = await vscode.workspace.findFiles(
        '**/*.{js,mjs,cjs,jsx,ts,tsx,mts,cts,py,java,go,rs,cs,php}',
        '**/{node_modules,.git,.alpaquitay,dist,out,build,coverage}/**',
        8
      );
      const lines: string[] = [];
      for (const u of uris.slice(0, 6)) {
        const rel = nodePath.relative(this.workspaceRoot, u.fsPath).replace(/\\/g, '/');
        try {
          // Smart reading: the outline already knows every exported/top-level
          // symbol — no need to regex the file body (and no 250-line guardrail hit).
          const res = await this.mcpManager.executeTool('filesystem', 'read_outline', { path: rel }) as {
            symbols?: Array<{ name: string; exported?: boolean; parent?: string; kind: string }>;
          };
          const names = (res?.symbols ?? [])
            .filter(s => !s.parent && (s.exported || ['function', 'class', 'method', 'struct', 'interface', 'type', 'enum'].includes(s.kind)))
            .map(s => s.name);
          const uniq = [...new Set(names)].slice(0, 8);
          if (uniq.length) { lines.push(`- ${rel}: ${uniq.join(', ')}`); }
        } catch { /* unreadable file — skip */ }
      }
      return lines.length ? `Existing exports (import these instead of inventing new classes):\n${lines.join('\n')}` : '';
    } catch { return ''; }
  }

  // Returns true when the workspace has no meaningful files beyond spec.md / dotfiles.
  private _isEmptyWorkspace(tree: string): boolean {
    const meaningful = tree.split('\n')
      .filter(Boolean)
      .filter(l => {
        const name = l.replace(/^[df]\s+/, '').trim();
        return name && !name.startsWith('.') && !/^spec\.md$/i.test(name);
      });
    return meaningful.length === 0;
  }

  // Extracts explicit relative file paths from spec text (task title + epic context).
  // Handles patterns like: "archivo src/...", backtick paths, and bare src/... references.
  private _extractPathHints(text: string): string[] {
    const results = new Set<string>();
    const patterns: RegExp[] = [
      /\barchivo\s+([^\s`*\n]+\.\w{1,6})/gi,
      /\bfile[:\s]+([^\s`*\n]+\.\w{1,6})/gi,
      /`([^\s`]+\.\w{1,6})`/g,
      /\b((?:src|app|lib|pkg|cmd|api|internal|controllers?|services?|middlewares?|features?|routes?|models?|repositories?|tests?)\/[\w./\\-]+\.\w{1,6})\b/g,
    ];
    for (const re of patterns) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const p = (m[1] ?? m[0]).replace(/[`*[\]]/g, '').trim();
        if (p && !/spec\.md$/i.test(p) && /\.\w{1,6}$/.test(p) && !/\s/.test(p)) {
          results.add(p);
        }
      }
    }
    return [...results];
  }

  // Scaffolds a project from spec intent when the workspace is empty.
  // Uses ProjectBuilderSkill with the epic context as the goal.
  private async _bootstrapFromSpec(goal: string): Promise<void> {
    this._post({ type: 'chat-chunk', content: '\n\n_Workspace vacío — generando estructura base del proyecto..._\n' });
    const provider = this.aiManager.getActive();
    if (!provider) { return; }
    const ctx: SkillContext = {
      ai: provider,
      mcp: this.mcpManager,
      workspace: this.workspaceRoot,
      parameters: { goal },
    };
    try {
      const result = await this.skillRegistry.execute('project-builder', ctx);
      if (result.output) {
        const text = typeof result.output === 'string' ? result.output : JSON.stringify(result.output, null, 2);
        this._post({ type: 'chat-chunk', content: `\n${text}\n` });
      }
      this._contextBuilder.invalidate();
      this._fingerprinter.invalidate();
    } catch { /* non-fatal — continue to task generation */ }
  }

  private _parseFilePaths(text: string): string[] {
    return text.split('\n')
      .map(l => l.replace(/^[-*\d.)>\s`]+/, '').replace(/`/g, '').trim())
      .filter(l => /\.\w{1,6}$/.test(l) && !/\s/.test(l) && l.length < 120);
  }

  // Routes a task to a registered skill based on title/context. Returns null → inline.
  private _routeTaskToSkill(task: SpecTask, epicContext: string): string | null {
    const title = task.title.toLowerCase();
    const ctx = epicContext.toLowerCase();

    if (/\btest(s|ing|unitario|s\s+unitarios)?\b|\bprueba(s)?\b/.test(title)) {
      return 'generate-tests';
    }
    if (/\b(crear|create|build|generar|generate|inicializar|init(ializ)?)\b.{0,40}\b(proyecto|project|aplicaci[oó]n|application|estructura\s+base|estructura\s+del\s+proyecto)\b/.test(title)) {
      return 'project-builder';
    }
    if (/\.(yaml|yml|json)\b/.test(ctx) && /\b(api|swagger|openapi)\b/.test(ctx)) {
      return 'generate-from-spec';
    }
    return null;
  }

  // Returns a concise summary of which spec tasks are done vs. pending (for AI context).
  private _buildSpecStateContext(tasks: SpecTask[], currentTaskId: string): string {
    const done = tasks.filter(t => t.done && t.id !== currentTaskId);
    const pending = tasks.filter(t => !t.done && t.id !== currentTaskId);
    const lines: string[] = [];
    if (done.length) {
      lines.push(`Completed (${done.length}):`);
      done.slice(0, 8).forEach(t => lines.push(`  [x] ${t.title}`));
    }
    if (pending.length) {
      lines.push(`Pending (${pending.length}):`);
      pending.slice(0, 6).forEach(t => lines.push(`  ○ ${t.title}`));
    }
    return lines.join('\n');
  }

  // Executes a registered skill as part of task processing and handles results.
  private async _runSkillForTask(task: SpecTask, epicContext: string, specTasks: SpecTask[], skillId: string): Promise<void> {
    const provider = this.aiManager.getActive();
    if (!provider) { return; }
    // Fix EROFS: un skill siempre termina escribiendo -> sin carpeta valida no se ejecuta.
    if (this._preflightWrite()) {
      this._post({ type: 'task-work-error', taskId: task.id, error: 'Sin carpeta de trabajo escribible — modo chat.' });
      return;
    }

    const specState = this._buildSpecStateContext(specTasks, task.id);
    const goalContext = `${epicContext}\n\nCurrent task: ${task.title}${specState ? `\n\nSpec state:\n${specState}` : ''}`;

    let parameters: Record<string, unknown>;
    if (skillId === 'project-builder') {
      parameters = { goal: goalContext };
    } else if (skillId === 'generate-tests') {
      const hints = this._extractPathHints(`${task.title}\n${epicContext}`);
      const framework = epicContext.toLowerCase().includes('java') ? 'junit5' : 'jest';
      parameters = { path: hints[0] ?? task.title, framework, description: task.title };
    } else if (skillId === 'generate-from-spec') {
      parameters = { specPath: this.specManager.specPath };
    } else {
      parameters = { goal: task.title, description: task.title };
    }

    const ctx: SkillContext = {
      ai: provider,
      mcp: this.mcpManager,
      workspace: this.workspaceRoot,
      parameters,
      config: this.config,
      spawn: (id, p) => this.skillRegistry.execute(id, {
        ai: provider, mcp: this.mcpManager, workspace: this.workspaceRoot,
        parameters: p, config: this.config
      })
    };

    this._post({ type: 'chat-chunk', content: `\n\n_Usando skill \`/${skillId}\`..._\n` });

    const result = await this.skillRegistry.execute(skillId, ctx);

    if (result.output) {
      const text = typeof result.output === 'string' ? result.output : JSON.stringify(result.output, null, 2);
      this._post({ type: 'chat-chunk', content: `\n${text}` });
    }
    if (result.errors?.length) {
      this._post({ type: 'chat-chunk', content: `\n**(!) Errores:** ${result.errors.join(', ')}` });
    }

    if (result.success) {
      const pendingDiffs = this._pendingDiffCountForTask(task.id);
      this._fingerprinter.invalidate();
      const fingerprint = await this._fingerprinter.fingerprint();
      const contract = await this._ensureVerifiedContract(fingerprint);
      const hasCode = await this._isCodeProject(fingerprint);
      let evidence: QualityEvidence | null = null;
      if (hasCode && pendingDiffs === 0 && contract && isPlatformContractVerified(contract)) {
        evidence = await this._runBuildAndTestsWithRepair(task.id, [], contract.commands, task.title);
        await this._saveQualityEvidence(evidence);
      }
      const gate = dodGateForDone(pendingDiffs, contract, evidence, hasCode);
      this._post({ type: 'chat-chunk', content: `\n\n${dodGateMarkdown(gate)}` });
      if (!gate.pass) {
        await this._storeGateBlockers(task.id, gate.blockers);
        this.specManager.setBoardStatus(task.id, 'in-progress');
        await this._sendSpec();
        this._post({ type: 'chat-done', model: provider.modelName });
        if (pendingDiffs > 0) {
          this._post({ type: 'task-work-review', taskId: task.id, title: task.title, files: pendingDiffs });
        } else {
          this._post({ type: 'task-work-blocked', taskId: task.id, title: task.title, blockers: gate.blockers });
        }
        return;
      }
      await this._storeGateBlockers(task.id, []);
      this._memory.set('feature', task.id, `${task.title} — skill: ${skillId}`, { parentKey: task.epicTitle, tags: ['task', 'completed'] });
      await this._memory.save();
      await this.specManager.updateTaskDone(task, true);
      this.specManager.setBoardStatus(task.id, 'done');
      await this._sendSpec();
      this._post({ type: 'chat-done', model: provider.modelName });
      this._post({ type: 'task-work-done', taskId: task.id, title: task.title });
      return;
    }
    this._post({ type: 'chat-done', model: provider.modelName });
  }

  private _stripAnsi(s: string): string {
    // eslint-disable-next-line no-control-regex
    return s.replace(/\x1B\[[0-9;]*[mGKF]/g, '');
  }

  private async _runCommand(cmd: string, timeoutMs = 90_000): Promise<{ success: boolean; output: string; timedOut?: boolean }> {
    const { exec } = await import('child_process');
    return new Promise(resolve => {
      exec(cmd, { cwd: this.workspaceRoot, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
        const raw = this._stripAnsi((stdout ?? '') + (stderr ?? '')).trim();
        // `killed` is set by Node when the timeout fired: a slow build is not a failing build.
        resolve({ success: !err, output: raw.slice(0, 4000), timedOut: !!err && (err as { killed?: boolean }).killed === true });
      });
    });
  }

  private _pendingDiffCountForTask(taskId: string): number {
    return this._memory.search('pending-diff:').filter(entry => {
      try {
        const pending = JSON.parse(entry.value) as Partial<PendingChange> | null;
        // Legacy or malformed records cannot safely block every task. Count only
        // diffs that can be positively attributed to this task.
        return !!pending && pending.taskId === taskId;
      } catch { return false; }
    }).length;
  }

  private async _storeGateBlockers(taskId: string, blockers: string[]): Promise<void> {
    const key = `dod-blockers:${taskId}`;
    if (blockers.length) {
      this._memory.set('config', key, JSON.stringify(blockers), { tags: ['dod', 'blocker', taskId] });
    } else {
      this._memory.delete('config', key);
    }
    await this._memory.save().catch(() => { });
  }

  private async _hasCodeFiles(): Promise<boolean> {
    const sourceFiles = `**/*.{${SOURCE_CODE_EXTENSIONS.join(',')}}`;
    const matches = await vscode.workspace.findFiles(
      sourceFiles,
      '**/{node_modules,vendor,dist,build,.git,.venv,venv,__pycache__,target,coverage,out,.next,bin,obj}/**',
      1
    );
    return matches.length > 0;
  }

  private async _isCodeProject(fingerprint: WorkspaceFingerprint): Promise<boolean> {
    return fingerprint.languages.length > 0 || fingerprint.pkgManager !== 'unknown' || (await this._hasCodeFiles());
  }

  /** Heuristic gates block only for local or small models; capable cloud models get warnings. */
  private _strictReview(): boolean {
    const p = this.aiManager.getActive();
    return !p || isLocalAIProvider(p) || isSmallModel(p.modelName);
  }

  private _codegenTokens(provider: AIProvider): number {
    const configured = Number(vscode.workspace.getConfiguration('alpaquitay-ai').get('maxTokens', 4096)) || 0;
    return codegenMaxTokens(provider.type, provider.modelName, isSmallModel(provider.modelName), configured);
  }

  /** True when package.json declares "type": "module" — .js files are ESM then. */
  private async _isNodeEsmProject(): Promise<boolean> {
    try {
      const res = await this.mcpManager.executeTool('filesystem', 'read_file', { path: 'package.json' }) as { content?: string };
      const pkg = JSON.parse(res?.content ?? '{}') as { type?: string };
      return pkg?.type === 'module';
    } catch { return false; }
  }

  /**
   * One model pass to fix a review-blocked pending diff (esm/cjs, test-quality…).
   * The model gets the exact blocking message plus the current content; the
   * rewritten file is re-reviewed and only stored back when it passes, so the
   * next "Revisar y aplicar" click is not a dead end.
   */
  private async _repairBlockedDiff(
    rel: string,
    diffKey: string,
    pending: PendingChange,
    before: string,
    rev: ReviewReport,
    sources: string[],
    nodeEsm: boolean,
  ): Promise<'repaired' | 'discarded' | 'failed'> {
    const provider = this.aiManager.getActive();
    const blockMsgs = rev.findings.filter(f => f.level === 'block').map(f => f.detail).join('; ');
    if (!blockMsgs) { return 'failed'; }
    const ext = rel.split('.').pop()?.toLowerCase() ?? '';
    const isJsFile = /\.[mc]?[jt]sx?$/i.test(rel);
    const language = (({
      ts: 'TypeScript', tsx: 'TSX', js: 'JavaScript', jsx: 'JSX',
      java: 'Java', py: 'Python', go: 'Go', rs: 'Rust', kt: 'Kotlin', cs: 'C#'
    } as Record<string, string>)[ext] ?? 'code');
    const repairHint = isJsFile && nodeEsm
      ? 'Rewrite the complete file using pure ES Modules (import/export), no require() or __dirname.'
      : `Rewrite the complete ${language} file fixing all review errors (valid declarations/imports and required test annotations).`;
    const prompt = `Fix this review error in ${rel}: ${blockMsgs}. ${repairHint}\n\nCurrent file content:\n\`\`\`\n${pending.after}\n\`\`\``;
    let fixed = '';
    let rev2: ReviewReport | null = null;
    if (provider) {
      try {
        fixed = await generateCode(provider, prompt, rel, pending.taskTitle ?? 'Fix review findings', language, { maxTokens: this._codegenTokens(provider) }, provider.modelName);
      } catch { /* cae al fallback determinista si aplica */ }
    }
    if (fixed && fixed.replace(/\s+/g, '') !== pending.after.replace(/\s+/g, '')) {
      rev2 = reviewDiff(rel, before, fixed, pending.kind === 'document' ? [] : sources, { allowRewrite: allowsRewrite(pending.taskTitle), nodeEsm, strict: this._strictReview() });
      if (rev2.pass) {
        pending.after = fixed;
        if (diffKey !== `pending-diff:${rel}`) { this._memory.delete('config', diffKey); }
        this._memory.set('config', `pending-diff:${rel}`, JSON.stringify(pending), { tags: ['diff', 'pending', ...(pending.taskId ? [pending.taskId] : [])] });
        await this._memory.save().catch(() => { });
        this._post({ type: 'chat-chunk', content: `Auto-reparación aplicada a \`${rel}\`: el diff pendiente ya pasa la revisión. Vuelve a pulsar "Revisar y aplicar" para escribirlo.` });
        return 'repaired';
      }
    }
    // Deterministic fallback: a supported test file the model cannot fix gets a
    // minimal, self-contained suite instead of a dead-end diff.
    const isTestDiff = isReviewableTestFile(rel) && this._strictReview();
    const fallbackStack = isTestDiff ? resolveTestFallbackStack(rel, { nodeEsm }) : null;
    if (fallbackStack) {
      const entry = (fallbackStack === 'node' || fallbackStack === 'typescript') ? await this._detectSrcEntry() : '';
      const fallback = testSkeletonFor(rel, entry, fallbackStack);
      const revFb = reviewDiff(rel, before, fallback, pending.kind === 'document' ? [] : sources, { allowRewrite: allowsRewrite(pending.taskTitle), nodeEsm, strict: this._strictReview() });
      if (revFb.pass && !revFb.findings.some(f => f.level === 'block')) {
        pending.after = fallback;
        if (diffKey !== `pending-diff:${rel}`) { this._memory.delete('config', diffKey); }
        this._memory.set('config', `pending-diff:${rel}`, JSON.stringify(pending), { tags: ['diff', 'pending', ...(pending.taskId ? [pending.taskId] : [])] });
        await this._memory.save().catch(() => { });
        const suiteNote = (fallbackStack === 'node' || fallbackStack === 'typescript')
          ? `se generó una suite \`node:test\` mínima que importa \`${entry}\``
          : fallbackStack === 'java'
            ? 'se generó una suite `JUnit 5` mínima y autocontenida'
            : `se generó una suite de pruebas mínima para \`${fallbackStack}\``;
        this._post({ type: 'chat-chunk', content: `Auto-reparación determinista aplicada a \`${rel}\`: ${suiteNote}. Vuelve a pulsar "Revisar y aplicar" para escribirla.` });
        return 'repaired';
      }
    }
    // Last resort for test diffs: never leave a broken test diff looping —
    // discard it and keep board, pending counter and webview consistent.
    if (isTestDiff) {
      this._memory.delete('config', diffKey);
      this._memory.delete('config', `pending-diff:${rel}`);
      await this._memory.save().catch(() => { });
      try {
        const diff = unifiedDiff(rel, pending.before, pending.after);
        thoughtStream.fileChange(pending.taskId ?? `discard:${Date.now()}`, rel, 'discarded', diff.diff, diff.added, diff.removed);
      } catch { /* non-fatal if preview strings are unavailable */ }
      const remainingForTask = pending.taskId ? this._pendingDiffCountForTask(pending.taskId) : 0;
      const reason = 'el modelo no generó una prueba válida para este archivo; diff descartado para no bloquear el flujo';
      if (pending.taskId && remainingForTask === 0) {
        this._workedTasks?.delete(pending.taskId);
        try {
          this.specManager.setBoardStatus(pending.taskId, 'todo');
          await this._storeGateBlockers(pending.taskId, []);
          await this._sendSpec();
        } catch { /* el abort ya limpia el estado del webview */ }
        this._post({ type: 'task-work-abort', taskId: pending.taskId, title: pending.taskTitle ?? rel, reason });
      } else if (pending.taskId && remainingForTask > 0) {
        this._post({ type: 'task-work-review', taskId: pending.taskId, title: pending.taskTitle ?? rel, files: remainingForTask });
      } else {
        this._post({ type: 'task-work-abort', taskId: '', title: pending.taskTitle ?? rel, reason });
      }
      this._post({ type: 'chat-chunk', content: `(!) \`${rel}\` siguió bloqueado tras la auto-reparación; descarté el diff pendiente para que no quede en bucle. Vuelve a ejecutar la tarea para reintentarla.` });
      return 'discarded';
    }
    if (rev2 && !rev2.pass) {
      this._post({ type: 'chat-chunk', content: `(!) La auto-reparación de \`${rel}\` sigue sin pasar la revisión; el diff original se conserva.` });
    }
    return 'failed';
  }

  /** First runnable src entrypoint for the deterministic test fallback. */
  private async _detectSrcEntry(): Promise<string> {
    for (const name of ['index.js', 'app.js', 'server.js', 'main.js']) {
      try {
        const r = await this.mcpManager.executeTool('filesystem', 'file_exists', { path: `src/${name}` }) as { exists: boolean };
        if (r.exists) { return `src/${name}`; }
      } catch { /* sigue con el siguiente candidato */ }
    }
    return 'src/index.js';
  }

  private async _fixBuildErrors(
    provider: AIProvider,
    modelName: string,
    taskContext: string,
    candidateFiles: string[],
    errorOutput: string
  ): Promise<string[]> {
    const { readFile, writeFile } = await import('fs/promises');
    const { existsSync } = await import('fs');
    const fixed: string[] = [];
    const langOf = (fp: string) => (({
      ts: 'TypeScript', tsx: 'TSX', js: 'JavaScript',
      jsx: 'JSX', java: 'Java', py: 'Python', go: 'Go', rs: 'Rust',
      kt: 'Kotlin', cs: 'C#'
    } as Record<string, string>)[fp.split('.').pop()?.toLowerCase() ?? ''] ?? 'code');

    const targets = candidateFiles
      .filter(fp => errorOutput.includes(nodePath.basename(fp)) || errorOutput.includes(fp));
    const toFix = (targets.length > 0 ? targets : candidateFiles).slice(0, 4);

    for (const fp of toFix) {
      if (!isUsableRoot(this.workspaceRoot) && !nodePath.isAbsolute(fp)) { continue; }
      const abs = nodePath.isAbsolute(fp) ? fp : nodePath.join(this.workspaceRoot, fp);
      if (!existsSync(abs)) { continue; }
      const currentCode = await readFile(abs, 'utf-8').catch(() => null);
      if (!currentCode) { continue; }

      const relevantErrors = errorOutput.split('\n')
        .filter(l => l.includes(nodePath.basename(fp)) || /\berror\b/i.test(l))
        .slice(0, 25).join('\n') || errorOutput.slice(0, 800);

      const fixPrompt =
        `Fix all build/compile errors in this ${langOf(fp)} file.\n` +
        `File: ${fp}\nContext: ${taskContext.slice(0, 200)}\n\n` +
        `BUILD ERRORS:\n${relevantErrors}\n\n` +
        `CURRENT CODE:\n${currentCode}\n\n` +
        `Output ONLY the corrected source code. No fences. No explanations.`;

      try {
        const code = await generateCode(provider, fixPrompt, fp, taskContext, langOf(fp), { maxTokens: this._codegenTokens(provider) }, modelName);
        if (code.length <= 30) { continue; }
        // A repair that changes nothing is not a repair: skip the write and the audit noise.
        if (code.trim() === currentCode.trim()) { continue; }
        // Guardrails: a repair write must be complete, path-safe, secret-free and
        // non-destructive — same bar as a reviewed diff, minus the scope check
        // (the file was already vetted when it entered the candidate list).
        const rel = nodePath.isAbsolute(fp) ? nodePath.relative(this.workspaceRoot, fp) : fp;
        const relPosix = rel.replace(/\\/g, '/');
        const pathGuard = guardWrite(relPosix);
        const reject = (reason: string) => {
          this._post({ type: 'chat-chunk', content: `\n(!)  Reparación descartada en \`${relPosix}\`: ${reason}` });
          logDecision(this.mcpManager, `repair-denied:${relPosix}`, {
            route: 'code', lane: 'build', confidence: 1, reasons: [reason], needsConfirm: false, chip: 'reparación',
          }, {}).catch(() => { });
        };
        if (pathGuard.verdict === 'deny') { reject(pathGuard.reason); continue; }
        if (isLikelyTruncated(code, fp)) { reject('salida truncada (llaves/paréntesis sin cerrar)'); continue; }
        const repairReview = reviewDiff(relPosix, currentCode, code, [], { nodeEsm: await this._isNodeEsmProject(), strict: this._strictReview() });
        if (!repairReview.pass) {
          reject(repairReview.findings.filter(f => f.level === 'block').map(f => `${f.rule}: ${f.detail}`).join('; '));
          continue;
        }
        await writeFile(abs, code, 'utf-8');
        await this._formatGeneratedFile(abs);
        fixed.push(fp);
        const repairDiff = unifiedDiff(relPosix, currentCode, code);
        thoughtStream.fileChange(`repair:${taskContext.slice(0, 40)}`, relPosix, 'applied', repairDiff.diff, repairDiff.added, repairDiff.removed);
        logDecision(this.mcpManager, `repair-applied:${relPosix}`, {
          route: 'code', lane: 'build', confidence: 1, reasons: ['auto-repair tras build/test fallido'], needsConfirm: false, chip: 'reparación',
        }, {}).catch(() => { });
      } catch { /* skip — leave file as-is */ }
    }
    return fixed;
  }

  private async _runBuildAndTests(
    taskId: string,
    writtenFiles: string[],
    commands: PlatformContract['commands']
  ): Promise<QualityEvidence> {
    const cmds = { build: commands.build.trim(), test: commands.test.trim() };
    let build: QualityCheck = {
      status: 'not-run',
      detail: cmds.build ? 'pendiente' : 'el contrato no define build',
      ...(cmds.build ? { command: cmds.build } : {}),
    };
    let tests: QualityCheck = {
      status: 'not-run',
      detail: cmds.test ? 'pendiente' : 'el contrato no define tests',
      ...(cmds.test ? { command: cmds.test } : {}),
    };

    // ── Build ──────────────────────────────────────────────────────────────────
    if (cmds.build) {
      this._post({ type: 'chat-chunk', content: `\n\n*Build: \`${cmds.build}\`...*` });
      const res = await this._runCommand(cmds.build, BUILD_TIMEOUT_MS);
      build = {
        command: cmds.build,
        status: res.success ? 'passed' : 'failed',
        ...(!res.success ? { detail: res.timedOut ? `tiempo agotado tras ${BUILD_TIMEOUT_MS / 1000}s` : (res.output.slice(-500) || 'exit code no-cero') } : {}),
      };

      this._post({
        type: 'chat-chunk',
        content: res.success
          ? `\n  build OK`
          : `\n  build fallo; no se modifica codigo automaticamente:\n\`\`\`\n${res.output.slice(-1500)}\n\`\`\``,
      });
    }

    // ── Tests ──────────────────────────────────────────────────────────────────
    if (cmds.test) {
      this._post({ type: 'chat-chunk', content: `\n\n*Tests: \`${cmds.test}\`...*` });
      const res = await this._runCommand(cmds.test, TEST_TIMEOUT_MS);
      const emptySuite = res.success && zeroTestsRan(res.output);
      tests = {
        command: cmds.test,
        status: res.success && !emptySuite ? 'passed' : 'failed',
        ...((!res.success || emptySuite) ? { detail: emptySuite ? '0 tests ejecutados: añade casos con node:test' : (res.timedOut ? `tiempo agotado tras ${TEST_TIMEOUT_MS / 1000}s` : (res.output.slice(-500) || 'exit code no-cero')) } : {}),
      };
      this._post({
        type: 'chat-chunk',
        content: res.success && !emptySuite
          ? `\n  all tests pass`
          : `\n  tests fallaron; se requiere un nuevo diff revisable:\n\`\`\`\n${(emptySuite ? '0 tests ejecutados: la suite no contiene casos test()/it() que importen de src/.' : res.output.slice(-1500))}\n\`\`\``,
      });
    }

    return {
      version: 1,
      taskId,
      files: [...writtenFiles],
      build,
      tests,
      recordedAt: new Date().toISOString(),
    };
  }

  /**
   * Greenfield rescue: after apply the manifest may exist on disk.  When the
   * stored contract is missing/unverified but the fingerprint knows a package
   * manager, run `onboard` once so build/test commands become verifiable without
   * asking the user for manual commands.  Returns the freshest contract.
   */
  private async _ensureVerifiedContract(fingerprint: WorkspaceFingerprint): Promise<PlatformContract | null> {
    let contract: PlatformContract | null = null;
    try { contract = await readPlatformContract(this.mcpManager, fingerprint); } catch { /* gate explica */ }
    if (contract && isPlatformContractVerified(contract)) { return contract; }
    if (fingerprint.pkgManager === 'unknown') { return contract; }
    try {
      const report = await onboard(this.mcpManager, this.git, undefined, this.workspaceRoot);
      this._fingerprinter.invalidate();
      if (report.verified) { await this._clearContractBlockers(true); }
      const fresh = await this._fingerprinter.fingerprint();
      try { contract = await readPlatformContract(this.mcpManager, fresh); } catch { contract = null; }
    } catch { /* sin onboard: el gate reporta el blocker */ }
    return contract;
  }

  /**
   * Build+test evidence with one bounded repair pass: when a check fails and a
   * provider is available, `_fixBuildErrors` rewrites the offending files once
   * and the checks re-run.  The last run is the evidence of record.
   */
  private async _runBuildAndTestsWithRepair(
    taskId: string,
    writtenFiles: string[],
    commands: PlatformContract['commands'],
    taskContext = ''
  ): Promise<QualityEvidence> {
    const evidence = await this._runBuildAndTests(taskId, writtenFiles, commands);
    const failed = evidence.build.status === 'failed' || evidence.tests.status === 'failed';
    const provider = this.aiManager.getActive();
    if (!failed || !provider) { return evidence; }

    const errorOutput = [evidence.build.detail, evidence.tests.detail].filter(Boolean).join('\n');
    let candidates = writtenFiles;
    if (candidates.length === 0) {
      try {
        const matches = await vscode.workspace.findFiles(
          `**/*.{${SOURCE_CODE_EXTENSIONS.join(',')}}`,
          '**/{node_modules,vendor,dist,build,.git,.venv,venv,__pycache__,target,coverage,out,.next,bin,obj}/**',
          60
        );
        candidates = matches.map(u => nodePath.relative(this.workspaceRoot, u.fsPath).replace(/\\/g, '/'));
      } catch { candidates = []; }
      candidates = candidates.filter(f => errorOutput.includes(nodePath.basename(f)));
    }
    const fixed = await this._fixBuildErrors(provider, provider.modelName, taskContext || `Task ${taskId}`, candidates, errorOutput);
    if (fixed.length === 0) { return evidence; }
    this._post({ type: 'chat-chunk', content: `\n\n_Reparación aplicada en ${fixed.map(f => `\`${f}\``).join(', ')} — repitiendo build y tests..._` });
    return this._runBuildAndTests(taskId, [...new Set([...writtenFiles, ...fixed])], commands);
  }

  private _waitForDiagnostics(uri: vscode.Uri, timeoutMs = 5000): Promise<vscode.Diagnostic[]> {
    // Fast path: language server may have already computed diagnostics synchronously
    const immediate = vscode.languages.getDiagnostics(uri);
    if (immediate.length > 0) { return Promise.resolve(immediate); }

    return new Promise(resolve => {
      let done = false;
      const finish = (delay = 0) => {
        if (done) { return; }
        done = true;
        clearTimeout(fallback);
        disposable.dispose();
        setTimeout(() => resolve(vscode.languages.getDiagnostics(uri)), delay);
      };

      const fallback = setTimeout(() => finish(), timeoutMs);

      const disposable = vscode.languages.onDidChangeDiagnostics(e => {
        if (e.uris.some(u => u.toString() === uri.toString())) {
          finish(300); // small extra wait for final diagnostic batch
        }
      });

      // Secondary check: catch diagnostics that arrived between initial check and listener setup
      setTimeout(() => {
        if (!done && vscode.languages.getDiagnostics(uri).length > 0) { finish(); }
      }, 600);
    });
  }

  private async _validateAndFixFile(
    abs: string,
    language: string,
    provider: AIProvider,
    modelName: string,
    filePath: string,
    taskContext: string
  ): Promise<void> {
    const uri = vscode.Uri.file(abs);
    const { readFile, writeFile } = await import('fs/promises');

    for (let attempt = 0; attempt < 2; attempt++) {
      const diagnostics = await this._waitForDiagnostics(uri, attempt === 0 ? 8000 : 5000);
      const errors = diagnostics.filter(d => d.severity === vscode.DiagnosticSeverity.Error);
      if (errors.length === 0) { break; }

      const currentCode = await readFile(abs, 'utf-8');
      const errorList = errors
        .slice(0, 15)
        .map(e => `  L${e.range.start.line + 1} [${e.source ?? 'error'}]: ${e.message}`)
        .join('\n');

      this._post({ type: 'chat-chunk', content: `\n  fixing ${errors.length} error(s) in \`${filePath}\`...` });

      const fixPrompt =
        `Fix ALL compilation errors listed below in this ${language} file.\n` +
        `File: ${filePath}\n` +
        `Context: ${taskContext.slice(0, 200)}\n\n` +
        `ERRORS:\n${errorList}\n\n` +
        `CURRENT CODE:\n${currentCode}\n\n` +
        `Output ONLY the corrected source code. No fences, no explanations.`;

      try {
        const fixed = await generateCode(provider, fixPrompt, filePath, taskContext, language, { maxTokens: this._codegenTokens(provider) }, modelName);
        if (fixed.length > 30) {
          await writeFile(abs, fixed, 'utf-8');
          await this._formatGeneratedFile(abs);
        }
      } catch { break; }
    }

    // Quality report: remaining errors + warnings from SonarLint/ESLint/language servers
    const finalDiags = vscode.languages.getDiagnostics(uri);
    const finalErrors = finalDiags.filter(d => d.severity === vscode.DiagnosticSeverity.Error);
    const warnings = finalDiags.filter(d => d.severity === vscode.DiagnosticSeverity.Warning);

    if (finalErrors.length > 0) {
      const lines = finalErrors.slice(0, 5)
        .map(e => `    · L${e.range.start.line + 1}: ${e.message.slice(0, 90)}`)
        .join('\n');
      this._post({ type: 'chat-chunk', content: `\n  errors remain in \`${filePath}\` — manual review:\n${lines}` });
    }
    if (warnings.length > 0 && warnings.length <= 20) {
      const lines = warnings.slice(0, 4)
        .map(w => `    · L${w.range.start.line + 1} [${w.source ?? 'warn'}]: ${w.message.slice(0, 80)}`)
        .join('\n');
      this._post({ type: 'chat-chunk', content: `\n  ${warnings.length} warning(s) in \`${filePath}\`:\n${lines}` });
    }
  }

  private async _formatGeneratedFile(absPath: string): Promise<void> {
    try {
      const uri = vscode.Uri.file(absPath);
      const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
        'vscode.executeFormatDocumentProvider',
        uri,
        { insertSpaces: true, tabSize: 2 }
      );
      if (!edits || edits.length === 0) { return; }
      const doc = await vscode.workspace.openTextDocument(uri);
      const wsEdit = new vscode.WorkspaceEdit();
      wsEdit.set(uri, edits);
      await vscode.workspace.applyEdit(wsEdit);
      await doc.save();
    } catch {
      // No formatter available for this language — skip silently
    }
  }

  private async _startTaskWork(task: SpecTask, correction?: string): Promise<void> {
    this._workedTasks.add(task.id);
    const provider = this.aiManager.getActive();
    if (!provider) {
      this._post({ type: 'task-work-error', taskId: task.id, error: 'No hay proveedor AI disponible.' });
      return;
    }

    // Fix EROFS: Build termina escribiendo -> preflight antes de gastar tokens.
    const buildGuard = this._preflightWrite();
    if (buildGuard) {
      this._post({ type: 'chat-chunk', content: buildGuard });
      this._post({ type: 'task-work-error', taskId: task.id, error: 'Sin carpeta de trabajo escribible — modo chat.' });
      return;
    }

    this._post({ type: 'task-work-started', taskId: task.id, title: task.title });

    const specData = await this.specManager.load();
    const epicContext = this._epicExcerpt(specData.markdown, task.epicTitle);
    const tree = await this._workspaceTree();
    let pathFingerprint: WorkspaceFingerprint | null = null;
    try { pathFingerprint = await this._fingerprinter.fingerprint(); } catch { /* root-relative paths remain valid */ }
    const pathRule = sourceRule(pathFingerprint);
    const treeSection = tree ? `Project structure:\n${tree}\n\n` : '';
    const header = correction ? `**Correction:** ${task.title}` : `**> Implementando:** ${task.title}`;

    // Stack context for generated files (README/docs especially): a 1.5B model
    // invents a stack otherwise.  Built once from fingerprint + platform contract.
    let stackSection = '';
    let taskStack: TaskStackKey | null = null;
    try {
      const contract = pathFingerprint ? await readPlatformContract(this.mcpManager, pathFingerprint) : null;
      taskStack = detectTaskStack(
        contract?.stack,
        specData.markdown.slice(0, 4000),
        pathFingerprint?.frameworks.join(' '),
        pathFingerprint?.languages.map(l => l.name).join(' '),
        pathFingerprint?.pkgManager === 'unknown' ? null : pathFingerprint?.pkgManager,
      );
      const projectTitle = (specData.markdown.match(/^#\s+Spec:\s*(.+)$/m)?.[1] ?? '').trim();
      const stackLabel = pathFingerprint?.frameworks?.[0] ?? contract?.stack ?? '';
      const cmds = contract?.commands;
      const parts = [
        projectTitle && `Project: ${projectTitle}`,
        stackLabel && `Stack: ${stackLabel}`,
        cmds && `build: \`${cmds.build}\``,
        cmds && `test: \`${cmds.test}\``,
      ].filter(Boolean);
      if (parts.length) { stackSection = `Project context: ${parts.join(' · ')}\n`; }
    } catch { /* prompts siguen sin stack */ }
    // Node greenfield with empty deps must forbid require()/external packages —
    // a 1.5B model emits `require('uuid')` otherwise (farmacia-live-6).
    let nodeZeroDeps = false;
    if (taskStack === 'node' || taskStack === 'typescript') {
      try {
        const pkgRes = await this.mcpManager.executeTool('filesystem', 'read_file', { path: 'package.json' }) as { content?: string };
        const pkg = JSON.parse(pkgRes?.content ?? '{}') as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
        nodeZeroDeps = !Object.keys(pkg.dependencies ?? {}).length && !Object.keys(pkg.devDependencies ?? {}).length;
      } catch {
        nodeZeroDeps = true;   // no manifest yet: greenfield node ⇒ zero deps by construction
      }
    }
    const lockStack = isSmallModel(provider.modelName);
    const stackRule = lockStack ? stackConstraintPrompt(taskStack, { nodeZeroDeps }) : '';
    const exportsSection = await this._exportedSymbolsSection().catch(() => '');

    try {
      const activeModelName = provider.modelName;
      const smallModel = isSmallModel(activeModelName);
      const masterPrompt = await this._contextBuilder.getMasterPrompt(smallModel);

      // -- Phase 0a: Extract explicit paths from task title + epic context -------
      // Handles spec annotations like "archivo src/feature/Service.ts" or backtick refs.
      let filePaths = this._extractPathHints(`${task.title}\n${epicContext}`);
      // A task that names its target ("Crear package.json…", "src/index.js", test
      // intent) is planned deterministically — a 1.5B planner once answered
      // "src/index.js" for a package.json task and the manifest never existed.
      const forcedPaths = isSmallModel(provider.modelName) ? deterministicTaskPaths(task.title, taskStack) : [];
      if (forcedPaths.length > 0) { filePaths = forcedPaths; }

      // Mutating skills are not auto-run here: the inline path below is the single
      // transaction that guarantees preview -> approval -> apply -> quality gate.
      // Skills remain available explicitly from the Skills tab.

      // -- Build spec state context for prompts ---------------------------------
      const specState = !smallModel ? this._buildSpecStateContext(specData.tasks, task.id) : '';
      const specStateSection = specState ? `\nSpec state:\n${specState}\n\n` : '';

      // -- Phase 1: AI planning — skipped when explicit paths already found -----
      // Small models echo back "Task context:" labels verbatim, so we use a
      // minimal prompt that skips the epic context entirely for those models.
      let planModel = activeModelName;
      if (filePaths.length === 0) {
        const planPrompt = smallModel
          ? `Task: "${task.title}"\n` +
          (tree ? `Existing files:\n${tree}\n` : '') +
          `Source path rule: ${pathRule}\n` +
          (stackRule ? `${stackRule}\n` : '') +
          `Give ONE workspace-relative file path to create or modify. No placeholders. Output only the path, nothing else.`
          : `${correction ? 'Fix' : 'Implement'}: ${task.title}\n\n` +
          treeSection +
          `Task context:\n${epicContext}\n\n` +
          specStateSection +
          (correction ? `Problem to fix: ${correction}\n\n` : '') +
          (stackRule ? `${stackRule}\n\n` : '') +
          `List the relative file paths to create or modify (one per line).\n` +
          `If no path is specified, infer a reasonable workspace-relative path from the existing structure and source folders above. If none are evidenced, use the workspace root. Never use placeholders or invent src/.\n` +
          `Output ONLY the paths, no explanations, no markdown.`;

        const plan = await provider.chat(
          [{ role: 'user', content: planPrompt }],
          { systemPrompt: 'Software agent. You MUST output at least one file path. File paths only, one per line, no prose.', maxTokens: 150 }
        );
        planModel = plan.model;
        filePaths = this._parseFilePaths(plan.content);

        // Retry: if Phase 1 returned prose, ask once more with a minimal prompt.
        if (filePaths.length === 0) {
          const retryResp = await provider.chat(
            [{ role: 'user', content: `Task: "${task.title}"\nSource path rule: ${pathRule}\nGive ONE workspace-relative file path to create or modify. No placeholders. Only the path, nothing else.` }],
          { systemPrompt: 'Output only a single workspace-relative file path like: index.ts', maxTokens: 50 }
          );
          const retryPath = retryResp.content.trim().split('\n')[0].replace(/`/g, '').trim();
          if (/\.\w{1,6}$/.test(retryPath) && !/\s/.test(retryPath)) {
            filePaths = [retryPath];
            planModel = retryResp.model;
          }
        }
      }

      // Models often answer "/api/x.js" for "api/x.js": read it as workspace-relative instead of resolving it
      // against the filesystem root (the write was later refused as path traversal). Paths that escape are dropped.
      filePaths = filePaths.map(p => resolveSourceDirPlaceholder(p, pathFingerprint?.sourceDirs ?? []));
      const rejectedPaths = filePaths.filter(p => toWorkspaceRelative(p, this.workspaceRoot) === null);
      filePaths = [...new Set(filePaths.map(p => toWorkspaceRelative(p, this.workspaceRoot)).filter((p): p is string => p !== null))];
      // Language drift guard: a Node project must never get .java/.py files.  Foreign
      // code extensions are rewritten to the active stack's extension in place.
      if (taskStack && lockStack) {
        filePaths = filePaths.map(p => normalizeTaskPathForStack(p, taskStack));
      }
      if (rejectedPaths.length) {
        this._post({ type: 'chat-chunk', content: `\nRutas fuera del proyecto descartadas: ${rejectedPaths.map(p => `\`${p}\``).join(', ')}` });
      }

      this._post({ type: 'chat-chunk', content: `${header}\n\n**Plan:**\n${filePaths.length > 0 ? filePaths.join('\n') : '_Sin rutas detectadas_'}` });

      // -- Phase 2: Generate reviewable changes (no workspace writes) -----------
      const written: string[] = [];
      let discardReason = 'ningún diff sobrevivió a la revisión';

      // Spec file path for protection check
      const specAbsPath = nodePath.resolve(this.specManager.specPath);

      for (const filePath of filePaths.slice(0, 6)) {
        // Never let the AI overwrite spec.md - that would wipe all tasks
        const fileAbsPath = nodePath.isAbsolute(filePath)
          ? nodePath.resolve(filePath)
          : nodePath.resolve(this.workspaceRoot, filePath);
        if (fileAbsPath === specAbsPath) {
          this._post({ type: 'chat-chunk', content: `\n(!)  Skipping \`${filePath}\` - spec file is protected from AI writes.` });
          continue;
        }

        this._post({ type: 'chat-chunk', content: `\n\n*Generando \`${filePath}\`...*` });

        const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
        const langMap: Record<string, string> = {
          ts: 'TypeScript', tsx: 'TSX', js: 'JavaScript', jsx: 'JSX',
          py: 'Python', html: 'HTML', css: 'CSS', json: 'JSON',
          md: 'Markdown', go: 'Go', rs: 'Rust', java: 'Java'
        };
        const language = langMap[ext] ?? ext.toUpperCase();
        const description =
          (correction ? `Fix: ${correction} - ` : '') +
          `${task.title}. Context: ${epicContext.slice(0, 300)}`;

        const rel = nodePath.isAbsolute(filePath) ? nodePath.relative(this.workspaceRoot, filePath) : filePath;
        let before = '';
        try {
          const cur = await this.mcpManager.executeTool('filesystem', 'read_file', { path: rel, full: true }) as { content: string };
          before = cur.content;
        } catch { before = ''; }

        // A task whose MAIN objective is writing tests targets a dedicated test
        // file — but never a manifest, README or config (guarded inside the helper).
        const relPosix = rel.replace(/\\/g, '/');
        let targetRel = rel;
        if (shouldRedirectToTestFile(task.title, relPosix)) {
          const m = relPosix.match(/^(.*)\.([A-Za-z0-9]+)$/);
          if (m) {
            targetRel = m[2].toLowerCase() === 'java'
              ? (relPosix.includes('src/main/java/')
                ? relPosix.replace('src/main/java/', 'src/test/java/').replace(/\.java$/i, 'Test.java')
                : `src/test/java/${nodePath.basename(m[1])}Test.java`)
              : `tests/${nodePath.basename(m[1])}.test.${m[2]}`;
            before = '';
            try {
              const cur = await this.mcpManager.executeTool('filesystem', 'read_file', { path: targetRel, full: true }) as { content: string };
              before = cur.content;
            } catch { before = ''; }
          }
        }

        // Existing content goes into the prompt (small models included) so the model
        // edits instead of blindly regenerating — the main cause of destructive rewrites.
        const contextLimit = smallModel ? 2500 : 120_000;
        if (before.length > contextLimit) {
          this._post({ type: 'chat-chunk', content: `\n(!)  \`${targetRel}\` es demasiado grande para reescribirlo completo con este modelo; se omite para no perder código.` });
          discardReason = `\`${targetRel}\` excede el contexto seguro del modelo`;
          continue;
        }
        const existingSection = before.trim() !== ''
          ? `\nCurrent content of ${targetRel} (PRESERVE existing functionality; output the COMPLETE updated file, modify as little as possible):\n\`\`\`${ext}\n${before}\n\`\`\`\n`
          : '';

        // Entrypoint files must be a real runnable server, not generic fs helpers —
        // otherwise `npm start` has nothing to boot (farmacia-live-7).
        const entryHint = smallModel && before.trim() === '' && /(^|\/)(?:index|main|app|server)\.[mc]?[jt]sx?$/i.test(targetRel) &&
          (taskStack === 'node' || taskStack === 'typescript')
          ? ' This is the project entrypoint: expose JSON endpoints for the domain with node:http (GET /health plus the domain GET/POST routes), start the server only when run directly (import.meta.url vs process.argv[1]), and keep it minimal.'
          : '';

        // Small models echo back prompt labels ("Spec context:", "## NOW GENERATE:") as code.
        // Use an ultra-minimal prompt that starts with a direct code instruction.
        const codePrompt = smallModel
          ? `Write ${language} source code for file: ${targetRel}\n` +
          `Purpose: ${task.title.slice(0, 120)}` +
          (correction ? `\nFix: ${correction}` : '') +
          (stackSection ? `\n${stackSection}` : '') +
          (stackRule ? `\n${stackRule}` : '') +
          (exportsSection ? `\n${exportsSection}` : '') +
          existingSection +
          `\nOutput ONLY the raw ${language} code. First line must be code, not prose.` +
          ` Write a minimal, complete module with at most 3 small exported functions (maximum 35 lines total). No demo data, no console.log examples, no comments. Ensure every { and ( is closed.` +
          // Test tasks on Node/TS get a compact node:test template: a 1.5B model
          // otherwise writes a dozen cases and truncates twice (farmacia-live-5).
          (isTestTaskTitle(task.title) && (taskStack === null || taskStack === 'node' || taskStack === 'typescript')
            ? ' Write at most 2 short unit tests (maximum 25 lines total) using node:test and node:assert/strict importing the exported functions from ../src/. No comments, no large mock objects.'
            : isTestTaskTitle(task.title) && taskStack === 'java'
              ? ' Write at most 2 short JUnit 5 @Test methods (maximum 30 lines total) using org.junit.jupiter.api.Test and org.junit.jupiter.api.Assertions. No System.out.println, no TODO, no comments.'
              : '') +
          entryHint +
          (before.trim() !== '' ? ' Output the COMPLETE updated file.' : '')
          : `${masterPrompt}\n\n` +
          `## NOW GENERATE:\n` +
          `File: ${targetRel}\n` +
          `Language: ${language}\n` +
          `Expected functional content: ${task.title}` +
          (correction ? `\nFix: ${correction}` : '') +
          `\nSpec context: ${epicContext.slice(0, 400)}` +
          (stackSection ? `\n\n${stackSection.trim()}` : '') +
          (stackRule ? `\n\n${stackRule}` : '') +
          (exportsSection ? `\n\n${exportsSection.trim()}` : '') +
          entryHint +
          existingSection +
          (specStateSection ? `\n\n${specStateSection.trim()}` : '');

        try {
          let content = await generateCode(provider, codePrompt, targetRel, description, language, { maxTokens: this._codegenTokens(provider) }, activeModelName);
          if (isLikelyTruncated(content, targetRel)) {
            this._post({ type: 'chat-chunk', content: `\n(!)  \`${targetRel}\` llegó truncado — reintentando pidiendo el archivo completo...` });
            const retryPrompt = `${codePrompt}\n\nWARNING: the previous answer was TRUNCATED mid-file (unbalanced braces, parens or strings). Output the COMPLETE file again — compact but with every block, brace, string and statement properly closed. Do not stop early.` +
              (smallModel ? ' Reduce scope to a minimal module of 20-30 lines with only the basic exports the task requires — shorter is better than truncated.' : '');
            content = await generateCode(provider, retryPrompt, targetRel, description, language, { maxTokens: this._codegenTokens(provider) }, activeModelName);
            if (isLikelyTruncated(content, targetRel)) {
              // Small model + NEW file truncated twice: a minimal compilable skeleton
              // keeps the pipeline unblocked (the diff still goes through review).
              if (smallModel && before.trim() === '') {
                content = skeletonCodeFor(task.title, targetRel, taskStack);
                this._post({ type: 'chat-chunk', content: `\n(!)  \`${targetRel}\` truncado dos veces — generando skeleton mínimo del stack para no bloquear el pipeline.` });
              } else {
                this._post({ type: 'chat-chunk', content: `\n(!)  \`${targetRel}\` sigue truncado tras el reintento — diff descartado para no proponer código roto.` });
                discardReason = `\`${targetRel}\` llegó truncado dos veces`;
                continue;
              }
            }
          }
          // Greenfield Node: whatever the model wrote for package.json, enforce the
          // ESM golden path so _isNodeEsmProject() is true from SPEC-001.
          if (/^package\.json$/i.test(targetRel) && nodeZeroDeps && smallModel && taskStack === 'node') {
            const normalizedPkg = normalizePackageJsonForNodeEsm(content);
            if (normalizedPkg) {
              content = normalizedPkg;
              this._post({ type: 'chat-chunk', content: `\n  package.json normalizado: "type": "module" + scripts start/build/test.` });
            }
          }
          // A +0/-0 diff is noise: the model echoed the file back.  Retry once asking
          // for the actual new functionality; if it still changes nothing, discard it
          // instead of asking the user to apply an empty diff.
          let fd = unifiedDiff(targetRel, before, content);
          // "No real change": identical modulo whitespace — a diff that only adds or
          // removes blank lines (+0/-1 of pure whitespace) is noise, not a change.
          const squashWs = (s: string) => s.replace(/\s+/g, '');
          const emptyDiff = (fd.added === 0 && fd.removed === 0) ||
            (before.trim() !== '' && squashWs(content) === squashWs(before));
          if (emptyDiff) {
            this._post({ type: 'chat-chunk', content: `\n(!)  \`${targetRel}\` no tendría cambios (+0/-0) — reintentando pidiendo la funcionalidad nueva...` });
            content = await generateCode(
              provider,
              `${codePrompt}\n\nThe file already exists with EXACTLY this content. Add the NEW functionality required by the task — do not repeat the existing code unchanged.`,
              targetRel, description, language, { maxTokens: this._codegenTokens(provider) }, activeModelName
            );
            if (isLikelyTruncated(content, targetRel)) {
              this._post({ type: 'chat-chunk', content: `\n(!)  \`${targetRel}\` llegó truncado en el reintento — diff descartado.` });
              discardReason = `\`${targetRel}\` llegó truncado en el reintento de diff vacío`;
              continue;
            }
            fd = unifiedDiff(targetRel, before, content);
            const stillEmpty = (fd.added === 0 && fd.removed === 0) ||
              (before.trim() !== '' && squashWs(content) === squashWs(before));
            if (stillEmpty) {
              this._post({ type: 'chat-chunk', content: `\n(!)  \`${targetRel}\` sigue sin cambios tras el reintento — diff vacío descartado.` });
              discardReason = `\`${targetRel}\` no produjo cambios reales`;
              continue;
            }
          }
          // Experto: diff-first (FABLE-5 B). No se escribe directo: se guarda pendiente
          // y se muestra el diff. `si aplicar` lo escribe con checkpoint.
          const v = guardWrite(targetRel);
          if (v.verdict === 'deny') {
            this._post({ type: 'chat-chunk', content: `\nBloqueado: ${v.reason}` });
            continue;
          }
          const pending: PendingChange = {
            before,
            after: content,
            taskId: task.id,
            taskTitle: task.title,
            epicTitle: task.epicTitle,
            language,
          };
          this._memory.set('config', `pending-diff:${targetRel}`, JSON.stringify(pending), { tags: ['diff', 'pending', task.id] });
          await this._memory.save().catch(() => { });
          written.push(targetRel);
          this._memory.extractFromCode(targetRel, content, language);
          thoughtStream.fileChange(task.id, targetRel, 'proposed', fd.diff, fd.added, fd.removed);
          const preview = fd.diff.split('\n').slice(0, 25).join('\n');
          this._post({ type: 'chat-chunk', content: `\n**Cambio propuesto en \`${targetRel}\` (+${fd.added}/-${fd.removed})**\n\`\`\`diff\n${preview}\n\`\`\`\nRevisa el diff en Cambios. Usa **Revisar y aplicar** para ejecutar las comprobaciones o **Descartar cambios** para rechazarlo.` });
        } catch (e) {
          this._post({ type: 'chat-chunk', content: `\n(!)  No se pudo escribir \`${filePath}\`: ${e}` });
        }
      }

      // The task named package.json but nothing produced it: without the manifest
      // the fingerprinter stays 'unknown' and the DoD gate can never verify.
      if (/\bpackage\.json\b/i.test(task.title) && !written.includes('package.json')) {
        let onDisk = false;
        try {
          await this.mcpManager.executeTool('filesystem', 'read_file', { path: 'package.json' });
          onDisk = true;
        } catch { /* absent */ }
        if (!onDisk) {
          this._post({ type: 'chat-chunk', content: `\n(!)  Advertencia: la tarea menciona \`package.json\` pero no se generó — sin manifiesto, \`onboard\` no detectará el gestor de paquetes y el DoD quedará bloqueado.` });
        }
      }

      if (written.length > 0) {
        this._post({ type: 'chat-chunk', content: `\n\n**Cambios pendientes (${written.length}); aún no se ha escrito nada:**\n${written.map(f => `- \`${f}\``).join('\n')}\n\nRevísalos en Cambios y usa **Revisar y aplicar** o **Descartar cambios**.` });

        // A generated change is not Done. Keep the task in review until the user
        // applies the exact preview and executable quality gates pass.
        this.specManager.setBoardStatus(task.id, 'in-progress');
        const taskRef = specData.tasks.find(t => t.id === task.id);
        if (taskRef) { taskRef.done = false; taskRef.status = 'in-progress'; }
        this._post({ type: 'spec-data', data: specData });
        this._post({ type: 'task-work-review', taskId: task.id, title: task.title, files: written.length });
        this._post({ type: 'chat-done', model: planModel });

      } else if (filePaths.length === 0) {
        this._post({ type: 'chat-chunk', content: `\n\n[info] El AI no identified archivos para crear. Usa el skill \`create-file\` o especifica la ruta en la tarea.` });
        this.specManager.setBoardStatus(task.id, 'todo');
        const taskRef = specData.tasks.find(t => t.id === task.id);
        if (taskRef) { taskRef.done = false; taskRef.status = 'todo'; }
        this._post({ type: 'spec-data', data: specData });
        this._post({ type: 'task-work-abort', taskId: task.id, title: task.title, reason: 'el planificador no propuso ninguna ruta' });
        this._post({ type: 'chat-done', model: planModel });
      } else {
        this._post({ type: 'chat-chunk', content: `\n\n(!)  No se pudieron escribir los archivos. Verifica que el workspace este abierto y sea accesible.` });
        // Every file was discarded (truncation, guard, error): nothing is pending,
        // so the card goes back to Todo and the "AI is building" banner clears.
        this._workedTasks.delete(task.id);
        this.specManager.setBoardStatus(task.id, 'todo');
        const taskRef = specData.tasks.find(t => t.id === task.id);
        if (taskRef) { taskRef.done = false; taskRef.status = 'todo'; }
        this._post({ type: 'spec-data', data: specData });
        this._post({ type: 'task-work-abort', taskId: task.id, title: task.title, reason: discardReason });
        this._post({ type: 'chat-done', model: planModel });
      }

    } catch (err) {
      // Experto: postmortem blameless + traza en decisions.jsonl (Cap.13 triaje).
      const msg = err instanceof Error ? err.message : String(err);
      let testCmd = 'npm test';
      try {
        const fprint = await this._fingerprinter.fingerprint();
        testCmd = (await loadOrBuild(this.mcpManager, fprint)).commands.test;
      } catch { /* default */ }
      const pm = classifyFailure(msg);
      this._post({ type: 'chat-chunk', content: `${postmortemMarkdown(task.title, pm, testCmd)}\n\n_Detalle: ${msg.slice(0, 300)}_` });
      logDecision(this.mcpManager, `postmortem:${task.id}`, { route: 'code', lane: 'build', confidence: 1, reasons: [`postmortem:${pm.kind}`, pm.cause], needsConfirm: false, chip: '🔬 postmortem' }, { checkpoint: `sdlc:implementacion` }).catch(() => { });
      this._trackDebt(`postmortem:${pm.kind}`).catch(() => { });
      this._post({
        type: 'task-work-error',
        taskId: task.id,
        error: msg
      });
      // chat-done clears the "AI is building… Watch progress" state in the webview;
      // without it an early failure leaves the banner stuck forever.
      this._post({ type: 'chat-done', model: provider.modelName });
    }
  }

  private async _handleTaskCorrection(taskId: string, correction: string): Promise<void> {
    const data = await this.specManager.load();
    const task = data.tasks.find(t => t.id === taskId);
    if (!task) { return; }
    this.specManager.setBoardStatus(taskId, 'in-progress');
    await this._sendSpec();
    await this._startTaskWork(task, correction);
  }

  // -- Skills -----------------------------------------------------------------

  private async _handleRunSkill(skillId: string, params: Record<string, unknown>): Promise<void> {
    const provider = this.aiManager.getActive();
    if (!provider) {
      this._post({ type: 'skill-result', success: false, errors: ['No hay proveedor AI disponible.'] });
      return;
    }
    // Fix EROFS: los skills escriben en el workspace -> preflight antes de gastar tokens.
    const guard = this._preflightWrite();
    if (guard) {
      this._post({ type: 'chat-chunk', content: guard });
      this._post({ type: 'skill-result', success: false, errors: ['Sin carpeta de trabajo escribible — modo chat.'] });
      return;
    }

    // Auto-fill 'path' from active editor when not provided
    const resolved = { ...params };
    if (!resolved.path && PATH_SKILLS.has(skillId)) {
      const editor = vscode.window.activeTextEditor;
      if (editor) {
        resolved.path = nodePath.relative(this.workspaceRoot, editor.document.uri.fsPath);
      } else {
        this._post({ type: 'skill-needs-path', skillId, needsDesc: skillId === 'create-file' });
        return;
      }
    }
    if (!resolved.specPath && SPEC_SKILLS.has(skillId)) {
      this._post({ type: 'skill-needs-path', skillId, needsDesc: false, needsSpecPath: true });
      return;
    }
    if (!resolved.goal && GOAL_SKILLS.has(skillId)) {
      this._post({ type: 'skill-needs-goal', skillId });
      return;
    }

    const ctx: SkillContext = {
      ai: provider,
      mcp: this.mcpManager,
      workspace: this.workspaceRoot,
      parameters: resolved
    };
    const result = await this.skillRegistry.execute(skillId, ctx);
    this._post({
      type: 'skill-result',
      success: result.success,
      output: result.output,
      errors: result.errors
    });
  }

  // -- Spec regeneration ------------------------------------------------------

  // Canonical format template injected into every spec-generation prompt so the model
  // knows exactly what structure is required and doesn't invent RNF_XX / #### styles.
  // Paths are stack-aware examples, never a reason to scaffold a different project.
  private _specFormatTemplate(fp: WorkspaceFingerprint | null, kind: WorkspaceKind = workspaceKind(fp), layout: SourceLayout | null = null, request = ''): string {
    const h = specPathHints(fp);
    // The real package root beats the generic example: a small model copies the example verbatim.
    const domainPath = layout ? `${layout.mainRoot}/domain` : h.component;
    const infraPath = layout ? `${layout.mainRoot}/infrastructure` : h.endpoint;
    const testPath = layout?.testRoot ?? h.test;
    if (kind === 'greenfield') {
      // Empty workspace: the first epic is the project base. The template names the requested
      // domain and a concrete stack+manifest, so even a verbatim copy lands a usable spec —
      // and validateSpec rejects it anyway when the model adds nothing of its own.
      const plan = greenfieldStackPlan(request);
      const domain = greenfieldSubject(request);
      const scaffold = plan.scaffold.length ? ` y la estructura base (${plan.scaffold.join(', ')})` : '';
      const codeExt = plan.entry.split('.').pop() ?? 'js';
      return (
        `## Epic: Base del proyecto — ${domain}\n` +
        `- [ ] Crear ${plan.manifest} con comandos "build" (\`${plan.build}\`) y "test" (\`${plan.test}\`) ejecutables${scaffold}\n` +
        `- [ ] Crear el módulo principal mínimo en ${plan.entry} para ${domain} con las funciones base exportadas (máximo 35 líneas)\n` +
        `- [ ] Crear el módulo de dominio inicial en ${plan.sourceDir}/services/domain.${codeExt} para ${domain} (máximo 35 líneas)\n` +
        `- [ ] Redactar el README con el objetivo, el stack y cómo ejecutar build y tests\n\n` +
        `## Epic: Funcionalidad principal — ${domain}\n` +
        `- [ ] Modelar las entidades y reglas de ${domain} en ${plan.sourceDir}\n` +
        `- [ ] Implementar el primer flujo completo de ${domain} en ${plan.sourceDir}/services/workflow.${codeExt}\n` +
        `- [ ] Validar entradas y manejar errores del flujo principal en ${plan.sourceDir}/services/validation.${codeExt}\n\n` +
        `## Epic: Calidad y entrega\n` +
        `- [ ] Cubrir el flujo principal con pruebas automatizadas en ${plan.testDir}\n` +
        `- [ ] Ejecutar build y tests, corregir lo que falle y documentar el uso local\n`
      );
    }
    return (
      `## Epic: [resultado solicitado]\n` +
      `- [ ] Implementar el cambio de dominio en una ruta real como ${domainPath}\n` +
      `- [ ] Adaptar la capa necesaria en una ruta real como ${infraPath}\n` +
      `- [ ] Cubrir el cambio con una prueba en una ruta real como ${testPath}\n\n` +
      `## Epic: [validación del cambio]\n` +
      `- [ ] Ejecutar la comprobación de build y pruebas propia del repositorio\n`
    );
  }

  /** Compact, factual context that keeps even a small local model grounded. */
  private _specWorkspaceContext(fp: WorkspaceFingerprint | null, kind: WorkspaceKind = workspaceKind(fp), layout: SourceLayout | null = null, request = ''): string {
    if (!fp) {
      return 'No se pudo leer el workspace. No inventes un stack ni inicialices un proyecto nuevo; limita el spec a la solicitud del usuario.';
    }
    if (kind === 'greenfield') {
      const plan = greenfieldStackPlan(request);
      return [
        'WORKSPACE NUEVO — no hay código fuente ni manifiestos de build detectados.',
        `- Stack objetivo: ${plan.label}. La primera tarea crea ${plan.manifest} con "build" → \`${plan.build}\` y "test" → \`${plan.test}\` (ejecutables sin dependencias externas pesadas).`,
        '- Es válido proponer la estructura inicial del proyecto y elegir un stack coherente con la solicitud.',
        '- Si la solicitud nombra un lenguaje o framework, úsalo; si no, elige el stack objetivo y dilo en la primera tarea.',
        '- Todas las tareas deben nombrar el dominio concreto de la solicitud; nada de títulos genéricos.'
      ].join('\n');
    }
    const languages = fp.languages.map(language => `${language.name} (${language.pct}%)`).join(', ') || 'sin archivos fuente detectados';
    const frameworks = fp.frameworks.join(', ') || 'sin framework detectado';
    const sources = fp.sourceDirs.join(', ') || 'sin carpetas fuente detectadas';
    const entries = fp.entryPoints.join(', ') || 'sin entry point detectado';
    return [
      'REPOSITORIO EXISTENTE — analiza y modifica este proyecto; no crees un proyecto desde cero.',
      `- Build/gestor: ${fp.pkgManager}`,
      `- Lenguajes detectados: ${languages}`,
      `- Frameworks detectados: ${frameworks}`,
      `- Rutas fuente detectadas: ${sources}`,
      `- Manifiestos/entradas: ${entries}`,
      ...(layout ? [`- Paquete raíz real: ${layout.mainRoot}${layout.testRoot ? ` · pruebas: ${layout.testRoot}` : ''} (los destinos de los cambios van dentro de estas rutas; no uses nombres de ejemplo)`] : []),
      '- Conserva el lenguaje, build, framework y contratos actuales. No propongas scaffold, migración de lenguaje ni dependencias que no sean necesarias para la solicitud.'
    ].join('\n');
  }

  private _isArchitectureRequest(context: string): boolean {
    return /clean\s+architecture|arquitectura\s+limpia|hexagonal|ports?\s+and\s+adapters|puertos?\s+y\s+adaptadores/i.test(context);
  }

  private _specScopeRule(context: string, kind: WorkspaceKind = 'existing'): string {
    if (this._isArchitectureRequest(context)) {
      return 'La solicitud es una reestructuración arquitectónica de un repositorio existente: propone inventario, destino de las capas, migración gradual, actualización de imports y pruebas. No crees un proyecto Maven/Spring Boot nuevo ni inventes endpoints, entidades o funcionalidades ajenas a la solicitud.';
    }
    if (!context.trim()) {
      // "Regenerate" without a description: derive the epics from the repository, do not invent a product.
      return kind === 'greenfield'
        ? 'No hay solicitud explícita ni código: propone la base mínima de un proyecto (estructura, build, pruebas, README) sin inventar funcionalidades de negocio.'
        : 'No hay solicitud explícita: deriva las épicas de la evidencia del repositorio (módulos existentes, pruebas faltantes, deuda técnica visible y siguientes pasos naturales) sin inventar funcionalidades nuevas.';
    }
    if (kind === 'greenfield') {
      return 'Cubre lo que pide la solicitud empezando por el esqueleto mínimo del proyecto; no agregues autenticación, base de datos ni integraciones que la solicitud no mencione.';
    }
    return 'Propón sólo cambios necesarios para la solicitud; no añadas una API, autenticación, una base de datos ni funcionalidades de ejemplo si el usuario no las pidió.';
  }

  private _buildSpecPrompt(context: string, small: boolean, fp: WorkspaceFingerprint | null = null, kind: WorkspaceKind = workspaceKind(fp), layout: SourceLayout | null = null): string {
    const ctxSlice = context.slice(0, 1000);
    const template = this._specFormatTemplate(fp, kind, layout, context);
    const rule = sourceRule(fp);
    const workspace = this._specWorkspaceContext(fp, kind, layout, context);
    const scope = this._specScopeRule(context, kind);
    if (small) {
      return context
        ? `Write a spec.md for this user request: ${ctxSlice}\n\n` +
        `VERIFIED WORKSPACE CONTEXT:\n${workspace}\n\n` +
        `EXACT FORMAT (copy this structure):\n${template}\n` +
        `Rules:\n` +
        `- Use ## for epic headings ONLY (no ####, no RNF_XX, no numbered sections)\n` +
        `- Each task line MUST start with "- [ ] " followed by a concrete file or action\n` +
        `- ${scope}\n` +
        `- ${rule}\n` +
        `- Write 3 epics with 3 tasks each\n` +
        `- Output ONLY the spec.md content`
        : `Write a spec.md for the ${kind === 'greenfield' ? 'new' : 'existing'} software project.\n\nVERIFIED WORKSPACE CONTEXT:\n${workspace}\n\n` +
        `EXACT FORMAT:\n${template}\n` +
        `Rules:\n- ${rule}\n` +
        `- ${scope}\n` +
        `Write 3 project-relevant epics with 3 tasks each.\n` +
        `Output ONLY the spec.md content.`;
    }
    return context
      ? `Genera un spec.md para implementar: ${ctxSlice}\n\n` +
      `CONTEXTO VERIFICADO DEL WORKSPACE:\n${workspace}\n\n` +
      `FORMATO EXACTO OBLIGATORIO — copia esta estructura:\n${template}\n` +
      `Reglas estrictas:\n` +
      `- Encabezados de épica SOLO con ## (prohibido ####, RNF_XX, numeración)\n` +
      `- Cada tarea DEBE empezar con "- [ ] " seguido de un archivo o acción concreta implementable\n` +
      `- ${scope}\n` +
      `- ${rule}\n` +
      `- Mínimo 3 épicas con 3-5 tareas cada una\n` +
      `- Escribe ÚNICAMENTE el contenido del spec.md, sin texto adicional`
      : `Genera un spec.md inicial para este proyecto de software ${kind === 'greenfield' ? 'nuevo' : 'existente'}.\n\nCONTEXTO VERIFICADO DEL WORKSPACE:\n${workspace}\n\n` +
      `FORMATO EXACTO:\n${template}\n` +
      `Reglas:\n- ${rule}\n` +
      `- ${scope}\n` +
      `Usa 3-4 épicas relevantes para la evidencia del workspace.\n` +
      `3-4 tareas por épica. Solo el contenido del spec.md.`;
  }

  private _buildSpecRetryPrompt(context: string, fp: WorkspaceFingerprint | null, kind: WorkspaceKind = workspaceKind(fp), problems: string[] = [], layout: SourceLayout | null = null): string {
    const why = problems.length ? `Motivo: ${problems.join('; ')}.\n` : '';
    return `El borrador anterior no es un spec válido. ${why}Regenera el spec.md desde cero para: ${context.slice(0, 1000) || 'la solicitud actual'}\n\n` +
      `CONTEXTO VERIFICADO DEL WORKSPACE:\n${this._specWorkspaceContext(fp, kind, layout, context)}\n\n` +
      `FORMATO OBLIGATORIO:\n${this._specFormatTemplate(fp, kind, layout, context)}\n` +
      `Reglas:\n` +
      `- ${this._specScopeRule(context, kind)}\n` +
      `- ${sourceRule(fp)}\n` +
      `- Usa ## para 3 épicas y 3 tareas concretas por épica.\n` +
      `- No copies los nombres de ejemplo literalmente; adáptalos a la solicitud y al repositorio.\n` +
      `- Nunca dejes textos entre corchetes [ ] como nombre de épica.\n` +
      `- Devuelve únicamente el contenido de spec.md.`;
  }

  /** Names of the root entries (best-effort): lets the harness tell an empty folder from a repository without a manifest. */
  private async _rootNames(): Promise<string[]> {
    try {
      const entries = await this.mcpManager.executeTool('filesystem', 'list_files', { path: '.' }) as Array<{ name: string }>;
      return entries.map(e => e.name);
    } catch { return []; }
  }

  /**
   * Agentic spec generation (FABLE-5 · Astra harness): ground -> draft -> check -> repair -> base draft -> version.
   *  - The model proposes; the harness validates it against the spec contract (see SpecPipeline).
   *  - A draft that fails twice is replaced by a deterministic spec built from the workspace evidence, so
   *    "generate spec" never leaves an empty board and never overwrites a good spec with an invalid one.
   *  - The previous spec is versioned (.alpaquitay/spec-history) and its completed tasks are carried over.
   */
  private async _handleRegenSpec(context: string): Promise<void> {
    const provider = this.aiManager.getActive();
    if (!provider) { return; }

    // Fix EROFS: sin carpeta escribible no se llama al LLM (ni se escribe `spec.md`).
    const guard = this._preflightWrite();
    if (guard) {
      this._post({ type: 'chat-chunk', content: guard });
      this._post({ type: 'chat-done', model: provider.modelName });
      return;
    }

    const activeModelName = provider.modelName;
    const small = isSmallModel(activeModelName);
    const sessionId = `spec-${Date.now().toString(36)}`;
    const phase = (step: string, message: string): void => {
      thoughtStream.stepStart(sessionId, step);
      thoughtStream.progress(sessionId, step, message);
    };
    const phaseDone = (step: string, ok: boolean): void => thoughtStream.stepDone(sessionId, step, ok);
    const callModel = async (prompt: string, maxTokens: number, temperature: number): Promise<string> => {
      const raw = await provider.complete(prompt, { maxTokens, temperature });
      void Promise.resolve(this._econLlm?.(prompt.length, raw.length)).catch(() => { });
      return raw;
    };
    // normalizeSpecContent -> sanitizeSpec -> deduplicateSpecTasks -> contract check.
    let leakTokens: string[] = [];
    let templateTitles: string[] = [];
    const refine = (raw: string): { markdown: string; check: SpecCheck } => {
      const normalized = normalizeSpecContent(raw);
      const markdown = deduplicateSpecTasks(sanitizeSpec(normalized));
      const check = validateSpec(markdown, leakTokens, templateTitles);
      // Sanitising strips copied template text, which would hide the real cause from the repair prompt.
      const copied = validateSpec(normalized, leakTokens).problems.find(problem => /plantillas|ejemplo del prompt/.test(problem));
      return { markdown, check: check.ok || !copied ? check : { ...check, problems: [...new Set([copied, ...check.problems])] } };
    };

    try {
      // 1. Ground: a regeneration must examine the workspace again; a persisted scan may predate the user's changes.
      phase('ground', 'Analizando el workspace');
      let specFp: WorkspaceFingerprint | null = null;
      try { specFp = await this._fingerprinter.refresh(); } catch { /* sin fingerprint: contexto neutro */ }
      const kind = workspaceKind(specFp, await this._rootNames());
      const layout: SourceLayout | null = kind === 'existing' ? await detectSourceLayout(this.mcpManager, specFp).catch(() => null) : null;
      // Example names of the prompt template ("Feature.java"): never a real destination unless the user wrote them.
      const requestLower = context.toLowerCase();
      const hints = specPathHints(specFp);
      leakTokens = [hints.component, hints.endpoint, hints.validator, hints.test]
        .map(hint => /Feature/.test(hint) ? (hint.split('/').pop() ?? hint) : hint)   // Java: "Feature.java"; others: the full example path
        .filter(token => token.length > 3 && !requestLower.includes(token.toLowerCase()));
      // Task titles of the exact template injected into the prompt: a verbatim copy is rejected.
      templateTitles = templateTaskTitles(this._specFormatTemplate(specFp, kind, layout, context));
      phaseDone('ground', true);

      // 2. Draft.  A small local model cannot reliably emit a full 3-epic spec
      //    (~80s of inference, high failure rate): for greenfield go straight to
      //    the deterministic evidence-based spec — same epics anchored to the
      //    domain, in <10ms.  For existing repos keep the model but cap tokens.
      let draft = { markdown: '', check: { ok: false, epics: 0, tasks: 0, problems: [] } as SpecCheck };
      if (small && kind === 'greenfield') {
        phase('draft', 'Spec base directo (modelo local pequeño + greenfield)');
        phaseDone('draft', false);
      } else {
        phase('draft', `Redactando el spec con ${activeModelName}`);
        draft = refine(await callModel(this._buildSpecPrompt(context, small, specFp, kind, layout), small ? 350 : 2048, small ? 0.05 : 0.3));
        phaseDone('draft', draft.check.ok);
      }

      // 3. Repair: one retry that names exactly what was wrong.  A small local model does not fix itself on a
      //    second pass (it costs another minute of inference), so it goes straight to the evidence-based base draft.
      let retryFailure = '';
      if (!draft.check.ok && !small) {
        phase('repair', 'El borrador no cumple el formato; reintentando');
        try {
          draft = refine(await callModel(this._buildSpecRetryPrompt(context, specFp, kind, draft.check.problems, layout), 1500, 0.05));
        } catch (err) { retryFailure = err instanceof Error ? err.message : String(err); }
        phaseDone('repair', draft.check.ok);
      }

      // 4. Base draft: deterministic, grounded in the evidence, always labelled as such.
      let content = draft.markdown;
      let check = draft.check;
      let source: 'model' | 'harness' = 'model';
      const problems = [...check.problems, ...(retryFailure ? [`el reintento falló: ${retryFailure}`] : [])];
      if (!check.ok) {
        phase('fallback', 'Generando un spec base desde la evidencia del workspace');
        content = deduplicateSpecTasks(buildFallbackSpec(context, specFp, kind, layout));
        if (!small) { content = content.replace(/ \((?:max|máximo) 35 (?:lines|líneas)\)/g, ''); }
        check = validateSpec(content);
        source = 'harness';
        phaseDone('fallback', check.ok);
      }

      // 5. Version: snapshot what is replaced, carry over completed work, stamp the new version.
      phase('version', 'Versionando spec.md');
      const previous = await this.specManager.load();
      const previousMarkdown = previous.exists ? previous.markdown : '';
      const previousVersion = specVersionOf(previousMarkdown);
      const version = Math.max(previousVersion, await countSpecHistory(this.mcpManager)) + 1;
      const snapshot = previousMarkdown.trim() ? await snapshotSpec(this.mcpManager, previousMarkdown, previousVersion) : null;
      const carried = carryOverProgress(previousMarkdown, content);
      const stamped = stampSpec(carried.markdown, { version, source, iso: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') });
      await this.specManager.create(stamped);
      phaseDone('version', true);
      await this._sendSpec();

      // 6. Report: what was produced, from whom, and how to go back.
      const origin = source === 'model'
        ? `modelo (${activeModelName})`
        : `base del harness (el modelo no devolvió un spec válido: ${problems.join('; ') || 'sin detalle'})`;
      const notes: string[] = [`Fuente: ${origin}`];
      if (snapshot) { notes.push(`Versión anterior guardada en \`${snapshot}\``); }
      else if (previousMarkdown.trim()) { notes.push('No se pudo guardar la versión anterior en el historial'); }
      if (carried.carried > 0) { notes.push(`${carried.carried} tarea(s) completada(s) conservada(s)`); }
      const body = stamped.replace(/^<!--[^\n]*-->\n/, '');
      const preview = body.slice(0, 600) + (body.length > 600 ? '\n...' : '');
      this._post({
        type: 'chat-chunk',
        content: `**spec.md generado** · v${version} · ${check.epics} épica(s) · ${check.tasks} tarea(s)\n${notes.map(n => `> ${n}`).join('\n')}\n\`\`\`markdown\n${preview}\n\`\`\``,
      });
      logDecision(this.mcpManager, context || 'regenerate-spec', {
        route: 'spec', lane: 'build', confidence: 1,
        reasons: [`spec v${version}`, `source:${source}`, `tasks:${check.tasks}`, ...problems.slice(0, 2)],
        needsConfirm: false, chip: 'Build · spec',
      }, { stack: specFp?.frameworks[0], sources: specFp?.sourceDirs.join(','), policy: 'allow', checkpoint: snapshot ?? 'spec-new' }).catch(() => { });
      this._post({ type: 'chat-done', model: activeModelName });
    } catch (err) {
      this._post({ type: 'chat-error', error: err instanceof Error ? err.message : String(err) });
    }
  }

  // -- Architecture diagram persistence & export ------------------------------

  private async _handleArchSave(diagram: object): Promise<void> {
    // Fix EROFS: sin raiz escribible no se persiste el diagrama (mensaje, no silencio).
    const guard = this._preflightWrite();
    if (guard) { this._post({ type: 'chat-chunk', content: guard }); return; }
    const { mkdir, writeFile } = await import('fs/promises');
    const dir = this._absWritePath('.alpaquitay');
    const file = nodePath.join(dir, 'arch.json');
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(file, JSON.stringify(diagram, null, 2), 'utf-8');
    } catch { /* silent - arch save is best-effort */ }
  }

  private async _handleArchLoad(): Promise<void> {
    const { readFile } = await import('fs/promises');
    const file = nodePath.join(this.workspaceRoot, '.alpaquitay', 'arch.json');
    try {
      const content = await readFile(file, 'utf-8');
      this._post({ type: 'arch-data', diagram: JSON.parse(content) });
    } catch {
      // Sin diagrama guardado: infiere la arquitectura del SISTEMA (workspace + spec).
      const { diagram, summary } = await this._inferSystemArchitecture();
      this._post({ type: 'arch-data', diagram, summary });
      if (diagram.nodes.length > 0) {
        this._handleArchSave(diagram).catch(() => { });
      }
    }
  }

  /** Re-infer: regenera el diagrama del sistema aunque exista un arch.json guardado. */
  private async _handleArchReinfer(): Promise<void> {
    const { diagram, summary } = await this._inferSystemArchitecture();
    this._post({ type: 'arch-data', diagram, summary });
    this._handleArchSave(diagram).catch(() => {});
  }

  /**
   * Infiere la arquitectura del SISTEMA para el lienzo (no solo las épicas):
   *  1. Lo que el workspace YA TIENE — manifiestos de dependencias (package.json,
   *     requirements.txt, pyproject.toml, pom.xml, build.gradle, go.mod,
   *     composer.json, Gemfile, *.csproj, serverless.yml), servicios de
   *     docker-compose y carpetas de IaC.
   *  2. Lo que el spec VA A CREAR — tecnologías citadas en el texto completo del
   *     spec.md (títulos de épicas, tareas y cuerpo), no solo los encabezados.
   *  3. Módulos de épica — cada épica mapea a un tipo de componente y solo se
   *     conserva si el sistema aún no lo cubre; se conecta al punto de entrada.
   */
  private async _inferSystemArchitecture(): Promise<{ diagram: ArchDiagram; summary: string }> {
    // 1) Sistema actual (workspace) + infraestructura (compose) + sistema a crear (spec)
    const evidence = await this._scanSystemEvidence();
    const fromWorkspace = systemNodesFromEvidence(evidence);
    const fromCompose = composeServiceNodes(evidence.composeServices);
    const specData = await this.specManager.load();
    // Cloud/infra nodes (s3, lambda, queue, cache…) require real evidence — deps,
    // IaC or compose — never loose words in the spec prose (farmacia-live-6).
    const infraEvidence = [...fromWorkspace, ...fromCompose].some(n =>
      ['storage', 'lambda', 'queue', 'cache', 'container', 'cdn'].includes(n.type));
    const fromSpec = systemNodesFromSpecText(specData.markdown, { allowInfra: infraEvidence });
    // Node-puro sin deps: los módulos fuente existentes son la evidencia del canvas.
    let localFiles: string[] = [];
    try {
      const uris = await vscode.workspace.findFiles(
        'src/**/*.{js,mjs,cjs,jsx,ts,tsx,mts,cts,py,java,go,rs,cs,php}',
        '**/{node_modules,dist,out,build,coverage,tests,__tests__}/**',
        12
      );
      localFiles = uris.map(u => nodePath.relative(this.workspaceRoot, u.fsPath).replace(/\\/g, '/'));
    } catch { /* canvas sigue con lo demás */ }
    const fromModules = localModuleNodes(localFiles);
    const systemSpecs = mergeSystemNodes(mergeSystemNodes(mergeSystemNodes(fromWorkspace, fromCompose), fromModules), fromSpec);

    // 2) Módulos de épica: complemento funcional sin duplicar componentes del sistema.
    //    "## Epic:" headings are plan scaffolding, not services — strip the prefix,
    //    drop generic scaffold epics and untyped ones (they would all become "svc").
    const SCAFFOLD_EPIC_RE = /^(base|project foundation|foundation|quality|calidad|verification|verificaci[oó]n|scope|alcance|baseline|l[ií]nea base|core functionality|funcionalidad principal|funcionalidad|main|principal|general|entrega|delivery|setup|configuraci[oó]n|config)(\b|\s|$)/i;
    const systemTypes = new Set(systemSpecs.map(n => n.type));
    const epics = [...new Set(specData.tasks.map(t => t.epicTitle))];
    const moduleSpecs: SystemNodeSpec[] = [];
    for (const rawEpic of epics) {
      if (moduleSpecs.length >= MAX_EPIC_MODULES) { break; }
      const epic = rawEpic.replace(/^epic:\s*/i, '').trim();
      if (!epic || SCAFFOLD_EPIC_RE.test(epic)) { continue; }
      const type = epicNodeType(epic);
      if (type === 'service') { continue; }
      if (systemTypes.has(type)) { continue; }
      systemTypes.add(type);
      moduleSpecs.push({ type, name: epic, source: 'epic' });
    }

    // 3) Layout: componentes del sistema primero, módulos de épica después
    const nodes: ArchNode[] = [];
    const edges: ArchEdge[] = [];
    let x = 100, y = 80;
    const advance = () => { x += 210; if (x > 850) { x = 100; y += 160; } };
    const push = (spec: SystemNodeSpec) => {
      nodes.push({ id: `node-${nodes.length + 1}`, type: spec.type, name: spec.name, x, y });
      advance();
    };
    for (const s of systemSpecs) { push(s); }
    const moduleStart = nodes.length;
    for (const s of moduleSpecs) { push(s); }

    // 4) Cableado: cliente → entrada principal → datos/infra; módulos al principal
    const find = (type: ArchNodeType) => nodes.find(n => n.type === type);
    const addEdge = (from: ArchNode, to: ArchNode, label?: string) =>
      edges.push({ id: `edge-${edges.length + 1}`, from: from.id, to: to.id, label });

    const api = find('api');
    const main = api ?? find('service') ?? find('lambda') ?? nodes[0];
    const client = find('client');
    const proxy = find('cdn');
    const auth = find('auth'), db = find('db'), cache = find('cache'), queue = find('queue');
    if (client && main && client !== main) { addEdge(client, main, proxy ? 'via proxy' : 'HTTP'); }
    if (proxy && api && proxy !== api)     { addEdge(proxy, api, 'proxy'); }
    if (main && auth && main !== auth)     { addEdge(main, auth, 'verify'); }
    if (main && db && main !== db)         { addEdge(main, db, 'read/write'); }
    if (main && cache && main !== cache)   { addEdge(main, cache, 'cache'); }
    if (main && queue && main !== queue)   { addEdge(main, queue, 'publish'); }
    // Los módulos de épica se conectan al punto de entrada del sistema.
    for (let i = moduleStart; i < nodes.length; i++) {
      const m = nodes[i];
      if (main && m !== main && !edges.some(e => e.from === main.id && e.to === m.id)) {
        addEdge(main, m, 'module');
      }
    }

    return { diagram: { nodes, edges }, summary: architectureSummary(systemSpecs, moduleSpecs.length) };
  }

  /** Recolecta evidencia del stack real: manifiestos raíz + subpaquetes (monorepo), docker-compose y carpetas. */
  private async _scanSystemEvidence(): Promise<SystemEvidence> {
    const ev: SystemEvidence = { deps: [], manifestTexts: [], composeServices: [], dirNames: [] };
    let top: Array<{ name: string; isDirectory: boolean }> = [];
    try { top = await this.mcpManager.executeTool('filesystem', 'list_files', { path: '.' }) as typeof top; }
    catch { return ev; }
    const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'target', 'vendor', '.venv', 'venv', '__pycache__', '.next', '.alpaquitay', '.github', '.vscode', 'coverage', 'icons', 'resources', 'media']);
    const MANIFESTS = new Set(['package.json', 'requirements.txt', 'pyproject.toml', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'go.mod', 'composer.json', 'gemfile', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yaml', 'serverless.yml', 'serverless.yaml']);
    const read = async (rel: string): Promise<string | null> => {
      try {
        const f = await this.mcpManager.executeTool('filesystem', 'read_file', { path: rel }) as { content?: string };
        return typeof f?.content === 'string' ? f.content : null;
      } catch { return null; }
    };
    ev.dirNames.push(...top.filter(e => e.isDirectory).map(e => e.name.toLowerCase()));

    // Manifiestos en la raíz (deps JSON, texto de otros ecosistemas, servicios compose)
    for (const m of top.filter(e => !e.isDirectory && MANIFESTS.has(e.name.toLowerCase())).slice(0, 8)) {
      const c = await read(m.name);
      if (c === null) { continue; }
      const lname = m.name.toLowerCase();
      if (lname.startsWith('docker-compose') || lname === 'compose.yaml') {
        ev.composeServices.push(...parseComposeServices(c));
      } else if (lname === 'package.json') {
        ev.deps.push(...packageJsonDeps(c));
      } else {
        ev.manifestTexts.push(c);
      }
    }

    // Subpaquetes (monorepo): <dir>/package.json y compañía, un nivel de profundidad
    for (const d of top.filter(e => e.isDirectory && !SKIP_DIRS.has(e.name.toLowerCase())).slice(0, 12)) {
      for (const m of ['package.json', 'requirements.txt', 'pyproject.toml', 'pom.xml', 'build.gradle']) {
        const c = await read(`${d.name}/${m}`);
        if (c === null) { continue; }
        if (m === 'package.json') { ev.deps.push(...packageJsonDeps(c)); }
        else { ev.manifestTexts.push(c); }
      }
      try {
        const sub = await this.mcpManager.executeTool('filesystem', 'list_files', { path: d.name }) as Array<{ name: string; isDirectory: boolean }>;
        ev.dirNames.push(...sub.filter(e => e.isDirectory).map(e => `${d.name}/${e.name}`.toLowerCase()));
      } catch { /* ignore */ }
    }
    return ev;
  }

  private async _handleArchExport(diagram: ArchDiagram, format: string): Promise<void> {
    let content = '';
    let ext = 'tf';
    try {
      switch (format) {
        case 'terraform': content = this._genTerraform(diagram); ext = 'tf'; break;
        case 'cdk': content = this._genCDK(diagram); ext = 'ts'; break;
        case 'bicep': content = this._genBicep(diagram); ext = 'bicep'; break;
        case 'gcp': content = this._genGCPYaml(diagram); ext = 'yaml'; break;
        default: return;
      }
      const infraDir = this._absWritePath('infra');
      const filename = `infra/main.${ext}`;
      const abs = nodePath.join(infraDir, `main.${ext}`);
      const { mkdir, writeFile } = await import('fs/promises');
      await mkdir(infraDir, { recursive: true });
      await writeFile(abs, content, 'utf-8');
      this._post({ type: 'arch-exported', filename });
    } catch (err) {
      this._post({ type: 'arch-export-error', error: err instanceof Error ? err.message : String(err) });
    }
  }

  private async _handleArchChat(text: string, currentDiagram: ArchDiagram): Promise<void> {
    const provider = this.aiManager.getActive();
    if (!provider) {
      this._post({ type: 'arch-chat-error', error: 'No AI provider available. Configure one in Settings.' });
      return;
    }
    try {
      const { SoftwareArchitectShell } = await import('../domains/software-architect/SoftwareArchitectShell');
      const shell = new SoftwareArchitectShell();
      await shell.initialize(provider, this.workspaceRoot);
      const result = await shell.run('interactive-diagram', { instruction: text, currentDiagram });
      if (result.success && result.data) {
        const data = result.data as { explanation?: string; diagram?: ArchDiagram };
        let patch: ArchDiagramPatch | null = null;
        const explanation = data.explanation ?? 'Diagram updated.';
        if (data.diagram) { patch = { replace: data.diagram }; }
        this._post({ type: 'arch-chat-chunk', content: explanation });
        if (result.guardrailResults?.length) {
          const warns = result.guardrailResults.map(g => `Aviso ${g.rule}: ${g.message}`).join('\n');
          this._post({ type: 'arch-chat-chunk', content: `\n\n${warns}` });
        }
        this._post({ type: 'arch-chat-done', patch, model: provider.modelName });
      } else {
        this._post({ type: 'arch-chat-error', error: result.errors?.join('; ') ?? 'Unknown error' });
      }
    } catch (err) {
      this._post({ type: 'arch-chat-error', error: err instanceof Error ? err.message : String(err) });
    }
  }

  private _slug(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'resource';
  }

  private _genTerraform(d: ArchDiagram): string {
    const lines: string[] = [
      '# Generated by Alpaquitay AI - Architecture Diagram',
      '# https://github.com/sergioide007/alpaquitay-ai',
      '',
      'terraform {',
      '  required_version = ">= 1.5"',
      '  required_providers {',
      '    aws = { source = "hashicorp/aws", version = "~> 5.0" }',
      '  }',
      '}',
      '',
      'provider "aws" { region = var.region }',
      'variable "region" { default = "us-east-1" }',
      'variable "env"    { default = "prod" }',
      '',
    ];
    for (const n of d.nodes) {
      const s = this._slug(n.name);
      switch (n.type) {
        case 'lambda': case 'function':
          lines.push(`# -- Lambda: ${n.name}`, `resource "aws_iam_role" "${s}_exec" {`,
            `  name = "${s}-exec-\${var.env}"`,
            `  assume_role_policy = jsonencode({ Version="2012-10-17" Statement=[{`,
            `    Action="sts:AssumeRole" Effect="Allow" Principal={ Service="lambda.amazonaws.com" }}] })`,
            `}`, `resource "aws_lambda_function" "${s}" {`,
            `  function_name = "${s}-\${var.env}"`,
            `  role          = aws_iam_role.${s}_exec.arn`,
            `  runtime       = "nodejs20.x"`,
            `  handler       = "index.handler"`,
            `  filename      = "${s}.zip"`,
            `}`, '');
          break;
        case 'api':
          lines.push(`# -- API Gateway: ${n.name}`, `resource "aws_api_gateway_rest_api" "${s}" {`,
            `  name = "${s}-\${var.env}"`, `}`, '');
          break;
        case 'db':
          lines.push(`# -- DynamoDB: ${n.name}`, `resource "aws_dynamodb_table" "${s}" {`,
            `  name         = "${s}-\${var.env}"`,
            `  billing_mode = "PAY_PER_REQUEST"`,
            `  hash_key     = "id"`,
            `  attribute { name = "id" type = "S" }`,
            `}`, '');
          break;
        case 'storage':
          lines.push(`# -- S3: ${n.name}`, `resource "aws_s3_bucket" "${s}" {`,
            `  bucket = "${s}-\${var.env}"`, `}`, '');
          break;
        case 'queue':
          lines.push(`# -- SQS: ${n.name}`, `resource "aws_sqs_queue" "${s}" {`,
            `  name = "${s}-\${var.env}"`, `}`, '');
          break;
        case 'cache':
          lines.push(`# -- ElastiCache: ${n.name}`, `resource "aws_elasticache_cluster" "${s}" {`,
            `  cluster_id           = "${s}-\${var.env}"`,
            `  engine               = "redis"`,
            `  node_type            = "cache.t3.micro"`,
            `  num_cache_nodes      = 1`, `}`, '');
          break;
        case 'auth':
          lines.push(`# -- Cognito: ${n.name}`, `resource "aws_cognito_user_pool" "${s}" {`,
            `  name = "${s}-\${var.env}"`, `}`, '');
          break;
        case 'container':
          lines.push(`# -- ECS: ${n.name}`, `resource "aws_ecs_cluster" "${s}" {`,
            `  name = "${s}-\${var.env}"`, `}`, '');
          break;
        default:
          lines.push(`# -- Service: ${n.name}  (type: ${n.type}) - configure manually`, '');
      }
    }
    return lines.join('\n');
  }

  private _genCDK(d: ArchDiagram): string {
    const imports = new Set<string>();
    const constructs: string[] = [];
    for (const n of d.nodes) {
      const v = this._slug(n.name).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      switch (n.type) {
        case 'lambda': case 'function':
          imports.add("import * as lambda from 'aws-cdk-lib/aws-lambda';");
          constructs.push(
            `    const ${v} = new lambda.Function(this, '${v}', {`,
            `      functionName: '${this._slug(n.name)}',`,
            `      runtime: lambda.Runtime.NODEJS_20_X,`,
            `      handler: 'index.handler',`,
            `      code: lambda.Code.fromAsset('${this._slug(n.name)}'),`,
            `    });`, '');
          break;
        case 'api':
          imports.add("import * as apigateway from 'aws-cdk-lib/aws-apigateway';");
          constructs.push(
            `    const ${v} = new apigateway.RestApi(this, '${v}', {`,
            `      restApiName: '${this._slug(n.name)}',`,
            `    });`, '');
          break;
        case 'db':
          imports.add("import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';");
          constructs.push(
            `    const ${v} = new dynamodb.Table(this, '${v}', {`,
            `      tableName: '${this._slug(n.name)}',`,
            `      partitionKey: { name: 'id', type: dynamodb.AttributeType.STRING },`,
            `      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,`,
            `    });`, '');
          break;
        case 'storage':
          imports.add("import * as s3 from 'aws-cdk-lib/aws-s3';");
          constructs.push(
            `    const ${v} = new s3.Bucket(this, '${v}', {`,
            `      bucketName: '${this._slug(n.name)}',`,
            `    });`, '');
          break;
        case 'queue':
          imports.add("import * as sqs from 'aws-cdk-lib/aws-sqs';");
          constructs.push(
            `    const ${v} = new sqs.Queue(this, '${v}', {`,
            `      queueName: '${this._slug(n.name)}',`,
            `    });`, '');
          break;
        default:
          constructs.push(`    // ${n.name} (${n.type}) - add construct manually`, '');
      }
    }
    return [
      '// Generated by Alpaquitay AI - Architecture Diagram',
      "import { App, Stack, StackProps } from 'aws-cdk-lib';",
      "import { Construct } from 'constructs';",
      ...[...imports],
      '',
      'export class InfraStack extends Stack {',
      '  constructor(scope: Construct, id: string, props?: StackProps) {',
      '    super(scope, id, props);',
      '',
      ...constructs,
      '  }',
      '}',
      '',
      "new App().synth();",
    ].join('\n');
  }

  private _genBicep(d: ArchDiagram): string {
    const lines = [
      '// Generated by Alpaquitay AI - Architecture Diagram',
      "param location string = resourceGroup().location",
      "param env string = 'prod'",
      '',
    ];
    for (const n of d.nodes) {
      const s = this._slug(n.name);
      switch (n.type) {
        case 'lambda': case 'function':
          lines.push(
            `// Function App: ${n.name}`,
            `resource ${s.replace(/-/g, '_')}Plan 'Microsoft.Web/serverfarms@2022-09-01' = {`,
            `  name: '${s}-plan-\${env}'`, `  location: location`,
            `  kind: 'linux'`, `  sku: { name: 'Y1', tier: 'Dynamic' }`, `}`,
            `resource ${s.replace(/-/g, '_')} 'Microsoft.Web/sites@2022-09-01' = {`,
            `  name: '${s}-\${env}'`, `  location: location`, `  kind: 'functionapp,linux'`,
            `  properties: { serverFarmId: ${s.replace(/-/g, '_')}Plan.id }`, `}`, '');
          break;
        case 'api':
          lines.push(
            `// API Management: ${n.name}`,
            `resource ${s.replace(/-/g, '_')} 'Microsoft.ApiManagement/service@2022-08-01' = {`,
            `  name: '${s}-\${env}'`, `  location: location`,
            `  sku: { name: 'Consumption', capacity: 0 }`,
            `  properties: { publisherEmail: 'admin@example.com', publisherName: 'Admin' }`, `}`, '');
          break;
        case 'db':
          lines.push(
            `// Cosmos DB: ${n.name}`,
            `resource ${s.replace(/-/g, '_')} 'Microsoft.DocumentDB/databaseAccounts@2023-04-15' = {`,
            `  name: '${s}-\${env}'`, `  location: location`, `  kind: 'GlobalDocumentDB'`,
            `  properties: { databaseAccountOfferType: 'Standard', locations: [{ locationName: location }] }`, `}`, '');
          break;
        case 'storage':
          lines.push(
            `// Storage: ${n.name}`,
            `resource ${s.replace(/-/g, '_')} 'Microsoft.Storage/storageAccounts@2022-09-01' = {`,
            `  name: '${s.replace(/-/g, '')}${'{env}'}' `, `  location: location`,
            `  kind: 'StorageV2'`, `  sku: { name: 'Standard_LRS' }`, `}`, '');
          break;
        default:
          lines.push(`// ${n.name} (${n.type}) - add Bicep resource manually`, '');
      }
    }
    return lines.join('\n');
  }

  private _genGCPYaml(d: ArchDiagram): string {
    const lines = [
      '# Generated by Alpaquitay AI - Architecture Diagram',
      '# GCP Cloud Deployment Manager / Cloud Run',
      '',
      'resources:',
    ];
    for (const n of d.nodes) {
      const s = this._slug(n.name);
      switch (n.type) {
        case 'lambda': case 'function':
          lines.push(
            `- name: ${s}`,
            `  type: gcp-types/cloudfunctions-v1:projects.locations.functions`,
            `  properties:`,
            `    location: us-central1`,
            `    function:`,
            `      name: ${s}`,
            `      runtime: nodejs20`,
            `      entryPoint: handler`,
            `      sourceArchiveUrl: gs://my-bucket/${s}.zip`,
            `      httpsTrigger: {}`,
            '');
          break;
        case 'api':
          lines.push(
            `- name: ${s}`,
            `  type: gcp-types/apigateway-v1beta:projects.locations.apis`,
            `  properties:`,
            `    apiId: ${s}`,
            '');
          break;
        case 'db':
          lines.push(
            `- name: ${s}`,
            `  type: gcp-types/firestore-v1:projects.databases`,
            `  properties:`,
            `    project: my-gcp-project`,
            `    database: { type: FIRESTORE_NATIVE, locationId: us-east1 }`,
            '');
          break;
        case 'storage':
          lines.push(
            `- name: ${s}`,
            `  type: storage.v1.bucket`,
            `  properties:`,
            `    name: ${s}-bucket`,
            `    location: US`,
            '');
          break;
        case 'container':
          lines.push(
            `- name: ${s}`,
            `  type: run.googleapis.com/v1:namespaces.services`,
            `  properties:`,
            `    apiVersion: serving.knative.dev/v1`,
            `    kind: Service`,
            `    metadata: { name: ${s} }`,
            `    spec:`,
            `      template:`,
            `        spec:`,
            `          containers:`,
            `          - image: gcr.io/my-project/${s}:latest`,
            '');
          break;
        default:
          lines.push(`# ${n.name} (${n.type}) - configure manually`, '');
      }
    }
    return lines.join('\n');
  }

  // -- Run skill on a specific spec task --------------------------------------

  private async _handleRunSkillOnTask(skillId: string, taskId: string): Promise<void> {
    const data = await this.specManager.load();
    const task = data.tasks.find(t => t.id === taskId);
    if (!task) {
      this._post({ type: 'skill-result', success: false, errors: ['Task not found: ' + taskId] });
      return;
    }
    const provider = this.aiManager.getActive();
    if (!provider) {
      this._post({ type: 'skill-result', success: false, errors: ['No AI provider available.'] });
      return;
    }

    // Resolve the file path: first check memory for files generated for this task,
    // then fall back to whatever file is open in the active editor.
    let filePath = '';
    const memEntry = this._memory.get('feature', taskId);
    if (memEntry?.value) {
      const filesMatch = memEntry.value.match(/\bfiles?:\s*(.+)$/i);
      if (filesMatch) {
        filePath = filesMatch[1].split(',')[0].trim();
      }
    }
    if (!filePath) {
      const editor = vscode.window.activeTextEditor;
      if (editor) {
        filePath = nodePath.relative(this.workspaceRoot, editor.document.uri.fsPath);
      }
    }
    if (!filePath) {
      this._post({
        type: 'skill-result',
        success: false,
        errors: [`Abre el archivo generado por la tarea en el editor y luego ejecuta "${skillId}".`]
      });
      return;
    }

    const ctx: SkillContext = {
      ai: provider,
      mcp: this.mcpManager,
      workspace: this.workspaceRoot,
      parameters: { path: filePath, description: task.title, task: task.title, goal: task.title }
    };
    const result = await this.skillRegistry.execute(skillId, ctx);
    this._post({ type: 'skill-result', success: result.success, output: result.output, errors: result.errors });
  }

  // -- Skill creation ---------------------------------------------------------

  private async _handleCreateSkill(name: string, description: string, prompt: string): Promise<void> {
    const id = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
    this.skillRegistry.register({
      id,
      name,
      description,
      execute: async (ctx: SkillContext) => {
        const result = await ctx.ai.complete(prompt);
        return { success: true, output: result };
      }
    });
    await this._sendSkills();
  }

  // -- Spec inline editing ----------------------------------------------------

  private async _handleAddSpecTask(epicTitle: string, taskTitle: string): Promise<void> {
    await this.specManager.addTask(epicTitle, taskTitle);
    await this._sendSpec();
  }

  private async _handleUpdateSpecTask(taskId: string, newTitle: string): Promise<void> {
    await this.specManager.updateTaskTitle(taskId, newTitle);
    await this._sendSpec();
  }

  private async _handleDeleteSpecTask(taskId: string): Promise<void> {
    await this.specManager.deleteTask(taskId);
    this.specManager.setBoardStatus(taskId, 'backlog');
    await this._sendSpec();
  }

  private async _handleAddSpecEpic(epicTitle: string): Promise<void> {
    await this.specManager.addEpic(epicTitle);
    await this._sendSpec();
  }

  private async _handleUpdateSpecEpic(oldTitle: string, newTitle: string): Promise<void> {
    await this.specManager.updateEpicTitle(oldTitle, newTitle);
    await this._sendSpec();
  }

  private async _handleDeleteSpecEpic(epicTitle: string): Promise<void> {
    await this.specManager.deleteEpic(epicTitle);
    await this._sendSpec();
  }

  // -- Architecture ADR & assessment ------------------------------------------

  private async _handleCreateAdr(context: string, decision: string): Promise<void> {
    const provider = this.aiManager.getActive();
    if (!provider) {
      this._post({ type: 'arch-chat-error', error: 'No AI provider available.' });
      return;
    }
    try {
      const { SoftwareArchitectShell } = await import('../domains/software-architect/SoftwareArchitectShell');
      const shell = new SoftwareArchitectShell();
      await shell.initialize(provider, this.workspaceRoot);
      const result = await shell.run('create-adr', { context, decision });
      if (result.success && result.data) {
        const adr = result.data as {
          id?: string; title?: string; status?: string; context?: string;
          decision?: string; consequences?: string;
          alternatives?: string[]; qualityAttributes?: string[]; isoReference?: string;
        };
        const adrId = adr.id ?? `ADR-${String(Date.now()).slice(-4)}`;
        const title = adr.title ?? decision.slice(0, 60);
        const content = [
          `# ${adrId}: ${title}`,
          ``,
          `**Status:** ${adr.status ?? 'Proposed'}`,
          `**Date:** ${new Date().toISOString().split('T')[0]}`,
          `**ISO Reference:** ${adr.isoReference ?? 'ISO/IEC 42010'}`,
          ``,
          `## Context`,
          ``,
          adr.context ?? context,
          ``,
          `## Decision`,
          ``,
          adr.decision ?? decision,
          ``,
          `## Consequences`,
          ``,
          adr.consequences ?? '',
          ``,
          `## Alternatives Considered`,
          ``,
          ...(adr.alternatives ?? []).map((a: string) => `- ${a}`),
          ``,
          `## Quality Attributes`,
          ``,
          ...(adr.qualityAttributes ?? []).map((q: string) => `- ${q}`),
        ].join('\n');
        const { mkdir, writeFile } = await import('fs/promises');
        const adrDir = this._absWritePath(nodePath.join('.alpaquitay', 'adrs'));
        await mkdir(adrDir, { recursive: true });
        const filename = `${adrId.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`;
        await writeFile(nodePath.join(adrDir, filename), content, 'utf-8');
        this._post({ type: 'arch-chat-chunk', content: `**ADR created:** \`.alpaquitay/adrs/${filename}\`\n\n${content.slice(0, 600)}` });
        this._post({ type: 'arch-chat-done', patch: null, model: provider.modelName });
      } else {
        this._post({ type: 'arch-chat-error', error: result.errors?.join('; ') ?? 'Failed to create ADR' });
      }
    } catch (err) {
      this._post({ type: 'arch-chat-error', error: err instanceof Error ? err.message : String(err) });
    }
  }

  private async _handleArchAssess(context: string): Promise<void> {
    const provider = this.aiManager.getActive();
    if (!provider) {
      this._post({ type: 'arch-chat-error', error: 'No AI provider available.' });
      return;
    }
    try {
      const { SoftwareArchitectShell } = await import('../domains/software-architect/SoftwareArchitectShell');
      const shell = new SoftwareArchitectShell();
      await shell.initialize(provider, this.workspaceRoot);
      const result = await shell.run('assess-architecture', { context });
      if (result.success && result.data) {
        const data = result.data as {
          currentStyle?: string; recommendedStyle?: string;
          qualityScores?: Record<string, number>;
          risks?: Array<{ risk: string; likelihood: string; impact: string; mitigation: string }>;
          evolutionPath?: string[];
        };
        let report = `## Architecture Assessment (ISO/IEC 42010)\n\n`;
        if (data.currentStyle) report += `**Current style:** ${data.currentStyle}\n`;
        if (data.recommendedStyle) report += `**Recommended:** ${data.recommendedStyle}\n\n`;
        if (data.qualityScores) {
          report += `### Quality Attributes (ISO/IEC 25010)\n`;
          for (const [attr, score] of Object.entries(data.qualityScores)) {
            const n = Math.min(10, Math.max(0, Math.round(Number(score) / 10)));
            report += `\`${attr.padEnd(16)}\` ${'█'.repeat(n)}${'░'.repeat(10 - n)} ${score}/100\n`;
          }
          report += '\n';
        }
        if (data.risks?.length) {
          report += `### Risks\n`;
          for (const r of data.risks.slice(0, 6)) {
            report += `- **${r.risk}** (likelihood ${r.likelihood} / impact ${r.impact}): ${r.mitigation}\n`;
          }
          report += '\n';
        }
        if (result.guardrailResults?.length) {
          report += `### Guardrails\n` + result.guardrailResults.map(g => `Aviso ${g.rule}: ${g.message}`).join('\n');
        }
        this._post({ type: 'arch-chat-chunk', content: report });
        this._post({ type: 'arch-chat-done', patch: null, model: provider.modelName });
      } else {
        this._post({ type: 'arch-chat-error', error: result.errors?.join('; ') ?? 'Assessment failed' });
      }
    } catch (err) {
      this._post({ type: 'arch-chat-error', error: err instanceof Error ? err.message : String(err) });
    }
  }

  // -- Settings ---------------------------------------------------------------

  private _handleLoadSettings(): void {
    const cfg = vscode.workspace.getConfiguration('alpaquitay-ai');
    this._post({
      type: 'settings-data',
      settings: {
        // LLM defaults
        maxTokens: cfg.get('maxTokens', 4096),
        temperature: cfg.get('temperature', 0.3),
        requestTimeout: cfg.get('requestTimeout', 120000),
        systemPrompt: cfg.get('systemPrompt', ''),
        orgContext: cfg.get('orgContext', ''),
        // Provider selection
        preferredProvider: cfg.get('preferredProvider', 'auto'),
        localEngineEnabled: cfg.get('localEngine.enabled', false),
        localEngineModelId: this.config.localEngine.modelId,
        // Anthropic
        anthropicModel: cfg.get('anthropic.model', DEFAULT_ANTHROPIC_MODEL),
        anthropicBaseUrl: cfg.get('anthropic.baseUrl', 'https://api.anthropic.com/v1'),
        // OpenAI
        openaiModel: cfg.get('openai.model', DEFAULT_OPENAI_MODEL),
        openaiBaseUrl: cfg.get('openai.baseUrl', 'https://api.openai.com/v1'),
        // Qwen (Model Studio)
        qwenModel: cfg.get('qwen.model', DEFAULT_QWEN_MODEL),
        qwenBaseUrl: cfg.get('qwen.baseUrl', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'),
        // Gemini (AI Studio)
        geminiModel: cfg.get('gemini.model', DEFAULT_GEMINI_MODEL),
        geminiBaseUrl: cfg.get('gemini.baseUrl', 'https://generativelanguage.googleapis.com/v1beta'),
        // Kimi (Moonshot)
        kimiModel: cfg.get('kimi.model', DEFAULT_KIMI_MODEL),
        kimiBaseUrl: cfg.get('kimi.baseUrl', 'https://api.moonshot.ai/v1'),
        // Z.ai / Zhipu GLM
        zhipuModel: cfg.get('zhipu.model', DEFAULT_ZHIPU_MODEL),
        zhipuBaseUrl: cfg.get('zhipu.baseUrl', 'https://api.z.ai/api/paas/v4'),
        // OpenRouter (free tier)
        openrouterModel: cfg.get('openrouter.model', DEFAULT_OPENROUTER_MODEL),
        openrouterBaseUrl: cfg.get('openrouter.baseUrl', 'https://openrouter.ai/api/v1'),
        // GitHub Models (free tier)
        githubModelsModel: cfg.get('github-models.model', DEFAULT_GITHUB_MODELS_MODEL),
        githubModelsBaseUrl: cfg.get('github-models.baseUrl', 'https://models.github.ai/inference'),
        // Cloudflare Workers AI (free tier)
        workersAiModel: cfg.get('workers-ai.model', DEFAULT_WORKERS_AI_MODEL),
        workersAiBaseUrl: cfg.get('workers-ai.baseUrl', 'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1'),
        openaiReasoningEffort: cfg.get('openai.reasoningEffort', ''),
        // Task routing
        routingEnabled: cfg.get('routing.enabled', false),
        routingFallback: cfg.get('routing.fallback', 'retry'),
        routingExploreModel: cfg.get('routing.exploreModel', ''),
        routingCodeModel: cfg.get('routing.codeModel', ''),
        routingArchitectModel: cfg.get('routing.architectModel', ''),
        // Ollama
        ollamaModel: cfg.get('ollama.model', 'codellama'),
        ollamaEndpoint: cfg.get('ollama.endpoint', 'http://localhost:11434'),
        // LM Studio
        lmstudioEndpoint: cfg.get('lmstudio.endpoint', 'http://localhost:1234'),
        // Tools
        mcp_filesystem: cfg.get('mcp.filesystem.enabled', true),
        mcp_git: cfg.get('mcp.git.enabled', true),
        indexing: cfg.get('indexing.enabled', false),
        specFile: cfg.get('specFile', 'spec.md'),
      }
    });
  }

  private async _handleSaveSettings(settings: Record<string, unknown>): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('alpaquitay-ai');
    const g = vscode.ConfigurationTarget.Global;
    const w = vscode.ConfigurationTarget.Workspace;
    const set = async (key: string, val: unknown, target = g) => {
      if (key in settings) { await cfg.update(key, val, target); }
    };
    await set('maxTokens', settings.maxTokens);
    await set('temperature', settings.temperature);
    await set('requestTimeout', settings.requestTimeout);
    await set('systemPrompt', settings.systemPrompt);
    await set('orgContext', settings.orgContext);
    await set('preferredProvider', settings.preferredProvider);
    await set('localEngine.enabled', settings.localEngineEnabled);
    await set('localEngine.modelId', settings.localEngineModelId);
    if (settings.preferredProvider === 'local-wasm') {
      await cfg.update('localEngine.enabled', true, g);
    }
    await set('anthropic.model', settings.anthropicModel);
    await set('anthropic.baseUrl', settings.anthropicBaseUrl);
    await set('openai.model', settings.openaiModel);
    await set('openai.baseUrl', settings.openaiBaseUrl);
    await set('qwen.model', settings.qwenModel);
    await set('qwen.baseUrl', settings.qwenBaseUrl);
    await set('gemini.model', settings.geminiModel);
    await set('gemini.baseUrl', settings.geminiBaseUrl);
    await set('kimi.model', settings.kimiModel);
    await set('kimi.baseUrl', settings.kimiBaseUrl);
    await set('zhipu.model', settings.zhipuModel);
    await set('zhipu.baseUrl', settings.zhipuBaseUrl);
    await set('openrouter.model', settings.openrouterModel);
    await set('openrouter.baseUrl', settings.openrouterBaseUrl);
    await set('github-models.model', settings.githubModelsModel);
    await set('github-models.baseUrl', settings.githubModelsBaseUrl);
    await set('workers-ai.model', settings.workersAiModel);
    await set('workers-ai.baseUrl', settings.workersAiBaseUrl);
    await set('openai.reasoningEffort', settings.openaiReasoningEffort || undefined);
    await set('routing.enabled', settings.routingEnabled);
    await set('routing.fallback', settings.routingFallback);
    await set('routing.exploreModel', settings.routingExploreModel || '');
    await set('routing.codeModel', settings.routingCodeModel || '');
    await set('routing.architectModel', settings.routingArchitectModel || '');
    await set('ollama.model', settings.ollamaModel);
    await set('ollama.endpoint', settings.ollamaEndpoint);
    await set('lmstudio.endpoint', settings.lmstudioEndpoint);
    await set('mcp.filesystem.enabled', settings.mcp_filesystem);
    await set('mcp.git.enabled', settings.mcp_git);
    await set('indexing.enabled', settings.indexing);
    await set('specFile', settings.specFile, w);
    // Re-initialize providers so the selection, enablement and model take effect immediately.
    await this.aiManager.initialize();
    await this._sendModels();
    vscode.window.showInformationMessage('Alpaquitay AI: Settings saved.');
  }

  // -- Utilities --------------------------------------------------------------

  // ── Docs tab (file access lives here: the webview itself can never read the disk) ──
  private async _docsInit(): Promise<void> {
    let files: Array<{ path: string; rel: string }> = [];
    try {
      const glob = `**/*.{${SUPPORTED_EXTS.map(e => e.slice(1)).join(',')}}`;
      const uris = await vscode.workspace.findFiles(glob, '{**/node_modules/**,**/.git/**,**/out/**,**/.alpaquitay/**}', 300);
      files = uris.map(u => ({ path: u.fsPath, rel: vscode.workspace.asRelativePath(u) })).sort((a, b) => a.rel.localeCompare(b.rel));
    } catch { /* no workspace: the Open button still works */ }
    this._post({ type: 'docs-list', files, doc: this._docs.info() });
  }

  private async _docsPick(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false, openLabel: 'Open in Alpaquitay',
      filters: { Documents: SUPPORTED_EXTS.map(e => e.slice(1)) },
    });
    if (picked?.[0]) { await this._docs.open(picked[0].fsPath); }
  }

  private async _docsReveal(path: string): Promise<void> {
    if (!detectFormat(path)) { return; }
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path));
  }

  /** Phase line shown next to the activity indicator: what is happening now, in plain words. */
  private _status(phase: string, detail?: string): void {
    this._post({ type: 'chat-status', phase, detail: detail ?? '' });
  }

  private async _handleInvestigate(text: string, provider: AIProvider): Promise<void> {
    this._status('Recopilando evidencia', 'logs del proyecto y texto pegado');
    const evidence = await collectEvidence(this.mcpManager, text, this._extractPathHints(text));
    if (evidence.length === 0) {
      this._post({ type: 'chat-chunk', content: 'No encontre logs en el proyecto ni un trace en tu mensaje. Pega el error completo o indica la ruta del archivo (por ejemplo `logs/app.log`) y lo analizo sin modificar nada.' });
      this._post({ type: 'chat-done', model: provider.modelName });
      return;
    }
    const { system, user, key } = buildInvestigationPrompt(text, evidence);
    const hit = this._answerCache.get(key);
    if (hit) {
      this._post({ type: 'chat-chunk', content: `${hit.answer}\n\n_Respuesta reutilizada: mismos logs y misma pregunta, 0 tokens._` });
      this._post({ type: 'chat-done', model: hit.model });
      this._econLocal();
      return;
    }
    this._status('Analizando evidencia', `${evidence.length} fuente(s), ~${Math.ceil(user.length / 4)} tokens`);
    try {
      const response = await provider.chat([{ role: 'user', content: user }], { systemPrompt: system, maxTokens: 900, temperature: 0.2 });
      this._answerCache.set(key, response.content, response.model);
      const sources = evidence.map(e => `\`${e.source}\``).join(', ');
      this._post({ type: 'chat-chunk', content: `${response.content}\n\n_Solo lectura. Fuentes: ${sources}._` });
      this._econLlm(user.length + system.length, response.content.length).catch(() => { });
      this._post({ type: 'chat-done', model: response.model });
    } catch (err) {
      this._post({ type: 'chat-error', error: err instanceof Error ? err.message : String(err) });
    }
  }

  private async _handleDocument(text: string, provider: AIProvider): Promise<void> {
    this._status('Preparando contexto del proyecto');
    try {
      const base = await this._contextBuilder.getChatSystemPrompt();
      const system = `${base} Write exactly ONE document that fulfils the request, in the user's language. Do not create epics, task lists, backlogs or a project plan unless the user asks for them. Size it to the request; if a key fact is missing, state the assumption in one line instead of asking. Output only the document in Markdown, starting with a single "# Title" line, with no text before or after it.`;
      this._status('Redactando documento', provider.modelName);
      const response = await provider.chat([{ role: 'user', content: text }], { systemPrompt: system, maxTokens: 2200, temperature: 0.3 });
      this._econLlm(text.length + system.length, response.content.length).catch(() => { });
      const content = cleanDocumentText(response.content);
      if (!content.trim()) {
        this._post({ type: 'chat-error', error: 'El modelo devolvio un documento vacio. Reintenta o elige otro modelo.' });
        return;
      }
      // Before: the text was only echoed in the chat and no file was ever created. Now the document is staged as a
      // pending change (same harness path as code: preview -> confirm -> checkpoint -> write), never overwriting.
      const rel = await nextFreeDocPath(slugify(documentTitle(content, text)), async p => {
        const e = await this.mcpManager.executeTool('filesystem', 'file_exists', { path: p }) as { exists: boolean };
        return e.exists || !!this._memory.get('config', `pending-diff:${p}`);
      });
      const verdict = guardWrite(rel);
      if (verdict.verdict === 'deny') {
        this._post({ type: 'chat-chunk', content: `${content}\n\n---\nNo pude proponer el archivo \`${rel}\`: ${verdict.reason}. El texto de arriba no se guardo.` });
        this._post({ type: 'chat-done', model: response.model });
        return;
      }
      const pending: PendingChange = { before: '', after: content, language: 'markdown', kind: 'document' };
      this._memory.set('config', `pending-diff:${rel}`, JSON.stringify(pending), { tags: ['diff', 'pending', 'document'] });
      await this._memory.save().catch(() => { });
      this._post({ type: 'chat-chunk', content: `${content}\n\n---\n**Documento propuesto en \`${rel}\`.** Aun no se ha escrito nada: usa **Revisar y aplicar** (o escribe \`si aplicar\`) para crear el archivo, o **Descartar cambios** (o \`no\`) para rechazarlo.` });
      this._sendHarnessStatus().catch(() => { /* panel disposed */ });
      this._post({ type: 'chat-done', model: response.model });
    } catch (err) {
      this._post({ type: 'chat-error', error: err instanceof Error ? err.message : String(err) });
    }
  }

  postMessage(message: { type: string; [key: string]: unknown }): void {
    this._post(message);
  }

  private _post(msg: object): void {
    this._panel.webview.postMessage(msg);
  }

  /** Activate the Changes tab in the panel. */
  activateChangesTab(): void {
    this._post({ type: 'switch-tab', tab: 'changes' });
  }

  public refreshProviders(): void {
    this._sendModels().catch(() => { /* panel disposed */ });
  }

  /**
   * The Hub selector is built from the provider settings, but nothing refreshed it when they changed outside the
   * Settings tab (VS Code Settings UI, settings.json): the dropdown kept showing the model it had at open time.
   */
  private _watchProviderSettings(): void {
    let timer: NodeJS.Timeout | undefined;
    const sub = vscode.workspace.onDidChangeConfiguration(e => {
      const relevant = ['localEngine', 'preferredProvider', 'ollama', 'lmstudio', 'anthropic', 'openai', 'qwen', 'gemini', 'kimi', 'zhipu', 'openrouter', 'github-models', 'workers-ai', 'routing']
        .some(k => e.affectsConfiguration(`alpaquitay-ai.${k}`));
      if (!relevant) { return; }
      if (timer) { clearTimeout(timer); }
      // Debounced: saving the Settings tab writes several keys in a row.
      timer = setTimeout(() => {
        this.aiManager.initialize().then(() => this._sendModels()).catch(() => { /* panel disposed */ });
      }, 200);
    });
    this._disposables.push(sub, { dispose: () => { if (timer) { clearTimeout(timer); } } });
  }

  private _watchSpecFile(): void {
    const pattern = new vscode.RelativePattern(this.workspaceRoot, '**/*.{md,yaml,yml,feature}');
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
    const refresh = (uri: vscode.Uri) => {
      const specAbs = this.specManager.specPath;
      if (uri.fsPath === specAbs || nodePath.basename(uri.fsPath).toLowerCase() === nodePath.basename(specAbs).toLowerCase()) {
        if (this._panel.visible) {
          this._sendSpec().catch(() => {/* non-fatal */ });
        }
      }
    };
    watcher.onDidChange(refresh, null, this._disposables);
    watcher.onDidCreate(refresh, null, this._disposables);
    this._disposables.push(watcher);
  }

  public dispose(): void {
    MainPanel.current = undefined;
    this._specialists.dispose();
    this._panel.dispose();
    this._disposables.forEach(d => d.dispose());
    this._disposables = [];
  }

  // -- Webview HTML -----------------------------------------------------------

  private _html(): string {
    const nonce = crypto.randomBytes(16).toString('hex');
    // Inject model catalog so the webview JS can build dynamic selects
    const catalogInject = `const MODEL_CATALOG=${catalogJson()};`;
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Alpaquitay</title>
<style>${this._htmlStyles()}${DOCS_CSS}${HUX_CSS}</style>
</head>
<body>
${this._htmlBody()}
<script nonce="${nonce}">${catalogInject}${this._htmlScript()}${PR_REVIEW_JS}</script>
</body>
</html>`;
  }


  private _htmlStyles(): string {
    return `
:root{
  --bg0:#0a0f1e;--bg1:#0d1117;--bg2:#161b22;--bg3:#21262d;--bg4:#30363d;
  --signal:#00e5a0;--accent:#ff4b6e;--blue:#3b82f6;--warn:#f59e0b;
  --muted:#6b7280;--muted-lt:#9ca3af;--text:#e6edf3;
  --border:rgba(255,255,255,.07);--radius:6px;
  --mono:'IBM Plex Mono',Consolas,monospace;
  --sans:'IBM Plex Sans','Segoe UI',system-ui,sans-serif;
}
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;overflow:hidden}
body{font-family:var(--sans);background:var(--bg0);color:var(--text);font-size:13px;line-height:1.6;display:flex;flex-direction:column}
::-webkit-scrollbar{width:5px;height:5px}
::-webkit-scrollbar-track{background:var(--bg1)}
::-webkit-scrollbar-thumb{background:var(--bg4);border-radius:3px}
header{flex-shrink:0;background:var(--bg1);border-bottom:1px solid var(--border);height:44px;display:flex;align-items:center;padding:0 16px;gap:0}
.brand{font-family:var(--mono);font-size:11px;color:var(--signal);letter-spacing:.1em;font-weight:600;white-space:nowrap;margin-right:20px}
.tabs{display:flex;flex:1;height:100%;overflow-x:auto}
.tab{background:none;border:none;border-bottom:2px solid transparent;color:var(--muted-lt);font-family:var(--sans);font-size:12px;font-weight:500;padding:0 14px;height:100%;cursor:pointer;white-space:nowrap;transition:color .15s}
.tab:hover{color:#fff}
.tab.active{color:var(--signal);border-bottom-color:var(--signal)}
.header-right{display:flex;align-items:center;gap:8px;margin-left:16px;flex-shrink:0}
select#modelSel{background:var(--bg2);border:1px solid var(--border);color:var(--text);font-family:var(--mono);font-size:10px;padding:4px 8px;border-radius:var(--radius);outline:none;cursor:pointer;max-width:200px}
select#modelSel:focus{border-color:var(--signal)}
select#modelSel option{background:var(--bg2)}
.cfg-btn{background:none;border:1px solid var(--border);color:var(--muted-lt);width:28px;height:28px;border-radius:var(--radius);cursor:pointer;font-size:14px;display:flex;align-items:center;justify-content:center;transition:color .15s,border-color .15s}
.cfg-btn:hover{color:var(--signal);border-color:rgba(0,229,160,.4)}
main{flex:1;overflow:hidden;position:relative}
.panel{display:none;height:100%;flex-direction:column;overflow:hidden}
.panel.active{display:flex}
.studio{display:grid;grid-template-columns:260px 1fr 300px;height:100%;overflow:hidden}
.studio-pane{display:flex;flex-direction:column;overflow:hidden;border-right:1px solid var(--border)}
.studio-pane:last-child{border-right:none}
.pane-hd{flex-shrink:0;background:var(--bg1);border-bottom:1px solid var(--border);padding:6px 10px;display:flex;align-items:center;gap:5px;min-height:34px}
.pane-hd span{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);flex:1}
.spec-scroll{flex:1;overflow-y:auto;padding:10px}
.spec-epic{margin-bottom:14px}
.epic-title{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted-lt);padding:5px 0 3px;border-bottom:1px solid var(--border);margin-bottom:5px}
.spec-task{display:flex;align-items:center;gap:5px;padding:2px 0}
.spec-task input[type=checkbox]{accent-color:var(--signal);cursor:pointer;flex-shrink:0}
.spec-task.done label{text-decoration:line-through;color:var(--muted)}
.spec-task label{font-size:11px;flex:1;cursor:pointer;line-height:1.4}
.spec-task .tid{font-family:var(--mono);font-size:9px;color:var(--muted)}
.task-actions{display:flex;gap:2px;flex-shrink:0;opacity:0;transition:opacity .15s}
.spec-task:hover .task-actions{opacity:1}
.ta-btn{background:var(--bg3);border:1px solid var(--border);color:var(--muted-lt);font-size:9px;padding:2px 4px;border-radius:3px;cursor:pointer;white-space:nowrap;transition:color .1s,border-color .1s}
.ta-btn:hover{color:var(--signal);border-color:rgba(0,229,160,.3)}
.spec-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;gap:10px;color:var(--muted);padding:20px;text-align:center}
.wm{font-size:28px;opacity:.07;font-family:var(--mono);font-weight:700;color:var(--signal)}
.regen-panel{background:var(--bg1);border:1px solid var(--border);border-radius:7px;padding:11px;margin:8px}
.regen-panel h4{font-size:11px;font-weight:600;margin-bottom:8px}
.regen-panel textarea{width:100%;background:var(--bg2);border:1.5px solid var(--border);color:var(--text);font-family:var(--sans);font-size:12px;padding:6px 8px;border-radius:var(--radius);outline:none;resize:vertical;min-height:48px;transition:border-color .15s}
.regen-panel textarea:focus{border-color:rgba(0,229,160,.5)}
.regen-panel .rf{display:flex;gap:5px;justify-content:flex-end;margin-top:7px}
.board-cols{flex:1;display:flex;gap:6px;padding:8px;overflow-x:auto;overflow-y:hidden;align-items:flex-start}
.col{min-width:140px;flex:1;background:var(--bg1);border:1px solid var(--border);border-radius:7px;display:flex;flex-direction:column;max-height:100%;overflow:hidden}
.col-hd{display:flex;align-items:center;justify-content:space-between;padding:6px 9px;border-bottom:1px solid var(--border);flex-shrink:0}
.col-title{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted-lt)}
.col-badge{font-family:var(--mono);font-size:9px;background:var(--bg3);color:var(--muted-lt);padding:1px 5px;border-radius:10px}
.col-body{flex:1;padding:5px;display:flex;flex-direction:column;gap:4px;overflow-y:auto;min-height:36px}
.col-body.drag-over{background:rgba(0,229,160,.04)}
.card{background:var(--bg2);border:1px solid var(--border);border-radius:var(--radius);padding:7px;cursor:grab;transition:border-color .2s;user-select:none}
.card:hover{border-color:rgba(0,229,160,.3)}
.card.dragging{opacity:.35}
.card.working{border-color:rgba(0,229,160,.5);animation:pulse-border 1.5s infinite}
.card.review-required{border-color:rgba(245,158,11,.55);box-shadow:inset 2px 0 0 var(--warn)}
@keyframes pulse-border{0%,100%{border-color:rgba(0,229,160,.25)}50%{border-color:rgba(0,229,160,.7);box-shadow:0 0 8px rgba(0,229,160,.12)}}
.card-id{font-family:var(--mono);font-size:9px;color:var(--muted);margin-bottom:2px}
.card-title{font-size:11px;font-weight:500;line-height:1.35;margin-bottom:2px}
.card-epic{font-size:10px;color:var(--muted);font-style:italic}
.card-trace{margin-top:5px;padding-top:4px;border-top:1px solid var(--border);font-size:9px;color:var(--muted-lt);cursor:default}
.card-trace summary{font-size:9px;color:var(--signal);cursor:pointer;user-select:none}
.card-trace ul{margin:4px 0 5px;padding-left:16px;line-height:1.45}
.card-trace li{margin:2px 0;overflow-wrap:anywhere}
.trace-label{margin-top:5px;color:var(--muted-lt);font-weight:600}
.trace-muted{margin-top:5px;color:var(--muted);font-style:italic}
.trace-tag{display:inline-block;margin:3px 3px 0 0;padding:2px 4px;background:var(--bg3);border-radius:3px;font-family:var(--mono)}
.trace-link{display:inline-block;margin:3px 3px 0 0;padding:2px 5px;background:var(--bg3);border:1px solid var(--border);border-radius:3px;color:var(--signal);font:9px var(--mono);cursor:pointer}
.trace-link:hover{border-color:var(--signal);color:var(--text)}
.trace-evidence{margin-top:3px;font-family:var(--mono);font-size:8px;line-height:1.5}
.trace-evidence.stale{color:var(--warn)}
.trace-evidence.unknown{color:var(--muted)}
.card-working{display:flex;align-items:center;gap:4px;margin-top:3px;font-family:var(--mono);font-size:9px;color:var(--signal)}
.card-review{margin-top:5px;padding-top:4px;border-top:1px solid rgba(245,158,11,.18);font-family:var(--mono);font-size:9px;color:var(--warn)}
.board-empty{color:var(--muted);font-size:10px;text-align:center;padding:14px 5px;opacity:.5}
.messages{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:9px}
.msg{display:flex;gap:7px;max-width:100%;width:100%}
.msg.user{align-self:flex-end;flex-direction:row-reverse}
.msg.correction-msg{align-self:stretch;max-width:100%;justify-content:center;padding:0 3px}
.msg-bubble{padding:7px 11px;border-radius:7px;font-size:12px;line-height:1.6;white-space:pre-wrap;word-break:break-word}
.msg.user .msg-bubble{background:rgba(0,229,160,.1);border:1px solid rgba(0,229,160,.2)}
.msg.assistant .msg-bubble{background:var(--bg2);border:1px solid var(--border)}
.msg.assistant .msg-bubble code{font-family:var(--mono);font-size:11px;background:var(--bg3);padding:1px 4px;border-radius:3px}
.msg.assistant .msg-bubble pre{background:var(--bg3);padding:8px;border-radius:5px;overflow-x:auto;font-size:11px;font-family:var(--mono);margin:5px 0;border:1px solid var(--border)}
.msg-meta{font-size:10px;color:var(--muted);margin-top:3px;font-family:var(--mono)}
.avatar{width:22px;height:22px;border-radius:50%;flex-shrink:0;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;margin-top:2px}
.av-user{background:rgba(0,229,160,.15);color:var(--signal)}
.av-ai{background:rgba(59,130,246,.15);color:#60a5fa}
.sys-msg{align-self:center;margin:2px 0}
.sys-bubble{text-align:center;color:var(--signal);font-family:var(--mono);font-size:10px;padding:3px 11px;background:rgba(0,229,160,.06);border-radius:20px;border:1px solid rgba(0,229,160,.14)}
.thinking{display:inline-flex;gap:4px;align-items:center}
.thinking span{width:4px;height:4px;border-radius:50%;background:var(--signal);animation:blink 1.2s infinite}
.thinking span:nth-child(2){animation-delay:.2s}
.thinking span:nth-child(3){animation-delay:.4s}
.think-row{display:flex;align-items:center;gap:8px}
.think-label{font-size:11px;color:var(--muted)}
.think-time{font-size:10px;color:var(--muted);font-family:var(--mono);margin-left:auto}
@keyframes blink{0%,80%,100%{opacity:.2}40%{opacity:1}}
.empty-chat{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;color:var(--muted);gap:5px}
.empty-chat p{font-size:11px}
.correction-card{background:var(--bg2);border:1px solid rgba(0,229,160,.2);border-radius:7px;padding:11px;width:100%;max-width:460px}
.cc-header{font-size:12px;font-weight:600;margin-bottom:7px}
.cc-label{font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em;margin-bottom:3px;font-weight:600}
.cc-input{width:100%;background:var(--bg3);border:1.5px solid var(--border);color:var(--text);font-family:var(--sans);font-size:12px;padding:6px 8px;border-radius:var(--radius);outline:none;resize:vertical;min-height:56px;transition:border-color .15s;line-height:1.5}
.cc-input:focus{border-color:rgba(0,229,160,.5)}
.cc-fi{width:100%;background:var(--bg3);border:1.5px solid var(--border);color:var(--text);font-family:var(--mono);font-size:12px;padding:5px 8px;border-radius:var(--radius);outline:none;transition:border-color .15s}
.cc-fi:focus{border-color:rgba(0,229,160,.5)}
.cc-fi::placeholder{color:var(--muted)}
.cc-actions{display:flex;gap:5px;justify-content:flex-end;margin-top:7px}
.cc-fg{margin-bottom:7px}
.chat-bar{flex-shrink:0;border-top:1px solid var(--border);background:var(--bg1);padding:7px 9px}
.skill-picker{background:var(--bg2);border:1px solid var(--border);border-radius:var(--radius);margin-bottom:5px;max-height:130px;overflow-y:auto}
.skill-opt{padding:6px 9px;cursor:pointer;font-size:11px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;transition:background .15s}
.skill-opt:last-child{border:none}
.skill-opt:hover{background:var(--bg3)}
.skill-opt-name{color:var(--signal);font-family:var(--mono);font-size:10px}
.skill-opt-desc{color:var(--muted);font-size:10px}
.input-row{display:flex;gap:5px;align-items:flex-end}
.pill{background:var(--bg3);border:1px solid var(--border);color:var(--muted-lt);font-family:var(--mono);font-size:10px;padding:3px 7px;border-radius:20px;cursor:pointer;transition:color .15s,border-color .15s;white-space:nowrap;flex-shrink:0}
.pill:hover{color:var(--signal);border-color:rgba(0,229,160,.3)}
#chatInput{flex:1;background:var(--bg2);border:1.5px solid var(--border);color:var(--text);font-family:var(--sans);font-size:12px;padding:6px 9px;border-radius:var(--radius);outline:none;resize:none;min-height:32px;max-height:96px;overflow-y:auto;transition:border-color .15s;line-height:1.5}
#chatInput:focus{border-color:rgba(0,229,160,.5)}
#chatInput::placeholder{color:var(--muted)}
.send-btn{background:var(--signal);color:var(--bg0);border:none;width:30px;height:30px;border-radius:var(--radius);cursor:pointer;font-size:14px;display:flex;align-items:center;justify-content:center;flex-shrink:0;transition:opacity .15s;font-weight:700}
.send-btn:hover{opacity:.85}
.send-btn:disabled{opacity:.4;cursor:not-allowed}
.arch-layout{display:flex;height:100%;overflow:hidden}
.arch-palette{width:170px;flex-shrink:0;border-right:1px solid var(--border);background:var(--bg1);overflow-y:auto;padding:9px}
.arch-palette h4{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin-bottom:6px;margin-top:8px}
.arch-palette h4:first-child{margin-top:0}
.arch-node-btn{display:flex;align-items:center;gap:7px;width:100%;padding:5px 7px;background:var(--bg2);border:1px solid var(--border);border-radius:var(--radius);cursor:pointer;margin-bottom:3px;transition:border-color .15s;color:var(--text);font-family:var(--sans);font-size:11px}
.arch-node-btn:hover{border-color:rgba(0,229,160,.3)}
.arch-node-btn .ni{width:18px;height:18px;border-radius:3px;display:flex;align-items:center;justify-content:center;font-size:9px;flex-shrink:0;font-family:var(--mono)}
.arch-canvas-wrap{flex:1;overflow:hidden;background:var(--bg0);display:flex;flex-direction:column;position:relative}
.arch-canvas-wrap>svg{flex:1;width:100%;cursor:default;min-height:0;display:block}
.arch-ai-chat{flex-shrink:0;border-top:1px solid var(--border);background:var(--bg1);display:flex;flex-direction:column;height:210px}
.arch-ai-chat.ai-hidden{display:none}
.arch-ai-chat-hd{display:flex;align-items:center;gap:8px;padding:4px 10px;border-bottom:1px solid var(--border);flex-shrink:0}
.arch-ai-chat-hd span{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--signal)}
.arch-ai-msgs{flex:1;overflow-y:auto;padding:7px 10px;display:flex;flex-direction:column;gap:4px;font-size:11px}
.arch-ai-hint{color:var(--muted);font-style:italic;line-height:1.6}
.arch-ai-msg-u{align-self:flex-end;background:rgba(0,229,160,.08);border:1px solid rgba(0,229,160,.15);border-radius:8px 8px 2px 8px;padding:4px 9px;max-width:80%}
.arch-ai-msg-a{align-self:flex-start;background:var(--bg2);border:1px solid var(--border);border-radius:2px 8px 8px 8px;padding:4px 9px;max-width:85%;color:var(--muted-lt)}
.arch-ai-msg-e{color:#ff4b6e;font-size:11px}
.arch-ai-bar{display:flex;gap:5px;padding:6px 10px;border-top:1px solid var(--border);flex-shrink:0;align-items:flex-end}
.arch-ai-bar textarea{flex:1;background:var(--bg2);border:1px solid var(--border);color:var(--text);font-size:11px;padding:5px 7px;border-radius:var(--radius);outline:none;font-family:var(--sans);resize:none;line-height:1.4;max-height:64px}
.arch-ai-bar textarea:focus{border-color:rgba(0,229,160,.4)}
.arch-ai-send{padding:5px 10px;font-size:14px}
.arch-toolbar-row{flex-shrink:0;background:var(--bg1);border-bottom:1px solid var(--border);padding:5px 10px;display:flex;align-items:center;gap:7px}
.arch-props{width:190px;flex-shrink:0;border-left:1px solid var(--border);background:var(--bg1);padding:11px;overflow-y:auto}
.arch-props h4{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin-bottom:9px}
.ap-row{margin-bottom:7px}
.ap-lbl{font-size:10px;color:var(--muted);margin-bottom:2px}
.arch-props input{width:100%;background:var(--bg2);border:1px solid var(--border);color:var(--text);font-size:11px;padding:4px 6px;border-radius:var(--radius);outline:none;font-family:var(--sans)}
.arch-props input:focus{border-color:rgba(0,229,160,.5)}
.iac-section{margin-top:14px;padding-top:11px;border-top:1px solid var(--border)}
.iac-section h4{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin-bottom:7px}
.git-log{flex:1;overflow-y:auto;padding:11px;display:flex;flex-direction:column;gap:2px}
.commit{display:flex;gap:9px;padding:7px 9px;border-radius:var(--radius);border:1px solid transparent;transition:border-color .15s,background .15s;align-items:flex-start}
.commit:hover{background:var(--bg2);border-color:var(--border)}
.commit-hash{font-family:var(--mono);font-size:10px;color:var(--signal);flex-shrink:0;padding-top:2px;min-width:46px}
.commit-body{flex:1;min-width:0}
.commit-msg{font-size:12px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:2px}
.commit-meta{font-size:10px;color:var(--muted);display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.spec-pill{background:rgba(0,229,160,.1);border:1px solid rgba(0,229,160,.25);color:var(--signal);font-family:var(--mono);font-size:9px;padding:1px 5px;border-radius:10px}
.git-unavail{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;gap:7px;color:var(--muted)}
.skills-hd{flex-shrink:0;border-bottom:1px solid var(--border);padding:9px 14px;display:flex;align-items:center;gap:7px;background:var(--bg1)}
.skills-hd h3{font-size:12px;font-weight:600;flex:1}
.skills-body{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:6px}
.skill-row{background:var(--bg2);border:1px solid var(--border);border-radius:var(--radius);padding:9px;display:flex;align-items:center;gap:9px;transition:border-color .15s}
.skill-row:hover{border-color:rgba(0,229,160,.25)}
.skill-info{flex:1;min-width:0}
.skill-name{font-size:12px;font-weight:600;font-family:var(--mono);color:var(--signal);margin-bottom:2px}
.skill-desc{font-size:11px;color:var(--muted-lt)}
.skill-hint{font-size:10px;color:var(--muted);font-family:var(--mono);margin-top:2px}
.create-form{background:var(--bg1);border:1px solid rgba(0,229,160,.14);border-radius:7px;padding:13px}
.create-form h4{font-size:12px;font-weight:600;margin-bottom:9px;color:var(--signal)}
.fg{margin-bottom:7px}
.fl{display:block;font-size:10px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.06em;margin-bottom:3px}
.fi,.ft{width:100%;font-family:var(--sans);font-size:12px;padding:5px 8px;border:1.5px solid var(--border);border-radius:var(--radius);background:var(--bg2);color:var(--text);outline:none;transition:border-color .15s}
.fi:focus,.ft:focus{border-color:rgba(0,229,160,.5)}
.ft{resize:vertical;min-height:56px;font-family:var(--mono);font-size:11px}
.btn{display:inline-flex;align-items:center;gap:4px;padding:4px 9px;border-radius:var(--radius);font-size:11px;font-weight:600;cursor:pointer;border:none;font-family:var(--sans);transition:opacity .15s;white-space:nowrap}
.btn-p{background:var(--signal);color:var(--bg0)}
.btn-p:hover{opacity:.88}
.btn:disabled{opacity:.45;cursor:not-allowed}
.btn-o{background:transparent;color:var(--text);border:1px solid var(--border)}
.btn-o:hover{border-color:var(--signal);color:var(--signal)}
.btn-ai{background:rgba(0,229,160,.08);color:var(--signal);border:1px solid rgba(0,229,160,.2)}
.btn-ai:hover{background:rgba(0,229,160,.15)}
.btn-sm{padding:3px 7px;font-size:10px}
.btn-danger{background:rgba(255,75,110,.1);color:#ff4b6e;border:1px solid rgba(255,75,110,.2)}
.btn-danger:hover{background:rgba(255,75,110,.2)}
.toasts{position:fixed;bottom:12px;right:12px;z-index:999;display:flex;flex-direction:column;gap:4px;pointer-events:none}
.toast{background:var(--bg2);border:1px solid var(--border);border-radius:6px;padding:7px 11px;font-size:11px;display:flex;align-items:center;gap:5px;box-shadow:0 6px 18px rgba(0,0,0,.3);animation:tin .15s ease;pointer-events:auto;max-width:290px}
.toast.ok{border-color:rgba(0,229,160,.35);color:var(--signal)}
.toast.err{border-color:rgba(255,75,110,.35);color:#ff7070}
.toast.info{border-color:var(--border);color:var(--muted-lt)}
@keyframes tin{from{transform:translateX(8px);opacity:0}to{transform:none;opacity:1}}
.settings-body{flex:1;overflow-y:auto;padding:16px;max-width:580px}
.settings-section{margin-bottom:22px}
.settings-section h4{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.1em;color:var(--muted);margin-bottom:11px;border-bottom:1px solid var(--border);padding-bottom:4px}
.setting-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:9px}
.setting-lbl{flex:1}
.setting-name{font-size:12px;color:var(--text);font-weight:500}
.setting-desc{font-size:10px;color:var(--muted);margin-top:2px;line-height:1.4}
.setting-ctrl{flex-shrink:0;display:flex;align-items:center;gap:6px}
.si{background:var(--bg3);border:1px solid var(--border);color:var(--text);font-family:var(--mono);font-size:12px;padding:4px 6px;border-radius:var(--radius);outline:none;width:96px}
.si:focus{border-color:rgba(0,229,160,.5)}
.si-wide{width:150px}
.sl-range{width:105px;accent-color:var(--signal);cursor:pointer}
.sl-val{font-family:var(--mono);font-size:11px;min-width:28px;color:var(--signal)}
.st-full{background:var(--bg3);border:1.5px solid var(--border);color:var(--text);font-family:var(--sans);font-size:12px;padding:7px 9px;border-radius:var(--radius);outline:none;width:100%;resize:vertical;min-height:68px;line-height:1.5}
.st-full:focus{border-color:rgba(0,229,160,.5)}
.toggle{position:relative;display:inline-block;width:34px;height:19px;flex-shrink:0}
.toggle input{opacity:0;width:0;height:0}
.sl-tog{position:absolute;top:0;left:0;right:0;bottom:0;background:var(--bg4);border-radius:19px;cursor:pointer;transition:.2s}
.sl-tog:before{position:absolute;content:"";height:13px;width:13px;left:3px;bottom:3px;background:white;border-radius:50%;transition:.2s}
input:checked+.sl-tog{background:var(--signal)}
input:checked+.sl-tog:before{transform:translateX(15px)}
input:disabled+.sl-tog{opacity:.4;cursor:not-allowed}
.provider-tabs{display:flex;gap:3px;margin-bottom:13px;flex-wrap:wrap}
.ptab{background:var(--bg2);border:1px solid var(--border);color:var(--muted-lt);font-family:var(--sans);font-size:11px;font-weight:500;padding:5px 12px;border-radius:var(--radius);cursor:pointer;transition:color .15s,border-color .15s,background .15s}
.ptab:hover{color:var(--text);border-color:rgba(0,229,160,.3)}
.ptab.active{background:rgba(0,229,160,.08);color:var(--signal);border-color:rgba(0,229,160,.4)}
.ps-section{animation:fadein .15s ease}
.setting-note{font-size:10px;color:var(--muted);background:rgba(255,255,255,.03);border:1px solid var(--border);border-radius:var(--radius);padding:6px 9px;margin-top:7px;line-height:1.5}
.setting-note strong{color:var(--muted-lt)}
.settings-footer{display:flex;gap:6px;justify-content:flex-end;padding-top:13px;border-top:1px solid var(--border);margin-top:5px}
.lang-tag{display:block;font-size:9px;color:var(--muted);font-family:var(--mono);margin-bottom:3px;text-transform:uppercase;letter-spacing:.06em}
.spec-candidates{margin-top:14px;width:100%;text-align:left}
.cand-title{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin-bottom:6px}
.cand-row{display:flex;align-items:center;gap:7px;padding:6px 8px;background:var(--bg2);border:1px solid var(--border);border-radius:var(--radius);margin-bottom:4px;transition:border-color .15s}
.cand-row:hover{border-color:rgba(0,229,160,.2)}
.cand-info{flex:1;min-width:0}
.cand-name{font-family:var(--mono);font-size:11px;color:var(--text);font-weight:600}
.cand-count{font-size:10px;color:var(--muted);margin-left:4px}
.cand-actions{display:flex;gap:4px;flex-shrink:0}
.spec-epic-hd{display:flex;align-items:center;gap:4px;padding:5px 0 3px;border-bottom:1px solid var(--border);margin-bottom:5px}
.epic-title-txt{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted-lt);flex:1;cursor:text;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.epic-title-txt:hover{color:var(--text)}
.epic-hd-btn{background:none;border:none;color:var(--muted);font-size:11px;cursor:pointer;padding:0 2px;line-height:1;opacity:0;transition:opacity .1s,color .1s;flex-shrink:0}
.spec-epic-hd:hover .epic-hd-btn{opacity:1}
.epic-hd-btn:hover{color:var(--signal)}
.epic-hd-btn.del-btn:hover{color:#ff4b6e}
.ta-del{color:var(--muted)}
.ta-del:hover{color:#ff4b6e !important;border-color:rgba(255,75,110,.3) !important}
.add-task-row{padding:2px 0}
.add-task-btn{background:none;border:1px dashed var(--border);color:var(--muted);font-size:10px;padding:2px 7px;border-radius:var(--radius);cursor:pointer;width:100%;text-align:left;transition:color .15s,border-color .15s}
.add-task-btn:hover{color:var(--signal);border-color:rgba(0,229,160,.3)}
.add-epic-row{padding:8px 0 4px;border-top:1px solid var(--border);margin-top:8px}
.inline-edit-input{background:var(--bg3);border:1.5px solid rgba(0,229,160,.5);color:var(--text);font-family:var(--sans);font-size:11px;padding:2px 5px;border-radius:3px;outline:none;width:100%}
.inline-edit-input:focus{border-color:var(--signal)}
.arch-toolbar-row{flex-shrink:0;background:var(--bg1);border-bottom:1px solid var(--border);padding:5px 10px;display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.c4-tabs{display:flex;gap:2px;background:var(--bg2);border:1px solid var(--border);border-radius:var(--radius);padding:2px}
.c4-tab{background:none;border:none;color:var(--muted-lt);font-size:10px;font-weight:600;padding:2px 8px;border-radius:3px;cursor:pointer;transition:background .15s,color .15s;white-space:nowrap}
.c4-tab.active{background:rgba(0,229,160,.12);color:var(--signal)}
.c4-tab:hover:not(.active){color:var(--text)}
.arch-adr-form{background:var(--bg1);border-top:1px solid var(--border);padding:10px;display:none;flex-direction:column;gap:6px}
.arch-adr-form.visible{display:flex}
.arch-adr-form label{font-size:10px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.06em}
.arch-adr-form textarea{background:var(--bg2);border:1px solid var(--border);color:var(--text);font-size:11px;padding:5px 7px;border-radius:var(--radius);outline:none;resize:vertical;min-height:48px;font-family:var(--sans)}
.arch-adr-form textarea:focus{border-color:rgba(0,229,160,.5)}
.harness-strip{height:31px;flex-shrink:0;display:flex;align-items:center;gap:8px;padding:0 14px;background:#0b1220;border-bottom:1px solid var(--border);font-family:var(--mono);font-size:9px;color:var(--muted-lt);overflow-x:auto;white-space:nowrap}
.hs-pulse{width:6px;height:6px;border-radius:50%;background:var(--signal);box-shadow:0 0 8px rgba(0,229,160,.7)}
.hs-label{color:var(--signal);font-weight:600;letter-spacing:.08em;text-transform:uppercase}
.hs-sep{width:1px;height:12px;background:var(--border);margin:0 3px}
.hs-chip{display:inline-flex;align-items:center;gap:4px;color:var(--muted-lt)}
.hs-chip strong{color:var(--text);font-weight:500}
.hs-chip.warn strong{color:var(--warn)}
.hs-chip.safe strong{color:var(--signal)}
.evidence-scroll{flex:1;overflow-y:auto;padding:18px 20px 28px;background:var(--bg0)}
.ev-shell{max-width:1180px;margin:0 auto}
.ev-hero{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;margin-bottom:15px}
.ev-kicker{font-family:var(--mono);font-size:9px;letter-spacing:.13em;text-transform:uppercase;color:var(--signal);margin-bottom:4px}
.ev-hero h2{font-size:22px;line-height:1.25;letter-spacing:-.02em;font-weight:600}
.ev-hero p{font-size:11px;color:var(--muted-lt);margin-top:4px;max-width:580px}
.ev-actions{display:flex;gap:6px;flex-shrink:0}
.metric-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-bottom:8px}
.metric-card{position:relative;background:var(--bg1);border:1px solid var(--border);border-radius:8px;padding:12px 13px;min-height:92px;overflow:hidden}
.metric-card::after{content:'';position:absolute;left:0;right:0;bottom:0;height:2px;background:var(--metric,var(--signal));opacity:.8}
.metric-label{font-family:var(--mono);font-size:8px;letter-spacing:.09em;text-transform:uppercase;color:var(--muted);margin-bottom:9px}
.metric-value{font-family:var(--mono);font-size:19px;line-height:1.15;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.metric-note{font-size:9px;color:var(--muted-lt);margin-top:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.evidence-grid{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(280px,.65fr);gap:8px;margin-bottom:8px}
.ev-stack{display:flex;flex-direction:column;gap:8px;min-width:0}
.ev-card{background:var(--bg1);border:1px solid var(--border);border-radius:8px;overflow:hidden}
.ev-card-hd{display:flex;align-items:center;gap:8px;padding:9px 12px;border-bottom:1px solid var(--border)}
.ev-card-hd h3{font-size:11px;font-weight:600;flex:1}
.ev-tag{font-family:var(--mono);font-size:8px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);border:1px solid var(--border);border-radius:20px;padding:2px 7px}
.ev-card-body{padding:11px 12px}
.phase-rail{display:grid;grid-template-columns:repeat(6,1fr);gap:5px}
.phase{position:relative;background:var(--bg2);border:1px solid var(--border);border-radius:6px;padding:9px 8px;min-width:0}
.phase-num{font-family:var(--mono);font-size:8px;color:var(--signal);margin-bottom:5px}
.phase-name{font-size:10px;font-weight:600;margin-bottom:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.phase-gate{font-size:8px;line-height:1.35;color:var(--muted);min-height:32px}
.phase-state{display:flex;align-items:center;gap:4px;margin-top:7px;font-family:var(--mono);font-size:8px;color:var(--signal)}
.phase-state::before{content:'';width:4px;height:4px;border-radius:50%;background:currentColor}
.pending-list{display:flex;flex-direction:column;gap:5px}
.pending-row{display:grid;grid-template-columns:minmax(120px,1fr) auto auto;gap:10px;align-items:center;background:var(--bg2);border:1px solid var(--border);border-radius:6px;padding:7px 9px}
.pending-path{font-family:var(--mono);font-size:9px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--text)}
.pending-task{font-family:var(--mono);font-size:8px;color:var(--muted)}
.delta{font-family:var(--mono);font-size:9px}.delta .add{color:var(--signal)}.delta .del{color:var(--accent)}
.empty-evidence{padding:13px;border:1px dashed var(--border);border-radius:6px;text-align:center;font-size:10px;color:var(--muted)}
.review-actions{display:flex;gap:5px;margin-top:9px;justify-content:flex-end}
.debt-head{display:flex;align-items:baseline;justify-content:space-between;margin-bottom:8px}
.debt-score{font-family:var(--mono);font-size:21px}.debt-score small{font-size:10px;color:var(--muted)}
.debt-state{font-family:var(--mono);font-size:9px;color:var(--signal)}
.meter{height:5px;border-radius:5px;background:var(--bg3);overflow:hidden;margin-bottom:10px}.meter>i{display:block;height:100%;background:var(--signal);border-radius:5px;transition:width .3s}
.event-list{display:flex;flex-direction:column;gap:4px}.event-row{display:flex;gap:7px;font-family:var(--mono);font-size:8px;color:var(--muted-lt)}.event-delta{min-width:25px;color:var(--signal)}.event-delta.pos{color:var(--accent)}
.privacy-flow{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:7px;margin-bottom:10px}
.privacy-node{background:var(--bg2);border:1px solid var(--border);border-radius:6px;padding:8px;text-align:center;font-size:9px}.privacy-node strong{display:block;font-size:10px;margin-bottom:2px}.privacy-arrow{font-family:var(--mono);font-size:12px;color:var(--signal)}
.privacy-list{display:grid;gap:5px}.privacy-line{display:flex;justify-content:space-between;gap:10px;font-size:9px;color:var(--muted-lt)}.privacy-line strong{color:var(--text);font-weight:500}
.route-list{display:grid;gap:5px}.route-row{display:grid;grid-template-columns:42px 1fr auto;gap:7px;align-items:center;padding:7px;background:var(--bg2);border:1px solid var(--border);border-radius:6px}.route-lane{font-family:var(--mono);font-size:8px;text-transform:uppercase;color:#60a5fa}.route-row:nth-child(2) .route-lane{color:var(--signal)}.route-row:nth-child(3) .route-lane{color:#bc8cff}.route-copy strong{display:block;font-size:9px}.route-copy span{display:block;font-size:8px;color:var(--muted)}
.git-section{margin-top:8px}.git-section .git-log{max-height:310px;min-height:120px;padding:8px}
.proxy-note{font-size:9px;color:var(--muted);line-height:1.5;padding:0 12px 10px}
@media(max-width:900px){.metric-grid{grid-template-columns:repeat(2,1fr)}.evidence-grid{grid-template-columns:1fr}.phase-rail{grid-template-columns:repeat(3,1fr)}.studio{grid-template-columns:220px minmax(360px,1fr)}.studio-pane:last-child{display:none}}
@media(max-width:620px){.ev-hero{align-items:flex-start;flex-direction:column}.metric-grid{grid-template-columns:1fr 1fr}.phase-rail{grid-template-columns:repeat(2,1fr)}.evidence-scroll{padding:12px}.header-right{display:none}.tab{padding:0 9px}}

/* ── Live agent changes panel ─────────────────────────────── */
.changes-panel{display:flex;flex-direction:column;height:100%;background:var(--bg1);border-right:1px solid var(--border)}
.changes-hd{flex-shrink:0;background:var(--bg2);border-bottom:1px solid var(--border);padding:8px 12px;display:flex;align-items:center;justify-content:space-between}
.changes-actions{display:flex;align-items:center;gap:6px}
.changes-hd h3{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--signal);margin:0}
.changes-hd .clear{background:none;border:1px solid var(--border);color:var(--muted-lt);font-size:10px;padding:2px 8px;border-radius:var(--radius);cursor:pointer}
.changes-hd .clear:hover{color:var(--text);border-color:var(--muted-lt)}
.changes-list{flex:1;overflow-y:auto;padding:10px;display:flex;flex-direction:column;gap:8px}
.thought-item{display:flex;gap:9px;padding:7px 9px;background:var(--bg2);border:1px solid var(--border);border-radius:var(--radius);font-size:11px;line-height:1.5;animation:fadeIn .15s ease-out}
.thought-item.step-start{border-left:3px solid var(--blue)}
.thought-item.step-done{border-left:3px solid var(--signal)}
.thought-item.step-done.fail{border-left-color:var(--accent)}
.thought-item .badge{flex-shrink:0;font-size:9px;font-weight:700;text-transform:uppercase;padding:1px 6px;border-radius:3px;background:var(--bg3);color:var(--muted-lt);white-space:nowrap}
.thought-item.step-start .badge{color:#60a5fa}
.thought-item.step-done .badge{color:var(--signal)}
.thought-item.step-done.fail .badge{color:var(--accent)}
.thought-item .ts{font-size:9px;color:var(--muted);white-space:nowrap;margin-left:auto}
.thought-item .text{color:var(--text);font-family:var(--mono);white-space:pre-wrap;word-break:break-word}
.thought-item .text b{color:var(--signal)}
.thought-item .domain{color:#60a5fa;font-weight:600;font-size:10px;margin-right:4px}
.thought-item.file-change{display:block;border-left:3px solid var(--signal)}
.thought-item.file-change.proposed{border-left-color:var(--warn)}
.thought-item.file-change.discarded{border-left-color:var(--muted)}
.thought-item.file-change summary{cursor:pointer;color:var(--text);font-family:var(--mono);font-size:10px}
.thought-item.file-change pre{max-height:360px;overflow:auto;margin:8px 0 0;padding:8px;background:var(--bg1);border:1px solid var(--border);border-radius:var(--radius);font:10px/1.5 var(--mono);white-space:pre}
@keyframes fadeIn{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:translateY(0)}}
.empty-changes{flex:1;display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:11px;font-style:italic}
${PR_REVIEW_CSS}`;
  }

  private _htmlBody(): string {
    return `
<header>
  <div class="brand">&#9650; ALPAQUITAY</div>
  <nav class="tabs">
    <button class="tab active" data-tab="studio">Work</button>
    ${DOCS_TAB_BUTTON}
    <button class="tab" data-tab="git">Evidence</button>
    <button class="tab" data-tab="arch">Architecture</button>
    <button class="tab" data-tab="skills">Agents</button>
    <button class="tab" data-tab="changes">Changes</button>
    <button class="tab" data-tab="settings">Settings</button>
  </nav>
  <div class="header-right">
    <select id="modelSel"><option value="">Loading...</option></select>
    <button class="cfg-btn" id="cfgBtn" title="Configure provider">&#9881;</button>
  </div>
</header>
${HUX_FLOW_HTML}
<div class="harness-strip" id="harnessStrip">
  <span class="hs-pulse"></span><span class="hs-label">Harness active</span>
  <span class="hs-sep"></span><span class="hs-chip">workspace <strong id="hsWorkspace">detecting</strong></span>
  <span class="hs-sep"></span><span class="hs-chip">stack <strong id="hsStack">detecting</strong></span>
  <span class="hs-sep"></span><span class="hs-chip" id="hsDebtChip">debt <strong id="hsDebt">0/100</strong></span>
  <span class="hs-sep"></span><span class="hs-chip" id="hsDiffChip">review <strong id="hsDiffs">0 diffs</strong></span>
  <span style="flex:1"></span><span class="hs-chip safe" id="hsPrivacyChip">privacy <strong id="hsPrivacy">local-first</strong></span>
</div>
<main>
  <div class="panel active" id="panel-studio">
    <div class="studio">
      <div class="studio-pane">
        <div class="pane-hd">
          <span>Spec</span>
          <button class="btn btn-o btn-sm" id="reloadSpecBtn">&#8635;</button>
          <button class="btn btn-ai btn-sm" id="regenSpecBtn">Regen</button>
        </div>
        <div id="regenPanel" style="display:none">
          <div class="regen-panel">
            <h4>Regenerate spec with AI</h4>
            <textarea id="regenCtx" placeholder="Describe the project (optional)..."></textarea>
            <div class="rf">
              <button class="btn btn-o btn-sm" id="regenCancel">Cancel</button>
              <button class="btn btn-p btn-sm" id="regenConfirm">Generate</button>
            </div>
          </div>
        </div>
        <div class="spec-scroll" id="specBody">
          <div class="spec-empty">
            <div class="wm">ALPAQUITAY</div>
            <p>No spec.md found.</p>
            <button class="btn btn-ai" id="createSpecBtn">+ Create with AI</button>
          </div>
        </div>
      </div>
      <div class="studio-pane">
        <div class="pane-hd">
          <span>Board</span>
          <small style="color:var(--muted);font-size:9px">Press Start on a card, or drag it to In Progress</small>
        </div>
        <div class="board-cols">
          <div class="col">
            <div class="col-hd"><span class="col-title">Backlog</span><span class="col-badge" id="bdg-backlog">0</span></div>
            <div class="col-body" id="cards-backlog" data-status="backlog"></div>
          </div>
          <div class="col">
            <div class="col-hd"><span class="col-title" style="color:#60a5fa">Todo</span><span class="col-badge" id="bdg-todo">0</span></div>
            <div class="col-body" id="cards-todo" data-status="todo"></div>
          </div>
          <div class="col">
            <div class="col-hd"><span class="col-title" style="color:var(--warn)">In Progress</span><span class="col-badge" id="bdg-in-progress">0</span></div>
            <div class="col-body" id="cards-in-progress" data-status="in-progress"></div>
          </div>
          <div class="col">
            <div class="col-hd"><span class="col-title" style="color:var(--signal)">Done</span><span class="col-badge" id="bdg-done">0</span></div>
            <div class="col-body" id="cards-done" data-status="done"></div>
          </div>
        </div>
      </div>
      <div class="studio-pane">
        <div class="pane-hd"><span>Chat</span></div>
        <div class="messages" id="messages">
          <div class="empty-chat" id="emptyChat">
            <div class="wm">ALPAQUITAY</div>
            <p>Ask anything or use /skill</p>
          </div>
        </div>
        <div class="chat-bar">
          <div class="skill-picker" id="skillPicker" style="display:none"></div>
          ${HUX_QUICK_HTML}
          <div class="input-row">
            <button class="pill" id="skillToggle">/skill</button>
            <textarea id="chatInput" placeholder="Ask something..." rows="1"></textarea>
            <button class="send-btn" id="sendBtn">&#8593;</button>
          </div>
        </div>
      </div>
    </div>
  </div>
<div class="panel" id="panel-changes">
  <div class="changes-panel">
    <div class="changes-hd">
      <h3>Live changes</h3>
      <div class="changes-actions">
        <button class="btn btn-danger btn-sm" data-harness-command="no" title="Discard every pending change">Discard all</button>
        <button class="btn btn-p btn-sm" data-harness-command="si aplicar" title="Apply every pending change and run the quality gates">Revisar, aplicar y comprobar</button>
        <button class="clear" id="changesClear" title="Clear">Clear</button>
      </div>
    </div>
    <div class="changes-list" id="changesList">
      <div class="empty-changes">Code changes and progress will appear here</div>
    </div>
  </div>
</div>
${DOCS_HTML}
  <div class="panel" id="panel-arch">
    <div class="arch-toolbar-row">
      <button class="btn btn-o btn-sm" id="archSaveBtn">Save</button>
      <button class="btn btn-o btn-sm" id="archClearBtn">Clear</button>
      <button class="btn btn-o btn-sm" id="archReinferBtn" title="Re-detect the system architecture from the workspace and spec">&#8635; Re-infer</button>
      <button class="btn btn-ai btn-sm" id="archAssessBtn">&#9650; Assess</button>
      <button class="btn btn-o btn-sm" id="archAdrBtn">ADR</button>
      <span style="flex:1"></span>
      <div class="c4-tabs" title="C4 diagram level">
        <button class="c4-tab active" data-c4="context">Context</button>
        <button class="c4-tab" data-c4="container">Container</button>
        <button class="c4-tab" data-c4="component">Component</button>
      </div>
      <button class="btn btn-ai btn-sm" id="archAiToggle">&#9650; AI</button>
      <span style="font-size:10px;color:var(--muted)">Click&middot;Drag&middot;Shift+click&middot;Delete</span>
    </div>
    <div class="arch-adr-form" id="archAdrForm">
      <label>Context (current architecture situation)</label>
      <textarea id="archAdrCtx" placeholder="We are using a monolithic Spring Boot application..."></textarea>
      <label>Decision (what are you considering?)</label>
      <textarea id="archAdrDec" placeholder="We will extract the payment module into a microservice..."></textarea>
      <div style="display:flex;gap:6px;justify-content:flex-end">
        <button class="btn btn-o btn-sm" id="archAdrCancel">Cancel</button>
        <button class="btn btn-p btn-sm" id="archAdrSubmit">Create ADR</button>
      </div>
    </div>
    <div class="arch-layout">
      <div class="arch-palette">
        <h4>Compute</h4>
        <button class="arch-node-btn" data-type="lambda"><span class="ni" style="background:rgba(255,153,0,.15);color:#ff9900">fn</span>Lambda</button>
        <button class="arch-node-btn" data-type="container"><span class="ni" style="background:rgba(59,130,246,.15);color:#3b82f6">[]</span>Container</button>
        <button class="arch-node-btn" data-type="service"><span class="ni" style="background:rgba(0,229,160,.1);color:var(--signal)">svc</span>Service</button>
        <h4>Network</h4>
        <button class="arch-node-btn" data-type="api"><span class="ni" style="background:rgba(139,92,246,.15);color:#8b5cf6">api</span>API Gateway</button>
        <button class="arch-node-btn" data-type="cdn"><span class="ni" style="background:rgba(236,72,153,.15);color:#ec4899">cdn</span>CDN</button>
        <button class="arch-node-btn" data-type="client"><span class="ni" style="background:rgba(255,255,255,.06);color:var(--muted-lt)">&lt;/&gt;</span>Client</button>
        <h4>Data</h4>
        <button class="arch-node-btn" data-type="db"><span class="ni" style="background:rgba(59,130,246,.15);color:#3b82f6">db</span>Database</button>
        <button class="arch-node-btn" data-type="storage"><span class="ni" style="background:rgba(245,158,11,.15);color:var(--warn)">s3</span>Storage</button>
        <button class="arch-node-btn" data-type="queue"><span class="ni" style="background:rgba(0,229,160,.1);color:var(--signal)">q</span>Queue</button>
        <button class="arch-node-btn" data-type="cache"><span class="ni" style="background:rgba(255,75,110,.15);color:#ff4b6e">$</span>Cache</button>
        <h4>Security</h4>
        <button class="arch-node-btn" data-type="auth"><span class="ni" style="background:rgba(139,92,246,.15);color:#8b5cf6">auth</span>Auth</button>
      </div>
      <div class="arch-canvas-wrap">
        <svg id="archCanvas" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <marker id="arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
              <path d="M0,0 L0,6 L8,3 z" fill="rgba(107,114,128,.6)"/>
            </marker>
          </defs>
          <g id="archEdgesGroup"></g>
          <g id="archNodesGroup"></g>
        </svg>
        <div class="arch-ai-chat" id="archAiChat">
          <div class="arch-ai-chat-hd">
            <span>AI Architect</span>
            <small style="color:var(--muted);font-size:10px">Describe what to design or modify</small>
          </div>
          <div class="arch-ai-msgs" id="archAiMsgs">
            <div class="arch-ai-hint" id="archAiHint">Try: <em>"Design microservices for e-commerce"</em> &middot; <em>"Add Redis cache between API and DB"</em> &middot; <em>"Convert to serverless on AWS"</em></div>
          </div>
          <div class="arch-ai-bar">
            <textarea id="archAiInput" placeholder="Describe the architecture to design or modify..." rows="2"></textarea>
            <button class="btn btn-ai arch-ai-send" id="archAiSend">&#8593;</button>
          </div>
        </div>
      </div>
      <div class="arch-props" id="archProps">
        <h4>Properties</h4>
        <div id="archPropsContent" style="color:var(--muted);font-size:11px">Select a node</div>
        <div class="iac-section">
          <h4>Export as IaC</h4>
          <div style="display:flex;flex-direction:column;gap:4px">
            <button class="btn btn-o btn-sm" data-fmt="terraform">Terraform (AWS)</button>
            <button class="btn btn-o btn-sm" data-fmt="cdk">AWS CDK (TS)</button>
            <button class="btn btn-o btn-sm" data-fmt="bicep">Azure Bicep</button>
            <button class="btn btn-o btn-sm" data-fmt="gcp">GCP YAML</button>
          </div>
        </div>
      </div>
    </div>
  </div>
  <div class="panel" id="panel-git">
    <div class="evidence-scroll">
      <div class="ev-shell">
        <div class="ev-hero">
          <div>
            <div class="ev-kicker">Delivery control plane</div>
            <h2>Evidence before autonomy.</h2>
            <p>Every route, write, and Done transition is bounded by a reviewable gate. DORA/SPACE/DevEx metrics are labeled measured, proxy or N/D — never invented.</p>
          </div>
          <div class="ev-actions">
            <button class="btn btn-o" data-harness-command="onboard">Run onboarding</button>
            <button class="btn btn-p" id="refreshHarnessBtn">&#8635; Refresh evidence</button>
          </div>
        </div>

        <div class="metric-grid">
          <div class="metric-card" style="--metric:#60a5fa"><div class="metric-label">Repository signal</div><div class="metric-value" id="evDoraLevel">—</div><div class="metric-note" id="evDoraNote">Waiting for git history</div><div class="metric-note" id="evDoraMetrics"></div></div>
          <div class="metric-card" style="--metric:var(--signal)"><div class="metric-label">Agentic debt</div><div class="metric-value" id="evDebtScore">0 / 100</div><div class="metric-note" id="evDebtNote">Healthy operating range</div></div>
          <div class="metric-card" style="--metric:var(--warn)"><div class="metric-label">Review queue</div><div class="metric-value" id="evPendingCount">0 files</div><div class="metric-note" id="evPendingNote">No workspace writes pending</div></div>
          <div class="metric-card" style="--metric:#bc8cff"><div class="metric-label">Session economy</div><div class="metric-value" id="evEconomy">0 / 0</div><div class="metric-note">local operations / LLM calls</div></div>
        </div>

        <div class="evidence-grid">
          <div class="ev-stack">
            <section class="ev-card">
              <div class="ev-card-hd"><h3>Executable SDLC gates</h3><span class="ev-tag">FABLE-5</span></div>
              <div class="ev-card-body">
                <div class="phase-rail">
                  <div class="phase"><div class="phase-num">01</div><div class="phase-name">Requirements</div><div class="phase-gate">objective · scope · owner</div><div class="phase-state">routed</div></div>
                  <div class="phase"><div class="phase-num">02</div><div class="phase-name">Design</div><div class="phase-gate">ADR · dependency check</div><div class="phase-state">enforced</div></div>
                  <div class="phase"><div class="phase-num">03</div><div class="phase-name">Build</div><div class="phase-gate">preview · policy · checkpoint</div><div class="phase-state">enforced</div></div>
                  <div class="phase"><div class="phase-num">04</div><div class="phase-name">Test</div><div class="phase-gate">real command · green exit</div><div class="phase-state">evidence</div></div>
                  <div class="phase"><div class="phase-num">05</div><div class="phase-name">Deploy</div><div class="phase-gate">approval · rollback</div><div class="phase-state">human gate</div></div>
                  <div class="phase"><div class="phase-num">06</div><div class="phase-name">Maintain</div><div class="phase-gate">runbook · owner · learning</div><div class="phase-state">tracked</div></div>
                </div>
              </div>
            </section>

            <section class="ev-card">
              <div class="ev-card-hd"><h3>Diff-first review queue</h3><span class="ev-tag" id="pendingTag">0 pending</span></div>
              <div class="ev-card-body">
                <div class="pending-list" id="pendingList"><div class="empty-evidence">No pending changes. The harness writes only after review.</div></div>
                <div class="review-actions" id="pendingActions" style="display:none">
                  <button class="btn btn-danger" data-harness-command="no">Discard all</button>
                  <button class="btn btn-p" data-harness-command="si aplicar">Revisar, aplicar y comprobar</button>
                </div>
              </div>
            </section>

            <section class="ev-card git-section">
              <div class="ev-card-hd"><h3>Traceable Git history</h3><span class="ev-tag">#SPEC links</span><button class="btn btn-o btn-sm" id="refreshGitBtn">&#8635;</button></div>
              <div class="proxy-note">DORA values above are repository-derived proxies. Connect deployment and incident events before treating them as operational DORA measurements.</div>
              <div class="git-log" id="gitLog"><div class="git-unavail"><p style="font-size:11px">Loading...</p></div></div>
            </section>
          </div>

          <div class="ev-stack">
            <section class="ev-card">
              <div class="ev-card-hd"><h3>Debt ceiling</h3><span class="ev-tag">blocks Build at 100</span></div>
              <div class="ev-card-body">
                <div class="debt-head"><div class="debt-score" id="debtScore">0 <small>/ 100</small></div><div class="debt-state" id="debtState">healthy</div></div>
                <div class="meter"><i id="debtMeter" style="width:0%"></i></div>
                <div class="event-list" id="debtEvents"><div class="empty-evidence">No debt events yet.</div></div>
              </div>
            </section>

            <section class="ev-card">
              <div class="ev-card-hd"><h3>Specialist routing</h3><span class="ev-tag">one agent · one receipt</span></div>
              <div class="ev-card-body route-list">
                <div class="route-row"><div class="route-lane">Flash</div><div class="route-copy"><strong>Local reception</strong><span>questions · ideas · zero-cost commands</span></div><button class="btn btn-o btn-sm" data-route-prompt="Explain this project">Try</button></div>
                <div class="route-row"><div class="route-lane">Build</div><div class="route-copy"><strong>Diff-first implementation</strong><span>plan · preview · apply · verify</span></div><button class="btn btn-o btn-sm" data-route-prompt="Create tests for the selected task">Try</button></div>
                <div class="route-row"><div class="route-lane">Deep</div><div class="route-copy"><strong>Registered specialist</strong><span>security · QA · architecture · DevOps</span></div><button class="btn btn-o btn-sm" data-route-prompt="Assess DORA and design a deployment plan">Try</button></div>
              </div>
            </section>

            <section class="ev-card">
              <div class="ev-card-hd"><h3>Privacy boundary</h3><span class="ev-tag" id="privacyTag">checking</span></div>
              <div class="ev-card-body">
                <div class="privacy-flow"><div class="privacy-node"><strong>Workspace</strong>local context</div><div class="privacy-arrow">&#8594;</div><div class="privacy-node"><strong id="privacyProvider">Provider</strong><span id="privacyDestination">sanitized boundary</span></div></div>
                <div class="privacy-list">
                  <div class="privacy-line"><span>Telemetry</span><strong id="privacyTelemetry">Off by default</strong></div>
                  <div class="privacy-line"><span>Cloud redaction</span><strong id="privacyRedactions">Boundary ready</strong></div>
                  <div class="privacy-line"><span>Keys</span><strong>VS Code SecretStorage</strong></div>
                  <div class="privacy-line"><span>Intermediary servers</span><strong>None</strong></div>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  </div>
  <div class="panel" id="panel-settings">
    <div class="settings-body">

      <!-- ── AI Provider ─────────────────────────────────────────────────── -->
      <div class="settings-section">
        <h4>AI Provider</h4>
        <div class="provider-tabs" id="providerTabs">
          <button class="ptab" data-p="local-wasm">Alpaquitay AI · Local</button>
          <button class="ptab active" data-p="anthropic">Anthropic</button>
          <button class="ptab" data-p="openai">OpenAI</button>
          <button class="ptab" data-p="qwen">Qwen</button>
          <button class="ptab" data-p="gemini">Gemini</button>
          <button class="ptab" data-p="kimi">Kimi</button>
          <button class="ptab" data-p="zhipu">Z.ai GLM</button>
          <button class="ptab" data-p="openrouter">OpenRouter</button>
          <button class="ptab" data-p="github-models">GitHub Models</button>
          <button class="ptab" data-p="workers-ai">Workers AI</button>
          <button class="ptab" data-p="ollama">Ollama</button>
          <button class="ptab" data-p="lmstudio">LM Studio</button>
        </div>

        <div class="setting-row">
          <div class="setting-lbl"><div class="setting-name">Preferred provider</div><div class="setting-desc">Choose which provider Alpaquitay uses by default</div></div>
          <div class="setting-ctrl"><select class="si si-wide" id="s-preferred-provider">
            <option value="auto">Automatic (local first)</option>
            <option value="local-wasm">Alpaquitay AI · Qwen 2.5 (on-device)</option>
            <option value="ollama">Ollama</option><option value="lmstudio">LM Studio</option>
            <option value="anthropic">Anthropic</option><option value="openai">OpenAI</option>
            <option value="qwen">Qwen (Model Studio)</option>
            <option value="gemini">Gemini (AI Studio)</option>
            <option value="kimi">Moonshot Kimi</option>
            <option value="zhipu">Z.ai / Zhipu GLM</option>
            <option value="openrouter">OpenRouter (free tier)</option>
            <option value="github-models">GitHub Models (free tier)</option>
            <option value="workers-ai">Cloudflare Workers AI (free tier)</option>
          </select></div>
        </div>

        <div id="ps-local-wasm" class="ps-section" style="display:none">
          <div class="setting-note">Alpaquitay AI runs Qwen 2.5 Coder on this device. The model downloads on the first prompt and is cached locally; prompts and answers stay on this machine.</div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Enable local model</div><div class="setting-desc">Register Alpaquitay AI as an available provider</div></div>
            <div class="setting-ctrl"><input id="s-localEngine-enabled" type="checkbox" aria-label="Enable Alpaquitay AI local model"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Model</div><div class="setting-desc">Runs with WebGPU when available, otherwise Wasm</div></div>
            <div class="setting-ctrl"><select class="si si-wide" id="s-localEngine-model"><option value="qwen2.5-coder-1.5b-instruct">Qwen 2.5 Coder · 1.5B</option></select></div>
          </div>
        </div>

        <!-- Anthropic -->
        <div id="ps-anthropic" class="ps-section">
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Model</div><div class="setting-desc" id="anthropic-model-desc">200k context</div></div>
            <div class="setting-ctrl"><select class="si si-wide" id="s-anthropic-model"></select></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Max output tokens</div><div class="setting-desc">Overrides global limit for this provider</div></div>
            <div class="setting-ctrl"><input class="si" id="s-anthropic-maxTokens" type="number" min="256" max="128000" step="256" value="4096"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Base URL</div><div class="setting-desc">Override for proxies or compatible APIs</div></div>
            <div class="setting-ctrl"><input class="si si-wide" id="s-anthropic-baseUrl" type="text" placeholder="https://api.anthropic.com/v1"></div>
          </div>
          <div class="setting-note" id="anthropic-privacy-note" style="display:none"></div>
          <div class="setting-note">API key is stored in OS keychain. Use <strong>Ctrl+Alt+A &gt; Configure AI Provider</strong> to set it.</div>
        </div>

        <!-- OpenAI -->
        <div id="ps-openai" class="ps-section" style="display:none">
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Model</div><div class="setting-desc" id="openai-model-desc">128k context</div></div>
            <div class="setting-ctrl"><select class="si si-wide" id="s-openai-model"></select></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Max output tokens</div><div class="setting-desc">Overrides global limit for this provider</div></div>
            <div class="setting-ctrl"><input class="si" id="s-openai-maxTokens" type="number" min="256" max="65536" step="256" value="4096"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Base URL</div><div class="setting-desc">Override for Azure OpenAI or compatible APIs</div></div>
            <div class="setting-ctrl"><input class="si si-wide" id="s-openai-baseUrl" type="text" placeholder="https://api.openai.com/v1"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Reasoning effort</div><div class="setting-desc">For reasoning models (GPT-5/6, o-series). Empty = model default</div></div>
            <div class="setting-ctrl"><select class="si si-wide" id="s-openai-reasoningEffort">
              <option value="">Model default</option>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="xhigh">Extra high</option>
              <option value="max">Max</option>
            </select></div>
          </div>
          <div class="setting-note">API key is stored in OS keychain. Use <strong>Ctrl+Alt+A &gt; Configure AI Provider</strong> to set it.</div>
        </div>

        <!-- Qwen (Alibaba Cloud Model Studio) -->
        <div id="ps-qwen" class="ps-section" style="display:none">
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Model</div><div class="setting-desc" id="qwen-model-desc">1M context</div></div>
            <div class="setting-ctrl"><select class="si si-wide" id="s-qwen-model"></select></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Max output tokens</div><div class="setting-desc">Overrides global limit for this provider</div></div>
            <div class="setting-ctrl"><input class="si" id="s-qwen-maxTokens" type="number" min="256" max="131072" step="256" value="4096"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Base URL</div><div class="setting-desc">OpenAI-compatible endpoint (Singapore/Intl by default)</div></div>
            <div class="setting-ctrl"><input class="si si-wide" id="s-qwen-baseUrl" type="text" placeholder="https://dashscope-intl.aliyuncs.com/compatible-mode/v1"></div>
          </div>
          <div class="setting-note">API key is stored in OS keychain. Use <strong>Ctrl+Alt+A &gt; Configure AI Provider</strong> to set it. Beijing region: <code>https://dashscope.aliyuncs.com/compatible-mode/v1</code></div>
        </div>

        <!-- Gemini (Google AI Studio, native generateContent) -->
        <div id="ps-gemini" class="ps-section" style="display:none">
          <div class="setting-note">Gemini 4 uses implicit caching — no explicit cache calls — and thinking tokens count inside the output budget (min 32,768).</div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Model</div><div class="setting-desc" id="gemini-model-desc">1M context</div></div>
            <div class="setting-ctrl"><select class="si si-wide" id="s-gemini-model"></select></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Max output tokens</div><div class="setting-desc">Minimum 32,768 for Gemini 4 (thinking included)</div></div>
            <div class="setting-ctrl"><input class="si" id="s-gemini-maxTokens" type="number" min="256" max="131072" step="256" value="4096"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Base URL</div><div class="setting-desc">AI Studio endpoint (override for proxies)</div></div>
            <div class="setting-ctrl"><input class="si si-wide" id="s-gemini-baseUrl" type="text" placeholder="https://generativelanguage.googleapis.com/v1beta"></div>
          </div>
          <div class="setting-note" id="gemini-privacy-note" style="display:none"></div>
          <div class="setting-note">API key is stored in OS keychain. Use <strong>Ctrl+Alt+A &gt; Configure AI Provider</strong> to set it.</div>
        </div>

        <!-- Kimi (Moonshot AI, OpenAI-compatible) -->
        <div id="ps-kimi" class="ps-section" style="display:none">
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Model</div><div class="setting-desc" id="kimi-model-desc">1M context</div></div>
            <div class="setting-ctrl"><select class="si si-wide" id="s-kimi-model"></select></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Max output tokens</div><div class="setting-desc">Overrides global limit for this provider</div></div>
            <div class="setting-ctrl"><input class="si" id="s-kimi-maxTokens" type="number" min="256" max="131072" step="256" value="4096"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Base URL</div><div class="setting-desc">OpenAI-compatible endpoint</div></div>
            <div class="setting-ctrl"><input class="si si-wide" id="s-kimi-baseUrl" type="text" placeholder="https://api.moonshot.ai/v1"></div>
          </div>
          <div class="setting-note">API key is stored in OS keychain. Use <strong>Ctrl+Alt+A &gt; Configure AI Provider</strong> to set it.</div>
        </div>

        <!-- Z.ai / Zhipu GLM (OpenAI-compatible) -->
        <div id="ps-zhipu" class="ps-section" style="display:none">
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Model</div><div class="setting-desc" id="zhipu-model-desc">1M context</div></div>
            <div class="setting-ctrl"><select class="si si-wide" id="s-zhipu-model"></select></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Max output tokens</div><div class="setting-desc">Overrides global limit for this provider</div></div>
            <div class="setting-ctrl"><input class="si" id="s-zhipu-maxTokens" type="number" min="256" max="131072" step="256" value="4096"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Base URL</div><div class="setting-desc">Coding Plan: <code>https://api.z.ai/api/coding/paas/v4</code></div></div>
            <div class="setting-ctrl"><input class="si si-wide" id="s-zhipu-baseUrl" type="text" placeholder="https://api.z.ai/api/paas/v4"></div>
          </div>
          <div class="setting-note">API key is stored in OS keychain. Use <strong>Ctrl+Alt+A &gt; Configure AI Provider</strong> to set it.</div>
        </div>

        <!-- OpenRouter (free tier models with :free suffix) -->
        <div id="ps-openrouter" class="ps-section" style="display:none">
          <div class="setting-note">Free tier: pick a model ending in <code>:free</code>. Rate-limited; the upstream provider may log or train on prompts per its own terms.</div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Model</div><div class="setting-desc" id="openrouter-model-desc">context</div></div>
            <div class="setting-ctrl"><select class="si si-wide" id="s-openrouter-model"></select></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Max output tokens</div><div class="setting-desc">Overrides global limit for this provider</div></div>
            <div class="setting-ctrl"><input class="si" id="s-openrouter-maxTokens" type="number" min="256" max="131072" step="256" value="4096"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Base URL</div><div class="setting-desc">OpenAI-compatible endpoint</div></div>
            <div class="setting-ctrl"><input class="si si-wide" id="s-openrouter-baseUrl" type="text" placeholder="https://openrouter.ai/api/v1"></div>
          </div>
          <div class="setting-note" id="openrouter-privacy-note" style="display:none"></div>
          <div class="setting-note">API key is stored in OS keychain (openrouter.ai/keys). Use <strong>Ctrl+Alt+A &gt; Configure AI Provider</strong> to set it.</div>
        </div>

        <!-- GitHub Models (free tier, PAT auth) -->
        <div id="ps-github-models" class="ps-section" style="display:none">
          <div class="setting-note">Free tier with a GitHub PAT. Rate-limited per model; prompts are retained briefly for abuse monitoring, not used for training.</div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Model</div><div class="setting-desc" id="github-models-model-desc">context</div></div>
            <div class="setting-ctrl"><select class="si si-wide" id="s-github-models-model"></select></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Max output tokens</div><div class="setting-desc">Overrides global limit for this provider</div></div>
            <div class="setting-ctrl"><input class="si" id="s-github-models-maxTokens" type="number" min="256" max="131072" step="256" value="4096"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Base URL</div><div class="setting-desc">OpenAI-compatible inference endpoint</div></div>
            <div class="setting-ctrl"><input class="si si-wide" id="s-github-models-baseUrl" type="text" placeholder="https://models.github.ai/inference"></div>
          </div>
          <div class="setting-note" id="github-models-privacy-note" style="display:none"></div>
          <div class="setting-note">API key is your GitHub PAT, stored in OS keychain. Use <strong>Ctrl+Alt+A &gt; Configure AI Provider</strong> to set it.</div>
        </div>

        <!-- Cloudflare Workers AI (free tier, account-scoped) -->
        <div id="ps-workers-ai" class="ps-section" style="display:none">
          <div class="setting-note">Free tier: 10,000 neurons/day on your Cloudflare account. Put your Account ID in the Base URL and an API token with Workers AI permission as the key.</div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Model</div><div class="setting-desc" id="workers-ai-model-desc">context</div></div>
            <div class="setting-ctrl"><select class="si si-wide" id="s-workers-ai-model"></select></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Max output tokens</div><div class="setting-desc">Overrides global limit for this provider</div></div>
            <div class="setting-ctrl"><input class="si" id="s-workers-ai-maxTokens" type="number" min="256" max="131072" step="256" value="4096"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Base URL</div><div class="setting-desc">Replace YOUR_ACCOUNT_ID with your Cloudflare Account ID</div></div>
            <div class="setting-ctrl"><input class="si si-wide" id="s-workers-ai-baseUrl" type="text" placeholder="https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1"></div>
          </div>
          <div class="setting-note" id="workers-ai-privacy-note" style="display:none"></div>
          <div class="setting-note">API token is stored in OS keychain. Use <strong>Ctrl+Alt+A &gt; Configure AI Provider</strong> to set it.</div>
        </div>

        <!-- Ollama -->
        <div id="ps-ollama" class="ps-section" style="display:none">
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Model</div><div class="setting-desc">Any model pulled via <code>ollama pull</code></div></div>
            <div class="setting-ctrl"><input class="si si-wide" id="s-ollama-model" type="text" placeholder="codellama:7b"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Max output tokens</div><div class="setting-desc">num_predict value sent to Ollama</div></div>
            <div class="setting-ctrl"><input class="si" id="s-ollama-maxTokens" type="number" min="256" max="32768" step="256" value="2048"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Endpoint</div><div class="setting-desc">Local Ollama server address</div></div>
            <div class="setting-ctrl"><input class="si si-wide" id="s-ollama-endpoint" type="text" placeholder="http://localhost:11434"></div>
          </div>
        </div>

        <!-- LM Studio -->
        <div id="ps-lmstudio" class="ps-section" style="display:none">
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Max output tokens</div><div class="setting-desc">max_tokens sent to LM Studio</div></div>
            <div class="setting-ctrl"><input class="si" id="s-lmstudio-maxTokens" type="number" min="256" max="32768" step="256" value="2048"></div>
          </div>
          <div class="setting-row">
            <div class="setting-lbl"><div class="setting-name">Endpoint</div><div class="setting-desc">LM Studio local server address</div></div>
            <div class="setting-ctrl"><input class="si si-wide" id="s-lmstudio-endpoint" type="text" placeholder="http://localhost:1234"></div>
          </div>
          <div class="setting-note">Model is selected inside LM Studio. The extension uses whichever model is loaded there.</div>
        </div>
      </div>

      <!-- ── Task routing ────────────────────────────────────────────────── -->
      <div class="settings-section">
        <h4>Task Routing</h4>
        <div class="setting-note">When enabled, Alpaquitay picks the model per task — explore (fast/cheap), code (balanced) or architect (reasoning/long context) — using the catalog, capabilities and recent provider metrics. Fallback retries transient errors (429/5xx/timeouts) and can switch providers without crossing the privacy boundary.</div>
        <div class="setting-row">
          <div class="setting-lbl"><div class="setting-name">Enable task routing</div><div class="setting-desc">Auto-select model per task profile</div></div>
          <div class="setting-ctrl"><input id="s-routing-enabled" type="checkbox"></div>
        </div>
        <div class="setting-row">
          <div class="setting-lbl"><div class="setting-name">Fallback policy</div><div class="setting-desc">On transient provider errors</div></div>
          <div class="setting-ctrl"><select class="si si-wide" id="s-routing-fallback">
            <option value="off">Off</option>
            <option value="retry">Retry same provider</option>
            <option value="retry-switch">Retry + switch provider</option>
          </select></div>
        </div>
        <div class="setting-row">
          <div class="setting-lbl"><div class="setting-name">Explore model</div><div class="setting-desc">Pin for search/read tasks — 'provider:model' or blank for auto</div></div>
          <div class="setting-ctrl"><input class="si si-wide" id="s-routing-exploreModel" type="text" placeholder="auto"></div>
        </div>
        <div class="setting-row">
          <div class="setting-lbl"><div class="setting-name">Code model</div><div class="setting-desc">Pin for edit/test/tool-calling tasks</div></div>
          <div class="setting-ctrl"><input class="si si-wide" id="s-routing-codeModel" type="text" placeholder="auto"></div>
        </div>
        <div class="setting-row">
          <div class="setting-lbl"><div class="setting-name">Architect model</div><div class="setting-desc">Pin for design/refactor/long-context tasks</div></div>
          <div class="setting-ctrl"><input class="si si-wide" id="s-routing-architectModel" type="text" placeholder="auto"></div>
        </div>
      </div>

      <!-- ── Global LLM Defaults ─────────────────────────────────────────── -->
      <div class="settings-section">
        <h4>Global Defaults</h4>
        <div class="setting-row">
          <div class="setting-lbl"><div class="setting-name">Max output tokens</div><div class="setting-desc">Fallback when provider override is not set</div></div>
          <div class="setting-ctrl"><input class="si" id="s-maxTokens" type="number" min="256" max="128000" step="256" value="4096"></div>
        </div>
        <div class="setting-row">
          <div class="setting-lbl"><div class="setting-name">Temperature</div><div class="setting-desc">0 = deterministic &nbsp; 1 = balanced &nbsp; 2 = creative</div></div>
          <div class="setting-ctrl">
            <input class="sl-range" id="s-temperature" type="range" min="0" max="2" step="0.05" value="0.3">
            <span class="sl-val" id="s-temperature-val">0.30</span>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-lbl"><div class="setting-name">Request timeout (ms)</div><div class="setting-desc">10 000 - 600 000</div></div>
          <div class="setting-ctrl"><input class="si" id="s-requestTimeout" type="number" min="10000" max="600000" step="5000" value="120000"></div>
        </div>
      </div>

      <!-- ── System Prompt ───────────────────────────────────────────────── -->
      <div class="settings-section">
        <h4>System Prompt</h4>
        <textarea class="st-full" id="s-systemPrompt" placeholder="Global AI instructions appended to every request..."></textarea>
      </div>

      <!-- ── Tools ──────────────────────────────────────────────────────── -->
      <div class="settings-section">
        <h4>Tools</h4>
        <div class="setting-row">
          <div class="setting-lbl"><div class="setting-name">Filesystem MCP</div><div class="setting-desc">Allow AI to read / write workspace files</div></div>
          <div class="setting-ctrl"><label class="toggle"><input type="checkbox" id="s-mcp-filesystem" checked><span class="sl-tog"></span></label></div>
        </div>
        <div class="setting-row">
          <div class="setting-lbl"><div class="setting-name">Git MCP</div><div class="setting-desc">Allow AI to read git history</div></div>
          <div class="setting-ctrl"><label class="toggle"><input type="checkbox" id="s-mcp-git" checked><span class="sl-tog"></span></label></div>
        </div>
      </div>

      <!-- ── Workspace ───────────────────────────────────────────────────── -->
      <div class="settings-section">
        <h4>Workspace</h4>
        <div class="setting-row">
          <div class="setting-lbl"><div class="setting-name">Organization context</div><div class="setting-desc">Team / company name injected into AI context</div></div>
          <div class="setting-ctrl"><input class="si si-wide" id="s-orgContext" type="text" placeholder="My Company"></div>
        </div>
        <div class="setting-row">
          <div class="setting-lbl"><div class="setting-name">Spec file</div><div class="setting-desc">Filename in the workspace root</div></div>
          <div class="setting-ctrl"><input class="si si-wide" id="s-specFile" type="text" placeholder="spec.md"></div>
        </div>
      </div>

      <div class="settings-footer">
        <button class="btn btn-o" id="s-reset">Restore defaults</button>
        <button class="btn btn-p" id="s-save">Save settings</button>
      </div>
    </div>
  </div>
  <div class="panel" id="panel-skills">
    <div class="skills-hd">
      <h3>Skills</h3>
      <button class="btn btn-p" id="newSkillBtn">+ New Skill</button>
    </div>
    <div class="skills-body">
      <div id="skillsList"></div>
      <div class="create-form" id="createForm" style="display:none">
        <h4>New Skill</h4>
        <div class="fg"><label class="fl">Name</label><input class="fi" id="skName" placeholder="e.g. explain-code"></div>
        <div class="fg"><label class="fl">Description</label><input class="fi" id="skDesc" placeholder="What does it do?"></div>
        <div class="fg"><label class="fl">Prompt</label><textarea class="ft" id="skPrompt" placeholder="AI instruction..."></textarea></div>
        <div style="display:flex;gap:5px;justify-content:flex-end">
          <button class="btn btn-o" id="skCancel">Cancel</button>
          <button class="btn btn-p" id="skSave">Create</button>
        </div>
      </div>
    </div>
  </div>
</main>
<div class="toasts" id="toasts"></div>
${HUX_OVERLAY_HTML}
`;
  }

  private _htmlScript(): string {
    return `
(function() {
const vscode = acquireVsCodeApi();
const S = { tab:'studio', messages:[], thinking:false, spec:null, git:null, harness:null, skills:[], models:[], skillPickerOpen:false, settings:null, arch:{ nodes:[], edges:[] } };
const workingTasks = new Set();
const reviewTasks = new Set();
const blockedTasks = new Map();
vscode.postMessage({ type:'get-models' });
vscode.postMessage({ type:'load-skills' });
vscode.postMessage({ type:'load-spec' });
vscode.postMessage({ type:'load-harness' });
document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
function switchTab(tab) {
  S.tab = tab;
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === 'panel-' + tab));
  if (tab === 'studio')   { if (S.spec) { renderSpec(); renderBoard(); } else { vscode.postMessage({ type:'load-spec' }); } }
  if (tab === 'docs')     { docsOnShow(); }
  if (tab === 'arch')     { vscode.postMessage({ type:'arch-load' }); }
  if (tab === 'git')      { if (!S.git) vscode.postMessage({ type:'load-git' }); vscode.postMessage({ type:'load-harness' }); }
  if (tab === 'settings') { if (!S.settings) vscode.postMessage({ type:'load-settings' }); }
}
window.addEventListener('message', e => {
  const msg = e.data;
  if (msg && typeof msg.type === 'string' && msg.type.indexOf('docs-') === 0) { docsOnMessage(msg); return; }
  switch (msg.type) {
    case 'models-list':            renderModels(msg.models); break;
    case 'skills-list':            S.skills = msg.skills; renderSkillsList(); renderSkillPicker(); break;
    case 'spec-data':              S.spec = msg.data; renderSpec(); renderBoard(); break;
    case 'git-log':                S.git = msg.data; renderGit(); break;
    case 'harness-status':         S.harness = msg.data; renderHarness(msg.data); break;
    case 'chat-chunk':             appendChunk(msg.content); break;
    case 'chat-done':              finishChat(msg.model); break;
    case 'chat-error':             chatError(msg.error); break;
    case 'skill-result':           showSkillResult(msg); break;
    case 'skill-needs-path':       showSkillParamForm(msg.skillId, msg.needsDesc, msg.needsSpecPath); break;
    case 'skill-needs-goal':       showSkillGoalForm(msg.skillId); break;
    case 'task-work-started':      onTaskWorkStarted(msg.taskId, msg.title); break;
    case 'task-work-review':       onTaskWorkReview(msg.taskId, msg.title, msg.files); break;
    case 'task-work-blocked':      onTaskWorkBlocked(msg.taskId, msg.title, msg.blockers); break;
    case 'task-work-done':         onTaskWorkDone(msg.taskId, msg.title); break;
    case 'task-work-error':        onTaskWorkError(msg.taskId, msg.error); break;
    case 'task-work-abort':        onTaskWorkAbort(msg.taskId, msg.title, msg.reason); break;
    case 'task-correction-needed': showCorrectionForm(msg.taskId, msg.title); break;
    case 'settings-data':          S.settings = msg.settings; renderSettings(msg.settings); break;
    case 'arch-data':              S.arch = msg.diagram || { nodes:[], edges:[] }; renderArch(); if(msg.summary) toast(msg.summary,'ok'); break;
    case 'arch-exported':          toast('Exported: ' + msg.filename, 'ok'); break;
    case 'arch-export-error':      toast('Export error: ' + msg.error, 'err'); break;
    case 'arch-chat-chunk':        appendArchAiChunk(msg.content); break;
    case 'arch-chat-done':         finishArchAiChat(msg.patch, msg.model); break;
    case 'arch-chat-error':        archAiChatError(msg.error); break;
    case 'chat-status':            setThinkingStatus(msg.phase, msg.detail); break;
    case 'agent-progress':         appendProgress(msg.sessionId, msg.step, msg.message, msg.timestamp); break;
    case 'agent-step-start':       appendStepStart(msg.sessionId, msg.step, msg.domainId, msg.useCaseId, msg.timestamp); break;
    case 'agent-step-done':        appendStepDone(msg.sessionId, msg.step, msg.success, msg.timestamp); break;
    case 'agent-file-change':       appendFileChange(msg.sessionId, msg.path, msg.status, msg.diff, msg.added, msg.removed, msg.timestamp); break;
    case 'switch-tab':             switchTab(msg.tab); break;
  }
});
function renderModels(models) {
  S.models = models;
  const sel = document.getElementById('modelSel');
  sel.innerHTML = models.length
    ? models.map(m => \`<option value="\${esc(m.id)}" data-note="\${esc(m.note??'')}">\${esc(m.label)}\${m.isLocal ? ' [local]' : ''}</option>\`).join('')
    : '<option value="">No provider available</option>';
  const active = models.find(m => m.active);
  if (active) { sel.value = active.id; }
}
function renderHarness(data) {
  if (!data) return;
  const setText = (id, value) => { const el=document.getElementById(id); if(el) el.textContent=String(value); };
  const pending = Array.isArray(data.pending) ? data.pending : [];
  document.querySelectorAll('.changes-actions [data-harness-command]').forEach(button => {
    button.disabled = pending.length === 0 || S.thinking;
  });
  const debt = data.debt || { score:0, ceiling:100, events:[] };
  const dora = data.dora || {};
  const economy = data.economy || { localOps:0, llmCalls:0 };
  const privacy = data.privacy || {};
  const ceiling = Math.max(1, Number(debt.ceiling)||100);
  const score = Math.max(0, Number(debt.score)||0);
  const debtPct = Math.min(100, Math.round((score/ceiling)*100));

  setText('hsWorkspace', data.workspace?.name || 'No folder');
  setText('hsStack', data.workspace?.stack || 'Unknown');
  setText('hsDebt', score+'/'+ceiling);
  setText('hsDiffs', pending.length+' diff'+(pending.length===1?'':'s'));
  setText('hsPrivacy', privacy.local===true?'on-device':privacy.local===false?'cloud boundary':'not configured');
  document.getElementById('hsDebtChip')?.classList.toggle('warn', debtPct>=70);
  document.getElementById('hsDiffChip')?.classList.toggle('warn', pending.length>0);
  document.getElementById('hsPrivacyChip')?.classList.toggle('safe', privacy.local===true || privacy.telemetry===false);

  setText('evDoraLevel', dora?.level || 'No data');
  setText('evDoraNote', dora?.signals
    ? (dora.coverage?.measured ?? 0)+' medidos · '+(dora.coverage?.proxy ?? 0)+' proxies · '+dora.signals.commits+' commits'
    : 'Waiting for git history');
  const dm = dora?.dora;
  const cell = (m) => m ? (m.status==='unavailable' ? 'N/D' : (m.status==='proxy'?'≈ ':'')+m.value) : '—';
  setText('evDoraMetrics', dm
    ? 'LT '+cell(dm.leadTime)+' · freq '+cell(dm.deploymentFrequency)+' · CFR '+cell(dm.changeFailureRate)+' · MTTR '+cell(dm.mttr)+' · rework '+cell(dm.reworkRate)
    : '');
  setText('evDebtScore', score+' / '+ceiling);
  setText('evDebtNote', score>=ceiling?'Build is blocked':debtPct>=70?'Review before new Build':'Healthy operating range');
  setText('evPendingCount', pending.length+' file'+(pending.length===1?'':'s'));
  setText('evPendingNote', pending.length?'Approval required before write':'No workspace writes pending');
  setText('evEconomy', (economy.localOps||0)+' / '+(economy.llmCalls||0));

  setText('pendingTag', pending.length+' pending');
  const pendingList=document.getElementById('pendingList');
  if(pendingList){
    pendingList.innerHTML=pending.length?pending.map(change =>
      '<div class="pending-row"><div><div class="pending-path">'+esc(change.path)+'</div><div class="pending-task">'+esc(change.taskId||'unlinked change')+'</div></div><div class="delta"><span class="add">+'+Number(change.added||0)+'</span> <span class="del">-'+Number(change.removed||0)+'</span></div><button class="btn btn-o btn-sm" data-diff-path="'+esc(change.path)+'">Review</button></div>'
    ).join(''):'<div class="empty-evidence">No pending changes. The harness writes only after review.</div>';
    pendingList.querySelectorAll('[data-diff-path]').forEach(btn=>btn.addEventListener('click',()=>runHarnessCommand('diff '+btn.dataset.diffPath)));
  }
  const pendingActions=document.getElementById('pendingActions'); if(pendingActions) pendingActions.style.display=pending.length?'flex':'none';

  setText('debtScore', score+' / '+ceiling);
  setText('debtState', score>=ceiling?'blocked':debtPct>=70?'elevated':'healthy');
  const debtMeter=document.getElementById('debtMeter');
  if(debtMeter){ debtMeter.style.width=debtPct+'%'; debtMeter.style.background=score>=ceiling?'var(--accent)':debtPct>=70?'var(--warn)':'var(--signal)'; }
  const events=Array.isArray(debt.events)?debt.events:[];
  const eventList=document.getElementById('debtEvents');
  if(eventList) eventList.innerHTML=events.length?events.map(event=>
    '<div class="event-row"><span class="event-delta '+(event.delta>0?'pos':'')+'">'+(event.delta>0?'+':'')+Number(event.delta||0)+'</span><span>'+esc(event.reason||'event')+'</span></div>'
  ).join(''):'<div class="empty-evidence">No debt events yet.</div>';

  setText('privacyProvider', privacy.provider || 'Provider');
  setText('privacyDestination', privacy.local===true?'on-device':privacy.local===false?'sanitized cloud egress':'not configured');
  setText('privacyTag', privacy.local===true?'local':privacy.local===false?'cloud guarded':'idle');
  setText('privacyTelemetry', privacy.telemetry?'Opted in':'Off');
  setText('privacyRedactions', privacy.lastDisclosure ? privacy.lastDisclosure.redactions+' in last request' : (privacy.local===true?'Not needed locally':'Boundary ready'));
}
function runHarnessCommand(command) {
  switchTab('studio');
  chatInput.value=command;
  sendMessage();
}
document.querySelectorAll('[data-harness-command]').forEach(btn=>btn.addEventListener('click',()=>runHarnessCommand(btn.dataset.harnessCommand)));
document.querySelectorAll('[data-route-prompt]').forEach(btn=>btn.addEventListener('click',()=>{ switchTab('studio'); chatInput.value=btn.dataset.routePrompt; chatInput.focus(); }));
document.getElementById('refreshHarnessBtn')?.addEventListener('click',()=>{ vscode.postMessage({type:'load-harness'}); vscode.postMessage({type:'load-git'}); });
document.getElementById('cfgBtn').addEventListener('click', () => vscode.postMessage({ type:'configure-provider' }));
document.getElementById('modelSel').addEventListener('change', e => {
  const [pt] = e.target.value.split(':');
  if (pt) vscode.postMessage({ type:'switch-provider', providerType: pt });
  // Surface catalog privacy/deprecation notes (e.g. Fable 5.2 retention, Argon redirect) on explicit selection only.
  // Long notes are truncated: the full text lives in Settings → AI Provider.
  const note = e.target.selectedOptions?.[0]?.dataset?.note;
  if (note) toast(note.length > 140 ? note.slice(0, 137).trimEnd() + '… (see Settings)' : note, 'info');
});
const chatInput  = document.getElementById('chatInput');
const sendBtn    = document.getElementById('sendBtn');
const messagesEl = document.getElementById('messages');
const emptyChat  = document.getElementById('emptyChat');
chatInput.addEventListener('input', () => { chatInput.style.height='auto'; chatInput.style.height=Math.min(chatInput.scrollHeight,96)+'px'; });
chatInput.addEventListener('keydown', e => { if (e.key==='Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); } });
sendBtn.addEventListener('click', sendMessage);
function sendMessage() {
  const text = chatInput.value.trim();
  if (!text || S.thinking) return;
  hideEmpty(); addMessage('user', text);
  chatInput.value = ''; chatInput.style.height = 'auto';
  S.thinking = true; sendBtn.disabled = true;
  document.querySelectorAll('.changes-actions [data-harness-command]').forEach(button => { button.disabled = true; });
  window._thinkBubble = addThinking();
  vscode.postMessage({ type:'chat', text, modelId: document.getElementById('modelSel').value });
}
function hideEmpty() { if (emptyChat) emptyChat.style.display = 'none'; }
function addMessage(role, content, model) {
  const isUser = role === 'user';
  const div = document.createElement('div');
  div.className = 'msg ' + role;
  div.innerHTML = \`<div class="avatar \${isUser ? 'av-user':'av-ai'}">\${isUser ? 'U':'A'}</div>
    <div><div class="msg-bubble">\${isUser ? esc(content) : renderMd(content)}</div>
    \${model ? \`<div class="msg-meta">\${esc(model)}</div>\` : ''}</div>\`;
  messagesEl.appendChild(div); messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}
function addThinking() {
  const div = document.createElement('div');
  div.className = 'msg assistant';
  div.innerHTML = \`<div class="avatar av-ai">A</div><div><div class="msg-bubble"><div class="think-row"><div class="thinking"><span></span><span></span><span></span></div><span class="think-label">Procesando solicitud</span><span class="think-time">0s</span></div></div></div>\`;
  messagesEl.appendChild(div); messagesEl.scrollTop = messagesEl.scrollHeight;
  const t0 = Date.now(); const tm = div.querySelector('.think-time');
  const iv = setInterval(function () {
    if (!div.isConnected) { clearInterval(iv); return; }
    if (tm) { tm.textContent = Math.floor((Date.now() - t0) / 1000) + 's'; }
  }, 1000);
  return div;
}
function setThinkingStatus(phase, detail) {
  const el = window._thinkBubble && window._thinkBubble.querySelector('.think-label');
  if (el) { el.textContent = detail ? phase + ' · ' + detail : phase; }
}
function addSystemMessage(text) {
  hideEmpty();
  const div = document.createElement('div');
  div.className = 'msg sys-msg';
  div.innerHTML = \`<div class="sys-bubble">\${esc(text)}</div>\`;
  messagesEl.appendChild(div); messagesEl.scrollTop = messagesEl.scrollHeight;
}
let _streamDiv = null, _streamContent = '';
function appendChunk(content) {
  if (window._thinkBubble) { window._thinkBubble.remove(); window._thinkBubble = null; }
  hideEmpty(); _streamContent += content;
  if (_streamDiv) { const b=_streamDiv.querySelector('.msg-bubble'); if(b) b.innerHTML=renderMd(_streamContent); messagesEl.scrollTop=messagesEl.scrollHeight; }
  else { _streamDiv = addMessage('assistant', _streamContent); }
}
function finishChat(model) {
  if (window._thinkBubble) { window._thinkBubble.remove(); window._thinkBubble = null; }
  if (_streamDiv && model) { const m=document.createElement('div'); m.className='msg-meta'; m.textContent=model; _streamDiv.querySelector('div > div').appendChild(m); }
  _streamDiv=null; _streamContent=''; S.thinking=false; sendBtn.disabled=false;
  vscode.postMessage({ type:'load-harness' });
}
function appendProgress(sessionId, step, message, timestamp) {
  const list = document.getElementById('changesList');
  if (!list) return;
  list.querySelector('.empty-changes')?.remove();
  const item = document.createElement('div');
  item.className = 'thought-item';
  item.dataset.sessionId = sessionId;
  item.dataset.step = step;
  item.innerHTML =
    '<span class="badge">Progress</span>' +
    '<div class="text">' + esc(message) + '</div>' +
    '<span class="ts">' + new Date(timestamp || Date.now()).toLocaleTimeString() + '</span>';
  list.appendChild(item);
  trimChangeFeed(list);
  list.scrollTop = list.scrollHeight;
}
function appendStepStart(sessionId, step, domainId, useCaseId, timestamp) {
  const list = document.getElementById('changesList');
  if (!list) return;
  list.querySelector('.empty-changes')?.remove();
  const item = document.createElement('div');
  item.className = 'thought-item step-start';
  item.dataset.sessionId = sessionId;
  item.dataset.step = step;
  item.innerHTML =
    '<span class="badge">Start</span>' +
    '<span class="domain">' + esc(domainId || 'agent') + '</span>' +
    '<div class="text">' + esc(step) + '</div>' +
    '<span class="ts">' + new Date(timestamp || Date.now()).toLocaleTimeString() + '</span>';
  list.appendChild(item);
  trimChangeFeed(list);
  list.scrollTop = list.scrollHeight;
}
function appendStepDone(sessionId, step, success, timestamp) {
  const list = document.getElementById('changesList');
  if (!list) return;
  list.querySelector('.empty-changes')?.remove();
  const item = document.createElement('div');
  item.className = 'thought-item step-done' + (success ? '' : ' fail');
  item.dataset.sessionId = sessionId;
  item.dataset.step = step;
  item.innerHTML =
    '<span class="badge">' + (success ? 'Done' : 'Failed') + '</span>' +
    '<div class="text">' + esc((success ? 'Completed' : 'Failed') + ': ' + step) + '</div>' +
    '<span class="ts">' + new Date(timestamp || Date.now()).toLocaleTimeString() + '</span>';
  list.appendChild(item);
  trimChangeFeed(list);
  list.scrollTop = list.scrollHeight;
}
function clearChanges() {
  const list = document.getElementById('changesList');
  if (list) { list.innerHTML = '<div class="empty-changes">Code changes and progress will appear here</div>'; }
}
document.getElementById('changesClear')?.addEventListener('click', clearChanges);
function trimChangeFeed(list) {
  while (list.children.length > 150) { list.firstElementChild.remove(); }
}
function appendFileChange(sessionId, path, status, diff, added, removed, timestamp) {
  const list = document.getElementById('changesList');
  if (!list) return;
  const empty = list.querySelector('.empty-changes');
  if (empty) empty.remove();
  const existing = Array.from(list.querySelectorAll('.thought-item.file-change')).reverse()
    .find(candidate => candidate.dataset.path === path && (candidate.classList.contains('proposed') || status === 'proposed'));
  const item = existing || document.createElement('div');
  item.replaceChildren();
  item.className = 'thought-item file-change ' + status;
  item.dataset.sessionId = sessionId;
  item.dataset.path = path;
  const details = document.createElement('details');
  details.open = status === 'proposed';
  const summary = document.createElement('summary');
  const labels = { proposed: 'Proposed', applied: 'Applied', discarded: 'Discarded' };
  summary.textContent = (labels[status] || status) + ': ' + path + ' (+' + added + '/-' + removed + ')';
  const pre = document.createElement('pre');
  const maxDiffLength = 16000;
  paintDiff(pre, diff.length > maxDiffLength ? diff.slice(0, maxDiffLength) + String.fromCharCode(10) + '… diff truncated in feed; use the full diff in Work.' : diff);
  details.append(summary, pre);
  const time = document.createElement('span');
  time.className = 'ts';
  time.textContent = new Date(timestamp || Date.now()).toLocaleTimeString();
  item.append(details, time);
  if (!existing) list.appendChild(item);
  trimChangeFeed(list);
  list.scrollTop = list.scrollHeight;
}
function chatError(err) {
  if (window._thinkBubble) { window._thinkBubble.remove(); window._thinkBubble=null; }
  toast('Error: ' + err, 'err'); S.thinking=false; sendBtn.disabled=false;
  vscode.postMessage({ type:'load-harness' });
}
function onTaskWorkStarted(taskId, title) { reviewTasks.delete(taskId); blockedTasks.delete(taskId); workingTasks.add(taskId); renderBoard(); hideEmpty(); addSystemMessage('Starting: ' + title); }
function onTaskWorkReview(taskId, title, files) { workingTasks.delete(taskId); blockedTasks.delete(taskId); reviewTasks.add(taskId); renderBoard(); vscode.postMessage({type:'load-harness'}); toast('Review required: ' + title + ' (' + files + ' file' + (files===1?'':'s') + ')','info'); }
function onTaskWorkBlocked(taskId, title, blockers) { workingTasks.delete(taskId); reviewTasks.delete(taskId); blockedTasks.set(taskId, blockers || []); renderBoard(); toast('DoD gate blocked: ' + title + (blockers && blockers.length ? ' · ' + blockers[0] : ''), 'info'); }
function onTaskWorkDone(taskId, title)    { workingTasks.delete(taskId); reviewTasks.delete(taskId); blockedTasks.delete(taskId); renderBoard(); toast('Verified: ' + title, 'ok'); }
function onTaskWorkError(taskId, error)   { workingTasks.delete(taskId); reviewTasks.delete(taskId); blockedTasks.delete(taskId); renderBoard(); toast('Task error: ' + error, 'err'); }
function onTaskWorkAbort(taskId, title, reason) {
  workingTasks.delete(taskId); reviewTasks.delete(taskId); blockedTasks.delete(taskId);
  // The abort path already posts spec-data with status 'todo'; patch the local copy
  // too so the card leaves the In Progress column even if ordering ever differs.
  if (S.spec && S.spec.tasks) {
    const t = S.spec.tasks.find(x => x.id === taskId);
    if (t && t.status === 'in-progress') { t.status = 'todo'; t.done = false; }
  }
  renderBoard(); vscode.postMessage({type:'load-harness'}); addSystemMessage('Aborted: ' + title + ' — ' + reason);
}
function showCorrectionForm(taskId, title) {
  hideEmpty();
  const div = document.createElement('div'); div.className = 'msg correction-msg';
  div.innerHTML = \`<div class="correction-card">
    <div class="cc-header">Re-validate: <strong>\${esc(title)}</strong></div>
    <div class="cc-fg"><div class="cc-label">What needs correction?</div>
    <textarea class="cc-input" placeholder="Describe the fix..."></textarea></div>
    <div class="cc-actions">
      <button class="btn btn-o cc-cancel">Cancel</button>
      <button class="btn btn-p cc-submit">Correct with AI</button>
    </div></div>\`;
  div.querySelector('.cc-cancel').addEventListener('click', () => div.remove());
  div.querySelector('.cc-submit').addEventListener('click', () => {
    const c = div.querySelector('.cc-input').value.trim(); if (!c) return;
    div.remove(); vscode.postMessage({ type:'task-correction', taskId, correction: c });
  });
  messagesEl.appendChild(div); messagesEl.scrollTop=messagesEl.scrollHeight;
  div.querySelector('.cc-input').focus();
}
function showSkillParamForm(skillId, needsDesc, needsSpecPath) {
  hideEmpty();
  const lbl = needsSpecPath ? 'Spec file (relative)' : 'File (relative to workspace)';
  const ph  = needsSpecPath ? 'specs/my-api.yaml' : 'src/MyFile.ts';
  const div = document.createElement('div'); div.className = 'msg correction-msg';
  div.innerHTML = \`<div class="correction-card">
    <div class="cc-header">Skill: <strong>\${esc(skillId)}</strong></div>
    <div class="cc-fg"><div class="cc-label">\${lbl}</div><input class="cc-fi" id="spPath" placeholder="\${ph}"></div>
    \${needsDesc ? '<div class="cc-fg"><div class="cc-label">Description</div><input class="cc-fi" id="spDesc" placeholder="What should this file do?"></div>' : ''}
    <div class="cc-actions">
      <button class="btn btn-o sp-cancel">Cancel</button>
      <button class="btn btn-p sp-run">Run</button>
    </div></div>\`;
  div.querySelector('.sp-cancel').addEventListener('click', () => div.remove());
  div.querySelector('.sp-run').addEventListener('click', () => {
    const p = div.querySelector('#spPath').value.trim(); if (!p) { toast('Enter a file path','err'); return; }
    const params = {}; params[needsSpecPath ? 'specPath':'path'] = p;
    const d = div.querySelector('#spDesc'); if (d?.value.trim()) params.description = d.value.trim();
    div.remove(); vscode.postMessage({ type:'run-skill-with-params', skillId, params });
  });
  messagesEl.appendChild(div); messagesEl.scrollTop=messagesEl.scrollHeight;
  div.querySelector('#spPath').focus();
}
function showSkillGoalForm(skillId) {
  hideEmpty();
  const div = document.createElement('div'); div.className = 'msg correction-msg';
  div.innerHTML = \`<div class="correction-card">
    <div class="cc-header">Skill: <strong>\${esc(skillId)}</strong></div>
    <div class="cc-fg"><div class="cc-label">Project goal</div>
    <textarea class="cc-input" id="sgGoal" placeholder="Build a REST API for a task manager..."></textarea></div>
    <div class="cc-actions">
      <button class="btn btn-o sg-cancel">Cancel</button>
      <button class="btn btn-p sg-run">Run</button>
    </div></div>\`;
  div.querySelector('.sg-cancel').addEventListener('click', () => div.remove());
  div.querySelector('.sg-run').addEventListener('click', () => {
    const g = div.querySelector('#sgGoal').value.trim(); if (!g) { toast('Describe goal','err'); return; }
    div.remove(); vscode.postMessage({ type:'run-skill-with-params', skillId, params:{ goal:g } });
  });
  messagesEl.appendChild(div); messagesEl.scrollTop=messagesEl.scrollHeight;
  div.querySelector('#sgGoal').focus();
}
document.getElementById('reloadSpecBtn').addEventListener('click', () => { S.spec=null; vscode.postMessage({ type:'load-spec' }); });
document.getElementById('regenSpecBtn').addEventListener('click', () => { document.getElementById('regenPanel').style.display='block'; });
document.getElementById('regenCancel').addEventListener('click', () => { document.getElementById('regenPanel').style.display='none'; });
document.getElementById('regenConfirm').addEventListener('click', () => {
  const ctx = document.getElementById('regenCtx').value.trim();
  document.getElementById('regenPanel').style.display='none';
  document.getElementById('regenCtx').value='';
  addMessage('user', ctx || 'Generate initial spec.md');
  hideEmpty(); window._thinkBubble=addThinking(); S.thinking=true; sendBtn.disabled=true;
  vscode.postMessage({ type:'regenerate-spec', context: ctx });
});
function renderSpec() {
  const body = document.getElementById('specBody');
  if (!S.spec?.exists) {
    const specFile = S.spec?.specFile ?? 'spec.md';
    const candidates = S.spec?.candidates ?? [];
    const candHtml = candidates.length ? \`<div class="spec-candidates">
      <div class="cand-title">Specs found in workspace</div>
      \${candidates.map(c => \`<div class="cand-row">
        <div class="cand-info"><span class="cand-name">\${esc(c.name)}</span>
        <span class="cand-count">\${c.needsConversion ? 'technical spec' : c.taskCount + ' task' + (c.taskCount!==1?'s':'')}</span></div>
        <div class="cand-actions">
          \${!c.needsConversion ? \`<button class="btn btn-o btn-sm" data-use="\${esc(c.relativePath)}">Use</button>\` : ''}
          <button class="btn btn-ai btn-sm" data-convert="\${esc(c.relativePath)}">\${c.needsConversion ? 'Convert':'Normalize'}</button>
        </div></div>\`).join('')}
      </div>\` : '';
    body.innerHTML = \`<div class="spec-empty">
      <div class="wm">ALPAQUITAY</div>
      <p>No <code style="font-family:var(--mono);font-size:11px;background:var(--bg3);padding:1px 4px;border-radius:3px">\${esc(specFile)}</code> found.</p>
      <button class="btn btn-ai" id="createSpecBtn">+ Create with AI</button>
      \${candHtml}</div>\`;
    document.getElementById('createSpecBtn')?.addEventListener('click', () => { document.getElementById('regenPanel').style.display='block'; });
    body.querySelectorAll('[data-use]').forEach(btn => btn.addEventListener('click', () => { toast('Using '+btn.dataset.use,'info'); vscode.postMessage({ type:'use-spec-file', filename:btn.dataset.use }); }));
    body.querySelectorAll('[data-convert]').forEach(btn => btn.addEventListener('click', () => { toast('Converting '+btn.dataset.convert+'...','info'); vscode.postMessage({ type:'convert-spec-file', sourcePath:btn.dataset.convert }); }));
    return;
  }
  const epics = {};
  for (const t of S.spec.tasks) { if (!epics[t.epicTitle]) epics[t.epicTitle]=[]; epics[t.epicTitle].push(t); }
  const epicHtml = Object.entries(epics).map(([epic, tasks]) => \`
    <div class="spec-epic" data-epic="\${esc(epic)}">
      <div class="spec-epic-hd">
        <span class="epic-title-txt" data-epic="\${esc(epic)}" title="Double-click to rename">\${esc(epic)}</span>
        <button class="epic-hd-btn" data-edit-epic="\${esc(epic)}" title="Rename epic">&#9998;</button>
        <button class="epic-hd-btn del-btn" data-del-epic="\${esc(epic)}" title="Delete epic">&times;</button>
      </div>
      \${tasks.map(t => \`<div class="spec-task \${t.done?'done':''}" data-id="\${esc(t.id)}">
        <input type="checkbox" id="cb-\${esc(t.id)}" data-id="\${esc(t.id)}" \${t.done?'checked':''}>
        <label for="cb-\${esc(t.id)}" class="task-lbl" data-id="\${esc(t.id)}" title="Double-click to edit">\${esc(t.title)}</label>
        <span class="tid">\${esc(t.id)}</span>
        <div class="task-actions">
          <button class="ta-btn" data-edit-task="\${esc(t.id)}" title="Edit title">&#9998;</button>
          <button class="ta-btn" data-run-task="\${esc(t.id)}" data-skill="generate-tests" title="Generate tests">Test</button>
          <button class="ta-btn" data-run-task="\${esc(t.id)}" data-skill="refactor" title="Refactor">Refactor</button>
          <button class="ta-btn ta-del" data-del-task="\${esc(t.id)}" title="Delete task">&times;</button>
        </div>
      </div>\`).join('')}
      <div class="add-task-row">
        <button class="add-task-btn" data-add-task="\${esc(epic)}">+ Add task</button>
      </div>
    </div>\`).join('');
  body.innerHTML = (epicHtml || \`<div class="spec-empty"><div class="wm">ALPAQUITAY</div><p>No tasks in spec.</p></div>\`) +
    \`<div class="add-epic-row"><button class="btn btn-o btn-sm" id="addEpicBtn" style="width:100%">+ Add Epic</button></div>\`;

  body.querySelectorAll('input[type=checkbox]').forEach(cb => cb.addEventListener('change', () => {
    vscode.postMessage({ type:'update-task-status', taskId:cb.dataset.id, status:cb.checked?'done':'backlog' });
  }));
  body.querySelectorAll('[data-run-task]').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation();
    vscode.postMessage({ type:'run-skill-on-task', skillId:btn.dataset.skill, taskId:btn.dataset.runTask });
    toast('Running '+btn.dataset.skill+' on '+btn.dataset.runTask,'info');
  }));

  // -- Inline task edit (pencil button or double-click label)
  const startEditTask = (taskId, labelEl) => {
    const current = S.spec.tasks.find(t => t.id === taskId)?.title ?? '';
    const inp = document.createElement('input');
    inp.className = 'inline-edit-input'; inp.value = current;
    labelEl.replaceWith(inp); inp.focus(); inp.select();
    const commit = () => {
      const v = inp.value.trim();
      if (v && v !== current) vscode.postMessage({ type:'update-spec-task', taskId, newTitle:v });
      else if (!v) inp.replaceWith(labelEl); // cancelled
      else { vscode.postMessage({ type:'load-spec' }); }
    };
    inp.addEventListener('keydown', e => { if(e.key==='Enter'){e.preventDefault();commit();} if(e.key==='Escape'){inp.replaceWith(labelEl);} });
    inp.addEventListener('blur', commit, { once:true });
  };
  body.querySelectorAll('[data-edit-task]').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation();
    const id = btn.dataset.editTask;
    const lbl = btn.closest('.spec-task')?.querySelector('.task-lbl');
    if (lbl) startEditTask(id, lbl);
  }));
  body.querySelectorAll('.task-lbl').forEach(lbl => lbl.addEventListener('dblclick', e => {
    e.preventDefault();
    const id = lbl.dataset.id;
    startEditTask(id, lbl);
  }));

  // -- Delete task
  body.querySelectorAll('[data-del-task]').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation();
    vscode.postMessage({ type:'delete-spec-task', taskId:btn.dataset.delTask });
  }));

  // -- Add task inline per epic
  body.querySelectorAll('[data-add-task]').forEach(btn => btn.addEventListener('click', () => {
    const epic = btn.dataset.addTask;
    const inp = document.createElement('input');
    inp.className = 'inline-edit-input'; inp.placeholder = 'New task title...';
    btn.replaceWith(inp); inp.focus();
    const commit = () => {
      const v = inp.value.trim();
      if (v) vscode.postMessage({ type:'add-spec-task', epicTitle:epic, taskTitle:v });
      else vscode.postMessage({ type:'load-spec' });
    };
    inp.addEventListener('keydown', e => { if(e.key==='Enter'){e.preventDefault();commit();} if(e.key==='Escape'){vscode.postMessage({type:'load-spec'});} });
    inp.addEventListener('blur', commit, { once:true });
  }));

  // -- Inline epic rename (pencil or double-click title)
  const startEditEpic = (oldTitle, titleEl) => {
    const inp = document.createElement('input');
    inp.className = 'inline-edit-input'; inp.value = oldTitle;
    titleEl.replaceWith(inp); inp.focus(); inp.select();
    const commit = () => {
      const v = inp.value.trim();
      if (v && v !== oldTitle) vscode.postMessage({ type:'update-spec-epic', oldTitle, newTitle:v });
      else vscode.postMessage({ type:'load-spec' });
    };
    inp.addEventListener('keydown', e => { if(e.key==='Enter'){e.preventDefault();commit();} if(e.key==='Escape'){vscode.postMessage({type:'load-spec'});} });
    inp.addEventListener('blur', commit, { once:true });
  };
  body.querySelectorAll('[data-edit-epic]').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation();
    const old = btn.dataset.editEpic;
    const hd = btn.closest('.spec-epic-hd')?.querySelector('.epic-title-txt');
    if (hd) startEditEpic(old, hd);
  }));
  body.querySelectorAll('.epic-title-txt').forEach(el => el.addEventListener('dblclick', e => {
    e.preventDefault();
    startEditEpic(el.dataset.epic, el);
  }));

  // -- Delete epic
  body.querySelectorAll('[data-del-epic]').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation();
    vscode.postMessage({ type:'delete-spec-epic', epicTitle:btn.dataset.delEpic });
  }));

  // -- Add epic
  document.getElementById('addEpicBtn')?.addEventListener('click', () => {
    const name = prompt('New epic name:')?.trim();
    if (name) vscode.postMessage({ type:'add-spec-epic', epicTitle:name });
  });
}
(function initBoardDrag() {
  document.querySelectorAll('.board-cols').forEach(board => {
    board.addEventListener('change', e => {
      const move = e.target.closest('[data-task-status]'); if(!move)return;
      const taskId = move.dataset.taskId; const status = move.value;
      if(!taskId || !['backlog','todo','in-progress','done'].includes(status))return;
      vscode.postMessage({ type:'update-task-status', taskId, status });
      move.value = '';
    });
    board.addEventListener('dragstart', e => { const c=e.target.closest('.card'); if(!c)return; window._dragId=c.dataset.id; c.classList.add('dragging'); e.dataTransfer.effectAllowed='move'; });
    board.addEventListener('dragend',   e => { const c=e.target.closest('.card'); if(c) c.classList.remove('dragging'); });
    board.addEventListener('dragover',  e => {
      const anyCol=e.target.closest('.col'); if(!anyCol)return;
      e.preventDefault();
      const body=anyCol.querySelector('.col-body'); if(body) body.classList.add('drag-over');
    });
    board.addEventListener('dragleave', e => {
      const anyCol=e.target.closest('.col'); if(!anyCol)return;
      if(!anyCol.contains(e.relatedTarget)){ const body=anyCol.querySelector('.col-body'); if(body) body.classList.remove('drag-over'); }
    });
    board.addEventListener('drop', e => {
      const anyCol=e.target.closest('.col'); if(!anyCol)return;
      e.preventDefault();
      const body=anyCol.querySelector('.col-body'); if(!body)return;
      body.classList.remove('drag-over');
      const id=window._dragId; if(!id)return; window._dragId=null;
      vscode.postMessage({ type:'update-task-status', taskId:id, status:body.dataset.status });
    });
  });
})();
function renderBoard() {
  if (!S.spec?.tasks) return;
  ['backlog','todo','in-progress','done'].forEach(st => {
    const col=document.getElementById('cards-'+st); if(!col)return;
    const tasks=S.spec.tasks.filter(t=>t.status===st);
    document.getElementById('bdg-'+st).textContent=tasks.length;
    col.innerHTML = tasks.length ? tasks.map(t => {
      const w=workingTasks.has(t.id), r=reviewTasks.has(t.id), b=blockedTasks.has(t.id)||(t.gateBlockers||[]).length>0;
      return \`<div class="card\${w?' working':''}\${r?' review-required':''}" draggable="true" data-id="\${esc(t.id)}">
        <div class="card-id">\${esc(t.id)}</div>
        <div class="card-title">\${esc(t.title)}</div>
        <div class="card-epic">\${esc(t.epicTitle)}</div>
        <details class="card-trace"><summary>Traceability · \${(t.acceptanceCriteria||[]).length} criteria · \${(t.adrs||[]).length} ADR</summary>
          \${(t.acceptanceCriteria||[]).length ? '<div class="trace-label">Acceptance criteria</div><ul>'+t.acceptanceCriteria.map(c=>'<li>'+esc(c)+'</li>').join('')+'</ul>' : '<div class="trace-muted">No nested acceptance criteria found in spec.</div>'}
          \${(t.adrs||[]).length ? '<div class="trace-label">Architecture decisions</div><div>'+t.adrs.map(a=>{ const link=(t.adrLinks||[]).find(x=>x.id===a); return link ? '<button class="trace-link" type="button" data-open-adr="'+esc(link.path)+'">'+esc(a)+' ↗</button>' : '<span class="trace-tag" title="ADR file not found in workspace">'+esc(a)+'</span>'; }).join('')+'</div>' : ''}
          \${t.qualityEvidence ? '<div class="trace-label">'+(t.qualityEvidence.freshness==='stale'?'QA evidence · stale':t.qualityEvidence.freshness==='unknown'?'QA evidence · freshness unknown':'Latest QA evidence')+'</div><div class="trace-evidence '+esc(t.qualityEvidence.freshness)+'">Build: '+esc(t.qualityEvidence.build)+' · Tests: '+esc(t.qualityEvidence.tests)+'<br>'+esc(new Date(t.qualityEvidence.recordedAt).toLocaleString())+'</div>' : '<div class="trace-muted">No QA evidence recorded for this task.</div>'}
        </details>
        \${w ? '<div class="card-working"><div class="thinking"><span></span><span></span><span></span></div> working...</div>' : ''}
        \${r ? '<div class="card-review">Review required · apply diff</div><div class="card-actions"><button class="hux-card-btn" type="button" data-review-task="1">Review changes</button></div>' : ''}
        \${b ? '<div class="card-review">DoD blocked</div><div class="trace-muted">'+esc((blockedTasks.get(t.id)||t.gateBlockers||[]).slice(0,3).join(' · ')||'Review the DoD evidence.')+'</div><div class="card-actions"><button class="hux-card-btn" type="button" data-resolve-task="1">Resolve gate</button></div>' : ''}
        \${(!w && !r && !b && st!=='done') ? '<div class="card-actions"><button class="hux-card-btn primary" type="button" data-start-task="'+esc(t.id)+'">'+(st==='in-progress'?'Resume':'Start')+'</button></div>' : ''}
        <label class="sr-only" for="move-\${esc(t.id)}">Move \${esc(t.title)}</label>
        <select class="card-move-select" id="move-\${esc(t.id)}" data-task-status data-task-id="\${esc(t.id)}" aria-label="Move \${esc(t.title)} to another lane">
          <option value="" selected>Move to…</option>
          <option value="backlog">Backlog</option><option value="todo">Todo</option>
          <option value="in-progress">In Progress</option><option value="done">Done</option>
        </select>
      </div>\`;
    }).join('') : '<div class="board-empty">No tasks</div>';
  });
  document.querySelectorAll('[data-resolve-task]').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation(); const id=btn.closest('.card')?.dataset.id; if(!id) return; switchTab('studio'); addMessage('user','Resolve gate · '+id); vscode.postMessage({ type:'resolve-gate', taskId:id });
  }));
  document.querySelectorAll('[data-open-adr]').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation(); vscode.postMessage({ type:'open-adr', path:btn.dataset.openAdr });
  }));
}
document.getElementById('refreshGitBtn').addEventListener('click', () => { S.git=null; vscode.postMessage({ type:'load-git' }); });
function renderGit() {
  const log=document.getElementById('gitLog');
  if (!S.git?.available) { log.innerHTML='<div class="git-unavail"><p style="font-size:11px">No git repo detected.</p></div>'; return; }
  if (!S.git.commits.length) { log.innerHTML='<div class="git-unavail"><p>No commits yet.</p></div>'; return; }
  log.innerHTML=S.git.commits.map(c=>\`<div class="commit">
    <div class="commit-hash">\${esc(c.hash)}</div>
    <div class="commit-body">
      <div class="commit-msg">\${esc(c.message)}</div>
      <div class="commit-meta"><span>\${esc(c.author)}</span><span>\${esc(c.relativeTime)}</span>
        \${c.specRef?\`<span class="spec-pill">\${esc(c.specRef)}</span>\`:''}
      </div>
    </div></div>\`).join('');
}
document.getElementById('newSkillBtn').addEventListener('click', () => { document.getElementById('createForm').style.display='block'; });
document.getElementById('skCancel').addEventListener('click', () => { document.getElementById('createForm').style.display='none'; });
document.getElementById('skSave').addEventListener('click', () => {
  const name=document.getElementById('skName').value.trim();
  const desc=document.getElementById('skDesc').value.trim();
  const prompt=document.getElementById('skPrompt').value.trim();
  if (!name||!prompt) { toast('Name and prompt required','err'); return; }
  vscode.postMessage({ type:'create-skill', name, description:desc, prompt });
  document.getElementById('createForm').style.display='none';
  ['skName','skDesc','skPrompt'].forEach(id => { document.getElementById(id).value=''; });
  toast('Skill created: '+name,'ok');
});
function renderSkillsList() {
  const list=document.getElementById('skillsList');
  list.innerHTML=S.skills.map(sk=>\`<div class="skill-row">
    <div class="skill-info">
      <div class="skill-name">/\${esc(sk.id)}</div>
      <div class="skill-desc">\${esc(sk.description||sk.name)}</div>
      \${sk.needsPath?'<div class="skill-hint">Uses active editor or asks for path</div>':''}
      \${sk.needsSpecPath?'<div class="skill-hint">Asks for spec file path</div>':''}
      \${sk.needsGoal?'<div class="skill-hint">Asks for project goal</div>':''}
    </div>
    <button class="btn btn-ai" data-skill="\${esc(sk.id)}">Run</button>
  </div>\`).join('')||'<div style="color:var(--muted);font-size:11px;padding:7px">No skills registered.</div>';
  list.querySelectorAll('[data-skill]').forEach(btn=>btn.addEventListener('click',()=>{ toast('Running /'+btn.dataset.skill,'info'); vscode.postMessage({ type:'run-skill', skillId:btn.dataset.skill }); }));
}
const skillPicker=document.getElementById('skillPicker');
document.getElementById('skillToggle').addEventListener('click',()=>{ S.skillPickerOpen=!S.skillPickerOpen; skillPicker.style.display=S.skillPickerOpen?'block':'none'; });
function renderSkillPicker() {
  skillPicker.innerHTML=S.skills.map(sk=>\`<div class="skill-opt" data-id="\${esc(sk.id)}">
    <span class="skill-opt-name">/\${esc(sk.id)}</span>
    <span class="skill-opt-desc">\${esc(sk.description)}</span>
  </div>\`).join('')||'<div style="padding:7px;color:var(--muted);font-size:11px">No skills</div>';
  skillPicker.querySelectorAll('.skill-opt').forEach(el=>el.addEventListener('click',()=>{
    const id=el.dataset.id; skillPicker.style.display='none'; S.skillPickerOpen=false;
    toast('Running /'+id,'info'); vscode.postMessage({ type:'run-skill', skillId:id });
  }));
}
function showSkillResult(msg) {
  if (msg.success) {
    hideEmpty();
    const content=typeof msg.output==='string'?msg.output:(msg.output?.message??JSON.stringify(msg.output,null,2));
    addMessage('assistant',content); toast('Skill complete','ok');
  } else { toast('Skill error: '+(msg.errors||[]).join(', '),'err'); }
}
// -- Provider tabs -----------------------------------------------------------
(function(){
  const PROVIDERS=['local-wasm','anthropic','openai','qwen','gemini','kimi','zhipu','openrouter','github-models','workers-ai','ollama','lmstudio'];
  function switchProvider(p){
    document.querySelectorAll('.ptab').forEach(b=>b.classList.toggle('active',b.dataset.p===p));
    PROVIDERS.forEach(id=>{ const el=document.getElementById('ps-'+id); if(el) el.style.display=id===p?'':'none'; });
  }
  document.querySelectorAll('.ptab').forEach(btn=>btn.addEventListener('click',()=>switchProvider(btn.dataset.p)));

  // Build <select> options for cloud providers from MODEL_CATALOG
  function buildModelSelect(provId){
    const sel=document.getElementById('s-'+provId+'-model');
    if(!sel||!MODEL_CATALOG[provId]) return;
    sel.innerHTML=MODEL_CATALOG[provId].map(m=>\`<option value="\${esc(m.id)}">\${esc(m.label)} — \${m.contextWindow.toLocaleString()} ctx / \${m.maxOutput.toLocaleString()} out</option>\`).join('');
    sel.addEventListener('change',()=>{
      const m=MODEL_CATALOG[provId]?.find(x=>x.id===sel.value);
      if(m){
        const desc=document.getElementById(provId+'-model-desc');
        if(desc) desc.textContent=\`\${m.contextWindow.toLocaleString()} ctx window · max \${m.maxOutput.toLocaleString()} output tokens\`;
        const tokEl=document.getElementById('s-'+provId+'-maxTokens');
        if(tokEl&&parseInt(tokEl.value)>m.maxOutput) tokEl.value=String(m.maxOutput);
        syncPrivacyNote(provId,m);
      }
    });
  }
  // Privacy/retention metadata from the catalog (e.g. Claude Fable 5.2's 30-day retention).
  function syncPrivacyNote(provId,m){
    const el=document.getElementById(provId+'-privacy-note');
    if(!el) return;
    el.style.display=m?.privacyNote?'':'none';
    el.textContent=m?.privacyNote||'';
  }
  buildModelSelect('anthropic');
  buildModelSelect('openai');
  buildModelSelect('qwen');
  buildModelSelect('gemini');
  buildModelSelect('kimi');
  buildModelSelect('zhipu');
  buildModelSelect('openrouter');
  buildModelSelect('github-models');
  buildModelSelect('workers-ai');
  // Exposed for renderSettings so the note is correct on load too.
  window.__syncPrivacyNote=syncPrivacyNote;
})();

// -- Temperature slider ------------------------------------------------------
document.getElementById('s-temperature').addEventListener('input', function(){ document.getElementById('s-temperature-val').textContent=parseFloat(this.value).toFixed(2); });

// -- renderSettings ----------------------------------------------------------
function renderSettings(cfg){
  const setVal=(id,v)=>{ const el=document.getElementById(id); if(el&&v!==undefined&&v!==null) el.value=String(v); };
  const setChk=(id,v)=>{ const el=document.getElementById(id); if(el) el.checked=!!v; };
  const setSel=(id,v)=>{ const el=document.getElementById(id); if(!el||!v) return; const s=String(v); if(el.tagName==='SELECT'&&![...el.options].some(o=>o.value===s)){ const o=document.createElement('option'); o.value=s; o.textContent=s+' (custom)'; el.appendChild(o); } el.value=s; };

  // Global defaults
  setVal('s-maxTokens',     cfg.maxTokens??4096);
  setVal('s-temperature',   cfg.temperature??0.3);
  setVal('s-requestTimeout',cfg.requestTimeout??120000);
  setVal('s-systemPrompt',  cfg.systemPrompt??'');
  setVal('s-orgContext',     cfg.orgContext??'');
  setVal('s-specFile',      cfg.specFile??'spec.md');
  setSel('s-preferred-provider', cfg.preferredProvider??'auto');
  setChk('s-localEngine-enabled', cfg.localEngineEnabled??false);
  setSel('s-localEngine-model', cfg.localEngineModelId??'qwen2.5-coder-1.5b-instruct');
  setChk('s-mcp-filesystem',cfg.mcp_filesystem??true);
  setChk('s-mcp-git',       cfg.mcp_git??true);
  document.getElementById('s-temperature-val').textContent=parseFloat(cfg.temperature??0.3).toFixed(2);

  // Anthropic
  setSel('s-anthropic-model',  cfg.anthropicModel??'${DEFAULT_ANTHROPIC_MODEL}');
  setVal('s-anthropic-maxTokens', cfg.maxTokens??4096);
  setVal('s-anthropic-baseUrl', cfg.anthropicBaseUrl??'https://api.anthropic.com/v1');
  const am=MODEL_CATALOG?.anthropic?.find(m=>m.id===(cfg.anthropicModel??'${DEFAULT_ANTHROPIC_MODEL}'));
  if(am){ const d=document.getElementById('anthropic-model-desc'); if(d) d.textContent=\`\${am.contextWindow.toLocaleString()} ctx window · max \${am.maxOutput.toLocaleString()} output tokens\`; }

  // OpenAI
  setSel('s-openai-model',  cfg.openaiModel??'${DEFAULT_OPENAI_MODEL}');
  setVal('s-openai-maxTokens', cfg.maxTokens??4096);
  setVal('s-openai-baseUrl', cfg.openaiBaseUrl??'https://api.openai.com/v1');
  setSel('s-openai-reasoningEffort', cfg.openaiReasoningEffort??'');
  const om=MODEL_CATALOG?.openai?.find(m=>m.id===(cfg.openaiModel??'${DEFAULT_OPENAI_MODEL}'));
  if(om){ const d=document.getElementById('openai-model-desc'); if(d) d.textContent=\`\${om.contextWindow.toLocaleString()} ctx window · max \${om.maxOutput.toLocaleString()} output tokens\`; }

  // Qwen (Model Studio)
  setSel('s-qwen-model',  cfg.qwenModel??'${DEFAULT_QWEN_MODEL}');
  setVal('s-qwen-maxTokens', cfg.maxTokens??4096);
  setVal('s-qwen-baseUrl', cfg.qwenBaseUrl??'https://dashscope-intl.aliyuncs.com/compatible-mode/v1');
  const qm=MODEL_CATALOG?.qwen?.find(m=>m.id===(cfg.qwenModel??'${DEFAULT_QWEN_MODEL}'));
  if(qm){ const d=document.getElementById('qwen-model-desc'); if(d) d.textContent=\`\${qm.contextWindow.toLocaleString()} ctx window · max \${qm.maxOutput.toLocaleString()} output tokens\`; }

  // Gemini (AI Studio)
  setSel('s-gemini-model',  cfg.geminiModel??'${DEFAULT_GEMINI_MODEL}');
  setVal('s-gemini-maxTokens', cfg.maxTokens??4096);
  setVal('s-gemini-baseUrl', cfg.geminiBaseUrl??'https://generativelanguage.googleapis.com/v1beta');
  const gm=MODEL_CATALOG?.gemini?.find(m=>m.id===(cfg.geminiModel??'${DEFAULT_GEMINI_MODEL}'));
  if(gm){ const d=document.getElementById('gemini-model-desc'); if(d) d.textContent=\`\${gm.contextWindow.toLocaleString()} ctx window · max \${gm.maxOutput.toLocaleString()} output tokens\`; }

  // Kimi (Moonshot)
  setSel('s-kimi-model',  cfg.kimiModel??'${DEFAULT_KIMI_MODEL}');
  setVal('s-kimi-maxTokens', cfg.maxTokens??4096);
  setVal('s-kimi-baseUrl', cfg.kimiBaseUrl??'https://api.moonshot.ai/v1');
  const km=MODEL_CATALOG?.kimi?.find(m=>m.id===(cfg.kimiModel??'${DEFAULT_KIMI_MODEL}'));
  if(km){ const d=document.getElementById('kimi-model-desc'); if(d) d.textContent=\`\${km.contextWindow.toLocaleString()} ctx window · max \${km.maxOutput.toLocaleString()} output tokens\`; }

  // Z.ai / Zhipu GLM
  setSel('s-zhipu-model',  cfg.zhipuModel??'${DEFAULT_ZHIPU_MODEL}');
  setVal('s-zhipu-maxTokens', cfg.maxTokens??4096);
  setVal('s-zhipu-baseUrl', cfg.zhipuBaseUrl??'https://api.z.ai/api/paas/v4');
  const zm=MODEL_CATALOG?.zhipu?.find(m=>m.id===(cfg.zhipuModel??'${DEFAULT_ZHIPU_MODEL}'));
  if(zm){ const d=document.getElementById('zhipu-model-desc'); if(d) d.textContent=\`\${zm.contextWindow.toLocaleString()} ctx window · max \${zm.maxOutput.toLocaleString()} output tokens\`; }

  // OpenRouter (free tier)
  setSel('s-openrouter-model',  cfg.openrouterModel??'${DEFAULT_OPENROUTER_MODEL}');
  setVal('s-openrouter-maxTokens', cfg.maxTokens??4096);
  setVal('s-openrouter-baseUrl', cfg.openrouterBaseUrl??'https://openrouter.ai/api/v1');
  const orm=MODEL_CATALOG?.openrouter?.find(m=>m.id===(cfg.openrouterModel??'${DEFAULT_OPENROUTER_MODEL}'));
  if(orm){ const d=document.getElementById('openrouter-model-desc'); if(d) d.textContent=\`\${orm.contextWindow.toLocaleString()} ctx window · max \${orm.maxOutput.toLocaleString()} output tokens\`; }

  // GitHub Models (free tier)
  setSel('s-github-models-model',  cfg.githubModelsModel??'${DEFAULT_GITHUB_MODELS_MODEL}');
  setVal('s-github-models-maxTokens', cfg.maxTokens??4096);
  setVal('s-github-models-baseUrl', cfg.githubModelsBaseUrl??'https://models.github.ai/inference');
  const gmm=MODEL_CATALOG?.['github-models']?.find(m=>m.id===(cfg.githubModelsModel??'${DEFAULT_GITHUB_MODELS_MODEL}'));
  if(gmm){ const d=document.getElementById('github-models-model-desc'); if(d) d.textContent=\`\${gmm.contextWindow.toLocaleString()} ctx window · max \${gmm.maxOutput.toLocaleString()} output tokens\`; }

  // Cloudflare Workers AI (free tier)
  setSel('s-workers-ai-model',  cfg.workersAiModel??'${DEFAULT_WORKERS_AI_MODEL}');
  setVal('s-workers-ai-maxTokens', cfg.maxTokens??4096);
  setVal('s-workers-ai-baseUrl', cfg.workersAiBaseUrl??'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1');
  const wam=MODEL_CATALOG?.['workers-ai']?.find(m=>m.id===(cfg.workersAiModel??'${DEFAULT_WORKERS_AI_MODEL}'));
  if(wam){ const d=document.getElementById('workers-ai-model-desc'); if(d) d.textContent=\`\${wam.contextWindow.toLocaleString()} ctx window · max \${wam.maxOutput.toLocaleString()} output tokens\`; }

  // Privacy/retention notes for the selected model of every catalog provider (Fable 5.2, Argon…).
  ['anthropic','openai','qwen','gemini','kimi','zhipu'].forEach(p=>{
    const selEl=document.getElementById('s-'+p+'-model');
    const m=MODEL_CATALOG?.[p]?.find(x=>x.id===(selEl?.value||cfg[p+'Model']||''));
    if(window.__syncPrivacyNote) window.__syncPrivacyNote(p,m);
  });
  [['openrouter','s-openrouter-model',orm],['github-models','s-github-models-model',gmm],['workers-ai','s-workers-ai-model',wam]].forEach(([p,,m])=>{
    if(window.__syncPrivacyNote) window.__syncPrivacyNote(p,m);
  });

  // Task routing
  setChk('s-routing-enabled', cfg.routingEnabled??false);
  setSel('s-routing-fallback', cfg.routingFallback??'retry');
  setVal('s-routing-exploreModel', cfg.routingExploreModel??'');
  setVal('s-routing-codeModel', cfg.routingCodeModel??'');
  setVal('s-routing-architectModel', cfg.routingArchitectModel??'');

  // Ollama
  setVal('s-ollama-model',    cfg.ollamaModel??'codellama');
  setVal('s-ollama-maxTokens',2048);
  setVal('s-ollama-endpoint', cfg.ollamaEndpoint??'http://localhost:11434');

  // LM Studio
  setVal('s-lmstudio-maxTokens',2048);
  setVal('s-lmstudio-endpoint', cfg.lmstudioEndpoint??'http://localhost:1234');
}

// -- Save settings -----------------------------------------------------------
document.getElementById('s-save').addEventListener('click',()=>{
  const g=id=>document.getElementById(id);
  const v=id=>g(id)?.value?.trim()??'';
  const n=(id,def)=>parseInt(g(id)?.value)||def;
  const f=(id,def)=>parseFloat(g(id)?.value)||def;
  const settings={
    maxTokens:         n('s-maxTokens',4096),
    temperature:       f('s-temperature',0.3),
    requestTimeout:    n('s-requestTimeout',120000),
    systemPrompt:      v('s-systemPrompt'),
    orgContext:        v('s-orgContext'),
    specFile:          v('s-specFile')||'spec.md',
    preferredProvider: v('s-preferred-provider')||'auto',
    localEngineEnabled:g('s-localEngine-enabled')?.checked??false,
    localEngineModelId:v('s-localEngine-model')||'qwen2.5-coder-1.5b-instruct',
    mcp_filesystem:    g('s-mcp-filesystem')?.checked??true,
    mcp_git:           g('s-mcp-git')?.checked??true,
    anthropicModel:    v('s-anthropic-model'),
    anthropicBaseUrl:  v('s-anthropic-baseUrl'),
    openaiModel:       v('s-openai-model'),
    openaiBaseUrl:     v('s-openai-baseUrl'),
    qwenModel:         v('s-qwen-model'),
    qwenBaseUrl:       v('s-qwen-baseUrl'),
    geminiModel:       v('s-gemini-model'),
    geminiBaseUrl:     v('s-gemini-baseUrl'),
    kimiModel:         v('s-kimi-model'),
    kimiBaseUrl:       v('s-kimi-baseUrl'),
    zhipuModel:        v('s-zhipu-model'),
    zhipuBaseUrl:      v('s-zhipu-baseUrl'),
    openrouterModel:   v('s-openrouter-model'),
    openrouterBaseUrl: v('s-openrouter-baseUrl'),
    githubModelsModel:   v('s-github-models-model'),
    githubModelsBaseUrl: v('s-github-models-baseUrl'),
    workersAiModel:      v('s-workers-ai-model'),
    workersAiBaseUrl:    v('s-workers-ai-baseUrl'),
    openaiReasoningEffort: v('s-openai-reasoningEffort'),
    routingEnabled:      g('s-routing-enabled')?.checked??false,
    routingFallback:     v('s-routing-fallback')||'retry',
    routingExploreModel: v('s-routing-exploreModel'),
    routingCodeModel:    v('s-routing-codeModel'),
    routingArchitectModel: v('s-routing-architectModel'),
    ollamaModel:       v('s-ollama-model'),
    ollamaEndpoint:    v('s-ollama-endpoint'),
    lmstudioEndpoint:  v('s-lmstudio-endpoint'),
  };
  vscode.postMessage({ type:'save-settings', settings });
  toast('Settings saved','ok');
});

// -- Reset defaults ----------------------------------------------------------
document.getElementById('s-reset').addEventListener('click',()=>{
  renderSettings({ maxTokens:4096, temperature:0.3, requestTimeout:120000,
    systemPrompt:'', orgContext:'', specFile:'spec.md',
    mcp_filesystem:true, mcp_git:true,
    anthropicModel:'${DEFAULT_ANTHROPIC_MODEL}', anthropicBaseUrl:'https://api.anthropic.com/v1',
    openaiModel:'${DEFAULT_OPENAI_MODEL}', openaiBaseUrl:'https://api.openai.com/v1',
    qwenModel:'${DEFAULT_QWEN_MODEL}', qwenBaseUrl:'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    geminiModel:'${DEFAULT_GEMINI_MODEL}', geminiBaseUrl:'https://generativelanguage.googleapis.com/v1beta',
    kimiModel:'${DEFAULT_KIMI_MODEL}', kimiBaseUrl:'https://api.moonshot.ai/v1',
    zhipuModel:'${DEFAULT_ZHIPU_MODEL}', zhipuBaseUrl:'https://api.z.ai/api/paas/v4',
    openrouterModel:'${DEFAULT_OPENROUTER_MODEL}', openrouterBaseUrl:'https://openrouter.ai/api/v1',
    githubModelsModel:'${DEFAULT_GITHUB_MODELS_MODEL}', githubModelsBaseUrl:'https://models.github.ai/inference',
    workersAiModel:'${DEFAULT_WORKERS_AI_MODEL}', workersAiBaseUrl:'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1',
    openaiReasoningEffort:'',
    routingEnabled:false, routingFallback:'retry',
    routingExploreModel:'', routingCodeModel:'', routingArchitectModel:'',
    ollamaModel:'codellama', ollamaEndpoint:'http://localhost:11434',
    lmstudioEndpoint:'http://localhost:1234',
  });
  toast('Defaults restored — click Save to apply','info');
});
// -- Arch Assess + ADR --------------------------------------------------------
document.getElementById('archAssessBtn').addEventListener('click', () => {
  const nodes = S.arch.nodes.map(n => \`\${n.name}(\${n.type})\`).join(', ') || 'empty canvas';
  const edges = S.arch.edges.map(e => { const f=S.arch.nodes.find(n=>n.id===e.from)?.name??e.from; const t=S.arch.nodes.find(n=>n.id===e.to)?.name??e.to; return \`\${f}→\${t}\`; }).join(', ');
  const ctx = \`Nodes: \${nodes}. Connections: \${edges}.\`;
  const hint=document.getElementById('archAiHint'); if(hint) hint.style.display='none';
  addArchAiMsg('u','Assess this architecture');
  _archAiThinking=true; archAiSend.disabled=true; _archAiThinkDiv=addArchAiThinking();
  const panel=document.getElementById('archAiChat'); if(panel.classList.contains('ai-hidden')){ panel.classList.remove('ai-hidden'); document.getElementById('archAiToggle').textContent='\\u25bc AI'; }
  vscode.postMessage({ type:'arch-assess', context:ctx });
});
document.getElementById('archAdrBtn').addEventListener('click', () => {
  const form=document.getElementById('archAdrForm');
  form.classList.toggle('visible');
});
document.getElementById('archAdrCancel').addEventListener('click', () => { document.getElementById('archAdrForm').classList.remove('visible'); });
document.getElementById('archAdrSubmit').addEventListener('click', () => {
  const ctx=document.getElementById('archAdrCtx').value.trim();
  const dec=document.getElementById('archAdrDec').value.trim();
  if(!ctx||!dec){ toast('Fill in context and decision','err'); return; }
  document.getElementById('archAdrForm').classList.remove('visible');
  document.getElementById('archAdrCtx').value='';
  document.getElementById('archAdrDec').value='';
  const hint=document.getElementById('archAiHint'); if(hint) hint.style.display='none';
  addArchAiMsg('u','Create ADR: '+dec.slice(0,60));
  _archAiThinking=true; archAiSend.disabled=true; _archAiThinkDiv=addArchAiThinking();
  const panel=document.getElementById('archAiChat'); if(panel.classList.contains('ai-hidden')){ panel.classList.remove('ai-hidden'); document.getElementById('archAiToggle').textContent='\\u25bc AI'; }
  vscode.postMessage({ type:'arch-create-adr', context:ctx, decision:dec });
});
// -- C4 level tabs -----------------------------------------------------------
let currentC4Level='context';
document.querySelectorAll('.c4-tab').forEach(tab => tab.addEventListener('click', () => {
  document.querySelectorAll('.c4-tab').forEach(t => t.classList.remove('active'));
  tab.classList.add('active');
  currentC4Level = tab.dataset.c4;
  toast('C4 level: '+currentC4Level,'info');
}));
let archTool=null, archSelected=null, archDragging=null, archConnecting=null;
let archPan={x:0,y:0}, archZoom=1, archPanning=false, archPanStart=null;
const archSvg=document.getElementById('archCanvas');
const archNodesG=document.getElementById('archNodesGroup');
const archEdgesG=document.getElementById('archEdgesGroup');
const NC={ lambda:'rgba(255,153,0,.18)', function:'rgba(255,153,0,.18)', container:'rgba(59,130,246,.18)', service:'rgba(0,229,160,.1)', api:'rgba(139,92,246,.18)', cdn:'rgba(236,72,153,.18)', client:'rgba(255,255,255,.05)', db:'rgba(59,130,246,.18)', storage:'rgba(245,158,11,.18)', queue:'rgba(0,229,160,.1)', cache:'rgba(255,75,110,.14)', auth:'rgba(139,92,246,.18)' };
const NB={ lambda:'#ff9900', function:'#ff9900', container:'#3b82f6', service:'#00e5a0', api:'#8b5cf6', cdn:'#ec4899', client:'rgba(255,255,255,.18)', db:'#3b82f6', storage:'#f59e0b', queue:'#00e5a0', cache:'#ff4b6e', auth:'#8b5cf6' };
const NL={ lambda:'fn', function:'fn', container:'[]', service:'svc', api:'api', cdn:'cdn', client:'</>', db:'db', storage:'s3', queue:'q', cache:'$', auth:'auth' };
document.querySelectorAll('.arch-node-btn').forEach(btn=>btn.addEventListener('click',()=>{ archTool=btn.dataset.type; document.querySelectorAll('.arch-node-btn').forEach(b=>b.style.borderColor=''); btn.style.borderColor='var(--signal)'; toast('Click canvas to place '+archTool,'info'); }));
document.getElementById('archSaveBtn').addEventListener('click',()=>{ vscode.postMessage({ type:'arch-save', diagram:S.arch }); toast('Architecture saved','ok'); });
document.getElementById('archClearBtn').addEventListener('click',()=>{ S.arch={ nodes:[], edges:[] }; renderArch(); vscode.postMessage({ type:'arch-save', diagram:S.arch }); });
document.getElementById('archReinferBtn').addEventListener('click',()=>{ toast('Re-inferring system architecture...','info'); vscode.postMessage({ type:'arch-reinfer' }); });
document.querySelectorAll('[data-fmt]').forEach(btn=>btn.addEventListener('click',()=>{ vscode.postMessage({ type:'arch-export', diagram:S.arch, format:btn.dataset.fmt }); toast('Exporting '+btn.dataset.fmt+'...','info'); }));
archSvg.addEventListener('click', e=>{
  if (!archTool) return;
  const r=archSvg.getBoundingClientRect();
  const x=(e.clientX-r.left-archPan.x)/archZoom, y=(e.clientY-r.top-archPan.y)/archZoom;
  S.arch.nodes.push({ id:'n'+Date.now(), type:archTool, name:archTool+'-'+(S.arch.nodes.length+1), x, y });
  archTool=null; document.querySelectorAll('.arch-node-btn').forEach(b=>b.style.borderColor=''); renderArch();
});
archSvg.addEventListener('mousedown', e=>{ if(e.button===1||(e.button===0&&e.altKey)){ archPanning=true; archPanStart={ x:e.clientX-archPan.x, y:e.clientY-archPan.y }; e.preventDefault(); } });
archSvg.addEventListener('mousemove', e=>{
  if(archPanning&&archPanStart){ archPan.x=e.clientX-archPanStart.x; archPan.y=e.clientY-archPanStart.y; applyTransform(); }
  if(archDragging){ const r=archSvg.getBoundingClientRect(); const x=(e.clientX-r.left-archPan.x)/archZoom-archDragging.ox, y=(e.clientY-r.top-archPan.y)/archZoom-archDragging.oy; const n=S.arch.nodes.find(n=>n.id===archDragging.id); if(n){ n.x=x; n.y=y; renderArch(); } }
});
archSvg.addEventListener('mouseup', ()=>{ archPanning=false; archPanStart=null; archDragging=null; });
archSvg.addEventListener('wheel', e=>{ e.preventDefault(); archZoom=Math.max(0.2,Math.min(3,archZoom*(e.deltaY>0?0.9:1.1))); applyTransform(); },{ passive:false });
document.addEventListener('keydown', e=>{
  if((e.key==='Delete'||e.key==='Backspace')&&archSelected&&document.activeElement===document.body){
    S.arch.nodes=S.arch.nodes.filter(n=>n.id!==archSelected); S.arch.edges=S.arch.edges.filter(ed=>ed.from!==archSelected&&ed.to!==archSelected);
    archSelected=null; renderArch(); updateArchProps();
  }
});
function applyTransform(){ const t=\`translate(\${archPan.x},\${archPan.y}) scale(\${archZoom})\`; archNodesG.setAttribute('transform',t); archEdgesG.setAttribute('transform',t); }
function renderArch(){
  archEdgesG.innerHTML=S.arch.edges.map(ed=>{ const f=S.arch.nodes.find(n=>n.id===ed.from),t=S.arch.nodes.find(n=>n.id===ed.to); if(!f||!t)return''; const x1=f.x+60,y1=f.y+28,x2=t.x+60,y2=t.y+28,mx=(x1+x2)/2; return \`<path d="M\${x1} \${y1} C\${mx} \${y1} \${mx} \${y2} \${x2} \${y2}" fill="none" stroke="rgba(107,114,128,.5)" stroke-width="1.5" marker-end="url(#arrow)"/>\`; }).join('');
  archNodesG.innerHTML='';
  S.arch.nodes.forEach(n=>{
    const g=document.createElementNS('http://www.w3.org/2000/svg','g');
    g.setAttribute('transform',\`translate(\${n.x},\${n.y})\`); g.setAttribute('cursor','move');
    const sel=n.id===archSelected;
    g.innerHTML=\`<rect width="120" height="56" rx="7" fill="\${NC[n.type]||'rgba(255,255,255,.05)'}" stroke="\${sel?'var(--signal)':(NB[n.type]||'rgba(255,255,255,.18)')}" stroke-width="\${sel?2:1}"/>
      <text x="60" y="20" text-anchor="middle" font-family="IBM Plex Mono,monospace" font-size="10" fill="\${NB[n.type]||'rgba(255,255,255,.4)'}">\${NL[n.type]||n.type}</text>
      <text x="60" y="38" text-anchor="middle" font-family="IBM Plex Sans,sans-serif" font-size="11" fill="rgba(230,237,243,.9)">\${esc(n.name.length>14?n.name.slice(0,13)+'...':n.name)}</text>\`;
    g.addEventListener('mousedown', e=>{ if(e.button!==0)return; e.stopPropagation(); const r=archSvg.getBoundingClientRect(); const mx=(e.clientX-r.left-archPan.x)/archZoom, my=(e.clientY-r.top-archPan.y)/archZoom; archSelected=n.id; archDragging={ id:n.id, ox:mx-n.x, oy:my-n.y }; renderArch(); updateArchProps(n); });
    g.addEventListener('dblclick', e=>{ e.stopPropagation(); const v=prompt('Node name:',n.name); if(v!==null){ n.name=v.trim()||n.name; renderArch(); updateArchProps(n); } });
    g.addEventListener('click', e=>{ if(!e.shiftKey)return; e.stopPropagation(); if(archConnecting){ if(archConnecting.fromId!==n.id){ S.arch.edges.push({ id:'e'+Date.now(), from:archConnecting.fromId, to:n.id }); renderArch(); } archConnecting=null; } else { archConnecting={ fromId:n.id }; toast('Shift+click another node to connect','info'); } });
    archNodesG.appendChild(g);
  });
}
function updateArchProps(node){
  const c=document.getElementById('archPropsContent');
  if(!node){ c.innerHTML='<p style="color:var(--muted);font-size:11px">Select a node</p>'; return; }
  c.innerHTML=\`<div class="ap-row"><div class="ap-lbl">Name</div><input value="\${esc(node.name)}" id="ap-name"></div>
    <div class="ap-row"><div class="ap-lbl">Type</div><input value="\${esc(node.type)}" id="ap-type" readonly style="opacity:.55"></div>
    <div style="margin-top:7px;display:flex;gap:5px"><button class="btn btn-o btn-sm" id="ap-apply">Apply</button><button class="btn btn-danger btn-sm" id="ap-del">Delete</button></div>\`;
  document.getElementById('ap-apply').addEventListener('click',()=>{ const v=document.getElementById('ap-name').value.trim(); if(v){ node.name=v; renderArch(); } });
  document.getElementById('ap-del').addEventListener('click',()=>{ S.arch.nodes=S.arch.nodes.filter(n=>n.id!==node.id); S.arch.edges=S.arch.edges.filter(ed=>ed.from!==node.id&&ed.to!==node.id); archSelected=null; renderArch(); updateArchProps(); });
}
function esc(s){ if(s==null)return''; return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function renderMd(text){
  let out='',pos=0; const re=/\`\`\`(\\w*)\\n?([\\s\\S]*?)\`\`\`/g; let m;
  while((m=re.exec(text))!==null){ out+=renderInline(text.slice(pos,m.index)); const lang=m[1]?'<span class=\\"lang-tag\\">'+esc(m[1])+'</span>':''; out+='<pre>'+lang+esc(m[2])+'</pre>'; pos=re.lastIndex; }
  out+=renderInline(text.slice(pos)); return out;
}
function renderInline(text){ return esc(text).replace(/\`([^\`]+)\`/g,'<code>$1</code>').replace(/\\*\\*([^*]+)\\*\\*/g,'<strong>$1</strong>').replace(/\\n/g,'<br>'); }
function toast(msg,type){ const box=document.getElementById('toasts'); const el=document.createElement('div'); el.className='toast '+(type||'info'); el.textContent=msg; box.appendChild(el); setTimeout(()=>el.remove(),type==='err'?5000:3000); }
// -- AI Architect chat --------------------------------------------------------
const archAiInput=document.getElementById('archAiInput');
const archAiSend=document.getElementById('archAiSend');
const archAiMsgs=document.getElementById('archAiMsgs');
let _archAiThinking=false, _archAiThinkDiv=null, _archAiStreamDiv=null, _archAiStreamContent='';
document.getElementById('archAiToggle').addEventListener('click',()=>{
  const panel=document.getElementById('archAiChat');
  const hidden=panel.classList.toggle('ai-hidden');
  document.getElementById('archAiToggle').textContent=hidden?'\\u25b2 AI':'\\u25bc AI';
});
archAiInput.addEventListener('input',()=>{ archAiInput.style.height='auto'; archAiInput.style.height=Math.min(archAiInput.scrollHeight,64)+'px'; });
archAiInput.addEventListener('keydown',e=>{ if(e.key==='Enter'&&!e.shiftKey){ e.preventDefault(); sendArchAiChat(); } });
archAiSend.addEventListener('click', sendArchAiChat);
function sendArchAiChat(){
  const text=archAiInput.value.trim(); if(!text||_archAiThinking) return;
  const hint=document.getElementById('archAiHint'); if(hint) hint.style.display='none';
  addArchAiMsg('u',text); archAiInput.value=''; archAiInput.style.height='auto';
  _archAiThinking=true; archAiSend.disabled=true;
  _archAiThinkDiv=addArchAiThinking();
  vscode.postMessage({ type:'arch-chat', text, currentDiagram: S.arch });
}
function addArchAiMsg(role,text){
  const d=document.createElement('div'); d.className='arch-ai-msg-'+role; d.textContent=text;
  archAiMsgs.appendChild(d); archAiMsgs.scrollTop=archAiMsgs.scrollHeight; return d;
}
function addArchAiThinking(){
  const d=document.createElement('div'); d.className='arch-ai-msg-a';
  d.innerHTML='<div class="thinking"><span></span><span></span><span></span></div>';
  archAiMsgs.appendChild(d); archAiMsgs.scrollTop=archAiMsgs.scrollHeight; return d;
}
function appendArchAiChunk(content){
  if(_archAiThinkDiv){ _archAiThinkDiv.remove(); _archAiThinkDiv=null; }
  _archAiStreamContent+=content;
  if(_archAiStreamDiv){ _archAiStreamDiv.textContent=_archAiStreamContent; }
  else { _archAiStreamDiv=addArchAiMsg('a',_archAiStreamContent); }
  archAiMsgs.scrollTop=archAiMsgs.scrollHeight;
}
function finishArchAiChat(patch,model){
  if(_archAiThinkDiv){ _archAiThinkDiv.remove(); _archAiThinkDiv=null; }
  _archAiStreamDiv=null; _archAiStreamContent=''; _archAiThinking=false; archAiSend.disabled=false;
  if(patch) applyArchPatch(patch);
}
function archAiChatError(err){
  if(_archAiThinkDiv){ _archAiThinkDiv.remove(); _archAiThinkDiv=null; }
  _archAiStreamDiv=null; _archAiStreamContent=''; _archAiThinking=false; archAiSend.disabled=false;
  const d=document.createElement('div'); d.className='arch-ai-msg-e'; d.textContent='Error: '+err;
  archAiMsgs.appendChild(d); archAiMsgs.scrollTop=archAiMsgs.scrollHeight;
}
function applyArchPatch(patch){
  if(patch.replace){
    S.arch={ nodes: Array.isArray(patch.replace.nodes)?patch.replace.nodes:[], edges: Array.isArray(patch.replace.edges)?patch.replace.edges:[] };
  } else {
    if(patch.add){
      if(Array.isArray(patch.add.nodes)) S.arch.nodes.push(...patch.add.nodes);
      if(Array.isArray(patch.add.edges)) S.arch.edges.push(...patch.add.edges);
    }
    if(patch.remove){
      if(Array.isArray(patch.remove.nodeIds)){ const ids=new Set(patch.remove.nodeIds); S.arch.nodes=S.arch.nodes.filter(n=>!ids.has(n.id)); S.arch.edges=S.arch.edges.filter(e=>!ids.has(e.from)&&!ids.has(e.to)); }
      if(Array.isArray(patch.remove.edgeIds)){ const ids=new Set(patch.remove.edgeIds); S.arch.edges=S.arch.edges.filter(e=>!ids.has(e.id)); }
    }
    if(patch.update&&Array.isArray(patch.update.nodes)){ for(const u of patch.update.nodes){ const n=S.arch.nodes.find(n=>n.id===u.id); if(n) Object.assign(n,u); } }
  }
  renderArch();
  vscode.postMessage({ type:'arch-save', diagram:S.arch });
  toast('Diagram updated by AI','ok');
}
${DOCS_JS}
${HUX_JS}
})();
`;
  }
}
