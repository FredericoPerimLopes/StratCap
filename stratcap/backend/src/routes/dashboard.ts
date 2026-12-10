import { NextFunction, Request, Response, Router } from 'express';
import Joi from 'joi';
import { validateQuery } from '../middleware/validation';
import { dashboardSummary } from '../services/DashboardService';

// The dashboard's figures for every fund and in total. Mounted at /api/dashboard behind sign-in.
const router = Router();

router.get('/summary', validateQuery(Joi.object({ asOf: Joi.date().iso() })), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const asOf = req.query.asOf ? String(req.query.asOf).slice(0, 10) : undefined;
    res.json({ success: true, data: await dashboardSummary(asOf) });
  } catch (error) {
    next(error);
  }
});

export default router;
