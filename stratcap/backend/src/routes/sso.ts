import { Router } from 'express';
import ssoController from '../controllers/SsoController';
import { publicRoute } from '../middleware/routePolicy';

const router = Router();

// Each handler validates its own input and the identity provider's response.
router.use(publicRoute('single sign-on: how a user without a session gets one'));

router.get('/config', ssoController.config.bind(ssoController));
router.get('/oidc/login', ssoController.oidcLogin.bind(ssoController));
router.get('/oidc/callback', ssoController.oidcCallback.bind(ssoController));
router.get('/saml/login', ssoController.samlLogin.bind(ssoController));
router.post('/saml/acs', ssoController.samlAcs.bind(ssoController));
router.get('/saml/metadata', ssoController.samlMetadata.bind(ssoController));
router.post('/exchange', ssoController.exchange.bind(ssoController));

export default router;
