import { Router } from 'express';
import BankingController from '../controllers/BankingController';
import PaymentBatchController from '../controllers/PaymentBatchController';
import { authorize } from '../middleware/auth';
import { Role } from '../middleware/routePolicy';

/**
 * Mounted at /api/banking behind `protect`.
 * - /lp/*: LP self-service (role viewer, scoped to the login's investorEntityId);
 * - everything else: GP staff. Bank files are further restricted (in the service) to the roles the
 *   payment_batch_release policy allows to approve.
 */
const router = Router();
const GP: Role[] = ['admin', 'manager', 'analyst'];
const RELEASERS: Role[] = ['admin', 'manager'];

// LP self-service
router.get('/lp/accounts', authorize('viewer'), BankingController.lpAccounts);
router.get('/lp/wire-changes', authorize('viewer'), BankingController.lpWireChanges);
router.get('/lp/wire-changes/:id', authorize('viewer'), BankingController.lpGetWireChange);
router.post('/lp/wire-changes', authorize('viewer'), BankingController.lpCreateWireChange);

// Investor bank accounts and wire-instruction changes (GP)
router.get('/accounts', authorize(...GP), BankingController.listAccounts);
router.get('/accounts/:id', authorize(...GP), BankingController.getAccount);
router.get('/wire-changes', authorize(...GP), BankingController.listWireChanges);
router.get('/wire-changes/:id', authorize(...GP), BankingController.getWireChange);
router.post('/wire-changes', authorize(...GP), BankingController.createWireChange);
router.post('/wire-changes/:id/callback', authorize(...GP), BankingController.recordCallback);
router.post('/wire-changes/:id/resubmit', authorize(...GP), BankingController.resubmitWireChange);
router.post('/wire-changes/:id/reject', authorize(...RELEASERS), BankingController.rejectWireChange);

// Fund originator profiles (reads for GP, writes admin only)
router.get('/fund-profiles', authorize(...GP), BankingController.listProfiles);
router.get('/fund-profiles/:fundId', authorize(...GP), BankingController.getProfile);
router.put('/fund-profiles/:fundId', authorize('admin'), BankingController.upsertProfile);

// Payment batches
router.get('/payment-batches', authorize(...GP), PaymentBatchController.list);
router.post('/payment-batches/preview', authorize(...RELEASERS), PaymentBatchController.preview);
router.post('/payment-batches', authorize(...RELEASERS), PaymentBatchController.create);
router.get('/payment-batches/:id', authorize(...GP), PaymentBatchController.get);
router.post('/payment-batches/:id/submit', authorize(...RELEASERS), PaymentBatchController.submit);
router.post('/payment-batches/:id/mark-sent', authorize(...RELEASERS), PaymentBatchController.markSent);
router.post('/payment-batches/:id/cancel', authorize(...RELEASERS), PaymentBatchController.cancel);
router.get('/payment-batches/:id/file-url', authorize(...RELEASERS), PaymentBatchController.fileUrl);
router.get('/payment-batches/:id/file', authorize(...RELEASERS), PaymentBatchController.file);

export default router;
