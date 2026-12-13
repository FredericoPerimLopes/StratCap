import React, { Suspense, lazy } from 'react';
import { Routes, Route, Navigate, Outlet, useLocation } from 'react-router-dom';
import { isInvestorUser } from '../store/slices/authSlice';
import { useAppSelector } from '../hooks/redux';

// Layout & Eager Auth Entry
import DashboardLayout from '../components/Layout/DashboardLayout';
import { PageLoader } from '../components/common/LoadingSpinner';
import Login from '../components/Auth/Login';

// Auth Components (lazy)
const SimpleLogin = lazy(() => import('../components/Auth/SimpleLogin'));
const UserRegistration = lazy(() => import('../components/Auth/UserRegistration'));
const RegistrationSuccess = lazy(() => import('../components/Auth/RegistrationSuccess'));
const SetupPassword = lazy(() => import('../components/Auth/SetupPassword'));
const MFALogin = lazy(() => import('../components/Auth/MFALogin'));
const ForgotPassword = lazy(() => import('../components/Auth/ForgotPassword'));
const ResetPassword = lazy(() => import('../components/Auth/ResetPassword'));
const MFASetup = lazy(() => import('../components/Auth/MFASetup'));
const SsoCallbackPage = lazy(() => import('../pages/auth/SsoCallbackPage'));

// Dashboard
const Dashboard = lazy(() => import('../components/Dashboard/Dashboard'));

// Fund Management
const FundsPage = lazy(() => import('../pages/funds/FundsPage'));
const FundForm = lazy(() => import('../components/Funds/FundForm'));
const FundDetails = lazy(() => import('../components/Funds/FundDetails'));

// Fund Family Management
const FundFamilyList = lazy(() => import('../components/FundFamilies/FundFamilyList'));
const FundFamilyForm = lazy(() => import('../components/FundFamilies/FundFamilyForm'));
const FundFamilyDetails = lazy(() => import('../components/FundFamilies/FundFamilyDetails'));

// Fee Management
const FeeManagementDashboard = lazy(() => import('../components/FeeManagement/FeeManagementDashboard'));
const FeeCalculationForm = lazy(() => import('../components/FeeManagement/FeeCalculationForm'));

// Fund Configuration
const FundConfigurationWizard = lazy(() => import('../components/FundConfiguration/FundConfigurationWizard'));
const FundConfigurationList = lazy(() => import('../components/FundConfiguration/FundConfigurationList'));

// Investor Management
const InvestorsPage = lazy(() => import('../pages/investors/InvestorsPage'));
const InvestorForm = lazy(() => import('../components/Investors/InvestorForm'));
const InvestorDetails = lazy(() => import('../components/Investors/InvestorDetails'));

// Investor Transfer
const InvestorTransferWizard = lazy(() => import('../components/InvestorTransfer/InvestorTransferWizard'));

// Commitments & Transactions
const CommitmentsPage = lazy(() => import('../pages/commitments/CommitmentsPage'));
const TransactionsPage = lazy(() => import('../pages/transactions/TransactionsPage'));

// Capital Activities
const CapitalActivityList = lazy(() => import('../components/CapitalActivities/CapitalActivityList'));
const CapitalActivityForm = lazy(() => import('../components/CapitalActivities/CapitalActivityForm'));
const CapitalActivityDetails = lazy(() => import('../components/CapitalActivities/CapitalActivityDetails'));

// Waterfall
const WaterfallCalculation = lazy(() => import('../components/Waterfall/WaterfallCalculation'));
const WaterfallHistory = lazy(() => import('../components/Waterfall/WaterfallHistory'));

// Reports
const ReportsList = lazy(() => import('../components/Reports/ReportsList'));
const ReportBuilder = lazy(() => import('../components/Reports/ReportBuilder'));
const ReportViewer = lazy(() => import('../components/Reports/ReportViewer'));
const ReportPreview = lazy(() => import('../components/Reports/ReportPreview'));

// Credit Facilities
const CreditFacilityList = lazy(() => import('../components/CreditFacility/CreditFacilityList'));
const CreditFacilityForm = lazy(() => import('../components/CreditFacility/CreditFacilityForm'));
const DrawdownForm = lazy(() => import('../components/CreditFacility/DrawdownForm'));
const PaydownForm = lazy(() => import('../components/CreditFacility/PaydownForm'));

// Global Entity Management
const GlobalEntityDirectory = lazy(() => import('../components/GlobalEntity/GlobalEntityDirectory'));

// Data Analysis
const PivotTableBuilder = lazy(() => import('../components/DataAnalysis/PivotTableBuilder'));

// General Ledger
const JournalEntryForm = lazy(() => import('../components/GeneralLedger/JournalEntryForm'));
const TrialBalance = lazy(() => import('../components/GeneralLedger/TrialBalance'));
const JournalEntriesHistory = lazy(() => import('../components/GeneralLedger/JournalEntriesHistory'));

