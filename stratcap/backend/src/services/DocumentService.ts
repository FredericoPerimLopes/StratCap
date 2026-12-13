import crypto from 'crypto';
import { promises as fsPromises, createReadStream } from 'fs';
import { Readable } from 'stream';
import { Op } from 'sequelize';
import DocumentModel from '../models/Document';
import User from '../models/User';
import Commitment from '../models/Commitment';
import logger from '../utils/logger';
import {
  generateDocumentKey,
  getStorage,
  getStorageFor,
  signedUrlTtlSeconds,
  StorageObjectNotFoundError,
} from './storage';
import { validateUpload } from './storage/uploadValidation';
import { Document, mapModelToDocument, saveDocumentRecord } from './documents/documentRecord';

export type { Document } from './documents/documentRecord';

export interface DocumentUploadRequest {
  file: Buffer;
  name: string;
  category: Document['category'];
  entityType: Document['entityType'];
  entityId: number;
  uploadedBy: number;
  accessLevel?: Document['accessLevel'];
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
  textSearch?: string;
}

export interface DocumentApprovalRequest {
  documentId: string;
  approvedBy: number;
  decision: 'approve' | 'reject';
  comments?: string;
}

export interface DocumentVersionInfo {
  documentId: string;
  versions: Array<{
    version: number;
    uploadDate: Date;
    uploadedBy: number;
    size: number;
    changes: string;
    isCurrentVersion: boolean;
  }>;
}

export interface DocumentDownloadLink {
  url: string;
  expiresAt: Date;
  filename: string;
  mimeType: string;
  size: number;
}

const PRIVILEGED_ROLES = ['admin', 'manager'];

class DocumentService {
  /**
   * Upload a new document. The bytes are validated (size, allowlist, magic bytes) and written to
   * object storage under a server-generated key; the client's file name is kept only for display.
   */
  async uploadDocument(request: DocumentUploadRequest): Promise<Document> {
    const upload = validateUpload(request.file, request.name);
    const documentId = crypto.randomUUID();
    const stored = await this.storeContent(request.file, upload.extension, upload.mimeType);

    const document: Document = {
      id: documentId,
      name: upload.filename,
      originalName: upload.filename,
      type: upload.extension,
      category: request.category,
      size: upload.size,
      mimeType: upload.mimeType,
      uploadDate: new Date(),
      uploadedBy: request.uploadedBy,
      entityType: request.entityType,
      entityId: request.entityId,
      status: request.requiresApproval ? 'pending' : 'approved',
      version: 1,
      storageProvider: stored.driver === 's3' ? 'aws_s3' : 'local',
      storagePath: `${stored.driver}:${stored.key}`,
      storageDriver: stored.driver,
      storageKey: stored.key,
      storageMetadata: { storageProvider: stored.driver, storedAt: new Date() },
      accessLevel: request.accessLevel || 'internal',
      checksum: stored.checksum,
      requiresApproval: request.requiresApproval || false,
      auditTrail: [{
        action: 'document_uploaded',
        performedBy: request.uploadedBy,
        timestamp: new Date(),
        details: { originalName: upload.filename, size: upload.size, category: request.category },
      }],
      tags: request.tags || [],
      notes: request.notes,
      metadata: request.metadata || {},
    };

    if (request.requiresApproval) {
      document.approvalWorkflow = this.createApprovalWorkflow(document);
    }

    try {
      await this.saveDocumentMetadata(document);
    } catch (err) {
      await getStorageFor(stored.driver).delete(stored.key).catch(() => undefined);
      throw err;
    }
    return document;
  }

  async getDocument(documentId: string, userId?: number): Promise<Document | null> {
    const document = await this.loadDocumentMetadata(documentId);
    if (!document) {
      return null;
    }
    if (userId && !await this.checkDocumentAccess(document, userId)) {
      throw new Error('Access denied');
    }
    return document;
  }

  /** Whole file in memory (small files, tests). The HTTP endpoint streams via openDocumentStream. */
  async downloadDocument(documentId: string, userId: number): Promise<{ content: Buffer; document: Document }> {
    const document = await this.requireReadable(documentId, userId);
    const content = document.storageKey
      ? await getStorageFor(document.storageDriver).getBuffer(document.storageKey)
      : await fsPromises.readFile(document.storagePath);
    this.logDocumentAccess(documentId, userId, 'download');
    return { content, document };
  }

