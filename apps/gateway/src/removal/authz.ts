import { isFounder, resolveFounderPrincipal } from '../founder.js';
import type { StepUpVerification } from '../stepup.js';
import { STEP_UP_REQUIRED_CODE } from '../stepup.js';

/**
 * Authorization for recoverable-removal actions (pure, unit-tested — same shape as auth.ts / founder.ts).
 *
 *  - Everything here is reachable ONLY through the human session guard. Worker/agent routes never include these
 *    paths, and there is no purge action at all: permanent deletion is not something this system can be asked to do.
 *  - Removing, restoring, holding and reporting are reversible, so any allow-listed human may do them.
 *  - Marking an item "approved for purge" (or revoking that mark) is a Founder decision: it requires a mapped
 *    founder principal AND a fresh step-up. It still only MOVES a file between trash folders.
 *  - Acknowledging a MANUAL purge is equally Founder + step-up. It records a deletion a human already performed; it
 *    performs none.
 */

export type RemovalAction =
  | 'remove'
  | 'inventory'
  | 'restore'
  | 'hold'
  | 'release'
  | 'approve_purge'
  | 'revoke_purge'
  | 'acknowledge_purge'
  | 'reconcile'
  | 'storage_check';

export const FOUNDER_ACTIONS: ReadonlySet<RemovalAction> = new Set(['approve_purge', 'revoke_purge', 'acknowledge_purge']);

export interface AuthContext {
  /** Authenticated session email (already validated by the session guard), if any. */
  email: string | undefined;
  founderPrincipals: Map<string, string>;
  /** Result of verifying the step-up cookie against the session email; null when none was presented. */
  stepUp: StepUpVerification | null;
}

export type AuthDecision =
  | { ok: true; actor: string; principal: string | null }
  | { ok: false; status: 401 | 403; code: string };

export function authorizeRemovalAction(action: RemovalAction, ctx: AuthContext): AuthDecision {
  const email = ctx.email?.trim().toLowerCase();
  if (!email) return { ok: false, status: 401, code: 'session_required' };
  const principal = resolveFounderPrincipal(email, ctx.founderPrincipals) ?? null;
  if (FOUNDER_ACTIONS.has(action)) {
    if (!isFounder(email, ctx.founderPrincipals)) return { ok: false, status: 403, code: 'founder_required' };
    if (!ctx.stepUp || !ctx.stepUp.ok) return { ok: false, status: 403, code: STEP_UP_REQUIRED_CODE };
  }
  return { ok: true, actor: email, principal };
}
