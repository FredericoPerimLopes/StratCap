import { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import DocumentService, { ALLOWED_MIME_TYPES } from '../services/DocumentService';
import { AppError } from '../middleware/errorHandler';
import { AuthRequest } from '../middleware/auth';

const safeFilename = (name: string) => name.replace(/["\r\n]/g, '_');

const parseTags = (raw: unknown): string[] | undefined => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : undefined;
      } catch {
        throw new AppError('tags must be valid JSON array or comma-separated list', 400);
      }
    }
    return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return undefined;
};

const parseMetadata = (raw: unknown): Record<string, any> | undefined => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'object') return raw as Record<string, any>;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      throw new AppError('metadata must be valid JSON', 400);
    }
  }
  return undefined;
};

const parseBoolean = (raw: unknown): boolean | undefined => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    if (raw.toLowerCase() === 'true') return true;
    if (raw.toLowerCase() === 'false') return false;
  }
  return undefined;
};

class DocumentController {
  private documentService: DocumentService;
  private upload: multer.Multer;

  constructor() {
    this.documentService = new DocumentService();

    this.upload = multer({
      storage: multer.memoryStorage(),
      limits: {
        fileSize: 50 * 1024 * 1024, // 50MB
      },
      fileFilter: (_req, file, cb) => {
        if (ALLOWED_MIME_TYPES.has(file.mimetype)) {
          cb(null, true);
        } else {
          cb(new AppError(`Unsupported file type: ${file.mimetype}`, 400));
        }
      },
    });
  }

  getUploadMiddleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      this.upload.single('document')(req, res, (err: any) => {
        if (err) {
          if (err instanceof AppError) return next(err);
          return next(new AppError(err.message || 'File upload failed', 400));
        }
        next();
      });
    };
  }

  uploadDocument = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user?.id;
      if (!userId) {
        throw new AppError('User not authenticated', 401);
      }

      const file = req.file;
      if (!file) {
        throw new AppError('No file uploaded (expected multipart field "document")', 400);
      }

      const { category, entityType, entityId, accessLevel, requiresApproval, tags, notes, metadata } = req.body;
      const document = await this.documentService.uploadDocument({
        file: file.buffer,
        originalName: file.originalname,
        mimeType: file.mimetype,
        category,
        entityType,
        entityId: Number(entityId),
        uploadedBy: userId,
        accessLevel,
        requiresApproval: parseBoolean(requiresApproval),
        tags: parseTags(tags),
        notes: typeof notes === 'string' ? notes : undefined,
        metadata: parseMetadata(metadata),
      });

      res.status(201).json({
        success: true,
        data: document,
        message: 'Document uploaded successfully',
      });
    } catch (error) {
      next(error);
    }
  };

  getDocument = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { documentId } = req.params;
      const document = await this.documentService.getDocument(documentId);
      res.status(200).json({
        success: true,
        data: document,
      });
    } catch (error) {
      next(error);
    }
  };

  downloadDocument = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { documentId } = req.params;
      const { content, document } = await this.documentService.downloadDocument(documentId);

      res
        .status(200)
        .setHeader('Content-Type', document.mimeType)
        .setHeader('Content-Length', String(content.length))
        .setHeader('Content-Disposition', `attachment; filename="${safeFilename(document.originalName)}"`)
        .send(content);
    } catch (error) {
      next(error);
    }
  };

  updateDocumentVersion = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { documentId } = req.params;
      const userId = req.user?.id;
      if (!userId) {
        throw new AppError('User not authenticated', 401);
      }
      if (!req.file) {
        throw new AppError('No file uploaded', 400);
      }

      const updated = await this.documentService.updateDocumentVersion(
        documentId,
        req.file.buffer,
        userId,
        req.body.changes,
      );

      res.status(200).json({
        success: true,
        data: updated,
        message: 'Document version updated successfully',
      });
    } catch (error) {
      next(error);
    }
  };

  approveDocument = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { documentId } = req.params;
      const { decision, comments } = req.body;
      const userId = req.user?.id;
      if (!userId) {
        throw new AppError('User not authenticated', 401);
      }

      const document = await this.documentService.approveDocument({
        documentId,
        approvedBy: userId,
        decision,
        comments,
      });

      res.status(200).json({
        success: true,
        data: document,
        message: `Document ${decision}d successfully`,
      });
    } catch (error) {
      next(error);
    }
  };

  searchDocuments = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const {
        category,
        entityType,
        entityId,
        status,
        uploadedBy,
        uploadDateFrom,
        uploadDateTo,
        dateFrom,
        dateTo,
        tags,
        q,
        textSearch,
        search,
        query,
        page = '1',
        limit = '20',
      } = req.query;

      const filters: any = {};
      if (category) filters.category = String(category);
      if (entityType) filters.entityType = String(entityType);
      if (entityId) filters.entityId = Number(entityId);
      if (status) filters.status = String(status);
      if (uploadedBy) filters.uploadedBy = Number(uploadedBy);
      const fromStr = (uploadDateFrom || dateFrom) as string | undefined;
      const toStr = (uploadDateTo || dateTo) as string | undefined;
      if (fromStr) filters.uploadDateFrom = new Date(fromStr);
      if (toStr) filters.uploadDateTo = new Date(toStr);
      if (tags) filters.tags = String(tags).split(',').map((s) => s.trim()).filter(Boolean);
      const searchText = (q || textSearch || search || query) as string | undefined;
      if (searchText) filters.q = String(searchText);

      const pageNum = Math.max(1, Number(page) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(limit) || 20));
      const offset = (pageNum - 1) * pageSize;

      const result = await this.documentService.searchDocuments(filters, pageSize, offset);

      res.status(200).json({
        success: true,
        data: result.documents,
        pagination: {
          page: pageNum,
          limit: pageSize,
          total: result.total,
          totalPages: Math.ceil(result.total / pageSize),
        },
      });
    } catch (error) {
      next(error);
    }
  };

  deleteDocument = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { documentId } = req.params;
      await this.documentService.deleteDocument(documentId);
      res.status(200).json({
        success: true,
        message: 'Document deleted successfully',
      });
    } catch (error) {
      next(error);
    }
  };

  getDocumentVersions = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { documentId } = req.params;
      const versions = await this.documentService.getDocumentVersions(documentId);
      res.status(200).json({
        success: true,
        data: versions,
      });
    } catch (error) {
      next(error);
    }
  };

  getDocumentsByEntity = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { entityType, entityId } = req.params;
      const { category, status } = req.query;

      const filters: any = {
        entityType,
        entityId: Number(entityId),
      };
      if (category) filters.category = String(category);
      if (status) filters.status = String(status);

      const result = await this.documentService.searchDocuments(filters, 100, 0);
      res.status(200).json({
        success: true,
        data: result.documents,
      });
    } catch (error) {
      next(error);
    }
  };

  getPendingApprovals = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { category, entityType } = req.query;
      const pending = await this.documentService.getPendingApprovals({
        category: category ? String(category) : undefined,
        entityType: entityType ? String(entityType) : undefined,
      });

      res.status(200).json({
        success: true,
        data: pending,
      });
    } catch (error) {
      next(error);
    }
  };

  bulkApproveDocuments = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { documentIds, decision, comments } = req.body;
      const userId = req.user?.id;
      if (!userId) {
        throw new AppError('User not authenticated', 401);
      }

      const results = [];
      for (const documentId of documentIds) {
        try {
          const document = await this.documentService.approveDocument({
            documentId,
            approvedBy: userId,
            decision,
            comments,
          });
          results.push({ documentId, success: true, data: document });
        } catch (error) {
          results.push({
            documentId,
            success: false,
            error: error instanceof Error ? error.message : 'Failed to process document',
          });
        }
      }

      const processed = results.filter((r) => r.success).length;
      const failed = results.length - processed;

      res.status(200).json({
        success: true,
        message: `Bulk ${decision} completed: ${processed} processed, ${failed} failed`,
        data: {
          results,
          summary: {
            total: documentIds.length,
            processed,
            failed,
          },
        },
      });
    } catch (error) {
      next(error);
    }
  };

  getDocumentStatistics = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { entityType, entityId, dateFrom, dateTo } = req.query;
      const stats = await this.documentService.getDocumentStatistics({
        entityType: entityType ? String(entityType) : undefined,
        entityId: entityId ? Number(entityId) : undefined,
        dateFrom: dateFrom ? new Date(String(dateFrom)) : undefined,
        dateTo: dateTo ? new Date(String(dateTo)) : undefined,
      });

      res.status(200).json({
        success: true,
        data: stats,
      });
    } catch (error) {
      next(error);
    }
  };
}

export default DocumentController;
