import express from 'express';
import DocumentController from '../controllers/DocumentController';
import { auth, authorize } from '../middleware/auth';
import { checkRequest, field } from '../middleware/requestRules';

const router = express.Router();
const documentController = new DocumentController();
const staff = authorize('admin', 'manager', 'analyst');
const managers = authorize('admin', 'manager');

// Validation rules
const CATEGORIES = ['kyc', 'aml', 'legal', 'closing', 'transfer', 'compliance', 'financial', 'other'];
const ENTITY_TYPES = ['fund', 'investor', 'commitment', 'closing', 'transfer', 'transaction'];
const STATUSES = ['pending', 'processing', 'approved', 'rejected', 'archived'];

const uploadDocumentValidation = checkRequest({
  body: {
    category: field().oneOf(CATEGORIES).message('Invalid document category'),
    entityType: field().oneOf(ENTITY_TYPES).message('Invalid entity type'),
    entityId: field().int({ min: 1 }).message('Valid entity ID is required'),
    accessLevel: field().skip().oneOf(['public', 'internal', 'confidential', 'restricted']).message('Invalid access level'),
    requiresApproval: field().skip().boolean().message('Requires approval must be boolean'),
  },
});

const approveDocumentValidation = checkRequest({
  params: { documentId: field().uuid().message('Valid document ID is required') },
  body: {
    decision: field().oneOf(['approve', 'reject']).message('Decision must be approve or reject'),
    comments: field().skip().length({ max: 1000 }).message('Comments must be less than 1000 characters'),
  },
});

const searchValidation = checkRequest({
  query: {
    category: field().skip().oneOf(CATEGORIES),
    entityType: field().skip().oneOf(ENTITY_TYPES),
    entityId: field().skip().int({ min: 1 }),
    status: field().skip().oneOf(STATUSES),
    page: field().skip().int({ min: 1 }),
    limit: field().skip().int({ min: 1, max: 100 }),
  },
});

const bulkApprovalValidation = checkRequest({
  body: {
    documentIds: field().array({ min: 1 }).message('Document IDs array is required'),
    'documentIds.*': field().uuid().message('All document IDs must be valid UUIDs'),
    decision: field().oneOf(['approve', 'reject']).message('Decision must be approve or reject'),
    comments: field().skip().length({ max: 1000 }).message('Comments must be less than 1000 characters'),
  },
});

const documentIdValidation = checkRequest({ params: { documentId: field().uuid() } });

// Routes
// Static paths come before '/:documentId' so they are not captured as an ID.

/**
 * @route   GET /api/documents
 * @desc    List documents (same filters as /search)
 * @access  Private
 */
router.get(
  '/',
  auth,
  searchValidation,
  documentController.searchDocuments
);

/**
 * @route   POST /api/documents/upload
 * @desc    Upload a new document (size-capped; type checked by magic bytes, not the client MIME)
 * @access  Private
 */
router.post(
  '/upload',
  auth,
  staff,
  documentController.getUploadMiddleware(),
  uploadDocumentValidation,
  documentController.uploadDocument
);

/**
 * @route   GET /api/documents/search
 * @desc    Search documents
 * @access  Private
 */
router.get(
  '/search',
  auth,
  searchValidation,
  documentController.searchDocuments
);

/**
 * @route   GET /api/documents/statistics
 * @desc    Get document statistics
 * @access  Private
 */
router.get(
  '/statistics',
  auth,
  checkRequest({
    query: {
      entityType: field().skip().oneOf(ENTITY_TYPES),
      entityId: field().skip().int({ min: 1 }),
      dateFrom: field().skip().iso8601(),
      dateTo: field().skip().iso8601(),
    },
  }),
  documentController.getDocumentStatistics
);

/**
 * @route   GET /api/documents/approvals/pending
 * @desc    Get pending approvals
 * @access  Private
 */
router.get(
  '/approvals/pending',
  auth,
  checkRequest({ query: { category: field().skip().oneOf(CATEGORIES), entityType: field().skip().oneOf(ENTITY_TYPES) } }),
  documentController.getPendingApprovals
);

/**
 * @route   POST /api/documents/approvals/bulk
 * @desc    Bulk approve documents
 * @access  Private
 */
router.post(
  '/approvals/bulk',
  auth,
  managers,
  bulkApprovalValidation,
  documentController.bulkApproveDocuments
);

/**
 * @route   GET /api/documents/entity/:entityType/:entityId
 * @desc    Get documents by entity
 * @access  Private
 */
router.get(
  '/entity/:entityType/:entityId',
  auth,
  checkRequest({
    params: { entityType: field().oneOf(ENTITY_TYPES), entityId: field().int({ min: 1 }) },
    query: { category: field().skip().oneOf(CATEGORIES), status: field().skip().oneOf(STATUSES) },
  }),
  documentController.getDocumentsByEntity
);

/**
 * @route   GET /api/documents/:documentId
 * @desc    Get document by ID
 * @access  Private
 */
router.get(
  '/:documentId',
  auth,
  documentIdValidation,
  documentController.getDocument
);

/**
 * @route   GET /api/documents/:documentId/download
 * @desc    Download document content
 * @access  Private
 */
router.get(
  '/:documentId/download',
  auth,
  documentIdValidation,
  documentController.downloadDocument
);

/**
 * @route   GET /api/documents/:documentId/download-url
 * @desc    Short-lived signed download URL (same access rule as /download)
 * @access  Private
 */
router.get(
  '/:documentId/download-url',
  auth,
  documentIdValidation,
  documentController.getDownloadUrl
);

/**
 * @route   PUT /api/documents/:documentId/version
 * @desc    Update document version
 * @access  Private
 */
router.put(
  '/:documentId/version',
  auth,
  staff,
  documentController.getUploadMiddleware(),
  checkRequest({
    params: { documentId: field().uuid() },
    body: { changes: field().length({ min: 1, max: 500 }).message('Changes description is required') },
  }),
  documentController.updateDocumentVersion
);

/**
 * @route   POST /api/documents/:documentId/approve
 * @desc    Approve or reject document
 * @access  Private
 */
router.post(
  '/:documentId/approve',
  auth,
  managers,
  approveDocumentValidation,
  documentController.approveDocument
);

/**
 * @route   DELETE /api/documents/:documentId
 * @desc    Delete document
 * @access  Private
 */
router.delete(
  '/:documentId',
  auth,
  staff, // DocumentService narrows this to the uploader, an admin or a manager
  checkRequest({ params: { documentId: field().uuid() }, body: { reason: field().skip().length({ max: 500 }) } }),
  documentController.deleteDocument
);

/**
 * @route   GET /api/documents/:documentId/versions
 * @desc    Get document versions
 * @access  Private
 */
router.get(
  '/:documentId/versions',
  auth,
  documentIdValidation,
  documentController.getDocumentVersions
);

export default router;