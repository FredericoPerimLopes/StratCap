import express, { Application } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import { config } from './config/config';
import { errorHandler, notFound } from './middleware/errorHandler';
import logger from './utils/logger';
import { protect, authorize } from './middleware/auth';
import { assertRoutePolicies } from './middleware/routePolicy';
import { auditTrail } from './middleware/auditMiddleware';
import { secretsManager } from './config/secrets';
import { createRateLimitStore } from './middleware/rateLimiter';
import { metricsMiddleware } from './utils/metrics';
import platformRoutes from './routes/platform';

// Import routes
import authRoutes from './routes/auth';
import ssoRoutes from './routes/sso';
import fundFamilyRoutes from './routes/fundFamily';
import capitalActivityRoutes from './routes/capitalActivity';
import fundRoutes from './routes/fund';
import investorRoutes from './routes/investor';
import commitmentRoutes from './routes/commitment';
import transactionRoutes from './routes/transaction';
import reportRoutes from './routes/report';
import feeRoutes from './routes/fees';
import waterfallRoutes from './routes/waterfall';
import analyticsRoutes from './routes/analytics';
import creditFacilityRoutes from './routes/creditFacilityRoutes';
import dataAnalysisRoutes from './routes/dataAnalysisRoutes';
import generalLedgerRoutes from './routes/generalLedgerRoutes';
import documentRoutes from './routes/document';
import globalEntityRoutes from './routes/globalEntityRoutes';
import investorClassRoutes from './routes/investorClass';
import closingRoutes from './routes/closing';
import investorTransferRoutes from './routes/investorTransfer';
import investmentRoutes from './routes/investment';
import configurationRoutes from './routes/configuration';
import realEstateRoutes from './routes/realEstate';
import hedgeFundRoutes from './routes/hedgeFund';
import lpPortalRoutes from './routes/lpPortal';
import lpNoticePreferenceRoutes from './routes/lpNoticePreferences';
import subscriptionRoutes from './routes/subscriptions';
import fxRoutes from './routes/fx';
import privateCreditRoutes from './routes/privateCredit';
import infrastructureRoutes from './routes/infrastructure';
import governanceRoutes from './routes/governance';
import auditRoutes from './routes/audit';
import storageRoutes from './routes/storage';
import notificationRoutes from './routes/notifications';
import bankingRoutes from './routes/banking';
import reconciliationRoutes from './routes/reconciliation';
import accountingExportRoutes from './routes/accountingExport';
import { sendError, sendOk } from './utils/respond';

const app: Application = express();

// Behind nginx / reverse proxy; allows express-rate-limit to read X-Forwarded-For accurately.
app.set('trust proxy', process.env.TRUST_PROXY === 'false' ? false : 1);

// Prometheus request metrics (first, so every response is counted)
app.use(metricsMiddleware);

// Security middleware
app.use(helmet());
app.use(cors(config.cors));

// Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());

// Compression middleware
app.use(compression());

// Rate limiting
const limiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.max,
  message: 'Too many requests from this IP, please try again later.',
  // Shared across replicas through Redis when available; a store failure never blocks requests.
  store: createRateLimitStore('global'),
  passOnStoreError: true,
});

app.use('/api/', limiter);

// Request logging
app.use((req, _res, next) => {
  logger.info({
    method: req.method,
    url: req.url,
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });
  next();
});

// Liveness (/health), readiness (/ready) and Prometheus (/metrics)
app.use(platformRoutes);

// Secrets health check (admin only)
app.get('/health/secrets', protect, authorize('admin'), (_req, res) => {
  const secretsHealth = secretsManager.getHealthStatus();
  
  const body = { issues: secretsHealth.issues, timestamp: new Date().toISOString() };
  if (secretsHealth.healthy) sendOk(res, body, { message: 'All secrets are healthy' });
  else sendError(res, 503, 'Some secrets need attention', body);
});

// Audit trail: records every successful authenticated POST/PUT/PATCH/DELETE under /api.
app.use('/api', auditTrail);

// API routes
// Routers that do not authenticate internally get `protect` here. capitalActivityRoutes
// is mounted at /api (which also covers /api/auth), so it protects each of its routes itself.
app.use('/api/auth/sso', ssoRoutes); // public SSO flow; must precede authRoutes, whose router.use(protect) would 401 it
app.use('/api/auth', authRoutes);
app.use('/api/fund-families', protect, fundFamilyRoutes);
app.use('/api', capitalActivityRoutes); // Keep for backward compatibility but will be deprecated
app.use('/api/funds', protect, fundRoutes);
app.use('/api/investors', protect, investorRoutes);
app.use('/api/investor-classes', investorClassRoutes);
app.use('/api/commitments', protect, commitmentRoutes);
app.use('/api/closings', closingRoutes);
app.use('/api/investor-transfers', investorTransferRoutes);
app.use('/api/transactions', protect, transactionRoutes);
app.use('/api/reports', protect, reportRoutes);
app.use('/api/fees', feeRoutes);
app.use('/api/waterfall', protect, waterfallRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/credit-facilities', creditFacilityRoutes);
app.use('/api/data-analysis', dataAnalysisRoutes);
app.use('/api/general-ledger', generalLedgerRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/global-entities', globalEntityRoutes);
app.use('/api/investments', protect, investmentRoutes);
app.use('/api/configuration', configurationRoutes);
app.use('/api/real-estate', protect, realEstateRoutes);
app.use('/api/hedge-funds', protect, hedgeFundRoutes);
app.use('/api/lp-portal/notice-preferences', protect, lpNoticePreferenceRoutes);
app.use('/api/lp-portal', protect, lpPortalRoutes);
app.use('/api/subscriptions', subscriptionRoutes); // invitation endpoints are public; the router protects the rest
app.use('/api/fx', protect, fxRoutes);
app.use('/api/private-credit', protect, privateCreditRoutes);
app.use('/api/infrastructure', protect, infrastructureRoutes);
app.use('/api/governance', protect, governanceRoutes);
app.use('/api/audit', protect, auditRoutes);
app.use('/api/storage', storageRoutes); // signed-token downloads; no session by design
app.use('/api/notifications', notificationRoutes);
app.use('/api/banking', protect, bankingRoutes);
app.use('/api/reconciliation', protect, reconciliationRoutes);
app.use('/api/accounting-export', protect, accountingExportRoutes);

// Every route above must say who may call it; the app does not start otherwise.
assertRoutePolicies(app);

// Error handling
app.use(notFound);
app.use(errorHandler);

export default app;