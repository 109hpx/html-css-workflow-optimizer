import * as vscode from 'vscode';
import { AiProvider, PROVIDER_LABELS, Settings, errorMessage } from '../config';
import { AiError, AiRequest, complete, copilotAvailable, providerReady, reportedUsage } from './client';
import { globalState, providerConfig } from './credentials';

/**
 * Fallback mode: COP first, then CLD, GEM, GQ and LOCAL, moving on whenever a provider reports that its usage
 * limit is reached, has no key, is not signed in, is overloaded or cannot be reached.
 */
export const FALLBACK_CHAIN: readonly AiProvider[] = ['copilot', 'claude', 'gemini-3.5-flash', 'groq', 'local'];
/** How long a provider that hit its limit is tried last, when it did not say when the limit lifts. */
const LIMIT_COOLDOWN_MS = 60 * 60 * 1000;
const LIMITS_STATE_KEY = 'workflowOptimizer.limitReachedUntil';

/** Providers Workflow Enhancer may use, in order. */
export const enhancerChain = (s: Settings): readonly AiProvider[] => (s.enhancerMode === 'Fallback' ? FALLBACK_CHAIN : [s.provider]);

/** Select mode: the selected provider; Hybrid and Fallback: COP, which handles inline suggestions best. */
export const inlineProvider = (s: Settings): AiProvider => (s.enhancerMode === 'Select' ? s.provider : 'copilot');

const limits = (): Record<string, number> => globalState()?.get<Record<string, number>>(LIMITS_STATE_KEY) ?? {};
const limitedNow = (p: AiProvider): boolean => (limits()[p] ?? 0) > Date.now();

async function setLimit(p: AiProvider, until: number | undefined): Promise<void> {
  const next = { ...limits() };
  if (until === undefined) delete next[p];
  else next[p] = until;
  await globalState()?.update(LIMITS_STATE_KEY, next);
}

/**
 * Fallback order right now: providers that reached their limit go last, and providers whose reported usage
 * passed the Fallback Threshold go after the rest. They are still tried, in case the limit lifted early.
 */
function fallbackOrder(s: Settings): AiProvider[] {
  const rank = (p: AiProvider): number => (limitedNow(p) ? 2 : (reportedUsage(p) ?? 0) >= s.fallbackThreshold ? 1 : 0);
  return [...FALLBACK_CHAIN].sort((a, b) => rank(a) - rank(b));
}

/** The provider Fallback mode would ask first right now, the ones waiting for their limit to lift, and reported usage. */
export async function fallbackStatus(s: Settings): Promise<{ current?: AiProvider; limited: AiProvider[]; usage: string[] }> {
  const limited = FALLBACK_CHAIN.filter(limitedNow);
  const usage = FALLBACK_CHAIN.flatMap(p => {
    const percent = reportedUsage(p);
    return percent === undefined ? [] : [`${PROVIDER_LABELS[p]} ${percent}% used`];
  });
  for (const p of fallbackOrder(s)) {
    const ready = p === 'copilot' ? await copilotAvailable() : providerReady(await providerConfig(p));
    if (!limitedNow(p) && ready) return { current: p, limited, usage };
  }
  return { current: undefined, limited, usage };
}

export interface Answer {
  text: string;
  provider: AiProvider;
  /** Providers skipped because they reached their limit. */
  limited: AiProvider[];
}

/**
 * Sends the request along the mode's chain. Only Fallback mode has more than one provider: a provider that
 * reports a usage limit, has no key, is not signed in, is overloaded or cannot be reached is skipped, and the same
 * request goes to the next.
 * Any other error stops the chain, so the user sees it (with Retry).
 */
export async function completeForEnhancer(req: AiRequest, token: vscode.CancellationToken, s: Settings): Promise<Answer> {
  const chain = enhancerChain(s);
  if (chain.length === 1) return { text: await complete(req, token, chain[0]), provider: chain[0], limited: [] };

  const ordered = fallbackOrder(s);
  const limited: AiProvider[] = [];
  const skipped: string[] = [];
  let fix: AiError['fix'];
  for (const p of ordered) {
    try {
      const text = await complete(req, token, p);
      if (limits()[p] !== undefined) await setLimit(p, undefined);
      return { text, provider: p, limited };
    } catch (err) {
      if (!(err instanceof AiError) || !err.reason) throw err;
      if (err.reason === 'limit') {
        limited.push(p);
        await setLimit(p, Date.now() + (err.retryAfterMs ?? LIMIT_COOLDOWN_MS));
      }
      fix ??= err.fix;
      skipped.push(errorMessage(err));
    }
  }
  throw new AiError(`No provider in Fallback mode could answer. ${skipped.join(' | ')}`, fix);
}
