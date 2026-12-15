import { Router } from 'express';
import authController from '../controllers/authController';
import { protect, authorize, optionalAuth } from '../middleware/auth';
import { callerScoped, publicRoute } from '../middleware/routePolicy';
import { validate, schemas } from '../middleware/validation';

const router = Router();
const signIn = publicRoute('how a session is obtained, ended or recovered');
const ownAccount = callerScoped('acts on the signed-in account only');

// Public routes
// optionalAuth: an admin token turns this into staff provisioning; anonymous callers are subject to the registration policy.
router.post('/register', signIn, optionalAuth, validate(schemas.register), authController.register);
router.post('/login', signIn, validate(schemas.login), authController.login);
router.post('/logout', signIn, authController.logout);
router.post('/refresh-token', signIn, authController.refreshToken);
router.post('/password/forgot', signIn, authController.requestPasswordReset);
router.post('/password/reset', signIn, validate(schemas.resetPassword), authController.resetPassword);

// Protected routes
router.use(protect); // All routes below require authentication

router.get('/profile', authController.getProfile);
router.patch('/profile', ownAccount, authController.updateProfile);
router.post('/password/change', ownAccount, validate(schemas.changePassword), authController.changePassword);

// Session revocation
router.post('/logout-all', ownAccount, authController.logoutAll);
router.post('/users/:id/revoke-sessions', authorize('admin'), authController.revokeUserSessions);

// MFA routes
router.post('/mfa/setup', ownAccount, authController.setupMFA);
router.post('/mfa/verify', ownAccount, authController.verifyMFA);
router.post('/mfa/disable', ownAccount, authController.disableMFA);

export default router;