  async openDocumentStream(documentId: string, userId: number): Promise<{ stream: Readable; document: Document }> {
    const document = await this.requireReadable(documentId, userId);
    let stream: Readable;
    if (document.storageKey) {
      stream = await getStorageFor(document.storageDriver).getStream(document.storageKey);
    } else {
      // Rows written before object storage hold an absolute path on the API host.
      if (!document.storagePath) throw new StorageObjectNotFoundError(documentId);
      try {
        await fsPromises.access(document.storagePath);
      } catch {
        throw new StorageObjectNotFoundError(documentId);
      }
      stream = createReadStream(document.storagePath);
    }
    this.logDocumentAccess(documentId, userId, 'download');
    return { stream, document };
  }

  /**
   * Short-lived signed URL for one document, minted only after the same access check as a
   * download. A legacy row (local path only) is first copied into object storage.
   */
  async getDownloadLink(documentId: string, userId: number): Promise<DocumentDownloadLink> {
    let document = await this.requireReadable(documentId, userId);
    if (!document.storageKey) {
      document = await this.migrateLegacyFile(document);
    }
    const signed = await getStorageFor(document.storageDriver).getSignedDownloadUrl(document.storageKey!, {
      expiresInSeconds: signedUrlTtlSeconds(),
      downloadFilename: document.originalName,
      contentType: document.mimeType,
    });
    this.logDocumentAccess(documentId, userId, 'signed_url');
    return { url: signed.url, expiresAt: signed.expiresAt, filename: document.originalName, mimeType: document.mimeType, size: document.size };
  }

  async updateDocumentVersion(
    documentId: string,
    file: Buffer,
    updatedBy: number,
    changes: string
  ): Promise<Document> {
    const existingDocument = await this.getDocument(documentId);
    if (!existingDocument) {
      throw new Error('Document not found');
    }

    // The new version must be the same kind of file as the original name says.
    const upload = validateUpload(file, existingDocument.name);
    const stored = await this.storeContent(file, upload.extension, upload.mimeType);
    const newVersion = existingDocument.version + 1;

    const updatedDocument: Document = {
      ...existingDocument,
      id: crypto.randomUUID(),
      version: newVersion,
      size: upload.size,
      mimeType: upload.mimeType,
      uploadDate: new Date(),
      uploadedBy: updatedBy,
      storageProvider: stored.driver === 's3' ? 'aws_s3' : 'local',
      storagePath: `${stored.driver}:${stored.key}`,
      storageDriver: stored.driver,
      storageKey: stored.key,
      checksum: stored.checksum,
      status: existingDocument.requiresApproval ? 'pending' : 'approved',
      parentDocumentId: documentId,
      auditTrail: [
        ...existingDocument.auditTrail,
        {
          action: 'document_version_updated',
          performedBy: updatedBy,
          timestamp: new Date(),
          details: { newVersion, changes, size: upload.size },
        },
      ],
    };

    await this.saveDocumentMetadata(updatedDocument);
    return updatedDocument;
  }

  async approveDocument(request: DocumentApprovalRequest): Promise<Document> {
    const document = await this.getDocument(request.documentId);
    if (!document) {
      throw new Error('Document not found');
    }
    if (!document.requiresApproval && document.status !== 'pending') {
      throw new Error('Document does not require approval');
    }

    const workflow = document.approvalWorkflow ?? this.createApprovalWorkflow(document);
    if (!workflow) {
      throw new Error('No approval workflow found');
    }
    const currentStep = workflow.currentStep;
    const stepIndex = workflow.steps.findIndex(s => s.stepNumber === currentStep);
    if (stepIndex === -1) {
      throw new Error('Invalid workflow step');
    }

    workflow.steps[stepIndex] = {
      ...workflow.steps[stepIndex],
      approvedBy: request.approvedBy,
      approvedAt: new Date(),
      status: request.decision === 'approve' ? 'approved' : 'rejected',
      comments: request.comments,
    };

    if (request.decision === 'reject') {
      workflow.finalStatus = 'rejected';
      document.status = 'rejected';
    } else if (currentStep === workflow.steps.length) {
      workflow.finalStatus = 'approved';
      document.status = 'approved';
    } else {
      workflow.currentStep = currentStep + 1;
    }

    document.approvalWorkflow = workflow;
    document.auditTrail.push({
      action: request.decision === 'approve' ? 'document_approved' : 'document_rejected',
      performedBy: request.approvedBy,
      timestamp: new Date(),
      details: { step: currentStep, comments: request.comments },
    });

    await this.saveDocumentMetadata(document);
    return document;
  }