// Portfolio Investments
const InvestmentsPage = lazy(() => import('../pages/investments/InvestmentsPage'));

// Multi-Strategy Operations
const RealEstatePage = lazy(() => import('../pages/real-estate/RealEstatePage'));
const HedgeFundPage = lazy(() => import('../pages/hedge-funds/HedgeFundPage'));
const PrivateCreditPage = lazy(() => import('../pages/private-credit/PrivateCreditPage'));
const InfrastructurePage = lazy(() => import('../pages/infrastructure/InfrastructurePage'));
const FXManagementPage = lazy(() => import('../pages/fx/FXManagementPage'));
const GovernancePage = lazy(() => import('../pages/governance/GovernancePage'));
const TreasuryPage = lazy(() => import('../pages/treasury/TreasuryPage'));
const BankingPage = lazy(() => import('../pages/banking/BankingPage'));

// LP Portal
const LpPortalPage = lazy(() => import('../pages/lp-portal/LpPortalPage'));
const SubscriptionsPage = lazy(() => import('../pages/subscriptions/SubscriptionsPage'));
const AcceptInvitationPage = lazy(() => import('../pages/subscriptions/AcceptInvitationPage'));

// Documents
const DocumentsPage = lazy(() => import('../components/Documents/DocumentsPage'));

// Configuration Management
const SystemSettings = lazy(() => import('../components/Configuration/SystemSettings'));
const UserPreferences = lazy(() => import('../components/Configuration/UserPreferences'));

// Protected Route Component
const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const isAuthenticated = useAppSelector((state) => state.auth.isAuthenticated);

  if (!isAuthenticated) {
    return <Navigate to="/auth/login" replace />;
  }
  
  return <>{children}</>;
};

// Auth Layout Wrapper - Just render outlet directly since Login handles its own layout
const AuthLayoutWrapper = () => {
  return (
    <Suspense fallback={<PageLoader />}>
      <Outlet />
    </Suspense>
  );
};

// Dashboard Layout Wrapper
const DashboardLayoutWrapper = () => {
  const user = useAppSelector((state) => state.auth.user);
  const { pathname } = useLocation();
  // Investor logins only have their portal; every other page calls GP-only APIs.
  if (isInvestorUser(user) && !pathname.startsWith('/lp-portal')) {
    return <Navigate to="/lp-portal" replace />;
  }
  return (
    <ProtectedRoute>
      <DashboardLayout>
        <Suspense fallback={<PageLoader />}>
          <Outlet />
        </Suspense>
      </DashboardLayout>
    </ProtectedRoute>
  );
};

