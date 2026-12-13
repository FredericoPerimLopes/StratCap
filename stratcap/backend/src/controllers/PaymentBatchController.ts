import { AppError } from '../middleware/errorHandler';
import { batchFiles, paymentBatches } from '../services/banking';
import { PAYMENT_BATCH_STATUSES } from '../models/PaymentBatch';
import { actorOf, parseId, wrap } from './BankingController';

const requestMeta = (req: { ip?: string; headers: Record<string, unknown> }) => ({
  ipAddress: req.ip,
  userAgent: typeof req.headers['user-agent'] === 'string' ? (req.headers['user-agent'] as string).slice(0, 255) : undefined,
});

export const PaymentBatchController = {
  list: wrap(async (req, res) => {
    const status = req.query.status;
    if (status !== undefined && (typeof status !== 'string' || !(PAYMENT_BATCH_STATUSES as readonly string[]).includes(status))) {
      throw new AppError(`status must be one of ${PAYMENT_BATCH_STATUSES.join(', ')}`, 400);
    }
    const fundId = req.query.fundId !== undefined ? parseId(req.query.fundId, 'fundId') : undefined;
    res.json({ success: true, data: await paymentBatches.listBatches({ fundId, status: status as string | undefined }) });
  }),

  get: wrap(async (req, res) => {
    res.json({ success: true, data: await paymentBatches.getBatch(parseId(req.params.id)) });
  }),

  preview: wrap(async (req, res) => {
    res.json({ success: true, data: await paymentBatches.previewBatch(req.body ?? {}) });
  }),

  create: wrap(async (req, res) => {
    res.status(201).json({ success: true, data: await paymentBatches.createBatch(actorOf(req), req.body ?? {}) });
  }),

  submit: wrap(async (req, res) => {
    const data = await paymentBatches.submitBatch(actorOf(req), parseId(req.params.id));
    if (data.status === 'pending_approval') {
      res.status(202).json({
        success: true,
        approvalRequired: true,
        approvalRequestId: data.approvalRequestId,
        data,
        message: 'Submitted for release; a second authorised user must approve before the bank file is generated',
      });
      return;
    }
    res.json({ success: true, data });
  }),

  markSent: wrap(async (req, res) => {
    res.json({ success: true, data: await paymentBatches.markBatchSent(actorOf(req), parseId(req.params.id)) });
  }),

  cancel: wrap(async (req, res) => {
    res.json({ success: true, data: await paymentBatches.cancelBatch(actorOf(req), parseId(req.params.id), req.body?.reason) });
  }),

  fileUrl: wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, data: await batchFiles.issueFileUrl(actorOf(req), parseId(req.params.id), requestMeta(req)) });
  }),

  file: wrap(async (req, res) => {
    const file = await batchFiles.readFile(actorOf(req), parseId(req.params.id), requestMeta(req));
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-SHA256', file.sha256);
    res.send(file.content);
  }),
};

export default PaymentBatchController;
