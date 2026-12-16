import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import { AppError, statusOf } from '../middleware/errorHandler';
import hedgeFundService from '../services/HedgeFundService';
import { sendError, sendOk } from '../utils/respond';

const parsePositiveInt = (value: unknown, field: string): number => {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new AppError(`Invalid ${field}`, 400);
  return n;
};

const optionalPositiveInt = (value: unknown, field: string): number | undefined =>
  value === undefined || value === '' ? undefined : parsePositiveInt(value, field);

const sendCaught = (res: Response, error: unknown, fallback: string): void => {
  const name = (error as any)?.name;
  if (name === 'SequelizeUniqueConstraintError') {
    sendError(res, 409, 'A record with these keys already exists');
    return;
  }
  if (name === 'SequelizeValidationError' || name === 'SequelizeDatabaseError' || name === 'SequelizeForeignKeyConstraintError') {
    sendError(res, 400, (error as Error).message);
    return;
  }
  const status = statusOf(error, 500);
  sendError(res, status, error instanceof AppError || status !== 500 ? (error as Error).message : fallback);
};

export class HedgeFundController {
  /** GET /funds/:fundId/share-classes */
  listShareClasses = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = parsePositiveInt(req.params.fundId, 'fund id');
      const data = await hedgeFundService.listShareClasses(fundId);
      sendOk(res, data);
    } catch (error) {
      sendCaught(res, error, 'Failed to fetch share classes');
    }
  };

  /** POST /funds/:fundId/share-classes */
  createShareClass = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = parsePositiveInt(req.params.fundId, 'fund id');
      const data = await hedgeFundService.createShareClass(fundId, req.body || {});
      sendOk(res, data, { status: 201 });
    } catch (error) {
      sendCaught(res, error, 'Failed to create share class');
    }
  };

  /** PATCH /share-classes/:id */
  updateShareClass = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const id = parsePositiveInt(req.params.id, 'share class id');
      const data = await hedgeFundService.updateShareClass(id, req.body || {});
      sendOk(res, data);
    } catch (error) {
      sendCaught(res, error, 'Failed to update share class');
    }
  };

  /** GET /funds/:fundId/nav?shareClassId= */
  listNavValuations = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = parsePositiveInt(req.params.fundId, 'fund id');
      const shareClassId = optionalPositiveInt(req.query.shareClassId, 'shareClassId');
      const data = await hedgeFundService.listNavValuations(fundId, shareClassId);
      sendOk(res, data);
    } catch (error) {
      sendCaught(res, error, 'Failed to fetch NAV valuations');
    }
  };

  /** POST /funds/:fundId/nav/strike */
  strikeNav = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = parsePositiveInt(req.params.fundId, 'fund id');
      const data = await hedgeFundService.strikeNav(fundId, req.body || {});
      sendOk(res, data, { status: 201 });
    } catch (error) {
      sendCaught(res, error, 'Failed to strike NAV');
    }
  };

  /** GET /funds/:fundId/orders?shareClassId=&investorEntityId=&orderType=&status= */
  listOrders = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = parsePositiveInt(req.params.fundId, 'fund id');
      const data = await hedgeFundService.listOrders(fundId, req.query as Record<string, any>);
      sendOk(res, data);
    } catch (error) {
      sendCaught(res, error, 'Failed to fetch orders');
    }
  };

  /** POST /funds/:fundId/orders */
  submitOrder = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = parsePositiveInt(req.params.fundId, 'fund id');
      const data = await hedgeFundService.submitOrder(fundId, req.body || {}, { userId: req.user?.id });
      sendOk(res, data, { status: 201 });
    } catch (error) {
      sendCaught(res, error, 'Failed to submit order');
    }
  };

  /** POST /funds/:fundId/orders/process-batch */
  processRedemptionBatch = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = parsePositiveInt(req.params.fundId, 'fund id');
      const body = req.body || {};
      const data = await hedgeFundService.processRedemptionBatch(fundId, {
        shareClassId: body.shareClassId,
        settlementDate: body.settlementDate,
        requestDate: body.requestDate,
        requests: body.requests,
      }, { userId: req.user?.id });
      sendOk(res, data, { status: 201 });
    } catch (error) {
      sendCaught(res, error, 'Failed to process redemption batch');
    }
  };

  /** POST /funds/:fundId/series/roll-up */
  rollUpSeries = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = parsePositiveInt(req.params.fundId, 'fund id');
      const body = req.body || {};
      const data = await hedgeFundService.rollUpSeries(fundId, {
        shareClassId: body.shareClassId,
        asOfDate: body.asOfDate,
        navPerShare: body.navPerShare,
      });
      sendOk(res, data);
    } catch (error) {
      sendCaught(res, error, 'Failed to roll up series');
    }
  };

  /** GET /funds/:fundId/high-water-marks?shareClassId= */
  listHighWaterMarks = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = parsePositiveInt(req.params.fundId, 'fund id');
      const shareClassId = optionalPositiveInt(req.query.shareClassId, 'shareClassId');
      const data = await hedgeFundService.listHighWaterMarks(fundId, shareClassId);
      sendOk(res, data);
    } catch (error) {
      sendCaught(res, error, 'Failed to fetch high-water marks');
    }
  };

  /** POST /funds/:fundId/crystallize */
  crystallize = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = parsePositiveInt(req.params.fundId, 'fund id');
      const body = req.body || {};
      const data = await hedgeFundService.crystallizePerformanceFees(fundId, {
        shareClassId: body.shareClassId,
        crystallizationDate: body.crystallizationDate,
        navPerShare: body.navPerShare,
      }, { userId: req.user?.id });
      sendOk(res, data);
    } catch (error) {
      sendCaught(res, error, 'Failed to crystallize performance fees');
    }
  };

  /** GET /funds/:fundId/analytics?shareClassId= */
  getAnalytics = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = parsePositiveInt(req.params.fundId, 'fund id');
      const shareClassId = optionalPositiveInt(req.query.shareClassId, 'shareClassId');
      const data = await hedgeFundService.getFundAnalytics(fundId, shareClassId);
      sendOk(res, data);
    } catch (error) {
      sendCaught(res, error, 'Failed to compute hedge fund analytics');
    }
  };
}

export default new HedgeFundController();
