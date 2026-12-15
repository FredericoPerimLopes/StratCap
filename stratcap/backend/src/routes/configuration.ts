import { Router } from 'express';
import configurationController from '../controllers/ConfigurationController';
import { protect, authorize } from '../middleware/auth';
import { callerScoped } from '../middleware/routePolicy';

const router = Router();

// Every configuration route requires a signed-in user.
router.use(protect);

// System settings: readable by any signed-in user, writable by admins.
router.get('/system', configurationController.getSystemSettings);
router.put('/system', authorize('admin'), configurationController.updateSystemSettings);
router.put('/system/:key', authorize('admin'), configurationController.updateSystemSetting);

// Preferences of the signed-in user.
router.get('/preferences', configurationController.getPreferences);
router.put('/preferences', callerScoped('stores the caller\'s own preferences'), configurationController.updatePreferences);

// Workflow configurations.
router.get('/workflows', authorize('admin', 'manager'), configurationController.getWorkflows);
router.post('/workflows', authorize('admin', 'manager'), configurationController.createWorkflow);
router.put('/workflows/:id', authorize('admin', 'manager'), configurationController.updateWorkflow);

// Audit trail.
router.get('/audit-logs', authorize('admin', 'manager'), configurationController.getAuditLogs);

export default router;
