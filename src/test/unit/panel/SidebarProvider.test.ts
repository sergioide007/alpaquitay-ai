import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { SidebarProvider } from '../../../panel/SidebarProvider';

describe('SidebarProvider & Activity Bar contribution', () => {
  it('declares an activitybar container, sidebar view, and valid monochrome SVG icon in package.json', () => {
    const repoRoot = path.resolve(__dirname, '../../../..');
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf-8'));

    const containers = pkg.contributes?.viewsContainers?.activitybar ?? [];
    expect(containers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'alpaquitay-ai',
          title: 'Alpaquitay AI',
          icon: 'resources/activitybar-icon.svg',
        }),
      ])
    );

    const views = pkg.contributes?.views?.['alpaquitay-ai'] ?? [];
    expect(views).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'webview',
          id: SidebarProvider.viewId,
        }),
      ])
    );

    const svgPath = path.join(repoRoot, 'resources/activitybar-icon.svg');
    expect(fs.existsSync(svgPath)).toBe(true);
    const svg = fs.readFileSync(svgPath, 'utf-8');
    expect(svg).toContain('<svg');
    expect(svg).toContain('currentColor');
    expect(svg).not.toContain('data:image/png');
  });

  it('generates syntactically valid webview HTML/script and posts state on resolve', async () => {
    const aiManager = {
      getActive: () => ({ name: 'Google Gemini', modelName: 'gemini-4-carbon' }),
    } as unknown as ConstructorParameters<typeof SidebarProvider>[1];
    const specManager = {
      load: jest.fn().mockResolvedValue({
        exists: true,
        specFile: 'spec.md',
        markdown: '',
        tasks: [
          { id: 'T1', title: 'A', done: true, status: 'done' },
          { id: 'T2', title: 'B', done: false, status: 'todo' },
        ],
      }),
    } as unknown as ConstructorParameters<typeof SidebarProvider>[2];

    let receiveHandler: ((msg: unknown) => void) | undefined;
    const postMessage = jest.fn().mockResolvedValue(true);
    const webview = {
      options: {},
      cspSource: 'vscode-webview-resource:',
      html: '',
      asWebviewUri: jest.fn((u: { toString(): string }) => ({ toString: () => `webview:${u.toString()}` })),
      onDidReceiveMessage: jest.fn((cb: (msg: unknown) => void) => {
        receiveHandler = cb;
        return { dispose: jest.fn() };
      }),
      postMessage,
    };
    const webviewView = {
      webview,
      visible: true,
      onDidChangeVisibility: jest.fn(() => ({ dispose: jest.fn() })),
      onDidDispose: jest.fn(() => ({ dispose: jest.fn() })),
    } as unknown as vscode.WebviewView;

    const onOpenChanges = jest.fn();
    const provider = new SidebarProvider(vscode.Uri.file('/ext'), aiManager, specManager, onOpenChanges);
    expect(() => new Function(provider._script())).not.toThrow();

    provider.resolveWebviewView(
      webviewView,
      {} as vscode.WebviewViewResolveContext,
      {} as vscode.CancellationToken
    );

    expect(webview.html).toContain('Abrir Alpaquitay Hub');
    expect(webview.html).toContain('data-cmd="alpaquitay-ai.open"');

    // Wait for initial async refresh
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(postMessage).toHaveBeenCalledWith({
      type: 'state',
      state: {
        providerName: 'Google Gemini',
        modelName: 'gemini-4-carbon',
        hasProvider: true,
        specExists: true,
        specFile: 'spec.md',
        totalTasks: 2,
        doneTasks: 1,
      },
    });

    // Validates allowlisted command execution and rejects unknown commands
    receiveHandler?.({ type: 'run-command', command: 'alpaquitay-ai.open' });
    receiveHandler?.({ type: 'run-command', command: 'workbench.action.terminal.new' });
    receiveHandler?.({ type: 'open-changes' });
    await new Promise(resolve => setTimeout(resolve, 10));

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('alpaquitay-ai.open');
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith('workbench.action.terminal.new');
    expect(onOpenChanges).toHaveBeenCalledTimes(1);

    provider.dispose();
  });
});
