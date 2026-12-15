import { Router } from 'express';
import Joi from 'joi';
import investorClassController from '../controllers/InvestorClassController';
import { authorize, protect } from '../middleware/auth';
import { validate, validateParams, validateQuery, schemas } from '../middleware/validation';

const router = Router();

router.use(protect);
const managers = authorize('admin', 'manager');

const fundIdParams = Joi.object({ fundId: Joi.number().integer().positive().required() });
const listQuery = Joi.object({ fundId: Joi.number().integer().positive() }).unknown(true);

router.post('/', managers, validate(schemas.createInvestorClass), investorClassController.create);
router.get('/', validateQuery(listQuery), investorClassController.getAll);
router.get('/fund/:fundId', validateParams(fundIdParams), investorClassController.getByFund);
router.get('/:id', validateParams(schemas.id), investorClassController.getById);
router.patch(
  '/:id',
  managers,
  validateParams(schemas.id),
  validate(schemas.updateInvestorClass),
  investorClassController.update
);
router.delete('/:id', managers, validateParams(schemas.id), investorClassController.delete);

export default router;
