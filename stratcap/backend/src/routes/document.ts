import { Router } from 'express';
import Joi from 'joi';
import DocumentController from '../controllers/DocumentController';
import { auth } from '../middleware/auth';
import { requireRole } from '../middleware/access';
import { validate, validateParams, validateQuery } from '../middleware/validation';

const router = Router();
const documentController = new DocumentController();

const categories = ['kyc', 'aml', 'legal', 'closing', 'transfer', 'compliance', 'financial', 'other'] as const;
const entityTypes = ['fund', 'investor', 'commitment', 'closing', 'transfer', 'transaction'] as const;
const accessLevels = ['public', 'internal', 'confidential', 'restricted'] as const;
const statuses = ['pending', 'processing', 'approved', 'rejected', 'archived'] as const;

const uuidParam = Joi.object({
  documentId: Joi.string().uuid().required(),
});

const entityParams = Joi.object({
  entityType: Joi.string().valid(...entityTypes).required(),
  entityId: Joi.number().integer().positive().required(),
});

const uploadBodySchema = Joi.object({
  category: Joi.string().valid(...categories).required(),
  entityType: Joi.string().valid(...entityTypes).required(),
  entityId: Joi.number().integer().positive().required(),
  accessLevel: Joi.string().valid(...accessLevels).default('internal'),
  requiresApproval: Joi.alternatives().try(Joi.boolean(), Joi.string().valid('true', 'false')),
  tags: Joi.alternatives().try(Joi.array().items(Joi.string()), Joi.string().allow('')),
  notes: Joi.string().max(2000).allow('', null),
  metadata: Joi.alternatives().try(Joi.object(), Joi.string().allow('')),
});

const searchQuerySchema = Joi.object({
  category: Joi.string().valid(...categories).allow(''),
  entityType: Joi.string().valid(...entityTypes).allow(''),
  entityId: Joi.number().integer().positive(),
  status: Joi.string().valid(...statuses).allow(''),
  uploadedBy: Joi.number().integer().positive(),
  uploadDateFrom: Joi.date().iso(),
  uploadDateTo: Joi.date().iso(),
  dateFrom: Joi.date().iso(),
  dateTo: Joi.date().iso(),
  tags: Joi.string().allow(''),
  q: Joi.string().max(200).allow(''),
  textSearch: Joi.string().max(200).allow(''),
  search: Joi.string().max(200).allow(''),
  query: Joi.string().max(200).allow(''),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
});

const approveBodySchema = Joi.object({
  decision: Joi.string().valid('approve', 'reject').required(),
  comments: Joi.string().max(1000).allow('', null),
});

const bulkApproveBodySchema = Joi.object({
  documentIds: Joi.array().items(Joi.string().uuid()).min(1).required(),
  decision: Joi.string().valid('approve', 'reject').required(),
  comments: Joi.string().max(1000).allow('', null),
});

const versionBodySchema = Joi.object({
  changes: Joi.string().trim().min(1).max(500).required(),
});

const deleteBodySchema = Joi.object({
  reason: Joi.string().max(500).allow('', null),
});

const pendingQuerySchema = Joi.object({
  category: Joi.string().valid(...categories).allow(''),
  entityType: Joi.string().valid(...entityTypes).allow(''),
});

const statsQuerySchema = Joi.object({
  entityType: Joi.string().valid(...entityTypes).allow(''),
  entityId: Joi.number().integer().positive(),
  dateFrom: Joi.date().iso(),
  dateTo: Joi.date().iso(),
});

const entityQuerySchema = Joi.object({
  category: Joi.string().valid(...categories).allow(''),
  status: Joi.string().valid(...statuses).allow(''),
});

// Static routes MUST be registered BEFORE /:documentId so Express never treats
// "search", "upload", "statistics", "approvals", or "entity" as a :documentId.

router.get('/', auth, validateQuery(searchQuerySchema), documentController.searchDocuments);
router.get('/search', auth, validateQuery(searchQuerySchema), documentController.searchDocuments);

router.post(
  '/upload',
  auth,
  documentController.getUploadMiddleware(),
  validate(uploadBodySchema),
  documentController.uploadDocument,
);

router.get('/approvals/pending', auth, validateQuery(pendingQuerySchema), documentController.getPendingApprovals);
router.post(
  '/approvals/bulk',
  auth,
  requireRole('manager'),
  validate(bulkApproveBodySchema),
  documentController.bulkApproveDocuments,
);

router.get('/statistics', auth, validateQuery(statsQuerySchema), documentController.getDocumentStatistics);

router.get(
  '/entity/:entityType/:entityId',
  auth,
  validateParams(entityParams),
  validateQuery(entityQuerySchema),
  documentController.getDocumentsByEntity,
);

// Parameterized /:documentId routes
router.get('/:documentId', auth, validateParams(uuidParam), documentController.getDocument);
router.get('/:documentId/download', auth, validateParams(uuidParam), documentController.downloadDocument);
router.get('/:documentId/versions', auth, validateParams(uuidParam), documentController.getDocumentVersions);

router.put(
  '/:documentId/version',
  auth,
  validateParams(uuidParam),
  documentController.getUploadMiddleware(),
  validate(versionBodySchema),
  documentController.updateDocumentVersion,
);

router.post(
  '/:documentId/approve',
  auth,
  requireRole('manager'),
  validateParams(uuidParam),
  validate(approveBodySchema),
  documentController.approveDocument,
);

router.delete(
  '/:documentId',
  auth,
  requireRole('manager'),
  validateParams(uuidParam),
  validate(deleteBodySchema),
  documentController.deleteDocument,
);

export default router;
