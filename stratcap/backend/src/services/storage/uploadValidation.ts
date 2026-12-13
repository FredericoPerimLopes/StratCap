import path from 'path';

/**
 * Upload validation: the client's MIME type and the file extension are hints only. A file is
 * accepted when its extension is on the allowlist AND its leading bytes are what that extension
 * claims. The content type stored and served is the one derived here, never the client's.
 */

export class UploadValidationError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
    this.name = 'UploadValidationError';
  }
}

type Family = 'pdf' | 'png' | 'jpeg' | 'tiff' | 'ooxml-word' | 'ooxml-sheet' | 'ole' | 'text';

const EXTENSIONS: Record<string, { mime: string; family: Family }> = {
  pdf: { mime: 'application/pdf', family: 'pdf' },
  png: { mime: 'image/png', family: 'png' },
  jpg: { mime: 'image/jpeg', family: 'jpeg' },
  jpeg: { mime: 'image/jpeg', family: 'jpeg' },
  tif: { mime: 'image/tiff', family: 'tiff' },
  tiff: { mime: 'image/tiff', family: 'tiff' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', family: 'ooxml-word' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', family: 'ooxml-sheet' },
  doc: { mime: 'application/msword', family: 'ole' },
  xls: { mime: 'application/vnd.ms-excel', family: 'ole' },
  txt: { mime: 'text/plain', family: 'text' },
  csv: { mime: 'text/csv', family: 'text' },
};

export const ALLOWED_UPLOAD_EXTENSIONS = Object.keys(EXTENSIONS);

export function maxUploadBytes(): number {
  const mb = Number(process.env.DOCUMENT_MAX_UPLOAD_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : 50) * 1024 * 1024;
}

const startsWith = (buf: Buffer, bytes: number[], offset = 0): boolean =>
  buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function isProbablyText(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 64 * 1024));
  if (sample.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(
      // A multi-byte character may be cut at the sample boundary; only check a full file strictly.
      sample.length === buf.length ? sample : sample.subarray(0, sample.length - 4),
    );
    return true;
  } catch {
    return false;
  }
}

/** Does the content match the family? OOXML is a ZIP whose entries name word/ or xl/ parts. */
function matchesFamily(buf: Buffer, family: Family): boolean {
  switch (family) {
    case 'pdf':
      return startsWith(buf, [0x25, 0x50, 0x44, 0x46, 0x2d]);
    case 'png':
      return startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'jpeg':
      return startsWith(buf, [0xff, 0xd8, 0xff]);
    case 'tiff':
      return startsWith(buf, [0x49, 0x49, 0x2a, 0x00]) || startsWith(buf, [0x4d, 0x4d, 0x00, 0x2a]);
    case 'ooxml-word':
      return startsWith(buf, ZIP) && buf.includes('[Content_Types].xml') && buf.includes('word/');
    case 'ooxml-sheet':
      return startsWith(buf, ZIP) && buf.includes('[Content_Types].xml') && buf.includes('xl/');
    case 'ole':
      return startsWith(buf, OLE);
    case 'text':
      return isProbablyText(buf);
    default:
      return false;
  }
}

/**
 * Display-safe file name: no directories, control characters, quotes or path tricks; keeps the
 * extension; at most 200 characters.
 */
export function sanitizeFilename(name: string | undefined | null, fallback = 'document'): string {
  const base = path.basename(String(name ?? '').replace(/\\/g, '/'));
  // eslint-disable-next-line no-control-regex
  let cleaned = base.normalize('NFC').replace(/[\x00-\x1f\x7f]/g, '').replace(/[^\p{L}\p{N} ._()-]/gu, '_');
  cleaned = cleaned.replace(/\s+/g, ' ').replace(/_+/g, '_').replace(/^[.\s_-]+/, '').trim();
  if (!cleaned) cleaned = fallback;
  if (cleaned.length > 200) {
    const ext = path.extname(cleaned).slice(0, 11);
    cleaned = cleaned.slice(0, 200 - ext.length) + ext;
  }
  return cleaned;
}

export interface ValidatedUpload {
  filename: string;
  extension: string;
  mimeType: string;
  size: number;
}

export function validateUpload(buffer: Buffer, originalName: string): ValidatedUpload {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new UploadValidationError('Uploaded file is empty');
  }
  const limit = maxUploadBytes();
  if (buffer.length > limit) {
    throw new UploadValidationError(`File size exceeds maximum allowed size of ${Math.round(limit / 1024 / 1024)}MB`, 413);
  }
  const filename = sanitizeFilename(originalName);
  const extension = path.extname(filename).slice(1).toLowerCase();
  const spec = EXTENSIONS[extension];
  if (!spec) {
    throw new UploadValidationError(
      `Unsupported file type${extension ? ` .${extension}` : ''}; allowed: ${ALLOWED_UPLOAD_EXTENSIONS.join(', ')}`,
      415,
    );
  }
  if (!matchesFamily(buffer, spec.family)) {
    throw new UploadValidationError(`File content does not match its .${extension} extension`, 415);
  }
  return { filename, extension, mimeType: spec.mime, size: buffer.length };
}