const AppRoutes: React.FC = () => {
  return (
    <Routes>
        {/* Auth Routes */}
        <Route path="/auth" element={<AuthLayoutWrapper />}>
          <Route path="login" element={<Login />} />
          <Route path="login-simple" element={<SimpleLogin />} />
          <Route path="register" element={<UserRegistration />} />
          <Route path="registration-success" element={<RegistrationSuccess />} />
          <Route path="setup-password" element={<SetupPassword />} />
          <Route path="mfa" element={<MFALogin email="" tempToken="" onSuccess={() => {}} onBack={() => {}} />} />
          <Route path="forgot-password" element={<ForgotPassword />} />
          <Route path="reset-password" element={<ResetPassword />} />
          <Route path="mfa-setup" element={<MFASetup />} />
          <Route path="sso/callback" element={<SsoCallbackPage />} />
        </Route>

        {/* Public subscription invitation (single-use emailed link) */}
        <Route path="/accept-invitation" element={<AuthLayoutWrapper />}>
          <Route index element={<AcceptInvitationPage />} />
        </Route>

        {/* Protected Dashboard Routes */}
        <Route path="/" element={<DashboardLayoutWrapper />}>
          {/* Dashboard - Default route */}
          <Route index element={<Dashboard />} />
          
          {/* Fund Family Management */}
          <Route path="fund-families">
            <Route index element={<FundFamilyList />} />
            <Route path="new" element={<FundFamilyForm />} />
            <Route path=":id" element={<FundFamilyDetails />} />
            <Route path=":id/edit" element={<FundFamilyForm />} />
            <Route path=":id/configuration" element={
              <div style={{ padding: '16px' }}>
                <div style={{ 
                  backgroundColor: 'white', 
                  padding: '24px', 
                  borderRadius: '8px', 
                  boxShadow: '0 1px 3px rgba(0,0,0,0.12)' 
                }}>
                  <h2 style={{ margin: '0 0 16px 0', fontSize: '24px', fontWeight: 'bold' }}>
                    Fund Family Configuration
                  </h2>
                  <p style={{ color: '#666', margin: 0 }}>
                    Advanced configuration settings will be available here soon...
                  </p>
                </div>
              </div>
            } />
          </Route>

          {/* Fund Management */}
          <Route path="funds">
            <Route index element={<FundsPage />} />
            <Route path="new" element={<FundForm />} />
            <Route path=":id" element={<FundDetails />} />
            <Route path=":id/edit" element={<FundForm />} />
          </Route>

          {/* Fee Management */}
          <Route path="fee-management">
            <Route index element={<FeeManagementDashboard />} />
            <Route path="calculation" element={<FeeCalculationForm />} />
            <Route path="calculations/new" element={<FeeCalculationForm />} />
            <Route path="calculations/:id/edit" element={<FeeCalculationForm />} />
          </Route>

          {/* Fund Configuration */}
          <Route path="fund-configuration">
            <Route index element={<FundConfigurationList />} />
            <Route path="new" element={<FundConfigurationWizard />} />
            <Route path="wizard" element={<FundConfigurationWizard />} />
            <Route path=":id/edit" element={<FundConfigurationWizard />} />
          </Route>

          {/* Investor Management */}
          <Route path="investors">
            <Route index element={<InvestorsPage />} />
            <Route path="new" element={<InvestorForm />} />
            <Route path=":id" element={<InvestorDetails />} />
            <Route path=":id/edit" element={<InvestorForm />} />
            <Route path="transfer/new" element={<InvestorTransferWizard />} />
            <Route path="transfer/:id/edit" element={<InvestorTransferWizard />} />
          </Route>

          {/* Portfolio Investments & Valuations */}
          <Route path="investments" element={<InvestmentsPage />} />

          {/* Multi-Strategy Operations */}
          <Route path="real-estate" element={<RealEstatePage />} />
          <Route path="hedge-funds" element={<HedgeFundPage />} />
          <Route path="private-credit" element={<PrivateCreditPage />} />
          <Route path="infrastructure" element={<InfrastructurePage />} />
          <Route path="fx" element={<FXManagementPage />} />
          <Route path="governance" element={<GovernancePage />} />
          <Route path="treasury" element={<TreasuryPage />} />
          <Route path="banking" element={<BankingPage />} />

          {/* LP Portal (investor-scoped; GPs preview any LP) */}
          <Route path="lp-portal" element={<LpPortalPage />} />
          <Route path="subscriptions" element={<SubscriptionsPage />} />

          {/* Commitments */}
          <Route path="commitments" element={<CommitmentsPage />} />

          {/* Transactions */}
          <Route path="transactions" element={<TransactionsPage />} />

          {/* Capital Activities */}
          <Route path="capital-activities">
            <Route index element={<CapitalActivityList />} />
            <Route path="new" element={<CapitalActivityForm />} />
            <Route path=":id" element={<CapitalActivityDetails />} />
            <Route path=":id/edit" element={<CapitalActivityForm />} />
          </Route>

          {/* Waterfall */}
          <Route path="waterfall">
            <Route index element={<WaterfallCalculation />} />
            <Route path="history" element={<WaterfallHistory />} />
          </Route>

          {/* Credit Facilities */}
          <Route path="credit-facilities">
            <Route index element={<CreditFacilityList />} />
            <Route path="new" element={<CreditFacilityForm />} />
            <Route path=":id/edit" element={<CreditFacilityForm />} />
            <Route path=":id/drawdown" element={<DrawdownForm />} />
            <Route path=":id/paydown" element={<PaydownForm />} />
          </Route>

          {/* Global Entity Management */}
          <Route path="global-entities">
            <Route index element={<GlobalEntityDirectory />} />
          </Route>

          {/* Data Analysis */}
          <Route path="data-analysis">
            <Route index element={<PivotTableBuilder />} />
            <Route path="pivot-tables" element={<PivotTableBuilder />} />
          </Route>

          {/* General Ledger */}
          <Route path="general-ledger">
            <Route index element={<Navigate to="journal-entries" replace />} />
            <Route path="journal-entries" element={<JournalEntriesHistory />} />
            <Route path="journal-entries/new" element={<JournalEntryForm />} />
            <Route path="journal-entries/:id/edit" element={<JournalEntryForm />} />
            <Route path="trial-balance" element={<TrialBalance />} />
          </Route>

          {/* Reports */}
          <Route path="reports">
            <Route index element={<ReportsList />} />
            <Route path="builder" element={<ReportBuilder />} />
            <Route path="preview" element={<ReportPreview />} />
            <Route path=":id" element={<ReportViewer />} />
          </Route>

          {/* Documents */}
          <Route path="documents">
            <Route index element={<DocumentsPage />} />
            <Route path="upload" element={<DocumentsPage />} />
            <Route path="approvals" element={<DocumentsPage />} />
            <Route path=":id" element={<DocumentsPage />} />
          </Route>

          {/* Configuration */}
          <Route path="configuration">
            <Route path="system" element={<SystemSettings />} />
            <Route path="preferences" element={<UserPreferences />} />
          </Route>
        </Route>

        {/* 404 catch-all */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
  );
};

export default AppRoutes;