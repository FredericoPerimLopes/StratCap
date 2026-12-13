import { Router } from 'express';
import ssoController from '../controllers/SsoController';

/**
 * Public by design (mounted without `protect`): these endpoints are how a user without a
 * session gets one. Each handler validates its own input and IdP response.
 */
const router = Router();

router.get('/config', ssoController.config.bind(ssoController));
router.get('/oidc/login', ssoController.oidcLogin.bind(ssoController));
router.get('/oidc/callback', ssoController.oidcCallback.bind(ssoController));
router.get('/saml/login', ssoController.samlLogin.bind(ssoController));
router.post('/saml/acs', ssoController.samlAcs.bind(ssoController));
router.get('/saml/metadata', ssoController.samlMetadata.bind(ssoController));
router.post('/exchange', ssoController.exchange.bind(ssoController));

export default router;
