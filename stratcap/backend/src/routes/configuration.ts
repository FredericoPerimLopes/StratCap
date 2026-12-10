import { NextFunction, Response, Router } from 'express';
import { AuthRequest } from '../middleware/auth';
import { requireRole } from '../middleware/access';
import { AppError } from '../middleware/errorHandler';
import settings from '../services/SettingsService';

// System settings (read by any signed-in user, changed by administrators) and the signed-in
// user's own preferences. Mounted at /api/configuration behind sign-in.
const router = Router();

const handle = (work: (req: AuthRequest, res: Response) => Promise<unknown>) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      res.status(200).json({ success: true, data: await work(req, res) });
    } catch (error) {
      next(error);
    }
  };

const valueOf = (body: any): unknown => {
  if (!body || body.value === undefined) {
    throw new AppError('value is required', 400);
  }
  return body.value;
};

router.get('/system', handle(() => settings.systemSettings()));
router.put('/system/:key', requireRole('admin'), handle((req, res) => {
  res.locals.audit = { entityType: 'system_setting', entityId: null, action: `set ${req.params.key}` };
  return settings.setSystemSetting(req.params.key, valueOf(req.body), req.user!.id);
}));

router.get('/preferences', handle((req) => settings.preferences(req.user!.id)));
router.put('/preferences', handle((req) => {
  const values = req.body?.values;
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new AppError('values must be an object of preference keys and their values', 400);
  }
  return settings.setPreferences(req.user!.id, values);
}));

export default router;
