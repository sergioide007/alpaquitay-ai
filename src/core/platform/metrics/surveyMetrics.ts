// Pulso manual SPACE/DevEx. Git y gh no pueden medir satisfaccion ni carga
// cognitiva: eso solo existe si el equipo responde. Se guarda en
// .alpaquitay/pulse.json y se reporta con su antiguedad (auditable).
import { promises as fs } from 'fs';
import { join } from 'path';
import { DEVEX_KEYS, MetricValue, ND, PulseData, SPACE_KEYS, SpaceKey, DevExKey } from './types';

export const PULSE_FILE = '.alpaquitay/pulse.json';
export const PULSE_STALE_DAYS = 90;

export function pulsePath(root: string): string { return join(root, PULSE_FILE); }

const isScale = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5;

export function validatePulse(raw: unknown): PulseData | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const space = p.space as Record<string, unknown> | undefined;
  const devex = p.devex as Record<string, unknown> | undefined;
  if (!space || !devex) return null;
  for (const k of SPACE_KEYS) if (!isScale(space[k])) return null;
  const fb = devex.feedbackCycleHours;
  if (typeof fb !== 'number' || !(fb > 0) || fb > 24 * 365) return null;
  if (!isScale(devex.cognitiveLoad) || !isScale(devex.flowState)) return null;
  return {
    version: 1,
    collectedAt: typeof p.collectedAt === 'string' ? p.collectedAt : new Date().toISOString(),
    respondent: typeof p.respondent === 'string' ? p.respondent : undefined,
    space: Object.fromEntries(SPACE_KEYS.map(k => [k, space[k] as number])) as Record<SpaceKey, number>,
    devex: {
      feedbackCycleHours: fb,
      cognitiveLoad: devex.cognitiveLoad as number,
      flowState: devex.flowState as number,
    },
  };
}

export async function readPulse(root: string): Promise<PulseData | null> {
  try {
    const raw = JSON.parse(await fs.readFile(pulsePath(root), 'utf8'));
    return validatePulse(raw);
  } catch { return null; }
}

export async function savePulse(root: string, input: unknown): Promise<PulseData> {
  const pulse = validatePulse({ ...(input as object), collectedAt: new Date().toISOString() });
  if (!pulse) {
    throw new Error(
      'Pulso invalido. Formato: {"space":{"satisfaction":1-5,"performance":1-5,"activity":1-5,"collaboration":1-5,"efficiency":1-5},"devex":{"feedbackCycleHours":24,"cognitiveLoad":1-5,"flowState":1-5}}',
    );
  }
  await fs.mkdir(join(root, '.alpaquitay'), { recursive: true });
  await fs.writeFile(pulsePath(root), JSON.stringify(pulse, null, 2) + '\n', 'utf8');
  return pulse;
}

export function pulseAgeDays(pulse: PulseData): number {
  return Math.max(0, Math.floor((Date.now() - new Date(pulse.collectedAt).getTime()) / 86400000));
}

const spaceLabel: Record<SpaceKey, string> = {
  satisfaction: 'Satisfaccion', performance: 'Desempeno', activity: 'Actividad',
  collaboration: 'Colaboracion', efficiency: 'Eficiencia',
};
const devexLabel: Record<DevExKey, string> = {
  feedbackCycles: 'Ciclos de feedback', cognitiveLoad: 'Carga cognitiva', flowState: 'Estado de flujo',
};

/** SPACE/DevEx desde el pulso. Sin pulso -> N/D con la instruccion exacta. */
export function deriveSurveyMetrics(pulse: PulseData | null): {
  space: Record<SpaceKey, MetricValue>; devex: Record<DevExKey, MetricValue>; ageDays: number | null;
} {
  const src = 'pulse';
  const ageDays = pulse ? pulseAgeDays(pulse) : null;
  const stale = ageDays !== null && ageDays > PULSE_STALE_DAYS;
  const freshness = ageDays === null ? '' : ` · pulso de hace ${ageDays}d${stale ? ' (antiguo)' : ''}`;

  const space = {} as Record<SpaceKey, MetricValue>;
  const devex = {} as Record<DevExKey, MetricValue>;

  if (!pulse) {
    const reason = 'sin pulso registrado; SPACE y DevEx requieren respuesta humana — ejecuta `pulso {json}` en el chat';
    for (const k of SPACE_KEYS) space[k] = ND(src, reason);
    for (const k of DEVEX_KEYS) devex[k] = ND(src, reason);
    return { space, devex, ageDays };
  }

  for (const k of SPACE_KEYS) {
    space[k] = {
      status: stale ? 'proxy' : 'measured',
      value: `${pulse.space[k]}/5`,
      unit: spaceLabel[k],
      source: src,
      reason: `auto-reportado${freshness}`,
      collectedAt: pulse.collectedAt,
    };
  }
  devex.feedbackCycles = {
    status: stale ? 'proxy' : 'measured',
    value: `${pulse.devex.feedbackCycleHours}h`,
    unit: devexLabel.feedbackCycles,
    source: src,
    reason: `auto-reportado${freshness}`,
    collectedAt: pulse.collectedAt,
  };
  for (const k of ['cognitiveLoad', 'flowState'] as const) {
    devex[k] = {
      status: stale ? 'proxy' : 'measured',
      value: `${pulse.devex[k]}/5`,
      unit: devexLabel[k],
      source: src,
      reason: `auto-reportado (5 = peor en carga cognitiva)${freshness}`,
      collectedAt: pulse.collectedAt,
    };
  }
  return { space, devex, ageDays };
}

/** Markdown de estado del pulso para el comando `pulso` sin argumentos. */
export function pulseStatusMarkdown(pulse: PulseData | null): string {
  if (!pulse) {
    return [
      '> 📋 Pulso SPACE/DevEx: **sin registrar**',
      '> SPACE (satisfacción, desempeño, actividad, colaboración, eficiencia) y DevEx (feedback, carga cognitiva, flujo) no se pueden medir desde Git.',
      '> Registra uno con: `pulso {"space":{"satisfaction":4,"performance":4,"activity":3,"collaboration":4,"efficiency":3},"devex":{"feedbackCycleHours":24,"cognitiveLoad":2,"flowState":4}}`',
    ].join('\n');
  }
  const age = pulseAgeDays(pulse);
  return [
    `> 📋 Pulso SPACE/DevEx — **hace ${age} día(s)** (${pulse.collectedAt.slice(0, 10)})`,
    `> SPACE: satisfacción ${pulse.space.satisfaction}/5 · desempeño ${pulse.space.performance}/5 · actividad ${pulse.space.activity}/5 · colaboración ${pulse.space.collaboration}/5 · eficiencia ${pulse.space.efficiency}/5`,
    `> DevEx: feedback ~${pulse.devex.feedbackCycleHours}h · carga cognitiva ${pulse.devex.cognitiveLoad}/5 · flujo ${pulse.devex.flowState}/5`,
    age > PULSE_STALE_DAYS ? `> ⚠️ Pulso con más de ${PULSE_STALE_DAYS} días: las métricas se muestran como proxy.` : '',
  ].filter(Boolean).join('\n');
}
