// Four-eyes approval. While the system setting "Require a second approver" is on, the user who
// created a record cannot be the one who approves or posts it. No role is exempt.
import { NextFunction, Response } from 'express';
import { CapitalActivity, WaterfallCalculation } from '../models';
import { JournalEntry } from '../models/JournalEntry';
import settings from '../services/SettingsService';
import { AuthRequest } from './auth';
import { AppError } from './errorHandler';

const RECORDS = {
  capitalActivity: {
    noun: 'capital activity',
    verb: 'approve',
    creatorOf: async (id: number) => {
      const activity = await CapitalActivity.findByPk(id, { attributes: ['id', 'createdBy', 'metadata'] });
      return activity?.createdBy ?? activity?.metadata?.createdBy;
    },
  },
  journalEntry: {
    noun: 'journal entry',
    verb: 'post',
    creatorOf: async (id: number) => (await JournalEntry.findByPk(id, { attributes: ['id', 'createdBy'] }))?.createdBy,
  },
  waterfallCalculation: {
    noun: 'waterfall calculation',
    verb: 'approve',
    creatorOf: async (id: number) => (await WaterfallCalculation.findByPk(id, { attributes: ['id', 'createdBy'] }))?.createdBy,
  },
};

/** Refuses when `userId` created the record and a second approver is required. A missing record is left to the handler. */
export const assertSecondApprover = async (kind: keyof typeof RECORDS, id: number, userId: number | undefined): Promise<void> => {
  if (!Number.isInteger(id) || userId === undefined || !(await settings.secondApproverRequired())) {
    return;
  }
  const creator = await RECORDS[kind].creatorOf(id);
  if (creator != null && Number(creator) === Number(userId)) {
    throw new AppError(
      `A second approver is required: you created this ${RECORDS[kind].noun}, so another manager or administrator must ${RECORDS[kind].verb} it`,
      403
    );
  }
};

export const secondApprover = (kind: keyof typeof RECORDS, param = 'id') =>
  (req: AuthRequest, _res: Response, next: NextFunction): void => {
    assertSecondApprover(kind, Number(req.params[param]), req.user?.id).then(() => next(), next);
  };

/** A journal entry created and posted in one request has had one pair of eyes: only a draft may be saved. */
export const draftOnlyUnderSecondApprover = (req: AuthRequest, _res: Response, next: NextFunction): void => {
  if (!req.body?.post) {
    return next();
  }
  settings.secondApproverRequired().then((required) => next(required ? new AppError(
    'A second approver is required: save the entry as a draft, and another manager or administrator must post it', 403
  ) : undefined), next);
};