  /**
   * Search documents. With `viewerId`, results are limited to what that user may read (an LP
   * user linked to an investor only sees its own investor's and committed funds' documents).
   */
  async searchDocuments(
    filters: DocumentSearchFilters,
    limit: number = 50,
    offset: number = 0,
    viewerId?: number
  ): Promise<{ documents: Document[]; total: number }> {
    let filtered = await this.getAllDocuments();

    if (filters.category) filtered = filtered.filter(d => d.category === filters.category);
    if (filters.entityType) filtered = filtered.filter(d => d.entityType === filters.entityType);
    if (filters.entityId) filtered = filtered.filter(d => d.entityId === filters.entityId);
    if (filters.status) filtered = filtered.filter(d => d.status === filters.status);
    if (filters.uploadedBy) filtered = filtered.filter(d => d.uploadedBy === filters.uploadedBy);
    if (filters.tags && filters.tags.length > 0) {
      filtered = filtered.filter(d => filters.tags!.some(tag => d.tags?.includes(tag)));
    }
    if (filters.textSearch) {
      const searchTerm = filters.textSearch.toLowerCase();
      filtered = filtered.filter(d =>
        d.name.toLowerCase().includes(searchTerm) ||
        d.extractedText?.toLowerCase().includes(searchTerm) ||
        d.notes?.toLowerCase().includes(searchTerm)
      );
    }
    if (filters.uploadDateFrom) filtered = filtered.filter(d => d.uploadDate >= filters.uploadDateFrom!);
    if (filters.uploadDateTo) filtered = filtered.filter(d => d.uploadDate <= filters.uploadDateTo!);

    if (viewerId) {
      const viewer = await this.loadViewer(viewerId);
      filtered = filtered.filter(d => this.viewerMayRead(d, viewer));
    }

    filtered.sort((a, b) => b.uploadDate.getTime() - a.uploadDate.getTime());
    return { documents: filtered.slice(offset, offset + limit), total: filtered.length };
  }

  /** Soft delete (archive). The stored object is kept for retention. */
  async deleteDocument(documentId: string, deletedBy: number, reason?: string): Promise<void> {
    const document = await this.getDocument(documentId);
    if (!document) {
      throw new Error('Document not found');
    }
    if (!await this.checkDocumentDeletePermission(document, deletedBy)) {
      throw new Error('Permission denied');
    }

    document.status = 'archived';
    document.auditTrail.push({
      action: 'document_deleted',
      performedBy: deletedBy,
      timestamp: new Date(),
      details: { reason },
    });
    await this.saveDocumentMetadata(document);
  }

  async getDocumentVersions(documentId: string): Promise<DocumentVersionInfo> {
    const documents = await this.getDocumentHistory(documentId);
    const latest = Math.max(...documents.map(d => d.version));
    const versions = documents.map(doc => ({
      version: doc.version,
      uploadDate: doc.uploadDate,
      uploadedBy: doc.uploadedBy,
      size: doc.size,
      changes: doc.metadata?.changes || 'No changes specified',
      isCurrentVersion: doc.version === latest,
    }));
    return { documentId, versions: versions.sort((a, b) => b.version - a.version) };
  }

  private async storeContent(content: Buffer, extension: string, mimeType: string) {
    const storage = getStorage();
    const key = generateDocumentKey(extension);
    const info = await storage.put(key, content, { contentType: mimeType });
    return {
      driver: storage.name,
      key,
      checksum: info.checksum || crypto.createHash('sha256').update(content).digest('hex'),
    };
  }

  private async migrateLegacyFile(document: Document): Promise<Document> {
    let content: Buffer;
    try {
      content = await fsPromises.readFile(document.storagePath);
    } catch {
      throw new StorageObjectNotFoundError(document.id);
    }
    const ext = document.type || document.originalName.split('.').pop() || 'bin';
    const stored = await this.storeContent(content, ext, document.mimeType);
    const migrated: Document = {
      ...document,
      storageDriver: stored.driver,
      storageKey: stored.key,
      storageMetadata: { ...(document.storageMetadata || {}), migratedFrom: 'legacy_path', migratedAt: new Date() },
    };
    await DocumentModel.update(
      { storageDriver: stored.driver, storageKey: stored.key },
      { where: { id: document.id } },
    );
    logger.info(`Document ${document.id} copied from legacy local path into ${stored.driver} storage`);
    return migrated;
  }

