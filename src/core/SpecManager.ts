import * as fs from 'fs/promises';
import * as path from 'path';
import { SpecData, SpecTask, SpecCandidate, TaskStatus } from './interfaces';
import { AlpaquitayConfig } from './config';
import { assertWritableRoot, friendlyFsError, isUsableRoot } from './WorkspaceRoot';

const IGNORED_NAMES = new Set([
  'readme.md', 'changelog.md', 'contributing.md', 'license.md',
  'privacy.md', 'code_of_conduct.md', 'security.md'
]);

export class SpecManager {
  private boardState = new Map<string, TaskStatus>();
  /** Serializes every spec.md read-modify-write so concurrent callers can't clobber each other. */
  private _writeQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly workspaceRoot: string,
    private readonly config: AlpaquitayConfig
  ) {}

  /**
   * Run `op` after all previously enqueued mutations. The queue itself never rejects —
   * each caller still receives its own operation's result/error.
   */
  private _enqueue<T>(op: () => Promise<T>): Promise<T> {
    const run = this._writeQueue.then(op);
    this._writeQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * Ruta absoluta del spec. Devuelve `''` cuando no hay carpeta de trabajo usable:
   * es preferible "sin spec" a la ruta relativa `'spec.md'` resuelta contra el cwd
   * del extension host (causa del error `EROFS: read-only file system`).
   */
  get specPath(): string {
    if (!isUsableRoot(this.workspaceRoot)) { return ''; }
    return path.join(this.workspaceRoot, this.config.specFile);
  }

  /** true cuando la raiz del workspace admite escritura (preflight del harness). */
  isWritable(): boolean {
    return isUsableRoot(this.workspaceRoot);
  }

  /**
   * Escritura unica y verificada del spec: valida la raiz, crea el directorio y
   * traduce errores de FS (EROFS/EACCES) a mensajes accionables.
   */
  private async _write(markdown: string): Promise<void> {
    assertWritableRoot(this.workspaceRoot);
    const target = this.specPath;
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, markdown, 'utf-8');
    } catch (err) {
      throw new Error(friendlyFsError(err, target));
    }
  }

  async load(): Promise<SpecData> {
    const specFile = path.basename(this.specPath) || this.config.specFile;
    if (!this.isWritable()) {
      return { exists: false, markdown: '', tasks: [], specFile };
    }
    let markdown = '';
    try {
      markdown = await fs.readFile(this.specPath, 'utf-8');
    } catch {
      return { exists: false, markdown: '', tasks: [], specFile };
    }
    return { exists: true, markdown, tasks: this._parse(markdown), specFile };
  }

  async discover(): Promise<SpecCandidate[]> {
    if (!this.isWritable()) { return []; }
    const candidates: SpecCandidate[] = [];
    const currentName = path.basename(this.specPath).toLowerCase();
    await this._scanForCandidates(this.workspaceRoot, candidates, currentName, '');
    if (candidates.length < 5) {
      await this._scanForCandidates(
        path.join(this.workspaceRoot, 'specs'), candidates, currentName, 'specs/'
      );
    }
    return candidates;
  }

  private async _scanForCandidates(
    dir: string,
    candidates: SpecCandidate[],
    currentName: string,
    prefix: string
  ): Promise<void> {
    let entries: import('fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true, encoding: 'utf-8' });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isFile()) { continue; }
      const lname = entry.name.toLowerCase();
      const isMd = lname.endsWith('.md');
      const isConvertible = lname.endsWith('.yaml') || lname.endsWith('.yml') || lname.endsWith('.feature');
      if (!isMd && !isConvertible) { continue; }
      if (lname === currentName) { continue; }
      if (isMd && IGNORED_NAMES.has(lname)) { continue; }
      try {
        const content = await fs.readFile(path.join(dir, entry.name), 'utf-8');
        const taskCount = (content.match(/^\s*[-*]\s+\[[ x]\]/gim) ?? []).length;
        if (isMd && taskCount > 0) {
          candidates.push({ name: entry.name, relativePath: prefix + entry.name, taskCount });
        } else if (isConvertible) {
          candidates.push({ name: entry.name, relativePath: prefix + entry.name, taskCount: 0, needsConversion: true });
        }
      } catch { /* skip unreadable */ }
      if (candidates.length >= 5) { break; }
    }
  }

  async convertAndSave(sourcePath: string): Promise<void> {
    return this._enqueue(async () => {
      const abs = path.isAbsolute(sourcePath)
        ? sourcePath
        : path.join(this.workspaceRoot, sourcePath);
      const content = await fs.readFile(abs, 'utf-8');
      // Normalize * [ ] / * [x] → - [ ] / - [x]
      const normalized = content.replace(/^(\s*)\*\s+(\[[ x]\])/gim, '$1- $2');
      await this._write(normalized);
      this.boardState.clear();
    });
  }

  private _parse(markdown: string): SpecTask[] {
    const lines = markdown.split('\n');
    const tasks: SpecTask[] = [];
    let currentEpic = 'General';
    let counter = 1;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const headingMatch = line.match(/^#{1,6}\s+(.+)/);
      if (headingMatch) {
        currentEpic = headingMatch[1];
        continue;
      }
      // Only top-level checkboxes are board tasks; indented checkboxes belong
      // to the parent task as acceptance criteria.
      const taskMatch = line.match(/^[-*]\s+\[([ x])\]\s*(.+)/i);
      if (!taskMatch) { continue; }

      const done = taskMatch[1].toLowerCase() === 'x';
      const title = taskMatch[2].trim();
      const id = `SPEC-${String(counter++).padStart(3, '0')}`;
      const saved = this.boardState.get(id);
      const taskContext: string[] = [title];
      const acceptanceCriteria: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j];
        if (/^#{1,6}\s+/.test(next) || /^[-*]\s+\[[ x]\]/i.test(next)) { break; }
        if (!next.trim()) { continue; }
        taskContext.push(next.trim());
        const criterion = next.match(/^\s{2,}[-*]\s+(?:\[[ x]\]\s*)?(.+?)\s*$/i);
        if (criterion && !/\bADR-\d{3,}\b/i.test(criterion[1])) {
          acceptanceCriteria.push(criterion[1].trim());
        }
      }
      const adrs = [...new Set(taskContext.join('\n').match(/\bADR-\d{3,}\b/gi) ?? [])]
        .map(adr => adr.toUpperCase());

      let status: TaskStatus;
      if (done) {
        status = 'done';
      } else if (saved) {
        // Respect any boardState override — including 'done' when the file
        // hasn't been updated yet (transient window between setBoardStatus
        // and updateTaskDone completing the write).
        status = saved;
      } else {
        status = 'backlog';
      }

      tasks.push({ id, epicTitle: currentEpic, title, done, status, lineIndex: i, acceptanceCriteria, adrs });
    }
    return tasks;
  }

  setBoardStatus(taskId: string, status: TaskStatus): void {
    this.boardState.set(taskId, status);
  }

  async updateTaskDone(task: SpecTask, done: boolean): Promise<void> {
    return this._enqueue(async () => {
      let markdown = '';
      try {
        markdown = await fs.readFile(this.specPath, 'utf-8');
      } catch {
        return;
      }
      const lines = markdown.split('\n');
      const line = lines[task.lineIndex];
      if (line !== undefined) {
        lines[task.lineIndex] = line.replace(/\[[ x]\]/i, done ? '[x]' : '[ ]');
        await this._write(lines.join('\n'));
      }
    });
  }

  async create(content: string): Promise<void> {
    return this._enqueue(async () => {
      this.boardState.clear();
      await this._write(content);
    });
  }

  async addTask(epicTitle: string, taskTitle: string): Promise<void> {
    return this._enqueue(async () => {
      let markdown = '';
      try { markdown = await fs.readFile(this.specPath, 'utf-8'); } catch {
        markdown = `# Project\n\n## ${epicTitle}\n\n- [ ] ${taskTitle}\n`;
        await this._write(markdown);
        return;
      }
      const lines = markdown.split('\n');
      let epicLineIdx = -1;
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/^(#{1,6})\s+(.+)/);
        if (m) {
          const name = m[2].trim().replace(/^Epic:\s*/i, '').trim();
          if (name === epicTitle || m[2].trim() === epicTitle) { epicLineIdx = i; break; }
        }
      }
      if (epicLineIdx < 0) {
        markdown = markdown.trimEnd() + `\n\n## ${epicTitle}\n\n- [ ] ${taskTitle}\n`;
      } else {
        let lastTaskLine = epicLineIdx;
        for (let i = epicLineIdx + 1; i < lines.length; i++) {
          if (/^#{1,6}\s+/.test(lines[i])) break;
          if (/^\s*[-*]\s+\[[ x]\]/i.test(lines[i])) lastTaskLine = i;
        }
        lines.splice(lastTaskLine + 1, 0, `- [ ] ${taskTitle}`);
        markdown = lines.join('\n');
      }
      this.boardState.clear();
      await this._write(markdown);
    });
  }

  async updateTaskTitle(taskId: string, newTitle: string): Promise<void> {
    return this._enqueue(async () => {
      let markdown = '';
      try { markdown = await fs.readFile(this.specPath, 'utf-8'); } catch { return; }
      const lines = markdown.split('\n');
      const task = this._parse(markdown).find(t => t.id === taskId);
      if (!task || lines[task.lineIndex] === undefined) return;
      lines[task.lineIndex] = lines[task.lineIndex].replace(/(\[[ x]\]\s*)(.+)$/, `$1${newTitle}`);
      await this._write(lines.join('\n'));
    });
  }

  async deleteTask(taskId: string): Promise<void> {
    return this._enqueue(async () => {
      let markdown = '';
      try { markdown = await fs.readFile(this.specPath, 'utf-8'); } catch { return; }
      const lines = markdown.split('\n');
      const task = this._parse(markdown).find(t => t.id === taskId);
      if (!task) return;
      lines.splice(task.lineIndex, 1);
      this.boardState.delete(taskId);
      await this._write(lines.join('\n'));
    });
  }

  async addEpic(epicTitle: string): Promise<void> {
    return this._enqueue(async () => {
      let markdown = '';
      try { markdown = await fs.readFile(this.specPath, 'utf-8'); } catch { markdown = `# Project\n`; }
      markdown = markdown.trimEnd() + `\n\n## ${epicTitle}\n\n- [ ] Define tasks for this epic\n`;
      this.boardState.clear();
      await this._write(markdown);
    });
  }

  async updateEpicTitle(oldTitle: string, newTitle: string): Promise<void> {
    return this._enqueue(async () => {
      let markdown = '';
      try { markdown = await fs.readFile(this.specPath, 'utf-8'); } catch { return; }
      const lines = markdown.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/^(#{1,6}\s+)(.+)/);
        if (m) {
          const name = m[2].trim().replace(/^Epic:\s*/i, '').trim();
          if (name === oldTitle || m[2].trim() === oldTitle) { lines[i] = m[1] + newTitle; break; }
        }
      }
      this.boardState.clear();
      await this._write(lines.join('\n'));
    });
  }

  async deleteEpic(epicTitle: string): Promise<void> {
    return this._enqueue(async () => {
      let markdown = '';
      try { markdown = await fs.readFile(this.specPath, 'utf-8'); } catch { return; }
      const lines = markdown.split('\n');
      let epicStart = -1, epicEnd = lines.length;
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/^(#{1,6})\s+(.+)/);
        if (m) {
          if (epicStart >= 0) { epicEnd = i; break; }
          const name = m[2].trim().replace(/^Epic:\s*/i, '').trim();
          if (name === epicTitle || m[2].trim() === epicTitle) epicStart = i;
        }
      }
      if (epicStart < 0) return;
      lines.splice(epicStart, epicEnd - epicStart);
      this.boardState.clear();
      await this._write(lines.join('\n'));
    });
  }
}
