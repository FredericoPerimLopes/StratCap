import { Request, Response } from 'express';
import logger from '../../utils/logger';
import { getStorageFor } from './index';
import { contentDisposition, verifyDownloadToken } from './signing';
import { InvalidStorageKeyError, StorageObjectNotFoundError } from './types';

/**
 * GET /api/storage/download/:token — serves a local-driver object to whoever holds a valid,
 * unexpired token. Tokens are minted only after the caller passed the owning resource's
 * authorization check, so the link grants exactly that one object for a few minutes.
 */
export async function serveSignedLocalDownload(req: Request, res: Response): Promise<void> {
  const verdict = verifyDownloadToken(String(req.params.token || ''));
  if (!verdict.ok) {
    const status = verdict.reason === 'expired' ? 410 : 403;
    res.status(status).json({
      success: false,
      error: verdict.reason === 'expired' ? 'Download link has expired' : 'Invalid download link',
    });
    return;
  }
  const { k: key, f: filename, t: contentType } = verdict.payload;
  try {
    const stream = await getStorageFor('local').getStream(key);
    res.setHeader('Content-Type', contentType || 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(filename));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    stream.on('error', (err) => {
      logger.error(`Signed download stream failed: ${err.message}`);
      res.destroy(err);
    });
    stream.pipe(res);
  } catch (err) {
    if (err instanceof StorageObjectNotFoundError || err instanceof InvalidStorageKeyError) {
      res.status(404).json({ success: false, error: 'File not found' });
      return;
    }
    logger.error(`Signed download failed: ${(err as Error).message}`);
    res.status(500).json({ success: false, error: 'Download failed' });
  }
}
