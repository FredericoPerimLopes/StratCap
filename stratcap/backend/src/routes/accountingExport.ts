import { Router } from 'express';
import Joi from 'joi';
import { authorize } from '../middleware/auth';
import { validate, validateParams, validateQuery } from '../middleware/validation';
import * as C from '../controllers/AccountingExportController';
import { ACCOUNTING_TARGETS } from '../models/ExternalAccountMapping';
import { EXPORT_DATE_FORMATS } from '../services/accountingExport/csv';

/** Accounting system export. Mounted at /api/accounting-export behind `protect`. GP finance roles only. */
const router = Router();
const READ = authorize('admin', 'manager', 'analyst');
const WRITE = authorize('admin', 'manager');

const id = Joi.number().integer().positive();
const target = Joi.string().valid(...ACCOUNTING_TARGETS);
const isoDate = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/);

router.get('/targets', READ, C.listTargets);
router.get('/mappings', READ, validateQuery(Joi.object({ fundId: id.required(), target })), C.getMappings);
router.put(
  '/mappings',
  WRITE,
  validate(Joi.object({
    fundId: id.required(),
    target: target.required(),
    mappings: Joi.array().min(1).max(1000).items(Joi.object({
      glAccountId: id.required(),
      externalAccountCode: Joi.string().trim().max(100).allow('', null),
      externalAccountName: Joi.string().trim().max(255).allow('', null),
      taxCode: Joi.string().trim().max(100).allow('', null),
    })).unique('glAccountId').required(),
  })),
  C.putMappings,
);
router.delete('/mappings/:id', WRITE, validateParams(Joi.object({ id: id.required() })), C.removeMapping);
router.get(
  '/preview',
  READ,
  validateQuery(Joi.object({ fundId: id.required(), target: target.required(), periodStart: isoDate.required(), periodEnd: isoDate.required() })),
  C.preview,
);
router.post(
  '/runs',
  WRITE,
  validate(Joi.object({
    fundId: id.required(),
    target: target.required(),
    periodStart: isoDate.required(),
    periodEnd: isoDate.required(),
    reexport: Joi.boolean().default(false),
    reason: Joi.string().trim().max(500).when('reexport', { is: true, then: Joi.string().min(3).required() }),
    options: Joi.object({
      dateFormat: Joi.string().valid(...EXPORT_DATE_FORMATS),
      subsidiary: Joi.string().trim().max(200),
      defaultTaxRate: Joi.string().trim().max(100),
    }).default({}),
  })),
  C.createRun,
);
router.get('/runs', READ, validateQuery(Joi.object({ fundId: id.required(), target })), C.getRuns);
router.get('/runs/:id/download', READ, validateParams(Joi.object({ id: id.required() })), C.download);

export default router;
