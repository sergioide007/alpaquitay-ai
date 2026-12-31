// Contrato de métricas DORA/SPACE/DevEx: cada valor declara su fuente y su
// estado. Regla del arnés: lo que no tiene fuente real se reporta N/D con la
// razon, nunca se inventa un numero.
import { execFile } from 'child_process';
import { promisify } from 'util';

/**
 * Runner de procesos sin shell (execFile): los argumentos viajan como array,
 * sin quoting de cmd.exe ni inyeccion. `file` es el binario ('git', 'gh').
 */
export interface ExecFn {
  (file: string, args: string[], opts: { cwd: string; timeout: number }): Promise<{ stdout: string }>;
}

const execFileAsync = promisify(execFile);
export const defaultExec: ExecFn = (file, args, opts) =>
  execFileAsync(file, args, { ...opts, windowsHide: true }) as Promise<{ stdout: string }>;

export type MetricStatus = 'measured' | 'proxy' | 'unavailable';

export interface MetricValue {
  status: MetricStatus;
  /** Texto listo para mostrar. 'N/D' cuando status === 'unavailable'. */
  value: string;
  unit?: string;
  /** Fuente de datos: 'git', 'git+gh', 'gh-cli', 'pulse', 'ninguna'. */
  source: string;
  /** Por que no hay dato o por que es proxy. */
  reason?: string;
  /** ISO 8601 de cuando se recolecto la señal (auditoria de frescor). */
  collectedAt?: string;
}

export const ND = (source: string, reason: string): MetricValue =>
  ({ status: 'unavailable', value: 'N/D', source, reason });

export const measured = (value: string, unit: string | undefined, source: string, extra?: Partial<MetricValue>): MetricValue =>
  ({ status: 'measured', value, unit, source, collectedAt: new Date().toISOString(), ...extra });

export const proxy = (value: string, unit: string | undefined, source: string, reason: string): MetricValue =>
  ({ status: 'proxy', value, unit, source, reason, collectedAt: new Date().toISOString() });

// ── SPACE (contexto del equipo) ──────────────────────────────────────────────

export type SpaceKey = 'satisfaction' | 'performance' | 'activity' | 'collaboration' | 'efficiency';
export const SPACE_KEYS: SpaceKey[] = ['satisfaction', 'performance', 'activity', 'collaboration', 'efficiency'];

// ── DevEx (experiencia del desarrollador) ────────────────────────────────────

export type DevExKey = 'feedbackCycles' | 'cognitiveLoad' | 'flowState';
export const DEVEX_KEYS: DevExKey[] = ['feedbackCycles', 'cognitiveLoad', 'flowState'];

// ── Pulso manual (SPACE/DevEx) ───────────────────────────────────────────────

export interface PulseData {
  version: 1;
  collectedAt: string;
  respondent?: string;
  space: Record<SpaceKey, number>;   // escala 1-5
  devex: {
    feedbackCycleHours: number;      // horas medianas hasta primera revisión
    cognitiveLoad: number;           // 1-5 (5 = sobrecarga)
    flowState: number;               // 1-5
  };
}

// ── Reporte completo ─────────────────────────────────────────────────────────

export interface DoraReport {
  generatedAt: string;
  /** Nivel referencial Accelerate derivado solo de metricas con fuente. */
  level: string;
  dora: {
    leadTime: MetricValue;
    deploymentFrequency: MetricValue;
    changeFailureRate: MetricValue;
    mttr: MetricValue;
    reworkRate: MetricValue;
  };
  space: Record<SpaceKey, MetricValue>;
  devex: Record<DevExKey, MetricValue>;
  /** Señales crudas de git para la tarjeta Evidence. */
  signals: {
    commits: number;
    specLinked: number;
    windowDays: number;
    tags: number;
    mergesToDefault: number;
    gitAvailable: boolean;
    ghAvailable: boolean;
    pulseAgeDays: number | null;
  };
  /** Conteo de metricas por estado, para mostrar cobertura honesta. */
  coverage: { measured: number; proxy: number; unavailable: number; total: number };
}
