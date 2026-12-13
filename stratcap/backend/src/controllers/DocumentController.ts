import { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import DocumentService from '../services/DocumentService';
import { contentDisposition, InvalidStorageKeyError, StorageObjectNotFoundError } from '../services/storage';
import { maxUploadBytes, UploadValidationError } from '../services/storage/uploadValidation';
import logger from '../utils/logger';

const docErrorStatus = (error: unknown, fallback = 400): number => {
  if (error instanceof UploadValidationError) return error.statusCode;
  if (error instanceof StorageObjectNotFoundError || error instanceof InvalidStorageKeyError) return 404;
  if (error instanceof Error) {
    if (error.message === 'Document not found') return 404;
    if (error.message === 'Access denied' || error.message === 'Permission denied') return 403;
  }
  return fallback;
};

const errorMessage = (error: unknown, fallback: string): string => {
  if (error instanceof StorageObjectNotFoundError) return 'Document file not found in storage';
  return error instanceof Error ? error.message : fallback;
};

const userIdOf = (req: Request): number | undefined => (req as any).user?.id;

const parseJsonField = (value: unknown, field: string): any => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    throw new UploadValidationError(`${field} must be valid JSON`);
  }
};

class DocumentController {
  private documentService: DocumentService;
  private upload: multer.Multer;

