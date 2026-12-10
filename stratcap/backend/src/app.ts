import express, { Application } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import { config } from './config/config';
import { errorHandler, notFound } from './middleware/errorHandler';
import logger from './utils/logger';

// Import routes
import authRoutes from './routes/auth';
import fundFamilyRoutes from './routes/fundFamily';
import capitalActivityRoutes from './routes/capitalActivity';
import investorClassRoutes from './routes/investorClass';
import fundRoutes from './routes/fund';
import investorRoutes from './routes/investor';
import commitmentRoutes from './routes/commitment';
import transactionRoutes from './routes/transaction';
import reportRoutes from './routes/report';
import feeRoutes from './routes/fees';
import waterfallRoutes from './routes/waterfall';
import analyticsRoutes from './routes/analytics';
import creditFacilityRoutes from './routes/creditFacilityRoutes';
import scenarioRoutes from './routes/scenarioRoutes';
import dataAnalysisRoutes from './routes/dataAnalysisRoutes';
import generalLedgerRoutes from './routes/generalLedgerRoutes';
import documentRoutes from './routes/document';
import globalEntityRoutes from './routes/globalEntityRoutes';
import investmentRoutes from './routes/investments';
import dashboardRoutes from './routes/dashboard';
import closingRoutes from './routes/closing';
import investorTransferRoutes from './routes/investorTransfer';
import noticeRoutes from './routes/notices';
import { protect, authorize, readOnlyViewers } from './middleware/auth';
import { reservedForManagers } from './middleware/access';
import { auditTrail } from './middleware/auditTrail';
import adminRoutes from './routes/admin';
import auditLogRoutes from './routes/auditLog';
import configurationRoutes from './routes/configuration';

const app: Application = express();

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

// Health check
app.get('/health', (_req, res) => {
  res.status(200).json({
    success: true,
    message: 'Server is running',
    timestamp: new Date().toISOString(),
  });
});

// Secrets health check (admin only)
app.get('/health/secrets', protect, authorize('admin'), (_req, res) => {
  const { secretsManager } = require('./config/secrets');
  const secretsHealth = secretsManager.getHealthStatus();
  
  res.status(secretsHealth.healthy ? 200 : 503).json({
    success: secretsHealth.healthy,
    message: secretsHealth.healthy ? 'All secrets are healthy' : 'Some secrets need attention',
    issues: secretsHealth.issues,
    timestamp: new Date().toISOString(),
  });
});

// API routes
app.use('/api', auditTrail);
app.use('/api/auth', authRoutes);
// Everything below needs a signed-in user, so a new router is protected without asking.
app.use('/api', protect, readOnlyViewers, reservedForManagers);
app.use('/api/admin', adminRoutes);
app.use('/api/audit-log', auditLogRoutes);
app.use('/api/configuration', configurationRoutes);
app.use('/api/fund-families', fundFamilyRoutes);
app.use('/api', capitalActivityRoutes); // Keep for backward compatibility but will be deprecated
app.use('/api', investorClassRoutes);
app.use('/api/funds', fundRoutes);
app.use('/api/investors', investorRoutes);
app.use('/api/commitments', commitmentRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/fees', feeRoutes);
app.use('/api/waterfall', waterfallRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/credit-facilities', creditFacilityRoutes);
app.use('/api/scenarios', scenarioRoutes);
app.use('/api/data-analysis', dataAnalysisRoutes);
app.use('/api/general-ledger', generalLedgerRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/global-entities', globalEntityRoutes);
app.use('/api/investments', investmentRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/closings', closingRoutes);
app.use('/api/investor-transfers', investorTransferRoutes);
app.use('/api/notices', noticeRoutes);

// Error handling
app.use(notFound);
app.use(errorHandler);

export default app;