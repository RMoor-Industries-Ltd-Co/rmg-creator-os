import { describe, it, expect } from 'vitest';
import { authorizeRemovalAction, FOUNDER_ACTIONS, type RemovalAction } from '../../src/removal/authz.js';

const founders = new Map([['rahm@rmasters.group', 'rahm@business']]);
const okStepUp = { ok: true as const, payload: { email: 'rahm@rmasters.group', stepUpId: 's', authTime: 1 }, ageSeconds: 5 };
const ctx = (email: string | undefined, stepUp: Parameters<typeof authorizeRemovalAction>[1]['stepUp'] = null) => ({ email, founderPrincipals: founders, stepUp });
const ALL: RemovalAction[] = ['remove', 'inventory', 'restore', 'hold', 'release', 'approve_purge', 'revoke_purge', 'acknowledge_purge', 'reconcile', 'storage_check'];

describe('removal authorization', () => {
  it('no session => 401 for every action (default deny)', () => {
    for (const a of ALL) expect(authorizeRemovalAction(a, ctx(undefined))).toEqual({ ok: false, status: 401, code: 'session_required' });
    expect(authorizeRemovalAction('remove', ctx('   '))).toMatchObject({ ok: false, status: 401 });
  });

  it('any allow-listed human may do the REVERSIBLE actions', () => {
    for (const a of ALL.filter((x) => !FOUNDER_ACTIONS.has(x))) {
      expect(authorizeRemovalAction(a, ctx('Editor@RMG.test'))).toEqual({ ok: true, actor: 'editor@rmg.test', principal: null });
    }
  });

  it('approving for purge is Founder-only: a non-founder is refused even WITH a valid step-up', () => {
    for (const a of ['approve_purge', 'revoke_purge', 'acknowledge_purge'] as const) {
      expect(authorizeRemovalAction(a, ctx('editor@rmg.test', { ...okStepUp, payload: { ...okStepUp.payload, email: 'editor@rmg.test' } }))).toEqual({ ok: false, status: 403, code: 'founder_required' });
    }
  });

  it('a Founder without a fresh step-up is refused; with one, allowed and attributed to the mapped principal', () => {
    expect(authorizeRemovalAction('approve_purge', ctx('rahm@rmasters.group'))).toEqual({ ok: false, status: 403, code: 'step_up_required' });
    for (const reason of ['missing', 'expired', 'invalid_signature', 'malformed', 'email_mismatch'] as const) {
      expect(authorizeRemovalAction('approve_purge', ctx('rahm@rmasters.group', { ok: false, reason }))).toMatchObject({ ok: false, code: 'step_up_required' });
    }
    expect(authorizeRemovalAction('approve_purge', ctx('RAHM@rmasters.group', okStepUp))).toEqual({ ok: true, actor: 'rahm@rmasters.group', principal: 'rahm@business' });
  });

  it('acknowledging a purge needs the same Founder + fresh step-up as approving one (all failure reasons)', () => {
    expect(authorizeRemovalAction('acknowledge_purge', ctx('rahm@rmasters.group'))).toEqual({ ok: false, status: 403, code: 'step_up_required' });
    for (const reason of ['missing', 'expired', 'invalid_signature', 'malformed', 'email_mismatch'] as const) {
      expect(authorizeRemovalAction('acknowledge_purge', ctx('rahm@rmasters.group', { ok: false, reason }))).toMatchObject({ ok: false, code: 'step_up_required' });
    }
    expect(authorizeRemovalAction('acknowledge_purge', ctx('rahm@rmasters.group', okStepUp))).toEqual({ ok: true, actor: 'rahm@rmasters.group', principal: 'rahm@business' });
    expect(FOUNDER_ACTIONS.has('acknowledge_purge')).toBe(true);
  });

  it('an empty founder set means NOBODY is a founder (never everyone)', () => {
    expect(authorizeRemovalAction('approve_purge', { email: 'rahm@rmasters.group', founderPrincipals: new Map(), stepUp: okStepUp })).toMatchObject({ ok: false, code: 'founder_required' });
  });

  it('there is no action that performs a purge/delete in the vocabulary', () => {
    // approve/revoke are LABEL moves and acknowledge RECORDS a human action; nothing here deletes, purges or expires.
    expect(ALL.some((a) => /delete|purge$|destroy|expire/.test(a.replace('approve_purge', '').replace('revoke_purge', '').replace('acknowledge_purge', '')))).toBe(false);
  });
});
