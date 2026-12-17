/**
 * PrArchitectReview — glue between the deterministic holistic PR context
 * (core/harness) and the SoftwareArchitectShell domain agent. Keeps the
 * core layer free of domain dependencies while giving callers a single
 * entry point for the deep AI PR review.
 */

import type { AIProvider } from '../../core/interfaces';
import type { HolisticPrContext } from '../../core/harness/HolisticPrContext';
import { holisticBriefingMarkdown } from '../../core/harness/HolisticPrContext';
import { SoftwareArchitectShell } from './SoftwareArchitectShell';

export interface ArchitectReviewData {
  verdict?: string;
  businessAlignment?: string;
  architecturalFit?: string;
  boundaryRisks?: Array<{ risk?: string; severity?: string; recommendation?: string }>;
  blastRadiusAssessment?: string;
  recommendations?: string[];
}

/** Bounded context for the LLM: briefing + top violations + symbol excerpts hint. Never raw files. */
export function buildPrReviewContext(ctx: HolisticPrContext): string {
  const parts: string[] = [holisticBriefingMarkdown(ctx)];
  if (ctx.changedSymbols.length) {
    parts.push('### Changed symbols (top-level)');
    for (const s of ctx.changedSymbols.slice(0, 40)) {
      parts.push(`- ${s.change} ${s.kind} ${s.name} in ${s.file}${s.signature ? ` — ${s.signature.slice(0, 100)}` : ''}`);
    }
  }
  return parts.join('\n').slice(0, 11000);
}

export function formatArchitectReviewMarkdown(data: ArchitectReviewData): string {
  const lines: string[] = [];
  if (data.verdict) { lines.push(`**Verdict:** ${data.verdict}`); }
  if (data.businessAlignment) { lines.push(`\n**Business alignment:** ${data.businessAlignment}`); }
  if (data.architecturalFit) { lines.push(`\n**Architectural fit:** ${data.architecturalFit}`); }
  if (data.blastRadiusAssessment) { lines.push(`\n**Blast radius:** ${data.blastRadiusAssessment}`); }
  // Small models often return a plain string where an array was requested.
  const list = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : v ? [v as unknown as T] : []);
  const risks = list(data.boundaryRisks).map(r => (typeof r === 'string' ? { risk: r as string } as NonNullable<ArchitectReviewData['boundaryRisks']>[number] : r));
  if (risks.length) {
    lines.push('\n**Boundary risks:**');
    for (const r of risks.slice(0, 8)) {
      lines.push(`- [${r.severity ?? 'medium'}] ${r.risk}${r.recommendation ? ` → ${r.recommendation}` : ''}`);
    }
  }
  const recommendations = list(data.recommendations);
  if (recommendations.length) {
    lines.push('\n**Recommendations:**');
    for (const r of recommendations.slice(0, 6)) { lines.push(`- ${r}`); }
  }
  return lines.join('\n') || '_AI review returned no structured output._';
}

/**
 * Run the deep AI PR review through SoftwareArchitectShell.assess-architecture
 * style use case `review-pull-request`. Returns rendered markdown, or null when
 * no provider is available / the shell fails (review is best-effort).
 */
export async function reviewPullRequestWithArchitect(
  provider: AIProvider | undefined,
  workspaceRoot: string,
  ctx: HolisticPrContext,
): Promise<string | null> {
  if (!provider) { return null; }
  try {
    const shell = new SoftwareArchitectShell();
    await shell.initialize(provider, workspaceRoot);
    const result = await shell.run('review-pull-request', { context: buildPrReviewContext(ctx) });
    if (!result.success || !result.data) { return null; }
    return formatArchitectReviewMarkdown(result.data as ArchitectReviewData);
  } catch {
    return null;
  }
}
