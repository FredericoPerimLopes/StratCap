import { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { AppError } from '../middleware/errorHandler';
import { maxUploadBytes } from '../services/storage/uploadValidation';
import { contentDisposition } from '../services/storage';
import { currentConsent, SignatureRejectedError } from '../services/esign';
import { actorFrom } from '../services/subscriptions/access';
import * as applications from '../services/subscriptions/applicationService';
import * as review from '../services/subscriptions/reviewService';
import * as signing from '../services/subscriptions/signingService';
import { acceptInvitation, inspectInvitation, openSubscription } from '../services/subscriptions/invitations';
import { eligibilityCatalogue } from '../services/subscriptions/eligibility';
import { KYC_ITEMS, SCREENING_RESULTS } from '../services/subscriptions/kyc';
import { DOCUMENT_TYPES, REPRESENTATIONS, SECTIONS, SectionValidationError, SOURCES_OF_FUNDS, TAX_CLASSIFICATIONS } from '../services/subscriptions/sections';
import { TRANSITIONS } from '../services/subscriptions/stateMachine';

type Handler = (req: Request, res: Response) => Promise<void>;

const idParam = (req: Request): number => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new AppError('id must be a positive integer', 400);
  return id;
};

const meta = (req: Request) => ({ ipAddress: req.ip || undefined, userAgent: req.get('user-agent') || undefined });

/** Validation errors keep their per-field list; signature refusals carry a machine code. */
const wrap = (fn: Handler) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err instanceof SectionValidationError) {
      res.status(400).json({ success: false, error: err.message, section: err.section, errors: err.errors });
      return;
    }
    if (err instanceof SignatureRejectedError) {
      res.status(err.statusCode).json({ success: false, error: err.message, code: err.code });
      return;
    }
    next(err);
  }
};

const ok = (res: Response, data: unknown, status = 200): void => {
  res.status(status).json({ success: true, data });
};

const sendPdf = (res: Response, bytes: Buffer, filename: string) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition(filename));
  res.setHeader('Content-Length', String(bytes.length));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(200).end(bytes);
};

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxUploadBytes(), files: 1 } }).single('file');

export const uploadMiddleware = (req: Request, res: Response, next: NextFunction) =>
  upload(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ success: false, error: err.message });
      return;
    }
    next(err);
  });

export const SubscriptionController = {
  catalogue: wrap(async (_req, res) => {
    ok(res, {
      sections: SECTIONS,
      ...eligibilityCatalogue(),
      documentTypes: DOCUMENT_TYPES,
      representations: Object.entries(REPRESENTATIONS).map(([key, label]) => ({ key, label })),
      taxClassifications: TAX_CLASSIFICATIONS,
      sourcesOfFunds: SOURCES_OF_FUNDS,
      kycItems: KYC_ITEMS,
      screeningResults: SCREENING_RESULTS,
      transitions: TRANSITIONS,
      consent: currentConsent(),
    });
  }),
  list: wrap(async (req, res) => ok(res, await applications.listApplications(actorFrom(req), { status: req.query.status, fundId: req.query.fundId }))),
  open: wrap(async (req, res) => {
    const app = await openSubscription(actorFrom(req), req.body);
    ok(res, await applications.getApplication(actorFrom(req), app.id), 201);
  }),
  get: wrap(async (req, res) => ok(res, await applications.getApplication(actorFrom(req), idParam(req)))),
  saveSection: wrap(async (req, res) =>
    ok(res, await applications.saveSection(actorFrom(req), idParam(req), String(req.params.section), req.body))),
  uploadDocument: wrap(async (req, res) =>
    ok(res, await applications.uploadApplicationDocument(actorFrom(req), idParam(req), (req as any).file, req.body?.docType), 201)),
  removeDocument: wrap(async (req, res) =>
    ok(res, await applications.removeApplicationDocument(actorFrom(req), idParam(req), String(req.params.documentId)))),
  downloadDocument: wrap(async (req, res) => {
    const file = await applications.openApplicationDocument(actorFrom(req), idParam(req), String(req.params.documentId));
    res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(file.filename));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    file.stream.on('error', () => res.destroy());
    file.stream.pipe(res);
  }),
  submit: wrap(async (req, res) => ok(res, await applications.submitApplication(actorFrom(req), idParam(req)))),
  withdraw: wrap(async (req, res) => ok(res, await applications.withdrawApplication(actorFrom(req), idParam(req), req.body?.comment))),

  startReview: wrap(async (req, res) => ok(res, await review.startReview(actorFrom(req), idParam(req)))),
  addComment: wrap(async (req, res) => ok(res, await review.addSectionComment(actorFrom(req), idParam(req), req.body), 201)),
  resolveComment: wrap(async (req, res) =>
    ok(res, await review.resolveSectionComment(actorFrom(req), idParam(req), String(req.params.commentId), req.body))),
  updateKyc: wrap(async (req, res) => ok(res, await review.updateKycChecklist(actorFrom(req), idParam(req), req.body))),
  requestChanges: wrap(async (req, res) => ok(res, await review.requestChanges(actorFrom(req), idParam(req), req.body))),
  approve: wrap(async (req, res) => ok(res, await review.approveApplication(actorFrom(req), idParam(req), req.body))),
  reject: wrap(async (req, res) => ok(res, await review.rejectApplication(actorFrom(req), idParam(req), req.body))),
  allocation: wrap(async (req, res) => ok(res, await review.setAllocation(actorFrom(req), idParam(req), req.body))),

  signingPackage: wrap(async (req, res) => ok(res, await signing.getSigningPackage(actorFrom(req), idParam(req)))),
  agreementPdf: wrap(async (req, res) => {
    const file = await signing.getAgreementPdf(actorFrom(req), idParam(req));
    sendPdf(res, file.bytes, file.filename);
  }),
  sign: wrap(async (req, res) => ok(res, await signing.signAsInvestor(actorFrom(req), idParam(req), req.body, meta(req)), 201)),
  countersign: wrap(async (req, res) => ok(res, await signing.countersign(actorFrom(req), idParam(req), req.body, meta(req)))),
  executedDocument: wrap(async (req, res) => {
    const file = await signing.openExecutedDocument(actorFrom(req), idParam(req));
    sendPdf(res, file.bytes, file.filename);
  }),
  verify: wrap(async (req, res) => ok(res, await signing.verifyExecutedDocument(actorFrom(req), idParam(req)))),

  inspectInvitation: wrap(async (req, res) => ok(res, await inspectInvitation(req.body?.token))),
  acceptInvitation: wrap(async (req, res) => ok(res, await acceptInvitation(req.body, meta(req)))),
};

export default SubscriptionController;
