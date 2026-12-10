import { NextFunction, Response, Router } from 'express';
import Joi from 'joi';
import { AuthRequest, authorize } from '../middleware/auth';
import { validate, validateParams, validateQuery, schemas } from '../middleware/validation';
import { MAIL_KINDS, MAIL_STATUSES } from '../models/MailMessage';
import { NOTICE_KINDS, WIRE_FIELDS } from '../services/noticeContent';
import notices from '../services/NoticeService';
import templates from '../services/NoticeTemplateService';
import mailbox from '../services/MailboxService';

// Investor notices and the mail they go out in. Mounted at /api/notices behind sign-in:
//   /mail        the Outbox / Sent mail screen (admins and managers)
//   /templates   notice templates per fund, with a preview against a real activity
//   /activities  each investor's notice on a capital call or distribution, the PDF, reminders
//   /funds       a fund's wire instructions, which the notices quote
const router = Router();
const staff = authorize('admin', 'manager');

const id = Joi.number().integer().positive();
const type = Joi.string().valid(...NOTICE_KINDS);
const subject = Joi.string().trim().min(1).max(300);
const body = Joi.string().min(1).max(20000);

const createTemplate = Joi.object({
  type: type.required(),
  fundId: id.allow(null),
  name: Joi.string().trim().max(200).allow('', null),
  subject: subject.required(),
  body: body.required(),
  isActive: Joi.boolean(),
});
const updateTemplate = Joi.object({
  name: Joi.string().trim().max(200).allow('', null),
  subject,
  body,
  isActive: Joi.boolean(),
}).min(1);
const preview = Joi.object({
  type: type.required(),
  subject,
  body,
  fundId: id,
  activityId: id,
  allocationId: id,
});
const reminders = Joi.object({ allocationIds: Joi.array().items(id).min(1).unique() });
const wire = Joi.object(Object.fromEntries(WIRE_FIELDS.map((field) => [field, Joi.string().max(500).allow('', null)])));
const mailQuery = Joi.object({
  status: Joi.string().valid(...MAIL_STATUSES),
  kind: Joi.string().valid(...MAIL_KINDS),
  capitalActivityId: id,
  page: Joi.number().integer().min(1),
  limit: Joi.number().integer().min(1).max(200),
});
const activityAllocation = Joi.object({ id: id.required(), allocationId: id.required() });
const messageAttachment = Joi.object({ id: id.required(), attachmentId: id.required() });
const fundParam = Joi.object({ fundId: id.required() });

/** Joi checks the body but does not clean it; passing its value on keeps unknown fields out of the model. */
const clean = (schema: Joi.ObjectSchema, input: unknown) => schema.validate(input, { stripUnknown: true }).value;

const handle = (work: (req: AuthRequest) => Promise<unknown>, status = 200) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      res.status(status).json({ success: true, data: await work(req) });
    } catch (error) {
      next(error);
    }
  };

const download = (work: (req: AuthRequest) => Promise<{ filename: string; contentType?: string; content: Buffer }>) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const file = await work(req);
      res
        .status(200)
        .setHeader('Content-Type', file.contentType ?? 'application/pdf')
        .setHeader('Content-Disposition', `attachment; filename="${file.filename.replace(/[^\w.-]/g, '_')}"`)
        .setHeader('Content-Length', String(file.content.length))
        .end(file.content);
    } catch (error) {
      next(error);
    }
  };

const viewer = (req: AuthRequest) => ({ id: req.user?.id, role: req.user?.role });

router.get('/mail', staff, validateQuery(mailQuery), handle((req) => mailbox.list(viewer(req), clean(mailQuery, req.query))));
router.post('/mail/send-held', staff, handle((req) => mailbox.sendHeld(viewer(req))));
router.get('/mail/:id', staff, validateParams(schemas.id), handle((req) => mailbox.get(viewer(req), Number(req.params.id))));
router.post('/mail/:id/resend', staff, validateParams(schemas.id), handle((req) => mailbox.resend(viewer(req), Number(req.params.id))));
router.get(
  '/mail/:id/attachments/:attachmentId',
  staff,
  validateParams(messageAttachment),
  download(async (req) => mailbox.attachment(viewer(req), Number(req.params.id), Number(req.params.attachmentId))),
);

router.get('/templates', handle(async () => ({ ...templates.catalog(), templates: await templates.list() })));
router.post('/templates/preview', validate(preview), handle((req) => notices.preview(clean(preview, req.body))));
router.post('/templates', staff, validate(createTemplate), handle((req) => templates.create(clean(createTemplate, req.body), req.user!.id), 201));
router.patch(
  '/templates/:id',
  staff,
  validateParams(schemas.id),
  validate(updateTemplate),
  handle((req) => templates.update(Number(req.params.id), clean(updateTemplate, req.body), req.user!.id)),
);
router.delete('/templates/:id', staff, validateParams(schemas.id), handle(async (req) => { await templates.remove(Number(req.params.id)); return null; }));

router.get('/activities/:id', validateParams(schemas.id), handle((req) => notices.forActivity(Number(req.params.id))));
router.get(
  '/activities/:id/allocations/:allocationId/pdf',
  validateParams(activityAllocation),
  validateQuery(Joi.object({ kind: type })),
  download((req) => notices.pdf(Number(req.params.id), Number(req.params.allocationId), req.query.kind as any)),
);
router.post(
  '/activities/:id/reminders',
  validateParams(schemas.id),
  validate(reminders),
  handle((req) => notices.sendReminders(Number(req.params.id), req.user?.id, clean(reminders, req.body).allocationIds)),
);

router.get('/funds/:fundId/wire-instructions', validateParams(fundParam), handle((req) => notices.getWireInstructions(Number(req.params.fundId))));
router.put(
  '/funds/:fundId/wire-instructions',
  staff,
  validateParams(fundParam),
  validate(wire),
  handle((req) => notices.setWireInstructions(Number(req.params.fundId), clean(wire, req.body))),
);

export default router;
