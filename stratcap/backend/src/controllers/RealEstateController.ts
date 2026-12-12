import { NextFunction, Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { assertFundFamilyAccess, getAccessibleFundFamilyIds } from '../middleware/tenantScope';
import Fund from '../models/Fund';
import PropertyDebt from '../models/PropertyDebt';
import RealEstateProperty from '../models/RealEstateProperty';
import realEstateService from '../services/RealEstateService';

const parseId = (value: unknown, field: string): number => {
  const n = Number(value);
  if (value === undefined || value === null || value === '' || !Number.isInteger(n) || n <= 0) {
    throw new AppError(`${field} must be a positive integer`, 400);
  }
  return n;
};

/** Tenant check: the caller must be allowed into the fund's fund family. */
const assertFundAccess = async (req: AuthRequest, fundId: number): Promise<void> => {
  const fund = await Fund.findByPk(fundId, { attributes: ['id', 'fundFamilyId'] });
  if (!fund) throw new AppError('Fund not found', 404);
  await assertFundFamilyAccess(req.user, fund.fundFamilyId);
};

const assertPropertyAccess = async (req: AuthRequest, propertyId: number): Promise<RealEstateProperty> => {
  const property = await RealEstateProperty.findByPk(propertyId, { attributes: ['id', 'fundId'] });
  if (!property) throw new AppError('Property not found', 404);
  await assertFundAccess(req, property.fundId);
  return property;
};

export class RealEstateController {
  /** GET /properties?fundId= */
  listProperties = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = req.query.fundId !== undefined && req.query.fundId !== '' ? parseId(req.query.fundId, 'fundId') : undefined;
      let fundIds: number[] | null = null;
      if (fundId !== undefined) {
        await assertFundAccess(req, fundId);
      } else {
        const familyIds = await getAccessibleFundFamilyIds(req.user);
        if (familyIds !== null) {
          const funds = familyIds.length ? await Fund.findAll({ attributes: ['id'], where: { fundFamilyId: familyIds } }) : [];
          fundIds = funds.map((f) => f.id);
        }
      }
      const properties = await realEstateService.listProperties(fundId, { fundIds });
      res.status(200).json({ success: true, data: properties, count: properties.length });
    } catch (error) {
      next(error);
    }
  };

  /** GET /properties/:id */
  getProperty = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parseId(req.params.id, 'id');
      await assertPropertyAccess(req, id);
      const property = await realEstateService.getPropertyById(id);
      res.status(200).json({ success: true, data: property });
    } catch (error) {
      next(error);
    }
  };

  /** POST /properties */
  createProperty = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = parseId(req.body?.fundId, 'fundId');
      await assertFundAccess(req, fundId);
      const property = await realEstateService.createProperty(req.body);
      res.status(201).json({ success: true, data: property });
    } catch (error) {
      next(error);
    }
  };

  /** PATCH /properties/:id */
  updateProperty = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parseId(req.params.id, 'id');
      await assertPropertyAccess(req, id);
      const property = await realEstateService.updateProperty(id, req.body ?? {});
      res.status(200).json({ success: true, data: property });
    } catch (error) {
      next(error);
    }
  };

  /** DELETE /properties/:id */
  deleteProperty = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parseId(req.params.id, 'id');
      await assertPropertyAccess(req, id);
      const result = await realEstateService.deleteProperty(id);
      res.status(200).json({ success: true, data: result, message: 'Property deleted successfully' });
    } catch (error) {
      next(error);
    }
  };

  /** GET /properties/:id/debt */
  listDebt = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parseId(req.params.id, 'id');
      await assertPropertyAccess(req, id);
      const debts = await realEstateService.listDebtByProperty(id);
      res.status(200).json({ success: true, data: debts, count: debts.length });
    } catch (error) {
      next(error);
    }
  };

  /** POST /properties/:id/debt */
  createDebt = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parseId(req.params.id, 'id');
      await assertPropertyAccess(req, id);
      const result = await realEstateService.createPropertyDebt(id, req.body ?? {});
      res.status(201).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  };

  /** POST /debt/:debtId/draw */
  drawDebt = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const debtId = parseId(req.params.debtId, 'debtId');
      const debt = await PropertyDebt.findByPk(debtId, { attributes: ['id', 'fundId'] });
      if (!debt) throw new AppError('Debt not found', 404);
      await assertFundAccess(req, debt.fundId);
      const result = await realEstateService.drawConstructionDebt(debtId, req.body ?? {}, { userId: req.user?.id });
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  };

  /** POST /funds/:fundId/distributions */
  createDistribution = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = parseId(req.params.fundId, 'fundId');
      await assertFundAccess(req, fundId);
      const body = req.body ?? {};
      const result = await realEstateService.createRealEstateDistribution(fundId, {
        ...body,
        createdBy: body.createdBy ?? req.user?.id,
      });
      res.status(201).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  };

  /** GET /funds/:fundId/summary */
  getFundSummary = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = parseId(req.params.fundId, 'fundId');
      await assertFundAccess(req, fundId);
      const summary = await realEstateService.getFundRealEstateSummary(fundId);
      res.status(200).json({ success: true, data: summary });
    } catch (error) {
      next(error);
    }
  };

  /** POST /fees/calculate */
  calculateFee = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body ?? {};
      if (body.propertyId !== undefined && body.propertyId !== null && body.propertyId !== '') {
        await assertPropertyAccess(req, parseId(body.propertyId, 'propertyId'));
      }
      if (body.fundId !== undefined && body.fundId !== null && body.fundId !== '') {
        await assertFundAccess(req, parseId(body.fundId, 'fundId'));
      }
      const result = await realEstateService.calculateRealEstateFee(body);
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  };

  /** POST /promote-waterfall/calculate */
  calculatePromoteWaterfall = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body ?? {};
      if (body.fundId !== undefined && body.fundId !== null && body.fundId !== '') {
        await assertFundAccess(req, parseId(body.fundId, 'fundId'));
      }
      const result = await realEstateService.calculatePromoteWaterfall(body);
      res.status(200).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  };
}

export const realEstateController = new RealEstateController();
export default realEstateController;
