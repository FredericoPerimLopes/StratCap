import { Router } from 'express';
import { GeneralLedgerController } from '../controllers/generalLedgerController';
import { protect, authorize } from '../middleware/auth';
import { Role } from '../middleware/routePolicy';

// Roles come from User.role: admin | manager | analyst | viewer.
const READ_ROLES: Role[] = ['admin', 'manager', 'analyst', 'viewer'];
const REVIEW_ROLES: Role[] = ['admin', 'manager', 'analyst'];
const WRITE_ROLES: Role[] = ['admin', 'manager'];

const router = Router();
const generalLedgerController = new GeneralLedgerController();

// Apply authentication to all routes
router.use(protect);

// GL Account Management
router.post('/accounts', 
  authorize(...WRITE_ROLES), 
  generalLedgerController.createGLAccount
);

router.get('/accounts', 
  authorize(...READ_ROLES), 
  generalLedgerController.getChartOfAccounts
);

router.get('/accounts/:accountId/balance', 
  authorize(...READ_ROLES), 
  generalLedgerController.getAccountBalance
);

router.get('/accounts/:accountId/activity', 
  authorize(...READ_ROLES), 
  generalLedgerController.getAccountActivity
);

// Journal Entry Management
router.post('/journal-entries', 
  authorize(...WRITE_ROLES), 
  generalLedgerController.createJournalEntry
);

router.post('/journal-entries/automated', 
  authorize(...WRITE_ROLES), 
  generalLedgerController.createAutomatedJournalEntry
);

router.get('/journal-entries',
  authorize(...READ_ROLES),
  generalLedgerController.getJournalEntries
);

router.get('/journal-entries/:id', 
  authorize(...READ_ROLES), 
  generalLedgerController.getJournalEntry
);

router.post('/journal-entries/:id/post', 
  authorize(...WRITE_ROLES), 
  generalLedgerController.postJournalEntry
);

router.post('/journal-entries/:id/reverse', 
  authorize(...WRITE_ROLES), 
  generalLedgerController.reverseJournalEntry
);

router.post('/journal-entries/validate', 
  authorize(...REVIEW_ROLES), 
  generalLedgerController.validateJournalEntry
);

// Financial Reporting
router.get('/trial-balance', 
  authorize(...READ_ROLES), 
  generalLedgerController.getTrialBalance
);

router.get('/dashboard-metrics', 
  authorize(...READ_ROLES), 
  generalLedgerController.getDashboardMetrics
);

export default router;