  private async requireReadable(documentId: string, userId: number): Promise<Document> {
    const document = await this.getDocument(documentId, userId);
    if (!document) {
      throw new Error('Document not found');
    }
    return document;
  }

  private createApprovalWorkflow(document: Document): Document['approvalWorkflow'] {
    const steps = [];
    if (document.category === 'legal' || document.accessLevel === 'restricted') {
      steps.push({ stepNumber: 1, approverRole: 'legal_counsel', status: 'pending' as const });
    }
    steps.push({ stepNumber: steps.length + 1, approverRole: 'fund_manager', status: 'pending' as const });
    return { steps, currentStep: 1 };
  }

  private async loadViewer(userId: number) {
    const user = await User.findByPk(userId, { attributes: ['id', 'role', 'investorEntityId'] });
    if (!user) return null;
    const role = user.role;
    const investorEntityId = user.investorEntityId ? Number(user.investorEntityId) : null;
    let fundIds = new Set<number>();
    if (investorEntityId && !PRIVILEGED_ROLES.includes(role)) {
      const rows = await Commitment.findAll({
        where: { investorEntityId, status: { [Op.ne]: 'pending' } },
        attributes: ['fundId'],
      });
      fundIds = new Set(rows.map(r => Number(r.fundId)));
    }
    return { id: Number(user.id), role, investorEntityId, fundIds };
  }

  /**
   * Base rule (unchanged): public / internal documents, the uploader, or admin / manager.
   * LP users (linked to an investor entity) are further limited to the LP-portal scope: their
   * investor's documents and their committed funds' documents, never internal or rejected ones.
   */
  private viewerMayRead(
    document: Document,
    viewer: Awaited<ReturnType<DocumentService['loadViewer']>>
  ): boolean {
    if (!viewer) return false;
    if (document.uploadedBy === viewer.id) return true;
    if (PRIVILEGED_ROLES.includes(viewer.role)) return true;
    if (!['public', 'internal'].includes(document.accessLevel)) return false;
    if (!viewer.investorEntityId) return true;
    if (document.accessLevel === 'internal' || document.status === 'rejected') return false;
    if (document.entityType === 'investor') return Number(document.entityId) === viewer.investorEntityId;
    if (document.entityType === 'fund') return viewer.fundIds.has(Number(document.entityId));
    return false;
  }

  private async checkDocumentAccess(document: Document, userId: number): Promise<boolean> {
    if (document.uploadedBy === userId) {
      return true;
    }
    return this.viewerMayRead(document, await this.loadViewer(userId));
  }

  private async checkDocumentDeletePermission(document: Document, userId: number): Promise<boolean> {
    if (document.uploadedBy === userId) {
      return true;
    }
    const user = await User.findByPk(userId, { attributes: ['id', 'role'] });
    return Boolean(user && (user.role === 'admin' || user.role === 'manager'));
  }

  private logDocumentAccess(documentId: string, userId: number, action: string): void {
    logger.info(`Document ${documentId} accessed by user ${userId} - action: ${action}`);
  }

  private async saveDocumentMetadata(document: Document): Promise<void> {
    await saveDocumentRecord(document);
  }

  private async loadDocumentMetadata(documentId: string): Promise<Document | null> {
    const row = await DocumentModel.findByPk(documentId);
    return row ? mapModelToDocument(row) : null;
  }

  private async getAllDocuments(): Promise<Document[]> {
    const rows = await DocumentModel.findAll({ order: [['createdAt', 'DESC']] });
    return rows.map(row => mapModelToDocument(row));
  }

  private async getDocumentHistory(documentId: string): Promise<Document[]> {
    const target = await DocumentModel.findByPk(documentId);
    const rootId = target?.parentDocumentId || documentId;
    const rows = await DocumentModel.findAll({
      where: { [Op.or]: [{ id: rootId }, { parentDocumentId: rootId }] },
      order: [['version', 'DESC']],
    });
    return rows.map(row => mapModelToDocument(row));
  }
}

export default DocumentService;
