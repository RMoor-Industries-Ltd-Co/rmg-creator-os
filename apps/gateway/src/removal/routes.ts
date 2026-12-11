import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { RemovalState, RemovalSubjectType } from '@rmg-creator-os/db';
import { authorizeRemovalAction, type RemovalAction } from './authz.js';
import { RemovalError, type RemovalService, type TrashLabel } from './service.js';
import { verifyStepUpCookie, STEP_UP_COOKIE, type StepUpVerification } from '../stepup.js';

/**
 * HTTP surface for recoverable removal (issue #91).
 *
 * There is NO route that deletes, purges or expires anything — by design, not by omission. Permanent deletion is a
 * manual, Founder-authorized storage decision made outside this system. All routes sit behind the human session guard.
 */
export interface RemovalRouteDeps {
  service: RemovalService;
  /** Validated session email for this request (the onRequest guard already rejected everything else). */
  sessionEmail: (request: FastifyRequest) => string | undefined;
  founderPrincipals: Map<string, string>;
  stepUp: { secret: string; maxAgeSeconds: number; configured: boolean };
  now?: () => number;
}

export function registerRemovalRoutes(app: FastifyInstance, deps: RemovalRouteDeps): void {
  const nowSeconds = () => Math.floor((deps.now ?? Date.now)() / 1000);

  function authorize(action: RemovalAction, request: FastifyRequest, reply: FastifyReply) {
    const email = deps.sessionEmail(request);
    let stepUp: StepUpVerification | null = null;
    if (action === 'approve_purge' || action === 'revoke_purge' || action === 'acknowledge_purge') {
      const raw = request.cookies?.[STEP_UP_COOKIE];
      stepUp = deps.stepUp.configured && email
        ? verifyStepUpCookie(raw, { secret: deps.stepUp.secret, sessionEmail: email, nowSeconds: nowSeconds(), maxAgeSeconds: deps.stepUp.maxAgeSeconds })
        : null;
    }
    const d = authorizeRemovalAction(action, { email, founderPrincipals: deps.founderPrincipals, stepUp });
    if (!d.ok) {
      void reply.code(d.status).send({ error: 'not authorized', code: d.code });
      return null;
    }
    return d;
  }

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof RemovalError) return reply.code(err.status).send({ error: err.message, code: err.code, ...err.extra });
    // Never echo internals; the record (if any) is in the ledger.
    return reply.code(500).send({ error: 'removal failed', code: 'internal_error' });
  };

  const reasonOf = (request: FastifyRequest): string | undefined => {
    const body = request.body as { reason?: unknown } | undefined;
    const q = request.query as { reason?: unknown } | undefined;
    const r = typeof body?.reason === 'string' ? body.reason : typeof q?.reason === 'string' ? q.reason : undefined;
    return r?.slice(0, 500);
  };

  const remove = (type: RemovalSubjectType) => async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const a = authorize('remove', request, reply);
    if (!a) return reply;
    try {
      const res = await deps.service.remove(type, request.params.id, { email: a.actor, principal: a.principal }, reasonOf(request));
      // Same `ok` shape the dashboard already expects, plus what actually happened.
      return { ok: true, removalId: res.removal.id, outcome: res.outcome, state: res.removal.state, recoverable: true, idempotent: res.idempotent };
    } catch (err) {
      return fail(reply, err);
    }
  };

  // Replace the old destructive routes. (The old handlers deleted the Drive file itself.)
  app.delete<{ Params: { id: string } }>('/assets/:id', remove('asset'));
  app.delete<{ Params: { id: string } }>('/videos/:id', remove('video'));

  // ── review, restore, reports ─────────────────────────────────────────────────────────────────────────────────
  app.get<{ Querystring: { state?: string; subject?: string; limit?: string; cursor?: string } }>('/admin/trash', async (request, reply) => {
    if (!authorize('inventory', request, reply)) return reply;
    const q = request.query;
    try {
      return await deps.service.inventory({
        states: q.state ? (q.state.split(',').map((s) => s.trim()).filter(Boolean) as RemovalState[]) : undefined,
        subjectType: q.subject === 'asset' || q.subject === 'video' ? q.subject : undefined,
        limit: q.limit ? Number(q.limit) : undefined,
        cursor: q.cursor
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/admin/trash/usage', async (request, reply) => {
    if (!authorize('inventory', request, reply)) return reply;
    try {
      return await deps.service.usage();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/admin/trash/storage-check', async (request, reply) => {
    if (!authorize('storage_check', request, reply)) return reply;
    try {
      return await deps.service.storageCheck();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/admin/trash/reconcile', async (request, reply) => {
    if (!authorize('reconcile', request, reply)) return reply;
    try {
      return await deps.service.reconcile();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/admin/trash/:id', async (request, reply) => {
    if (!authorize('inventory', request, reply)) return reply;
    try {
      return await deps.service.detail(request.params.id);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: { onCollision?: string } }>('/admin/trash/:id/restore', async (request, reply) => {
    const a = authorize('restore', request, reply);
    if (!a) return reply;
    try {
      const onCollision = request.body?.onCollision === 'rename' ? 'rename' : 'refuse';
      const rec = await deps.service.restore(request.params.id, { email: a.actor }, { onCollision });
      return { ok: true, removalId: rec.id, state: rec.state };
    } catch (err) {
      return fail(reply, err);
    }
  });

  const labelRoute = (path: string, action: RemovalAction, to: TrashLabel) =>
    app.post<{ Params: { id: string } }>(`/admin/trash/:id/${path}`, async (request, reply) => {
      const a = authorize(action, request, reply);
      if (!a) return reply;
      try {
        const rec = await deps.service.review(request.params.id, to, { email: a.actor });
        return { ok: true, removalId: rec.id, state: rec.state, purged: false };
      } catch (err) {
        return fail(reply, err);
      }
    });
  // Founder + step-up. RECORDS that a human already purged an approved file (after absence is verified). Never deletes.
  app.post<{ Params: { id: string }; Body: { reason?: unknown; reclaimedBytes?: unknown; reference?: unknown } }>('/admin/trash/:id/acknowledge-purge', async (request, reply) => {
    const a = authorize('acknowledge_purge', request, reply);
    if (!a) return reply;
    try {
      const b = request.body ?? {};
      const res = await deps.service.acknowledgePurge(request.params.id, { email: a.actor, principal: a.principal }, {
        reason: typeof b.reason === 'string' ? b.reason.slice(0, 500) : undefined,
        reclaimedBytes: typeof b.reclaimedBytes === 'number' ? b.reclaimedBytes : b.reclaimedBytes === undefined || b.reclaimedBytes === null ? null : Number.NaN,
        reference: typeof b.reference === 'string' ? b.reference : null
      });
      return { ok: true, removalId: res.record.id, state: res.record.state, acknowledgedAt: res.acknowledgement.acknowledgedAt, idempotent: res.idempotent, systemDeleted: false };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Querystring: { limit?: string } }>('/admin/trash/reclaimed', async (request, reply) => {
    if (!authorize('inventory', request, reply)) return reply;
    try {
      return { acknowledgements: await deps.service.reclaimedList(request.query.limit ? Number(request.query.limit) : undefined) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  labelRoute('hold', 'hold', 'recovery_hold');
  labelRoute('release', 'release', 'pending_review'); // from Recovery Hold back to Pending Review
  labelRoute('approve-for-purge', 'approve_purge', 'approved_for_purge'); // Founder + step-up; still only a label
  labelRoute('revoke-approval', 'revoke_purge', 'pending_review'); // Founder + step-up
}
