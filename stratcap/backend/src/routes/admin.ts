import { NextFunction, Response, Router } from 'express';
import Joi from 'joi';
import { AuthRequest } from '../middleware/auth';
import { requireRole } from '../middleware/access';
import { strict, validateParams, schemas } from '../middleware/validation';
import users from '../services/UserAdminService';

// User administration. Mounted at /api/admin behind sign-in; every route needs the admin role.
const router = Router();
router.use(requireRole('admin'));

const role = Joi.string().valid('admin', 'manager', 'analyst', 'viewer');

const handle = (work: (req: AuthRequest) => Promise<unknown>) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const result = await work(req);
      res.status(200).json({ success: true, ...(typeof result === 'string' ? { message: result } : { data: result }) });
    } catch (error) {
      next(error);
    }
  };
const id = (req: AuthRequest) => Number(req.params.id);
const one = validateParams(schemas.id);

router.get('/users', handle(() => users.list()));
router.patch('/users/:id', one, strict(Joi.object({ role: role.required() })), handle((req) => users.setRole(id(req), req.user!, req.body.role)));
router.post('/users/:id/approve', one, strict(Joi.object({ role })), handle((req) => users.approve(id(req), req.user!, req.body.role)));
router.post('/users/:id/disable', one, handle((req) => users.disable(id(req), req.user!)));
router.post('/users/:id/enable', one, handle((req) => users.enable(id(req), req.user!)));
router.post('/users/:id/reset-password', one, handle((req) => users.sendPasswordReset(id(req))));
router.post('/users/:id/reset-two-step', one, handle((req) => users.resetTwoStep(id(req), req.user!)));

export default router;