  constructor() {
    this.documentService = new DocumentService();
    // No MIME fileFilter: the client's type is not trusted; DocumentService sniffs the bytes.
    this.upload = multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: maxUploadBytes(), files: 1 },
    });
  }

  /** Multer middleware that answers 413 / 400 itself instead of surfacing a 500. */
  getUploadMiddleware() {
    const single = this.upload.single('document');
    return (req: Request, res: Response, next: NextFunction) => {
      single(req, res, (err: unknown) => {
        if (!err) return next();
        if (err instanceof multer.MulterError) {
          const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
          const message = err.code === 'LIMIT_FILE_SIZE'
            ? `File size exceeds maximum allowed size of ${Math.round(maxUploadBytes() / 1024 / 1024)}MB`
            : err.message;
          res.status(status).json({ success: false, error: message });
          return;
        }
        next(err);
      });
    };
  }

  uploadDocument = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = userIdOf(req);
      if (!userId) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }
      const file = req.file;
      if (!file) {
        res.status(400).json({ success: false, error: 'No file uploaded' });
        return;
      }

      const { category, entityType, entityId, accessLevel, requiresApproval, tags, notes, metadata } = req.body;
      if (!category || !entityType || !entityId) {
        res.status(400).json({ success: false, error: 'Category, entityType, and entityId are required' });
        return;
      }

      const document = await this.documentService.uploadDocument({
        file: file.buffer,
        name: file.originalname,
        category,
        entityType,
        entityId: parseInt(entityId),
        uploadedBy: userId,
        accessLevel,
        requiresApproval: requiresApproval === 'true' || requiresApproval === true,
        tags: parseJsonField(tags, 'tags'),
        notes,
        metadata: parseJsonField(metadata, 'metadata'),
      });

      res.status(201).json({ success: true, data: document, message: 'Document uploaded successfully' });
    } catch (error) {
      logger.warn(`Document upload rejected: ${errorMessage(error, 'unknown error')}`);
      res.status(docErrorStatus(error, 400)).json({ success: false, error: errorMessage(error, 'Failed to upload document') });
    }
  };

  getDocument = async (req: Request, res: Response): Promise<void> => {
    try {
      const document = await this.documentService.getDocument(req.params.documentId, userIdOf(req));
      if (!document) {
        res.status(404).json({ success: false, error: 'Document not found' });
        return;
      }
      res.json({ success: true, data: document });
    } catch (error) {
      res.status(docErrorStatus(error, 400)).json({ success: false, error: errorMessage(error, 'Failed to get document') });
    }
  };

  /** Streams the file through the API (the web app downloads it as a blob with its bearer token). */
  downloadDocument = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = userIdOf(req);
      if (!userId) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }
      const { stream, document } = await this.documentService.openDocumentStream(req.params.documentId, userId);
      res.setHeader('Content-Type', document.mimeType);
      if (document.size) res.setHeader('Content-Length', String(document.size));
      res.setHeader('Content-Disposition', contentDisposition(document.originalName));
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      stream.on('error', (err) => {
        logger.error(`Document stream failed: ${err.message}`);
        res.destroy(err);
      });
      stream.pipe(res);
    } catch (error) {
      res.status(docErrorStatus(error, 400)).json({ success: false, error: errorMessage(error, 'Failed to download document') });
    }
  };

  /** Short-lived signed URL (S3 presigned URL, or HMAC-signed API link for the local driver). */
  getDownloadUrl = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = userIdOf(req);
      if (!userId) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }
      const link = await this.documentService.getDownloadLink(req.params.documentId, userId);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ success: true, data: link });
    } catch (error) {
      res.status(docErrorStatus(error, 400)).json({ success: false, error: errorMessage(error, 'Failed to create download link') });
    }
  };

  updateDocumentVersion = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = userIdOf(req);
      if (!userId) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ success: false, error: 'No file uploaded' });
        return;
      }
      if (!req.body.changes) {
        res.status(400).json({ success: false, error: 'Changes description is required' });
        return;
      }
      const updatedDocument = await this.documentService.updateDocumentVersion(
        req.params.documentId,
        req.file.buffer,
        userId,
        req.body.changes
      );
      res.json({ success: true, data: updatedDocument, message: 'Document version updated successfully' });
    } catch (error) {
      res.status(docErrorStatus(error, 400)).json({ success: false, error: errorMessage(error, 'Failed to update document version') });
    }
  };

  approveDocument = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = userIdOf(req);
      const { decision, comments } = req.body;
      if (!userId) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }
      if (!decision || !['approve', 'reject'].includes(decision)) {
        res.status(400).json({ success: false, error: 'Decision must be either "approve" or "reject"' });
        return;
      }
      const document = await this.documentService.approveDocument({
        documentId: req.params.documentId,
        approvedBy: userId,
        decision,
        comments,
      });
      res.json({ success: true, data: document, message: `Document ${decision}d successfully` });
    } catch (error) {
      res.status(docErrorStatus(error, 400)).json({ success: false, error: errorMessage(error, `Failed to ${req.body.decision} document`) });
    }
  };

  searchDocuments = async (req: Request, res: Response): Promise<void> => {
    try {
      const { category, entityType, entityId, status, uploadedBy, uploadDateFrom, uploadDateTo, tags, textSearch, page = '1', limit = '20' } = req.query;
      const filters: any = {};
      if (category) filters.category = category as string;
      if (entityType) filters.entityType = entityType as string;
      if (entityId) filters.entityId = parseInt(entityId as string);
      if (status) filters.status = status as string;
      if (uploadedBy) filters.uploadedBy = parseInt(uploadedBy as string);
      if (uploadDateFrom) filters.uploadDateFrom = new Date(uploadDateFrom as string);
      if (uploadDateTo) filters.uploadDateTo = new Date(uploadDateTo as string);
      if (tags) filters.tags = (tags as string).split(',');
      if (textSearch) filters.textSearch = textSearch as string;

      const pageNum = parseInt(page as string);
      const pageSize = parseInt(limit as string);
      const offset = (pageNum - 1) * pageSize;
      const result = await this.documentService.searchDocuments(filters, pageSize, offset, userIdOf(req));

      res.json({
        success: true,
        data: {
          documents: result.documents,
          pagination: { page: pageNum, limit: pageSize, total: result.total, totalPages: Math.ceil(result.total / pageSize) },
        },
      });
    } catch (error) {
      res.status(400).json({ success: false, error: errorMessage(error, 'Failed to search documents') });
    }
  };

  deleteDocument = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = userIdOf(req);
      if (!userId) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }
      await this.documentService.deleteDocument(req.params.documentId, userId, req.body.reason);
      res.json({ success: true, message: 'Document deleted successfully' });
    } catch (error) {
      res.status(docErrorStatus(error, 400)).json({ success: false, error: errorMessage(error, 'Failed to delete document') });
    }
  };

  getDocumentVersions = async (req: Request, res: Response): Promise<void> => {
    try {
      // Versions reveal the document; require the same read access.
      await this.documentService.getDocument(req.params.documentId, userIdOf(req));
      const versions = await this.documentService.getDocumentVersions(req.params.documentId);
      res.json({ success: true, data: versions });
    } catch (error) {
      res.status(docErrorStatus(error, 400)).json({ success: false, error: errorMessage(error, 'Failed to get document versions') });
    }
  };

  getDocumentsByEntity = async (req: Request, res: Response): Promise<void> => {
    try {
      const { entityType, entityId } = req.params;
      const { category, status } = req.query;
      const filters: any = { entityType, entityId: parseInt(entityId) };
      if (category) filters.category = category as string;
      if (status) filters.status = status as string;
      const result = await this.documentService.searchDocuments(filters, 50, 0, userIdOf(req));
      res.json({ success: true, data: result.documents });
    } catch (error) {
      res.status(400).json({ success: false, error: errorMessage(error, 'Failed to get documents by entity') });
    }
  };

  getPendingApprovals = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = userIdOf(req);
      if (!userId) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }
      const { category, entityType } = req.query;
      const filters: any = { status: 'pending' };
      if (category) filters.category = category as string;
      if (entityType) filters.entityType = entityType as string;
      const result = await this.documentService.searchDocuments(filters, 50, 0, userId);
      res.json({ success: true, data: result.documents.filter(doc => doc.requiresApproval && doc.status === 'pending') });
    } catch (error) {
      res.status(400).json({ success: false, error: errorMessage(error, 'Failed to get pending approvals') });
    }
  };

  bulkApproveDocuments = async (req: Request, res: Response): Promise<void> => {
    try {
      const { documentIds, decision, comments } = req.body;
      const userId = userIdOf(req);
      if (!userId) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }
      if (!Array.isArray(documentIds) || documentIds.length === 0) {
        res.status(400).json({ success: false, error: 'Document IDs array is required' });
        return;
      }
      if (!decision || !['approve', 'reject'].includes(decision)) {
        res.status(400).json({ success: false, error: 'Decision must be either "approve" or "reject"' });
        return;
      }

      const results = [];
      for (const documentId of documentIds) {
        try {
          const document = await this.documentService.approveDocument({ documentId, approvedBy: userId, decision, comments });
          results.push({ documentId, success: true, data: document });
        } catch (error) {
          results.push({ documentId, success: false, error: errorMessage(error, 'Failed to process document') });
        }
      }
      const successCount = results.filter(r => r.success).length;
      const failureCount = results.length - successCount;

      res.json({
        success: true,
        message: `Bulk ${decision} completed: ${successCount} processed, ${failureCount} failed`,
        data: { results, summary: { total: documentIds.length, processed: successCount, failed: failureCount } },
      });
    } catch (error) {
      res.status(400).json({ success: false, error: errorMessage(error, 'Failed to bulk process documents') });
    }
  };

  getDocumentStatistics = async (req: Request, res: Response): Promise<void> => {
    try {
      const { entityType, entityId, dateFrom, dateTo } = req.query;
      const filters: any = {};
      if (entityType) filters.entityType = entityType as string;
      if (entityId) filters.entityId = parseInt(entityId as string);
      if (dateFrom) filters.uploadDateFrom = new Date(dateFrom as string);
      if (dateTo) filters.uploadDateTo = new Date(dateTo as string);

      const result = await this.documentService.searchDocuments(filters, 1000, 0, userIdOf(req));
      const stats = {
        total: result.total,
        byCategory: {} as Record<string, number>,
        byStatus: {} as Record<string, number>,
        byAccessLevel: {} as Record<string, number>,
        totalSize: 0,
        averageSize: 0,
        pendingApprovals: 0,
        recentUploads: 0, // Last 7 days
      };
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

      result.documents.forEach(doc => {
        stats.byCategory[doc.category] = (stats.byCategory[doc.category] || 0) + 1;
        stats.byStatus[doc.status] = (stats.byStatus[doc.status] || 0) + 1;
        stats.byAccessLevel[doc.accessLevel] = (stats.byAccessLevel[doc.accessLevel] || 0) + 1;
        stats.totalSize += doc.size;
        if (doc.status === 'pending') stats.pendingApprovals++;
        if (doc.uploadDate > sevenDaysAgo) stats.recentUploads++;
      });
      stats.averageSize = result.total > 0 ? stats.totalSize / result.total : 0;

      res.json({ success: true, data: stats });
    } catch (error) {
      res.status(400).json({ success: false, error: errorMessage(error, 'Failed to get document statistics') });
    }
  };
}

export default DocumentController;
