import { NextFunction, Request, Response } from 'express';
import Commitment from '../../models/Commitment';
import SubscriptionApplication from '../../models/SubscriptionApplication';
import commitmentController from '../../controllers/CommitmentController';
import { validate, schemas } from '../../middleware/validation';
import { AppError } from '../../middleware/errorHandler';

export interface CommitmentRequest {
  fundId: number;
  investorEntityId: number;
  investorClassId: number;
  commitmentAmount: string;
  commitmentDate: string;
  closingId?: number;
  notes?: string;
  metadata: Record<string, any>;
}

type Middleware = (req: Request, res: Response, next: NextFunction) => unknown;

/**
 * Runs a request body through the same middleware chain as POST /api/commitments (Joi schema
 * `createCommitment`, then CommitmentController.createCommitment), so commitments created from a
 * subscription follow the one existing creation path and its fund / investor / class checks.
 */
export async function createThroughCommitmentPath(body: CommitmentRequest, user: { id: number; role: string }): Promise<any> {
  const chain: Middleware[] = [validate(schemas.createCommitment), commitmentController.createCommitment as Middleware];
  const req: any = { body, user, userId: String(user.id), params: {}, query: {}, headers: {} };
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void) => {
      if (!settled) {
        settled = true;
        fn();
      }
    };
    let statusCode = 200;
    const res: any = {
      status(code: number) { statusCode = code; return res; },
      json(payload: any) {
        if (statusCode >= 200 && statusCode < 300 && payload?.data) settle(() => resolve(payload.data));
        else settle(() => reject(new AppError(payload?.error || 'Commitment creation failed', statusCode >= 400 ? statusCode : 500)));
        return res;
      },
    };
    const run = async (i: number): Promise<void> => {
      let advanced = false;
      await chain[i](req, res, (err?: unknown) => {
        advanced = true;
        if (err) settle(() => reject(err));
      });
      if (settled) return;
      if (advanced && i + 1 < chain.length) return run(i + 1);
      settle(() => reject(new Error('Commitment creation ended without a response')));
    };
    run(0).catch((err) => settle(() => reject(err)));
  });
}

/**
 * The commitment for an application, created at most once. The caller holds the application row
 * lock; the linked id, then a commitment tagged with this application id (left behind by an
 * attempt that failed after creating it), are reused before anything is created.
 */
export async function ensureCommitmentForApplication(
  app: SubscriptionApplication,
  user: { id: number; role: string },
  options: { closingId?: number; commitmentDate?: Date } = {},
): Promise<{ commitment: Commitment; created: boolean }> {
  if (app.commitmentId) {
    const linked = await Commitment.findByPk(app.commitmentId);
    if (linked) return { commitment: linked, created: false };
  }
  const tagged = await Commitment.findOne({
    where: { fundId: app.fundId, investorEntityId: app.investorEntityId, metadata: { subscriptionApplicationId: app.id } } as any,
  });
  if (tagged) return { commitment: tagged, created: false };
  if (!app.investorClassId) {
    throw new AppError('The fund has no share class for this subscription; create an investor class before countersigning', 409);
  }
  const created = await createThroughCommitmentPath({
    fundId: app.fundId,
    investorEntityId: app.investorEntityId,
    investorClassId: Number(app.investorClassId),
    commitmentAmount: String(app.requestedAmount),
    commitmentDate: (options.commitmentDate || new Date()).toISOString(),
    ...(options.closingId ? { closingId: options.closingId } : {}),
    notes: `Created from subscription application #${app.id}`,
    metadata: { subscriptionApplicationId: app.id, source: 'subscription' },
  }, user);
  const commitment = await Commitment.findByPk(created.id);
  if (!commitment) throw new AppError('Commitment was not created', 500);
  return { commitment, created: true };
}
