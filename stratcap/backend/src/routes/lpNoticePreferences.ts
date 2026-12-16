import { NextFunction, Request, Response, Router } from 'express';
import { resolveScopedInvestorId } from '../controllers/LpPortalController';
import { AppError } from '../middleware/errorHandler';
import { callerScoped } from '../middleware/routePolicy';
import { getNoticePreferences, replaceNoticePreferences } from '../services/noticePreferences';
import { sendOk } from '../utils/respond';

/**
 * LP notice preferences, mounted at /api/lp-portal/notice-preferences behind `protect`. Scoping is
 * the LP portal's: an LP user manages its own investor; admin / manager act for any investor and
 * must name it with ?investorEntityId= when changing preferences.
 */
const router = Router();

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const scope = await resolveScopedInvestorId(req);
    if (scope.investorEntityId === null) throw new AppError('No investor entities exist', 404);
    sendOk(res, await getNoticePreferences(scope.investorEntityId));
  } catch (err) {
    next(err);
  }
});

const ownInvestor = callerScoped('resolveScopedInvestorId: an investor login changes its own investor only; staff need admin or manager');

router.put('/', ownInvestor, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const scope = await resolveScopedInvestorId(req);
    if (scope.privileged && !req.query.investorEntityId) {
      throw new AppError('investorEntityId is required when staff change an investor\'s preferences', 400);
    }
    if (scope.investorEntityId === null) throw new AppError('No investor entities exist', 404);
    const user = req.user;
    if (!user) throw new AppError('Not authorized to access this route', 401);
    const data = await replaceNoticePreferences(scope.investorEntityId, req.body, { id: Number(user.id), email: user.email });
    sendOk(res, data);
  } catch (err) {
    next(err);
  }
});

export default router;
