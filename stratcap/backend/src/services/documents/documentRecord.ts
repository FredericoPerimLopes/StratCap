import DocumentModel from '../../models/Document';

export interface Document {
  id: string;
  name: string;
  originalName: string;
  type: string;
  category: 'kyc' | 'aml' | 'legal' | 'closing' | 'transfer' | 'compliance' | 'financial' | 'other';
  size: number;
  mimeType: string;
  uploadDate: Date;
  uploadedBy: number;
  entityType: 'fund' | 'investor' | 'commitment' | 'closing' | 'transfer' | 'transaction';
  entityId: number;
  status: 'pending' | 'processing' | 'approved' | 'rejected' | 'archived';
  version: number;
  parentDocumentId?: string;

  // File storage information
  storageProvider: 'local' | 'aws_s3' | 'azure_blob' | 'google_cloud';
  /** Legacy rows: absolute path on the API host. New rows: "<driver>:<key>" (informational). */
  storagePath: string;
  /** Object key in the storage driver; absent on rows written before object storage. */
  storageKey?: string;
  storageDriver?: 'local' | 's3';
  storageMetadata?: Record<string, any>;

  // Security and access
  accessLevel: 'public' | 'internal' | 'confidential' | 'restricted';
  encryptionKey?: string;
  checksum: string;

  // Workflow and approval
  requiresApproval: boolean;
  approvalWorkflow?: {
    steps: Array<{
      stepNumber: number;
      approverRole: string;
      approvedBy?: number;
      approvedAt?: Date;
      status: 'pending' | 'approved' | 'rejected';
      comments?: string;
    }>;
    currentStep: number;
    finalStatus?: 'approved' | 'rejected';
  };

  // Compliance and retention
  retentionPeriod?: number; // days
  expiryDate?: Date;
  complianceFlags?: string[];
  auditTrail: Array<{
    action: string;
    performedBy: number;
    timestamp: Date;
    details?: Record<string, any>;
  }>;

  // OCR and content analysis
  extractedText?: string;
  extractedData?: Record<string, any>;
  contentAnalysis?: {
    documentType: string;
    confidence: number;
    keyFields: Record<string, any>;
    validationErrors?: string[];
  };

  tags?: string[];
  notes?: string;
  metadata?: Record<string, any>;
}

export function mapModelToDocument(row: DocumentModel): Document {
  const rawMeta = (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<string, any>;
  const {
    type,
    storageProvider,
    storageMetadata,
    checksum,
    approvalWorkflow,
    auditTrail,
    extractedText,
    extractedData,
    contentAnalysis,
    notes,
    userMetadata,
    uploadDate: storedUploadDate,
    ...restMeta
  } = rawMeta;

  const uploadDate = row.createdAt
    ? new Date(row.createdAt)
    : storedUploadDate
      ? new Date(storedUploadDate)
      : new Date();
  const ext = typeof type === 'string' && type
    ? type
    : (row.originalName || row.fileName || '').split('.').pop()?.toLowerCase() || '';
  const storageDriver = row.storageDriver === 's3' || row.storageDriver === 'local' ? row.storageDriver : undefined;

  return {
    id: row.id,
    name: row.fileName,
    originalName: row.originalName,
    type: ext,
    category: row.category,
    size: Number(row.fileSize || 0),
    mimeType: row.mimeType,
    uploadDate,
    uploadedBy: Number(row.uploadedBy),
    entityType: row.entityType,
    entityId: Number(row.entityId),
    status: row.status,
    version: Number(row.version || 1),
    parentDocumentId: row.parentDocumentId || undefined,
    storageProvider: storageDriver === 's3' ? 'aws_s3' : storageProvider || 'local',
    storagePath: row.storagePath || '',
    storageKey: row.storageKey || undefined,
    storageDriver,
    storageMetadata: storageMetadata || undefined,
    accessLevel: row.accessLevel,
    checksum: checksum || '',
    requiresApproval: Boolean(row.requiresApproval),
    approvalWorkflow: approvalWorkflow || undefined,
    auditTrail: Array.isArray(auditTrail) ? auditTrail : [],
    extractedText: extractedText || undefined,
    extractedData: extractedData || undefined,
    contentAnalysis: contentAnalysis || undefined,
    tags: Array.isArray(row.tags) ? row.tags : [],
    notes: notes || undefined,
    metadata: userMetadata !== undefined ? userMetadata : restMeta,
  };
}

/** Upsert a Document into the "Documents" table; workflow, audit trail and extras live in metadata. */
export async function saveDocumentRecord(document: Document): Promise<void> {
  const steps = document.approvalWorkflow?.steps || [];
  const lastDecidedStep = [...steps].reverse().find(s => s.approvedBy);
  const rejectedStep = [...steps].reverse().find(s => s.status === 'rejected');

  const packedMetadata: Record<string, any> = {
    type: document.type,
    storageProvider: document.storageProvider,
    storageMetadata: document.storageMetadata,
    checksum: document.checksum,
    approvalWorkflow: document.approvalWorkflow,
    auditTrail: document.auditTrail,
    extractedText: document.extractedText,
    extractedData: document.extractedData,
    contentAnalysis: document.contentAnalysis,
    notes: document.notes,
    uploadDate: document.uploadDate instanceof Date ? document.uploadDate.toISOString() : document.uploadDate,
    userMetadata: document.metadata || {},
  };

  const payload = {
    fileName: document.name,
    originalName: document.originalName,
    category: document.category,
    entityType: document.entityType,
    entityId: document.entityId,
    fileSize: document.size,
    mimeType: document.mimeType,
    storagePath: document.storagePath,
    storageDriver: document.storageDriver,
    storageKey: document.storageKey,
    accessLevel: document.accessLevel,
    uploadedBy: document.uploadedBy,
    status: document.status,
    version: document.version,
    parentDocumentId: document.parentDocumentId,
    requiresApproval: document.requiresApproval,
    approvedBy: lastDecidedStep?.approvedBy,
    approvedAt: lastDecidedStep?.approvedAt ? new Date(lastDecidedStep.approvedAt) : undefined,
    rejectionReason: rejectedStep?.comments,
    tags: document.tags || [],
    metadata: packedMetadata,
  };

  const existing = await DocumentModel.findByPk(document.id);
  if (existing) {
    await existing.update(payload);
  } else {
    const created = await DocumentModel.create({
      id: document.id,
      ...payload,
    });
    if (created.version !== document.version) {
      await created.update({ version: document.version });
    }
  }
}
