import express from 'express';
import DocumentController from '../controllers/DocumentController';
import { auth, authorize } from '../middleware/auth';
import { handleExpressValidator } from '../middleware/validation';
import { body, param, query } from 'express-validator';

const router = express.Router();
const documentController = new DocumentController();
const staff = authorize('admin', 'manager', 'analyst');
const managers = authorize('admin', 'manager');

// Validation rules
const uploadDocumentValidation = [
  body('category')
    .isIn(['kyc', 'aml', 'legal', 'closing', 'transfer', 'compliance', 'financial', 'other'])
    .withMessage('Invalid document category'),
  body('entityType')
    .isIn(['fund', 'investor', 'commitment', 'closing', 'transfer', 'transaction'])
    .withMessage('Invalid entity type'),
  body('entityId')
    .isInt({ min: 1 })
    .withMessage('Valid entity ID is required'),
  body('accessLevel')
    .optional()
    .isIn(['public', 'internal', 'confidential', 'restricted'])
    .withMessage('Invalid access level'),
  body('requiresApproval')
    .optional()
    .isBoolean()
    .withMessage('Requires approval must be boolean'),
];

const approveDocumentValidation = [
  param('documentId').isUUID().withMessage('Valid document ID is required'),
  body('decision')
    .isIn(['approve', 'reject'])
    .withMessage('Decision must be approve or reject'),
  body('comments')
    .optional()
    .isLength({ max: 1000 })
    .withMessage('Comments must be less than 1000 characters'),
];

const searchValidation = [
  query('category')
    .optional()
    .isIn(['kyc', 'aml', 'legal', 'closing', 'transfer', 'compliance', 'financial', 'other']),
  query('entityType')
    .optional()
    .isIn(['fund', 'investor', 'commitment', 'closing', 'transfer', 'transaction']),
  query('entityId')
    .optional()
    .isInt({ min: 1 }),
  query('status')
    .optional()
    .isIn(['pending', 'processing', 'approved', 'rejected', 'archived']),
  query('page').optional().isInt({ min: 1 }),
  query('limit').optional().isInt({ min: 1, max: 100 }),
];

const bulkApprovalValidation = [
  body('documentIds')
    .isArray({ min: 1 })
    .withMessage('Document IDs array is required'),
  body('documentIds.*')
    .isUUID()
    .withMessage('All document IDs must be valid UUIDs'),
  body('decision')
    .isIn(['approve', 'reject'])
    .withMessage('Decision must be approve or reject'),
  body('comments')
    .optional()
    .isLength({ max: 1000 })
    .withMessage('Comments must be less than 1000 characters'),
];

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
  handleExpressValidator,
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
  handleExpressValidator,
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
  handleExpressValidator,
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
  [
    query('entityType').optional().isIn(['fund', 'investor', 'commitment', 'closing', 'transfer', 'transaction']),
    query('entityId').optional().isInt({ min: 1 }),
    query('dateFrom').optional().isISO8601(),
    query('dateTo').optional().isISO8601(),
  ],
  handleExpressValidator,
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
  [
    query('category').optional().isIn(['kyc', 'aml', 'legal', 'closing', 'transfer', 'compliance', 'financial', 'other']),
    query('entityType').optional().isIn(['fund', 'investor', 'commitment', 'closing', 'transfer', 'transaction']),
  ],
  handleExpressValidator,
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
  handleExpressValidator,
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
  [
    param('entityType').isIn(['fund', 'investor', 'commitment', 'closing', 'transfer', 'transaction']),
    param('entityId').isInt({ min: 1 }),
    query('category').optional().isIn(['kyc', 'aml', 'legal', 'closing', 'transfer', 'compliance', 'financial', 'other']),
    query('status').optional().isIn(['pending', 'processing', 'approved', 'rejected', 'archived']),
  ],
  handleExpressValidator,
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
  [param('documentId').isUUID()],
  handleExpressValidator,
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
  [param('documentId').isUUID()],
  handleExpressValidator,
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
  [param('documentId').isUUID()],
  handleExpressValidator,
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
  [
    param('documentId').isUUID(),
    body('changes').isLength({ min: 1, max: 500 }).withMessage('Changes description is required'),
  ],
  handleExpressValidator,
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
  handleExpressValidator,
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
  [
    param('documentId').isUUID(),
    body('reason').optional().isLength({ max: 500 }),
  ],
  handleExpressValidator,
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
  [param('documentId').isUUID()],
  handleExpressValidator,
  documentController.getDocumentVersions
);

export default router;