import crypto from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { Op } from 'sequelize';
import {
  sequelize,
  Document as DocumentModel,
  User,
  Fund,
  InvestorEntity,
  Commitment,
} from '../models';
import { AppError } from '../middleware/errorHandler';
import { FieldEncryption, secretsManager } from '../config/secrets';

export type DocumentCategory =
  | 'kyc'
  | 'aml'
  | 'legal'
  | 'closing'
  | 'transfer'
  | 'compliance'
  | 'financial'
  | 'other';

export type DocumentEntityType =
  | 'fund'
  | 'investor'
  | 'commitment'
  | 'closing'
  | 'transfer'
  | 'transaction';

export type DocumentAccessLevel = 'public' | 'internal' | 'confidential' | 'restricted';

export type DocumentStatus = 'pending' | 'processing' | 'approved' | 'rejected' | 'archived';

export interface SerializedDocument {
  id: string;
  fileName: string;
  originalName: string;
  name: string;
  category: DocumentCategory;
  entityType: DocumentEntityType;
  entityId: number;
  entityName: string | null;
  fileSize: number;
  size: number;
  mimeType: string;
  accessLevel: DocumentAccessLevel;
  uploadedBy: number;
  uploaderName: string | null;
  status: DocumentStatus;
  version: number;
  parentDocumentId: string | null;
  requiresApproval: boolean;
  approvedBy: number | null;
  approverName: string | null;
  approvedAt: string | null;
  rejectionReason: string | null;
  tags: string[];
  notes: string | null;
  metadata: Record<string, any>;
  uploadDate: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentUploadRequest {
  file: Buffer;
  originalName: string;
  mimeType?: string;
  category: DocumentCategory;
  entityType: DocumentEntityType;
  entityId: number;
  uploadedBy: number;
  accessLevel?: DocumentAccessLevel;
  requiresApproval?: boolean;
  tags?: string[];
  notes?: string;
  metadata?: Record<string, any>;
}

export interface DocumentSearchFilters {
  category?: string;
  entityType?: string;
  entityId?: number;
  status?: string;
  uploadedBy?: number;
  uploadDateFrom?: Date;
  uploadDateTo?: Date;
  tags?: string[];
  q?: string;
}

export interface DocumentApprovalRequest {
  documentId: string;
  approvedBy: number;
  decision: 'approve' | 'reject';
  comments?: string;
}

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.csv': 'text/csv',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.txt': 'text/plain',
  '.json': 'application/json',
};

export const ALLOWED_MIME_TYPES = new Set<string>([
  ...Object.values(MIME_BY_EXT),
  'application/csv',
  'application/octet-stream',
]);

/**
 * Ensures FieldEncryption has a 32-byte key available before Document.storagePath is
 * encrypted or decrypted. In full server startup, secretsManager.initialize() registers
 * encryption.masterKey; in tests or direct imports, we derive a stable fallback key.
 */
function ensureFieldEncryptionKey(): void {
  try {
    secretsManager.getSecret('encryption.masterKey');
  } catch {
    const envKey = process.env.FIELD_ENCRYPTION_KEY;
    const keyHex =
      envKey && /^[0-9a-fA-F]{64}$/.test(envKey)
        ? envKey
        : crypto
            .createHash('sha256')
            .update(process.env.JWT_SECRET || 'stratcap-document-encryption-fallback')
            .digest('hex');
    (FieldEncryption as any).key = Buffer.from(keyHex, 'hex');
  }
}

class DocumentService {
  private readonly MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB

  getUploadDir(): string {
    return process.env.STRATCAP_UPLOAD_DIR || path.join(os.tmpdir(), 'stratcap-uploads');
  }

  private resolveMimeType(originalName: string, providedMime?: string): string {
    const ext = path.extname(originalName).toLowerCase();
    if (providedMime && providedMime !== 'application/octet-stream') {
      return providedMime;
    }
    return MIME_BY_EXT[ext] || providedMime || 'application/octet-stream';
  }

