import { Router } from 'express';
import commitmentController from '../controllers/CommitmentController';
import { authorize } from '../middleware/auth';
import { validate, validateParams, validateQuery, schemas } from '../middleware/validation';
import Joi from 'joi';

const router = Router();
const staff = authorize('admin', 'manager', 'analyst');
const managers = authorize('admin', 'manager');

// Static paths come before '/:id' so they are not captured as an ID.
router.get('/attention', commitmentController.getCommitmentsRequiringAttention);
router.get('/workflow/steps', commitmentController.getCommitmentWorkflowSteps);

// Commitment CRUD operations
router.post('/', staff, validate(schemas.createCommitment), commitmentController.createCommitment);
router.get('/', validateQuery(schemas.pagination), commitmentController.getCommitments);
router.get('/:id', validateParams(schemas.id), commitmentController.getCommitmentById);
router.patch('/:id', staff, validateParams(schemas.id), commitmentController.updateCommitment);

// Commitment-specific operations
router.patch('/:id/status', managers, validateParams(schemas.id), commitmentController.updateCommitmentStatus);
router.get('/:id/transactions', validateParams(schemas.id), validateQuery(schemas.pagination), commitmentController.getCommitmentTransactions);
router.get('/:id/summary', validateParams(schemas.id), commitmentController.getCommitmentSummary);
router.post('/:id/recalculate', staff, validateParams(schemas.id), commitmentController.recalculateCommitment);

// Enhanced workflow endpoints
router.get('/:id/analytics', validateParams(schemas.id), commitmentController.generateCommitmentAnalytics);
router.put('/:id/side-letter-terms', managers, validateParams(schemas.id), commitmentController.updateSideLetterTerms);
router.post('/fund/:fundId/bulk-recalculate', staff, validateParams(Joi.object({ fundId: Joi.number().integer().positive().required() })), commitmentController.bulkRecalculateCommitments);

export default router;