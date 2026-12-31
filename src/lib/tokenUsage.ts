// ============================================================================
// TOKEN USAGE TRACKER (DEV / PRICING MONITOR)
// Set SHOW_TOKEN_USAGE_TRACKER = false (or comment out <TokenUsageMonitor /> in App.tsx)
// whenever you want to hide token & cost counters from end users.
// ============================================================================
export const SHOW_TOKEN_USAGE_TRACKER = false;

export interface TokenUsageMetrics {
  inputTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  cachedTokens: number;
  totalTokens: number;
  model: string;
}

export type TokenRequestKind = 'scan-page' | 'scan-region' | 'agent-edit' | 'voice-edit';

export interface TokenUsageEvent {
  id: string;
  timestamp: number;
  kind: TokenRequestKind;
  label: string;
  usage: TokenUsageMetrics;
}

/**
 * Estimates approximate USD cost using Gemini Flash-Lite reference rates
 * (~$0.10 / 1M input, ~$0.025 / 1M cached, ~$0.40 / 1M output+thought).
 */
export function estimateGeminiCostUsd(usage: TokenUsageMetrics): number {
  const nonCachedInput = Math.max(0, usage.inputTokens - usage.cachedTokens);
  const inputCost = (nonCachedInput / 1_000_000) * 0.1;
  const cachedCost = (usage.cachedTokens / 1_000_000) * 0.025;
  const outputCost = ((usage.outputTokens + usage.thoughtTokens) / 1_000_000) * 0.4;
  return inputCost + cachedCost + outputCost;
}

export function sumTokenUsage(events: TokenUsageEvent[]): TokenUsageMetrics {
  return events.reduce<TokenUsageMetrics>(
    (acc, ev) => ({
      inputTokens: acc.inputTokens + ev.usage.inputTokens,
      outputTokens: acc.outputTokens + ev.usage.outputTokens,
      thoughtTokens: acc.thoughtTokens + ev.usage.thoughtTokens,
      cachedTokens: acc.cachedTokens + ev.usage.cachedTokens,
      totalTokens: acc.totalTokens + ev.usage.totalTokens,
      model: ev.usage.model || acc.model,
    }),
    {
      inputTokens: 0,
      outputTokens: 0,
      thoughtTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      model: 'gemini-3.5-flash-lite',
    },
  );
}

export function formatTokenNum(n: number): string {
  return new Intl.NumberFormat('en-US').format(Math.max(0, Math.round(n)));
}

export function formatCostUsd(usd: number): string {
  if (usd <= 0) return '$0.0000';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}