  private async resolveEntityNames(docs: DocumentModel[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const fundIds = [...new Set(docs.filter((d) => d.entityType === 'fund').map((d) => d.entityId))];
    const investorIds = [...new Set(docs.filter((d) => d.entityType === 'investor').map((d) => d.entityId))];
    const commitmentIds = [...new Set(docs.filter((d) => d.entityType === 'commitment').map((d) => d.entityId))];

    if (fundIds.length > 0) {
      const funds = await Fund.findAll({
        where: { id: { [Op.in]: fundIds } },
        attributes: ['id', 'name', 'code'],
      });
      for (const f of funds) {
        names.set(`fund:${f.id}`, `${f.name} (${f.code})`);
      }
    }

    if (investorIds.length > 0) {
      const investors = await InvestorEntity.findAll({
        where: { id: { [Op.in]: investorIds } },
        attributes: ['id', 'name'],
      });
      for (const inv of investors) {
        names.set(`investor:${inv.id}`, inv.name);
      }
    }

    if (commitmentIds.length > 0) {
      const commitments = await Commitment.findAll({
        where: { id: { [Op.in]: commitmentIds } },
        include: [
          { model: Fund, as: 'fund', attributes: ['name'] },
          { model: InvestorEntity, as: 'investorEntity', attributes: ['name'] },
        ],
      });
      for (const c of commitments) {
        const invName = (c as any).investorEntity?.name ?? `Investor #${c.investorEntityId}`;
        const fundName = (c as any).fund?.name ?? `Fund #${c.fundId}`;
        names.set(`commitment:${c.id}`, `${invName} - ${fundName}`);
      }
    }

    return names;
  }

  private async resolveUserNames(docs: DocumentModel[]): Promise<Map<number, string>> {
    const userIds = [
      ...new Set(
        docs
          .flatMap((d) => [d.uploadedBy, d.approvedBy])
          .filter((id): id is number => typeof id === 'number' && id > 0),
      ),
    ];
    const map = new Map<number, string>();
    if (userIds.length === 0) return map;

    const users = await User.findAll({
      where: { id: { [Op.in]: userIds } },
      attributes: ['id', 'firstName', 'lastName', 'email'],
    });
    for (const u of users) {
      const full = `${u.firstName || ''} ${u.lastName || ''}`.trim();
      map.set(u.id, full || u.email);
    }
    return map;
  }

  private async serializeMany(docs: DocumentModel[]): Promise<SerializedDocument[]> {
    const [entityNames, userNames] = await Promise.all([
      this.resolveEntityNames(docs),
      this.resolveUserNames(docs),
    ]);

    return docs.map((doc) => {
      const size = Number(doc.fileSize ?? 0);
      const createdIso = doc.createdAt ? new Date(doc.createdAt).toISOString() : new Date().toISOString();
      const updatedIso = doc.updatedAt ? new Date(doc.updatedAt).toISOString() : createdIso;
      const meta = (doc.metadata && typeof doc.metadata === 'object' ? doc.metadata : {}) as Record<string, any>;
      return {
        id: doc.id,
        fileName: doc.fileName,
        originalName: doc.originalName,
        name: doc.originalName,
        category: doc.category,
        entityType: doc.entityType,
        entityId: doc.entityId,
        entityName: entityNames.get(`${doc.entityType}:${doc.entityId}`) ?? `${doc.entityType} #${doc.entityId}`,
        fileSize: size,
        size,
        mimeType: doc.mimeType,
        accessLevel: doc.accessLevel,
        uploadedBy: doc.uploadedBy,
        uploaderName: userNames.get(doc.uploadedBy) ?? null,
        status: doc.status,
        version: doc.version,
        parentDocumentId: doc.parentDocumentId ?? null,
        requiresApproval: Boolean(doc.requiresApproval),
        approvedBy: doc.approvedBy ?? null,
        approverName: doc.approvedBy ? (userNames.get(doc.approvedBy) ?? null) : null,
        approvedAt: doc.approvedAt ? new Date(doc.approvedAt).toISOString() : null,
        rejectionReason: doc.rejectionReason ?? null,
        tags: Array.isArray(doc.tags) ? doc.tags : [],
        notes: typeof meta.notes === 'string' ? meta.notes : null,
        metadata: meta,
        uploadDate: createdIso,
        createdAt: createdIso,
        updatedAt: updatedIso,
      };
    });
  }

  private async serializeOne(doc: DocumentModel): Promise<SerializedDocument> {
    const [serialized] = await this.serializeMany([doc]);
    return serialized;
  }

  /**
   * Upload and persist a new document (file bytes on disk + Document row in PostgreSQL).
   */
  async uploadDocument(request: DocumentUploadRequest): Promise<SerializedDocument> {
    if (!Buffer.isBuffer(request.file) || request.file.length === 0) {
      throw new AppError('Uploaded file is empty', 400);
    }
    if (request.file.length > this.MAX_FILE_SIZE) {
      throw new AppError(`File size exceeds maximum allowed size of ${this.MAX_FILE_SIZE / (1024 * 1024)}MB`, 400);
    }

    const mimeType = this.resolveMimeType(request.originalName, request.mimeType);
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      throw new AppError(`Unsupported file type: ${mimeType}`, 400);
    }

    ensureFieldEncryptionKey();

    const documentId = crypto.randomUUID();
    const safeExt = path.extname(request.originalName).toLowerCase().replace(/[^a-z0-9.]/g, '');
    const fileName = `${documentId}${safeExt}`;
    const uploadDir = this.getUploadDir();
    await fs.mkdir(uploadDir, { recursive: true });
    const fullPath = path.join(uploadDir, fileName);

    const checksum = crypto.createHash('sha256').update(request.file).digest('hex');
    await fs.writeFile(fullPath, request.file);

    const requiresApproval = request.requiresApproval !== undefined ? Boolean(request.requiresApproval) : true;
    const status: DocumentStatus = requiresApproval ? 'pending' : 'approved';

    try {
      const created = await DocumentModel.create({
        id: documentId,
        fileName,
        originalName: path.basename(request.originalName),
        category: request.category,
        entityType: request.entityType,
        entityId: request.entityId,
        fileSize: request.file.length,
        mimeType,
        storagePath: fullPath,
        accessLevel: request.accessLevel || 'internal',
        uploadedBy: request.uploadedBy,
        status,
        version: 1,
        requiresApproval,
        approvedBy: requiresApproval ? undefined : request.uploadedBy,
        approvedAt: requiresApproval ? undefined : new Date(),
        tags: request.tags ?? [],
        metadata: {
          ...(request.metadata || {}),
          checksum,
          notes: request.notes || undefined,
          auditTrail: [
            {
              action: 'uploaded',
              performedBy: request.uploadedBy,
              timestamp: new Date().toISOString(),
            },
          ],
        },
      });

      return this.serializeOne(created);
    } catch (error) {
      // Clean up the file if DB insert failed
      await fs.unlink(fullPath).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Retrieve document metadata by UUID.
   */
  async getDocument(documentId: string): Promise<SerializedDocument> {
    ensureFieldEncryptionKey();
    const doc = await DocumentModel.findByPk(documentId);
    if (!doc) {
      throw new AppError('Document not found', 404);
    }
    return this.serializeOne(doc);
  }

  /**
   * Resolve the on-disk path for a stored document, using decrypted storagePath with
   * fallback to uploadDir/fileName if decryption failed across key changes.
   */
  private resolveFilePath(doc: DocumentModel): string {
    ensureFieldEncryptionKey();
    const decrypted = doc.storagePath;
    if (decrypted && typeof decrypted === 'string') {
      return decrypted;
    }
    return path.join(this.getUploadDir(), doc.fileName);
  }

  /**
   * Download document raw bytes and metadata.
   */
  async downloadDocument(documentId: string): Promise<{ content: Buffer; document: SerializedDocument }> {
    ensureFieldEncryptionKey();
    const doc = await DocumentModel.findByPk(documentId);
    if (!doc) {
      throw new AppError('Document not found', 404);
    }

    const filePath = this.resolveFilePath(doc);
    let content: Buffer;
    try {
      content = await fs.readFile(filePath);
    } catch {
      // Fallback to uploadDir/fileName if moved
      const fallback = path.join(this.getUploadDir(), doc.fileName);
      try {
        content = await fs.readFile(fallback);
      } catch {
        throw new AppError('Document file content not found on storage', 404);
      }
    }

    const document = await this.serializeOne(doc);
    return { content, document };
  }

  /**
   * Upload a new version of an existing document.
   */
  async updateDocumentVersion(
    documentId: string,
    file: Buffer,
    updatedBy: number,
    changes: string,
  ): Promise<SerializedDocument> {
    ensureFieldEncryptionKey();
    if (!Buffer.isBuffer(file) || file.length === 0) {
      throw new AppError('Uploaded file is empty', 400);
    }
    if (file.length > this.MAX_FILE_SIZE) {
      throw new AppError(`File size exceeds maximum allowed size of ${this.MAX_FILE_SIZE / (1024 * 1024)}MB`, 400);
    }

    const updated = await sequelize.transaction(async (transaction) => {
      // Lock the document row so concurrent version uploads increment monotonically without clobbering files or audit entries.
      const existing = await DocumentModel.findByPk(documentId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!existing) {
        throw new AppError('Document not found', 404);
      }

      const newVersion = existing.version + 1;
      const safeExt = path.extname(existing.originalName).toLowerCase().replace(/[^a-z0-9.]/g, '');
      const fileName = `${existing.id}_v${newVersion}${safeExt}`;
      const uploadDir = this.getUploadDir();
      await fs.mkdir(uploadDir, { recursive: true });
      const fullPath = path.join(uploadDir, fileName);
      const checksum = crypto.createHash('sha256').update(file).digest('hex');
      await fs.writeFile(fullPath, file);

      const meta = (existing.metadata && typeof existing.metadata === 'object' ? existing.metadata : {}) as Record<string, any>;
      const trail = Array.isArray(meta.auditTrail) ? [...meta.auditTrail] : [];
      trail.push({
        action: 'version_updated',
        performedBy: updatedBy,
        timestamp: new Date().toISOString(),
        version: newVersion,
        changes,
      });

      await existing.update({
        fileName,
        fileSize: file.length,
        storagePath: fullPath,
        version: newVersion,
        uploadedBy: updatedBy,
        status: existing.requiresApproval ? 'pending' : 'approved',
        metadata: {
          ...meta,
          checksum,
          changes,
          auditTrail: trail,
        },
      }, { transaction });

      return existing;
    });

    return this.serializeOne(updated);
  }

  /**
   * Approve or reject a document.
   */
  async approveDocument(request: DocumentApprovalRequest): Promise<SerializedDocument> {
    ensureFieldEncryptionKey();
    const doc = await DocumentModel.findByPk(request.documentId);
    if (!doc) {
      throw new AppError('Document not found', 404);
    }

    const meta = (doc.metadata && typeof doc.metadata === 'object' ? doc.metadata : {}) as Record<string, any>;
    const trail = Array.isArray(meta.auditTrail) ? [...meta.auditTrail] : [];
    trail.push({
      action: request.decision === 'approve' ? 'approved' : 'rejected',
      performedBy: request.approvedBy,
      timestamp: new Date().toISOString(),
      comments: request.comments,
    });

    const newStatus: DocumentStatus = request.decision === 'approve' ? 'approved' : 'rejected';
    await doc.update({
      status: newStatus,
      approvedBy: request.approvedBy,
      approvedAt: new Date(),
      rejectionReason: request.decision === 'reject' ? (request.comments || 'Rejected') : undefined,
      metadata: {
        ...meta,
        approvalComments: request.comments || undefined,
        auditTrail: trail,
      },
    });

    return this.serializeOne(doc);
  }

  /**
   * Search and paginate documents with entity name enrichment.
   */
  async searchDocuments(
    filters: DocumentSearchFilters = {},
    limit = 20,
    offset = 0,
  ): Promise<{ documents: SerializedDocument[]; total: number }> {
    ensureFieldEncryptionKey();
    const where: Record<string | symbol, any> = {};

    if (filters.category) where.category = filters.category;
    if (filters.entityType) where.entityType = filters.entityType;
    if (filters.entityId) where.entityId = filters.entityId;
    if (filters.status) where.status = filters.status;
    if (filters.uploadedBy) where.uploadedBy = filters.uploadedBy;

    if (filters.uploadDateFrom && filters.uploadDateTo) {
      where.createdAt = { [Op.between]: [filters.uploadDateFrom, filters.uploadDateTo] };
    } else if (filters.uploadDateFrom) {
      where.createdAt = { [Op.gte]: filters.uploadDateFrom };
    } else if (filters.uploadDateTo) {
      where.createdAt = { [Op.lte]: filters.uploadDateTo };
    }

    if (filters.tags && filters.tags.length > 0) {
      where.tags = { [Op.overlap]: filters.tags };
    }

    if (filters.q && filters.q.trim()) {
      const pattern = `%${filters.q.trim()}%`;
      where[Op.or] = [
        { originalName: { [Op.iLike]: pattern } },
        { fileName: { [Op.iLike]: pattern } },
      ];
    }

    const { count, rows } = await DocumentModel.findAndCountAll({
      where,
      limit,
      offset,
      order: [['createdAt', 'DESC']],
    });

    const documents = await this.serializeMany(rows);
    return { documents, total: count };
  }

  /**
   * Get documents awaiting approval.
   */
  async getPendingApprovals(filters: { category?: string; entityType?: string } = {}): Promise<SerializedDocument[]> {
    ensureFieldEncryptionKey();
    const where: Record<string, any> = {
      status: 'pending',
    };
    if (filters.category) where.category = filters.category;
    if (filters.entityType) where.entityType = filters.entityType;

    const rows = await DocumentModel.findAll({
      where,
      order: [['createdAt', 'ASC']],
    });
    return this.serializeMany(rows);
  }

  /**
   * Permanently remove a document's file from storage and delete its DB record.
   */
  async deleteDocument(documentId: string): Promise<void> {
    ensureFieldEncryptionKey();
    const doc = await DocumentModel.findByPk(documentId);
    if (!doc) {
      throw new AppError('Document not found', 404);
    }

    const primaryPath = this.resolveFilePath(doc);
    const fallbackPath = path.join(this.getUploadDir(), doc.fileName);

    await fs.unlink(primaryPath).catch(() => undefined);
    if (fallbackPath !== primaryPath) {
      await fs.unlink(fallbackPath).catch(() => undefined);
    }

    await doc.destroy();
  }

  /**
   * Get version history for a document.
   */
  async getDocumentVersions(documentId: string) {
    ensureFieldEncryptionKey();
    const doc = await DocumentModel.findByPk(documentId);
    if (!doc) {
      throw new AppError('Document not found', 404);
    }

    const children = await DocumentModel.findAll({
      where: {
        [Op.or]: [{ id: documentId }, { parentDocumentId: documentId }],
      },
      order: [['version', 'DESC']],
    });

    const serialized = await this.serializeMany(children);
    const maxVersion = Math.max(...serialized.map((d) => d.version));

    return {
      documentId,
      versions: serialized.map((d) => ({
        id: d.id,
        version: d.version,
        uploadDate: d.uploadDate,
        uploadedBy: d.uploadedBy,
        uploaderName: d.uploaderName,
        size: d.fileSize,
        changes: d.metadata?.changes || 'Initial upload',
        isCurrentVersion: d.version === maxVersion,
      })),
    };
  }

  /**
   * Get aggregate document statistics.
   */
  async getDocumentStatistics(filters: {
    entityType?: string;
    entityId?: number;
    dateFrom?: Date;
    dateTo?: Date;
  } = {}) {
    const result = await this.searchDocuments(
      {
        entityType: filters.entityType,
        entityId: filters.entityId,
        uploadDateFrom: filters.dateFrom,
        uploadDateTo: filters.dateTo,
      },
      1000,
      0,
    );

    const stats = {
      total: result.total,
      byCategory: {} as Record<string, number>,
      byStatus: {} as Record<string, number>,
      byAccessLevel: {} as Record<string, number>,
      totalSize: 0,
      averageSize: 0,
      pendingApprovals: 0,
      recentUploads: 0,
    };

    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const doc of result.documents) {
      stats.byCategory[doc.category] = (stats.byCategory[doc.category] || 0) + 1;
      stats.byStatus[doc.status] = (stats.byStatus[doc.status] || 0) + 1;
      stats.byAccessLevel[doc.accessLevel] = (stats.byAccessLevel[doc.accessLevel] || 0) + 1;
      stats.totalSize += doc.fileSize;
      if (doc.status === 'pending') stats.pendingApprovals += 1;
      if (Date.parse(doc.uploadDate) >= sevenDaysAgo) stats.recentUploads += 1;
    }

    stats.averageSize = result.total > 0 ? Math.round(stats.totalSize / result.total) : 0;
    return stats;
  }
}

export default DocumentService;
