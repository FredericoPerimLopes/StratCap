import { Router } from 'express';
import { authorize, protect } from '../middleware/auth';
import { callerScoped, publicRoute } from '../middleware/routePolicy';
import SubscriptionController, { uploadMiddleware } from '../controllers/SubscriptionController';

/**
 * Subscription onboarding. Mounted at /api/subscriptions without `protect`: the two invitation
 * endpoints are public (the token is the credential), everything after them requires a session.
 * LP users (role viewer linked to an investor) only reach their own investor's applications;
 * GP review actions require admin or manager.
 */
const router = Router();
const gp = authorize('admin', 'manager');
const byInvitation = publicRoute('the invitation token is the credential');
const ownApplication = callerScoped('the service refuses anyone but the investor on the application (withdraw also admits admin and manager)');

router.post('/invitations/inspect', byInvitation, SubscriptionController.inspectInvitation);
router.post('/invitations/accept', byInvitation, SubscriptionController.acceptInvitation);

router.use(protect);

router.get('/catalogue', SubscriptionController.catalogue);
router.get('/', SubscriptionController.list);
router.post('/', gp, SubscriptionController.open);
router.get('/:id', SubscriptionController.get);

// Investor
router.put('/:id/sections/:section', ownApplication, SubscriptionController.saveSection);
router.post('/:id/documents', ownApplication, uploadMiddleware, SubscriptionController.uploadDocument);
router.delete('/:id/documents/:documentId', ownApplication, SubscriptionController.removeDocument);
router.get('/:id/documents/:documentId/download', SubscriptionController.downloadDocument);
router.post('/:id/submit', ownApplication, SubscriptionController.submit);
router.post('/:id/withdraw', ownApplication, SubscriptionController.withdraw);
router.post('/:id/sign', ownApplication, SubscriptionController.sign);

// GP review
router.post('/:id/start-review', gp, SubscriptionController.startReview);
router.post('/:id/comments', gp, SubscriptionController.addComment);
router.patch('/:id/comments/:commentId', gp, SubscriptionController.resolveComment);
router.put('/:id/kyc', gp, SubscriptionController.updateKyc);
router.post('/:id/request-changes', gp, SubscriptionController.requestChanges);
router.post('/:id/approve', gp, SubscriptionController.approve);
router.post('/:id/reject', gp, SubscriptionController.reject);
router.post('/:id/allocation', gp, SubscriptionController.allocation);
router.post('/:id/countersign', gp, SubscriptionController.countersign);

// Both sides
router.get('/:id/signing', SubscriptionController.signingPackage);
router.get('/:id/agreement', SubscriptionController.agreementPdf);
router.get('/:id/executed-document', SubscriptionController.executedDocument);
router.get('/:id/verify', SubscriptionController.verify);

export default router;
