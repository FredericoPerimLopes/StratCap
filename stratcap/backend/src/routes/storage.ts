import express from 'express';
import { param } from 'express-validator';
import { publicRoute } from '../middleware/routePolicy';
import { handleExpressValidator } from '../middleware/validation';
import { serveSignedLocalDownload } from '../services/storage/downloadHandler';

const router = express.Router();

/**
 * @route   GET /api/storage/download/:token
 * @desc    Download an object from the local storage driver with an HMAC-signed, expiring token
 * @access  Holder of a token minted by an authorized endpoint (no session needed)
 */
router.get(
  '/download/:token',
  publicRoute('the signed, expiring token is the credential'),
  [param('token').isString().isLength({ min: 10, max: 4096 }).matches(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)],
  handleExpressValidator,
  serveSignedLocalDownload,
);

export default router;
