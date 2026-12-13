# StratCap General Partner Multi-Strategy Audit & Remediation Roadmap

*Audit date: 2026-12-12 | Commit baseline: `91f43e9` (`HEAD -> main`) | Scope: Private Equity (PE), Hedge Funds (HF), and Real Estate (RE) across live UI, REST API, PostgreSQL schema, and full backend/frontend source.*

---

## 1. Executive Verdict & Readiness Scorecard

**Overall Verdict: NO-GO (Pre-Alpha Prototype / Non-Operational)**

Evaluated as a **General Partner overseeing Private Equity (PE), Hedge Funds (HF), and Real Estate (RE)** across five isolated live `$verify-stratcap` runs and a full-codebase audit, **StratCap cannot execute a single institutional fund administration lifecycle end to end today**—not even for its closest target asset class (closed-end Private Equity).

While the repository contains an ambitious surface area (~38 Sequelize models, 19 route files, 35 backend services, and >100 React components), **a handful of cascading structural defects render nearly every live workflow non-functional, hung, crashed, or fabricated with hardcoded mock data**:

- **Zero live core loop:** A GP cannot create an `InvestorClass` (no endpoint exists), which deadlocks `Commitments`, which blocks `Capital Calls`, `Distributions`, `Waterfalls`, `Fees`, `Transactions`, `Investor Statements`, and `Performance Analytics`.
- **Silent data corruption & crashes across the entire backend:** `stratcap/backend/tsconfig.json:3` targets `ES2022` (enabling `useDefineForClassFields: true`), causing `public field!: type` declarations on Sequelize models to shadow Sequelize's getters/setters. Every model read returns `undefined` and every write fails silently—breaking fund creation responses (`data: null`), waterfall math (`500 DecimalError`), investor due-diligence (`non-compliant` after approval), GL hierarchy checks, password hashing (passwords saved in **plain text**), password resets, MFA setup, and real-user authentication (every real JWT is locked out with `401 "Your account has been deactivated"`).
- **UI illusion of functionality:** When APIs fail or return empty data, major GP-facing screens (**Fund Families**, **Capital Activities**, **Waterfall**, **Fee Management**, **Reports**, **Fund Configuration**, **Investor Transfers**) render **hardcoded mock metrics, fake charts, or simulated `setTimeout` saves**—including showing **`$2.4B Total Value / 18.2% IRR / 2.8x MOIC`** on an empty database and **`100.0% Effective Carry (Actual realized)`** immediately beneath a red API error banner.
- **Severe security & availability defects:** Nine core API routers have **zero authentication**; `protect` accepts the hardcoded token `mock-jwt-token-for-testing` as `admin` **even in production**; `POST /api/auth/register` allows self-assigning `role: "admin"` and echoes plaintext passwords; `POST /api/auth/password/forgot` leaks raw reset tokens in the HTTP response; `POST /api/analytics/funds/:id/scenarios` triggers infinite recursion and **OOM-kills the entire backend process**; and every `/api/fees/*` (except `/health`) and `/api/documents/*` route **hangs indefinitely**.

### Multi-Strategy GP Readiness Scorecard

| Strategy | Structural Model Fit | Live Operational Readiness | Core Blocking Verdict |
| :--- | :---: | :---: | :--- |
| **Private Equity (Closed-End)** | **35% (Partial)** | **5% (Blocked)** | Closest architectural fit (vintage, fee/carry/pref, closed-end lifecycle, sub-line enum), but blocked by missing `InvestorClass` API, ES2022 model shadowing, broken waterfall/carry math (100× rate bug + Tier 1 drains 100%), unmounted closings/transfers, missing `Investment` deal CRUD, no clawback/recallable capital, and no GL posting. |
| **Real Estate (Core / Value-Add / Opp)** | **10% (Minimal)** | **0% (Unsupported)** | Only `parallel`/`subsidiary` vehicle labels exist (no parent link). Zero support for property/SPV entities, JV equity splits, multi-tier IRR + Equity Multiple promote waterfalls (`promote` tier throws), property debt/mortgages/LTV/construction draws, rental-yield vs. refi distributions, REIT/UBTI blockers, acquisition/dev/disposition fees, or property KPIs (NOI, cap rate, DSCR, occupancy). |
| **Hedge Funds (Open-End / Evergreen)** | **0% (Incompatible)** | **0% (Incompatible)** | Architecturally mismatched (closed-end commitment model only). Zero support for open-ended/evergreen funds, unitized NAV / share classes / series accounting / equalization shares, subscriptions/redemptions, lock-ups/gates/notice periods/side pockets, High-Water Marks (HWM), performance-fee crystallization, prime brokerage/margin, or true TWR/Sharpe/Sortino analytics. |

---

## 2. Seven Cascading Systemic Root Causes

Nearly every operational, financial, and security failure observed across all five audit verticals traces back to seven root causes:

1. **ES2022 `useDefineForClassFields` Destroys Sequelize Models (Critical — System-Wide)**
   - `stratcap/backend/tsconfig.json:3` sets `"target": "ES2022"` without `"useDefineForClassFields": false`, while models declare public fields like `public id!: number`, `public preferredReturnRate!: string`, `public isActive!: boolean`, and `public password!: string` (`stratcap/backend/src/models/Fund.ts:31-48`, `User.ts:27-35`, `GLAccount.ts:32`, `InvestorEntity.ts:37-63`).
   - **Live proven blast radius:**
     - `POST /api/funds` returns `201 { data: null }` (`fund.id` is `undefined`).
     - Every real signed JWT gets `401 "Your account has been deactivated"` (`user.isActive` is `undefined` at `stratcap/backend/src/middleware/auth.ts:97`).
     - User passwords are stored in **plain text** in Postgres and echoed back in `POST /api/auth/register` (`User.ts:133-135` hashing hook sees empty `user.password`).
     - `password_reset_token` and `mfa_secret` are never written to Postgres (remain `NULL`).
     - `POST /api/waterfall/calculate` and `/hypothetical` crash with `500 [DecimalError] Invalid argument: undefined` (`stratcap/backend/src/services/WaterfallCalculationService.ts:387`).
     - `GET /api/investors/:id/due-diligence` reports `non-compliant` with `{}` for a fully KYC+AML-approved investor (`stratcap/backend/src/controllers/InvestorController.ts:311-338`).
     - `GET /api/fund-families/:id/summary` returns `fundFamily: {}`; `GET /api/reports/dashboard` groups records into `byStatus: {"undefined": 5}` and `byType: {"undefined": 4}`; `POST /api/general-ledger/accounts` rejects child accounts under an active parent with `400 "Parent account is not active"`.

2. **Missing `InvestorClass` Creation API Deadlocks the Entire Platform**
   - `Commitment.investorClassId` is `NOT NULL` (`stratcap/backend/src/models/Commitment.ts:106-112`) and Joi-required (`stratcap/backend/src/middleware/validation.ts:153`), yet **zero routes or services anywhere in `backend/src` call `InvestorClass.create`**.
   - Without an `InvestorClass`, no `Commitment` can be created (`404 Investor class not found`), which cascades to block `CapitalCalls`, `Distributions`, `Transactions`, `Waterfalls`, `ManagementFees` (commitment basis), `Statements`, `Tax Packages`, and `Performance Analytics`.

3. **Express Middleware Factory Misuse Hangs Entire Subsystems Indefinitely**
   - `validate(schema)` and `validateQuery(schema)` in `stratcap/backend/src/middleware/validation.ts:5-40` are **higher-order factories** that return Express middleware.
   - Both `stratcap/backend/src/routes/fees.ts:54-165` (13 of 14 routes) and `stratcap/backend/src/routes/document.ts:87-250` (all 12 routes, plus unmounted `closing.ts` and `investorTransfer.ts`) pass `validateQuery` / `validate` directly as route middleware. Express invokes the factory with `(req, res, next)`, receives a returned function, never calls `next()`, and **hangs the HTTP connection until timeout**.

4. **Authentication & RBAC Schizophrenia**
   - **9 core routers have NO auth middleware** (`fundFamily`, `capitalActivity`, `fund`, `investor`, `commitment`, `transaction`, `report`, `fees`, `waterfall`), exposing real financial data publicly while breaking any controller that reads `req.user.id` (`401 User not authenticated` on capital call/distribution creation and side-letter updates; silent fallback to `userId = 1` on waterfall approval at `stratcap/backend/src/controllers/WaterfallController.ts:471`).
   - **Invented RBAC roles lock out all valid users:** `User.role` enum is `admin | manager | analyst | viewer` (`stratcap/backend/src/models/User.ts:90-92`), yet `creditFacilityRoutes.ts`, `generalLedgerRoutes.ts`, and `dataAnalysisRoutes.ts` require nonexistent roles (`fund_manager`, `credit_admin`, `accountant`, `investor`, `system`) and exclude `admin`—locking out the mock `admin` (`403`) while bug #1 locks out every real user (`401 deactivated`).
   - **Hardcoded admin backdoor in production:** `stratcap/backend/src/middleware/auth.ts:61-80` accepts `Bearer mock-jwt-token-for-testing` as `admin` with **no `NODE_ENV` guard**.

5. **Uninitialized Models, Schema-vs-Code Mismatches & Rate-Unit Chaos**
   - Seven Sequelize models—`CreditFacility`, `CreditDrawdown`, `CreditPaydown`, `BorrowingBase`, `UserSession`, `LoginAttempt`, `PasswordResetToken`—define `init*()` factory functions that are **never called**, so their database tables do not exist at all. Plus `CreditFacility.fundId` is `UUID` referencing `Funds.id` (`INTEGER`) (`stratcap/backend/src/models/CreditFacility.ts:166-172`).
   - **Four-way rate-unit contradiction:** PostgreSQL stores rates in `DECIMAL(5,4)` (max `9.9999`), UI forms default to whole percentages (`2.0`, `20.0`, `8.0`) causing `500 numeric field overflow`, `ManagementFeeService` multiplies by raw decimal (`0.02`), and `PreferredReturnService` / `CarriedInterestService` / `WaterfallCalculationService` divide decimals by `100` again—producing results **100× too small**!
   - Development startup wipes the entire database (`sequelize.drop({ cascade: true })` + `sync({ force: true })` at `stratcap/backend/src/db/database.ts:50-57`).

6. **Pervasive Frontend ↔ Backend Contract Drift & Duplicate/Orphaned Codebases**
   - **Unmounted backend routers:** `closing.ts`, `investorTransfer.ts`, and `enhancedAuthRoutes.ts` are never imported in `stratcap/backend/src/app.ts:87-102`. `Investment` and `SystemConfiguration`/`UserPreference` models have no mounted CRUD routes.
   - **Orphaned parallel frontend trees:** Over a dozen component trees (`components/capital-activity/`, `components/fees/`, `components/fund-family/`, `components/reporting/`, `components/waterfall/`, `components/closings/`, `components/investors/`, `components/credit-facility/`, `pages/commitments/`, `pages/transactions/`) are unimported by `stratcap/frontend/src/routes/index.tsx`, leaving **Commitments** and **Transactions** completely absent from the UI while **Documents** and **InvestorDetails** render raw placeholder text.
   - **Broken UI endpoints & forms:** Double `/api/api/` URLs (`/fund-families/:id` and `/auth/register`), wrong payload field names (`WaterfallCalculation`, `FundConfigurationWizard`, `CreditFacilityForm`), forms ignoring `:id` params (Edit creates duplicates on Funds and Investors), `MM-DD` vs `type="date"` (`YYYY-MM-DD`) on Fund Families, route parameter name mismatches (`:id` vs `facilityId` hanging Drawdown/Paydown on `"Loading..."`), and `validate()` never writing sanitized values back to `req.body` (`stratcap/backend/src/middleware/validation.ts:7-10`).

7. **Fabricated Financial Numbers & Disconnected Accounting**
   - Zero operational events (`CapitalCall`, `Distribution`, `Fee`, `CreditDrawdown`) post to `GeneralLedgerService`—the subledger and GL are completely disconnected.
   - `PerformanceAnalyticsService` invents NAV as `totalCalled * 0.3` (`stratcap/backend/src/services/PerformanceAnalyticsService.ts:328`), hardcodes terminal NAV = `0` in IRR (`:290`), and mocks benchmarks (`:194-206`). `GlobalEntityService.ts:640` hardcodes IRR as `Decimal(15)`.
   - `POST /api/analytics/funds/:id/scenarios` recurses infinitely (`createScenario` → `performRiskAnalysis` → `runMonteCarloSimulation` → `createScenario`) until Node.js crashes with `JavaScript heap out of memory` (`stratcap/backend/src/services/HypotheticalScenarioService.ts:131,268,501`).

---

## 3. Module-by-Module Live Verification Matrix

Every route and module below was exercised directly on isolated `$verify-stratcap` instances:

| Module | UI Route(s) | UI Live Status | API Live Status | Auth Enforced? | Data Integrity | Key Live Blockers |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Auth & Login** | `/auth/*` | Partial (`register` 404 `/api/api/`, `forgot-password` stub, `mfa-setup` UI crash) | Broken for real users; dev bypass returns mock admin | Bypassed (mock token works in prod) | **Critical**: Plaintext passwords; leaked reset tokens | Real JWTs fail `401 deactivated`; MFA disable skips code check |
| **Executive Dashboard** | `/` | Renders shell; all KPIs `$0` / `0 of N` | `GET /api/reports/dashboard` returns `byStatus:{"undefined":5}` | **None** on dashboard/funds/investors | **Zero/Stale**: Active Funds always 0 (`'active'` invalid enum) | Fees mocked empty; notification badge `3` hardcoded |
| **Fund Families** | `/fund-families/*` | List works; Create **400**; Detail **404** `/api/api/funds`; Edit wipes `settings`; Config stub | `POST` 201 (`MM-DD`); `PATCH` unvalidated; `/summary` returns `{}` | **None** | **Fake KPIs**: `$1.25B`, `28`, `1,247`, `14.2%` literals; Funds col shows `0` | `type="date"` vs `MM-DD`; `12-31` renders `12/31/2001` |
| **Funds** | `/funds/*` | List/search/delete work; Create fails defaults (`400`/`500`) & blocks non-USD; Edit creates **duplicate** | `POST` 201 (`data: null`), accepts 150% fee / `-0.2` carry; `PATCH` unvalidated | **None** | EUR/GBP display as `$` on detail page; strategy lost to untyped JSON | No asset-class/open-end/parent fields; `useParams` missing on Edit |
| **Fund Configuration** | `/fund-configuration/*` | Lists 4 **mock funds**; Wizard Create **400**; Wizard Edit **200** but saves nothing | No dedicated config API; hits `/api/funds` with wrong schema | **None** | **100% Mock/Discarded** | Duplicate route blocks in `stratcap/frontend/src/routes/index.tsx:174,212` |
| **Investors** | `/investors/*` | List/search work; Create silently blocked (Tax Residence); Detail is literal `"InvestorDetails"`; Edit creates **duplicate** | `POST` 201 allows `kycStatus:"approved"` bypass; `/due-diligence` broken | **None** | KYC/AML approve works, but due-diligence still returns `non-compliant` | Investor `type` enum too coarse (no pension/SWF/endowment) |
| **Investor Transfers** | `/investors/transfer/*` | Hardcoded fake LPs; 5-step wizard runs `setTimeout` (`writes: none`) | **404** (router `investorTransfer.ts` unmounted) | N/A (404) | **100% Simulated** | GP/Admin/KYC approvals are meaningless local checkboxes |
| **Commitments & Closings** | *(None in UI)* | **No UI route** (`pages/commitments` orphaned; `closings` orphaned) | `POST /commitments` **404** (no `InvestorClass`); `/attention` **400** (shadowed); `/workflow/steps` **500** (`this` unbound); `/closings` **404** (unmounted) | **None** (side-letter/recalc **401**) | **Deadlocked** (0 rows possible) | No `InvestorClass.create` anywhere in backend |
| **Capital Activities** | `/capital-activities/*` | List shows fake charts; Create **404** (`POST /api/capital-activities`); Detail is literal `"CapitalActivityDetails"` | Create calls/dist/approve **401**; templates **500** (alias bug); process-payments returns **200** on nonexistent ID | **None** (causes 401 on `req.user`) | **Fake Charts** (Jan–Jun $45M/$32M/$58M + 60/30/8/2% pie) | `DistributionService` allocates GP carry pro-rata to LPs |
| **Waterfall** | `/waterfall/*` | Form sends wrong keys (**400**), then renders **fabricated "Simulated" 100% GP Carry**; History is literal `"WaterfallHistory"` | `/calculate` & `/hypothetical` **500** (`DecimalError`); `/pref` & `/carry` **100× too small**; `/validate` on nonexistent ID returns `200 isValid:true` | **None** (approve defaults to `userId=1`) | **Dangerous Mock Fallback & Broken Math** | Tier 1 drains 100%; catch-up always 0; `promote` throws |
| **Transactions** | *(None in UI)* | **No UI route** (`/transactions` redirects to `/`) | `GET` 200 empty; `POST` blocked by Commitment deadlock | **None** | Empty | Reversal not wrapped in DB transaction; uses `parseFloat` |
| **Fee Management** | `/fee-management/*` | Dashboard hangs **~50s** on sequential timeouts, then shows fake Jul–Dec chart & `$500K Other Fees`; Form uses fake funds, miscalculates quarterly fee as full annual, fake `setTimeout` save | `/health` 200; **all 13 other `/api/fees/*` routes hang forever** (`HTTP 000`) | **None** | **100% Hung API + Mock UI** | `validateQuery` passed as middleware without `(schema)`; no waiver route |
| **Credit Facilities** | `/credit-facilities/*` | List **404**; Create **403**; Drawdown/Paydown stuck on `"Loading..."` (`:id` vs `facilityId`) | `GET /` **404**; all 23 other routes **403** (admin) / **401** (real users); **DB tables do not exist** | `protect` + impossible roles | **Completely Dead** | `init*()` never called; UUID `fundId` vs INTEGER `Fund.id`; UI/API payload mismatch |
| **General Ledger** | `/general-ledger/*` | No JE list; Account dropdown empty (**403**); Validate/Save/Trial Balance **403** | `POST /accounts` **201** (only working route, fails child accounts); all other 11 routes **403** (admin) / **401** (real users); `GET /journal-entries` **404** | `protect` + mismatched roles | **Zero GL integration** from operational events | Global CoA (no fund-level books); TB drops abnormal balances |
| **Global Entities** | `/global-entities` | Calls nonexistent `GET /directory` (**404**) | `/metrics`/`/search` 200 empty; `/cross-fund` **500** (`fund.fundType`); `/performance-comparison` **500**; all summaries **404** | `protect` + roles | Empty (`GlobalEntities` never populated); hardcoded 15% IRR in code | Nothing inserts rows into `GlobalEntities` |
| **Data Analysis (Pivots)** | `/data-analysis/*` | **403** on load; execute target `/pivot-tables/execute-temp` **404** | **All 12 routes inaccessible** (**403** for admin; **401 deactivated** for real analyst/manager) | `protect` + excludes `admin` | Unreachable | Impossible to use for any user role |
| **Reports & Analytics** | `/reports/*` | **0 API calls** across all 4 pages; hardcoded `$2.4B / 18.2% IRR / 2.8x` & `setTimeout` builder; Viewer stub | `/reports/*` detail routes **400** (reversed Joi rename); Excel exports **500** (`bookType excel`); Statements & Tax Package **500** (`Fund` assoc bug); Scenarios **OOM-crashes API** | Reports: **None**; Analytics: `auth` | **Fake UI + Broken/Crashing Backend** | Pivot/viz exports pollute repo `stratcap/backend/exports/` |
| **Documents** | `/documents/*` | Bare `<div>Document List</div>` stubs on all 4 routes | `GET`/`POST /` **404**; **all 12 defined routes hang forever** (`HTTP 000`) | `auth` | **100% Unusable** | `validate` factory passed as middleware; `/search` shadowed by `/:documentId` |
| **System & User Config** | `/configuration/*` | **404** on load & save (`/api/configuration/*`) | **No routes mounted** in `app.ts` | N/A (404) | Non-persistent | `ConfigurationService` orphaned from Express |

---

## 4. Multi-Strategy GP Capability Matrix (PE vs. Hedge Funds vs. Real Estate)

Legend: Works end-to-end (none today) · ⚠️ Partial / Exists in code but broken or unmounted · ❌ Absent

| Institutional GP Capability | Private Equity | Hedge Funds | Real Estate | StratCap Current Reality (`file:line`) |
| :--- | :---: | :---: | :---: | :--- |
| **Asset-Class / Strategy Taxonomy** | ❌ | ❌ | ❌ | `Fund.type` is vehicle structure only (`master\|feeder\|parallel\|subsidiary`, `stratcap/backend/src/models/Fund.ts:116`); no strategy or open/closed flag. |
| **Master-Feeder / Parallel / SPV Linking** | ⚠️ | ❌ | ❌ | Enum labels exist, but no `parentFundId` / `masterFundId` FK or pari-passu allocation engine. |
| **Multi-Currency Operations (USD/EUR/GBP)** | ⚠️ | ⚠️ | ⚠️ | API stores 3-char string (unvalidated, accepts `ZZZ`); UI blocks creating non-USD (`FundForm.tsx:225`) & displays `$` (`FundDetails.tsx:104`). |
| **Closed-End Commitments & Side Letters** | ⚠️ | N/A | ⚠️ | Blocked by missing `InvestorClass` API; side-letter terms return `401`; no MFN or LPAC workflows. |
| **Multi-Close Equalization** | ⚠️ | N/A | ⚠️ | `EqualizationService` uses float math + hardcoded 3.5% rate (`EqualizationService.ts:397`); `closing.ts` unmounted. |
| **Open-Ended Subscriptions / Redemptions** | N/A | ❌ | ❌ *(Core RE)* | Zero hits in backend; no redemption queues, notice periods, gates, lock-ups, or side pockets. |
| **Unitized NAV / Share Series / Equalization Shares** | N/A | ❌ | ❌ *(ODCE)* | Zero backend support; `PerformanceAnalyticsService.ts:328` invents NAV as `totalCalled * 0.3`. |
| **Capital Calls & Recallable / Recycling** | ⚠️ / ❌ | N/A | ⚠️ / ❌ | Call create returns `404` (UI) / `401` (API); no remainder rounding; zero recallable/recycling support. |
| **Portfolio Deals / Properties (`Investment`)** | ❌ | ❌ | ❌ | Snapshot `Investment.ts` model has **zero CRUD routes**, no valuation history, no property NOI/cap rate/occupancy/DSCR. |
| **European Whole-Fund Waterfall** | ⚠️ | N/A | ⚠️ | Crashes `500 DecimalError`; even fixed, Tier 1 distributes 100% leaving pref/catch-up/carry at `0` (`WaterfallCalculationService.ts:216`). |
| **American Deal-by-Deal & Clawback Escrow** | ❌ | N/A | ❌ | `calculateAmericanCarriedInterestWithCatchUp` & `calculateClawback` never called; no deal ledger or escrow persistence. |
| **RE Multi-Tier IRR / Equity-Multiple Promote** | N/A | N/A | ❌ | `promote` enum exists (`WaterfallTier.ts:137`) but throws `Unknown tier type` in switch; no IRR/EM hurdle tiers. |
| **HF High-Water Mark (HWM) & Crystallization** | N/A | ❌ | N/A | Zero hits in backend; no loss carryforward, crystallization on redemption, or incentive fee on NAV. |
| **Management Fees, Step-Down & Offsets** | ⚠️ / ❌ | ❌ | ❌ | All 13 fee API routes hang; flat `rate * days/365` only; no committed→invested step-down, no offset carryforward, no RE acq/dev/disp fees. |
| **Credit Facilities / Sub-Lines / Property Debt** | ⚠️ | ❌ | ❌ | `subscription_line` enum exists, but tables uninitialized & all routes `403`/`404`; no LP collateral borrowing base, no HF prime/margin, no RE mortgage/LTV/construction draws. |
| **Secondary LP Transfers** | ⚠️ | ⚠️ | ⚠️ | UI wizard is a hardcoded `setTimeout` simulation; backend `investorTransfer.ts` unmounted. |
| **Fund-Level General Ledger & Subledger Sync** | ⚠️ / ❌ | ❌ | ❌ | Global CoA (no per-fund books), no automated posting from calls/dist/fees/debt, TB drops abnormal balances, all read/post routes `403`/`401`. |
| **LP Statements, ILPA Reporting & Tax (K-1s)** | ❌ | ❌ | ❌ | Statements & Tax Package crash `500` (`Fund` assoc bug); K-1 is a comment stub (`InvestorStatementService.ts:977`); UI reports are 100% mock. |
| **Performance Analytics (IRR / TVPI / TWR / Risk)** | ⚠️ | ❌ | ⚠️ | Float Newton-Raphson IRR ignores terminal NAV (`0`) & fees; "TWR" isn't valuation-based; scenarios **OOM-crash the server**; Monte Carlo overwrites global `Math.random`. |

---

## 5. Deep End-to-End Workflow Walkthroughs & Live Proof

### 5.1 Multi-Strategy Fund Structuring, Dashboard & Multi-Currency

- **Executive Dashboard (`/`):** Even with 6 funds (including Fund 3 moved to `investing`) and 10 LPs created, the dashboard displays **`Total AUM $0 | Active Funds 0 of 6 | Total Commitments $0 | Active Investors 0 of 10 | Net IRR 0.0% | MOIC 0.00x`** and a hardcoded red `3` notification badge (`stratcap/frontend/src/components/layout/Header.tsx:42`). `Active Funds` can **never** be non-zero because `stratcap/frontend/src/components/Dashboard/Dashboard.tsx:80` filters `status === 'active'`, which is rejected by the backend (`400 Invalid fund status`, valid values: `fundraising | investing | harvesting | closed`).
- **Fund Families (`/fund-families/*`):**
  - The list page displays four hardcoded literal KPI tiles (`$1.25B`, `28`, `1,247`, `14.2%`, `stratcap/frontend/src/components/FundFamilies/FundFamilyList.tsx:43-64`) and shows `0` in the Funds column despite 6 attached funds.
  - Creating `Summit Multi-Strategy GP` via UI always fails with `400`: `FundFamilyForm.tsx:312` renders `<input type="date">` (`YYYY-MM-DD`) while `stratcap/backend/src/middleware/validation.ts:102` enforces `/^\d{2}-\d{2}$/` (`MM-DD`).
  - Viewing `/fund-families/2` triggers `404 GET /api/api/funds?fundFamilyId=2` (double `/api/api/` at `FundFamilyDetails.tsx:87`), renders `fiscalYearEnd: "12-31"` as **`12/31/2001`** (`:281`), and saving Edit **wipes custom `settings` JSON** (`FundFamilyForm.tsx:76`). `/fund-families/:id/configuration` is a literal `"available here soon"` placeholder.
- **Creating PE, Hedge Fund & Real Estate Vehicles (`/funds/*`, `/fund-configuration/*`):**
  - Submitting `/funds/new` with default values fails `400 ("hardCap" is not allowed to be empty)`, then `500 numeric field overflow` because defaults (`2.0`, `20.0`, `8.0`) are labelled `%` (`FundForm.tsx:24-26`) while Postgres columns are `DECIMAL(5,4)` (max `9.9999`).
  - **Non-USD funds cannot be created in the UI:** Clearing the Currency input snaps it back to `USD` (`formData.currency || 'USD'` with `maxLength={3}` at `FundForm.tsx:225-227`), blocking EUR/GBP entry and failing Yup silently with no error rendered.
  - Creating funds via API (`Summit Multi-Strat Offshore Feeder` in `EUR`, `Summit RE Value-Add II` in `GBP`, `London Office PropCo SPV` as `subsidiary`) returns `201 { data: null }` (ES2022 shadowing of `fund.id` at `FundController.ts:10-12`), drops top-level `assetClass`/`openEnded`/`masterFundId`, and accepts nonsensical values (`managementFeeRate: "1.5"` [150%], `carriedInterestRate: "-0.2"`, `currency: "ZZZ"`).
  - **Visual multi-currency contradiction:** On `/funds/4`, the left column reads **`Currency: EUR`** while the right column renders **`Target Size: $750,000,000`** and **`Hard Cap: $1,000,000,000`** because `FundDetails.tsx:104` hardcodes `'USD'`.
  - **Edit creates duplicates:** Opening `/funds/3/edit` shows a blank `"Create New Fund"` form and submits `201 POST /api/funds`, creating a duplicate fund instead of updating Fund 3 (`FundForm` never calls `useParams`).
  - **Fund Configuration Wizard (`/fund-configuration/*`):** Lists 4 fake funds (`Growth Fund IV`, `Venture Fund V`, etc. at `FundConfigurationList.tsx:43`); new-fund submit fails `400` due to mismatched field names (`fundName`/`fundCode`/`fundType`/`configuration`); edit submit returns `200` + success toast while **silently discarding every wizard setting** (including fund type PE/VC/RE/HF, jurisdiction, and lock-up).

### 5.2 LP Onboarding, KYC/AML, Commitments, Closings & Secondary Transfers

- **Investor Creation & Editing (`/investors/*`):**
  - UI create fails silently (`writes: none`) when optional `Tax Residence` is blank; once filled, the API rejects every other empty optional text field (`400 ... is not allowed to be empty`). Only filling every field works as a workaround, and the page stays on `/investors/new` with no confirmation.
  - `/investors/1` renders only the bare string **`InvestorDetails`** (`stratcap/frontend/src/components/Investors/InvestorDetails.tsx:4-10`). `/investors/1/edit` shows a blank create form and `POST`s a **duplicate investor**.
  - **Compliance bypass:** `POST /api/investors` accepted `kycStatus: "approved"` and `amlStatus: "approved"` straight at creation for a Cayman offshore feeder because `validation.ts:7-10` never assigns Joi's stripped output back to `req.body`. Conversely, after legitimately approving KYC + AML via `PATCH`, `GET /api/investors/7/due-diligence` returns **`overallStatus: "non-compliant"`** with empty objects due to ES2022 model shadowing.
- **Commitments, Investor Classes & Closings:**
  - `POST /api/commitments` fails with `404 Investor class not found for this fund` (with `investorClassId: 1`) or `400 "investorClassId" is required` (without). Zero endpoints create an `InvestorClass`.
  - `GET /api/commitments/attention` returns `400 "id" must be a number` (shadowed by `GET /:id` at `routes/commitment.ts:11`); `GET /api/commitments/workflow/steps` crashes `500` (unbound `this` at `CommitmentController.ts:581`); `PUT /api/commitments/1/side-letter-terms` returns `401 User not authenticated`.
  - Every `/api/closings/*` and `/api/investor-transfers/*` request returns `404` because `routes/closing.ts` and `routes/investorTransfer.ts` are unmounted.
  - `/investors/transfer/new` populates hardcoded fake LPs (`ABC Pension Fund`, `XYZ Family Office`, `InvestorTransferWizard.tsx:464-466`) and completes via a `setTimeout` mock (`writes: none`).
- **Global Entities (`/global-entities`):** UI hits nonexistent `GET /api/global-entities/directory` (`404`); `/analytics/cross-fund` crashes `500 column fund.fundType does not exist`; `/performance-comparison` crashes `500 invalid input syntax for type integer: "[object Object]"`; all `/funds/:id/summary` and `/investors/:id/summary` calls return `404` because nothing writes to `GlobalEntities`.

### 5.3 Capital Activities, Waterfalls & Transactions

- **Capital Activities (`/capital-activities/*`):**
  - `/capital-activities` renders hardcoded monthly call/distribution charts ($45M/$32M/$58M) and a 60/30/8/2% pie chart with **0 database records** (`CapitalActivityList.tsx:375-391`).
  - Submitting `/capital-activities/new` fails `404 POST /api/capital-activities` (`services/api.ts:188`). `/capital-activities/1` renders literal `"CapitalActivityDetails"`.
  - Direct API calls to `POST /api/capital-activities/capital-calls`, `/distributions`, and `/:id/approve` all return **`401 User not authenticated`** even with a valid Bearer header because `routes/capitalActivity.ts` never attaches auth middleware.
  - `GET /api/capital-calls/template/3` and `/distributions/template/3` crash `500` (`Commitment is associated to Fund using an alias...`); **`POST /api/capital-activities/1/process-distribution-payments` returns `200 "processed successfully"` for an activity that does not exist** (`DistributionService.ts:366-403`).
  - In code, `DistributionService.ts:233-237` performs no waterfall and **allocates GP carried interest pro-rata to LPs**, adding it into LP `totalDistribution`.
- **Waterfall Modeling (`/waterfall`, `/waterfall/history`, `/api/waterfall/*`):**
  - All three GP scenarios driven in UI (PE European `$750M`, RE Promote `$320M`, American `$40M`) failed with **`400 POST /api/waterfall/calculate ("distributionAmount" is required, "distributionDate" is required)`** because `WaterfallCalculation.tsx:316-321` sends `{ totalProceedsAmount, asOfDate }`.
  - Immediately after the `400`, the UI renders a **fabricated `"Simulated"` waterfall** showing **`LP Distribution $0 (0.0%) | GP Distribution $750M (100.0%) | Effective Carry 100.0% (Actual realized)`**. `/waterfall/history` renders literal `"WaterfallHistory"`.
  - Calling `POST /api/waterfall/calculate` or `/hypothetical` directly with valid API fields crashes **`500 [DecimalError] Invalid argument: undefined`** at `WaterfallCalculationService.ts:387` (ES2022 shadowing on `fund.preferredReturnRate`).
  - **Proven Live Mathematical Defects (even on endpoints returning `200`):**
    - `POST /api/waterfall/preferred-return/calculate` (`$100M`, `0.08`, `1095 days`) returned **`$240,000`** instead of **`$24,000,000`** (100× too small due to double division by 100 at `PreferredReturnService.ts:92`).
    - `POST /api/waterfall/carried-interest/calculate` (`$50M` dist, `20%` carry, `$150M` returned, `$100M` contributed, `8%` hurdle) returned **`gpAmount: "$100,000"`** (100× too small; should be `$10,000,000`) and **`hurdleAmount: "$80,000"`**.
    - Sending `totalReturned: "$80,000,000"` on `$100,000,000` contributed (LPs still underwater by $20M) still returned **`hurdleMet: true`** and charged carry, because `CarriedInterestService.ts:92-93` checks `totalReturned >= contributions * rate/100` instead of return of capital + accrued pref. Passing `previousCarriedPaid: "$8M"` was completely ignored.
    - `GET /api/waterfall/1/validate` on a **nonexistent calculation** returned **`200 { isValid: true }`**.
    - Even if the ES2022 crash were patched, the default waterfall engine is structurally broken: Tier 1 (`type: 'distribution'`, `WaterfallCalculationService.ts:216-217,359-364`) distributes 100% of proceeds with no cap at contributed capital, starving Preferred Return, Catch-Up, and Carry; GP Catch-Up (`:256-266`) uses the wrong base and always evaluates to `0`; `customTiers` is ignored; and `promote` throws `Unknown tier type`.
- **Transactions (`/api/transactions/*`):** No UI route exists (`/transactions` redirects to `/`). API `GET` returns empty `200`; `POST` requires a valid `commitmentId` (blocked by `InvestorClass`). `TransactionController` uses `parseFloat` and executes reversals outside a database transaction.

### 5.4 Fee Management, Credit Facilities & General Ledger

- **Fee Management (`/fee-management/*`, `/api/fees/*`):**
  - `GET /api/fees/health` returns `200` unauthenticated; **all 13 operational fee routes hang indefinitely (`HTTP 000`)** because `routes/fees.ts:54-165` passes `validateQuery` directly as middleware. No waiver route exists (`GET /api/fees/waivers` → `404`).
  - `/fee-management` fires 5 sequential requests that each time out at 10s (~50s blank load), then displays `$0` KPIs alongside hardcoded `Other Fees: 500000` (`FeeManagementDashboard.tsx:375`) and a fabricated Jul–Dec chart (with clipped Y-axis `.000000`).
  - `/fee-management/calculation` and `/fee-management/calculations/new` (duplicate routes) list hardcoded fake funds (`Growth Fund III`, `Venture Fund IV`, `Real Estate Fund I`), compute **`$4,500,000` (a full annual fee instead of `$1,125,000`)** on a quarterly `$300M @ 1.5%` calculation (`FeeCalculationForm.tsx:189`), and fake saving via a 1-second `setTimeout` (`writes: none`).
- **Credit Facilities & Borrowing Base (`/credit-facilities/*`, `/api/credit-facilities/*`):**
  - `GET /api/credit-facilities` returns **`404`** (no root route exists), producing double red error toasts on `/credit-facilities`.
  - All 23 other endpoints return **`403`** to the mock `admin` (routes require nonexistent `fund_manager` / `credit_admin`) and **`401 deactivated`** to real users.
  - Beneath the RBAC wall, `initCreditFacility`, `initCreditDrawdown`, `initCreditPaydown`, and `initBorrowingBase` are **never called**—so none of the four database tables exist—and `CreditFacility.fundId` is a `UUID` pointing to `Funds.id` (`INTEGER`).
  - `/credit-facilities/1/drawdown` and `/paydown` hang on **`"Loading..."`** forever with zero API calls because the route param is `:id` (`routes/index.tsx:223-224`) while the components read `facilityId`. Even `CreditFacilityForm` sends mismatched keys (`originalAmount` vs `totalCommitment`, `interestType` vs `rateType`, percentage vs fraction, missing `effectiveDate`).
- **General Ledger & Trial Balance (`/general-ledger/*`, `/api/general-ledger/*`):**
  - `POST /api/general-ledger/accounts` is the **only** route accessible to `admin` (`201` created `1000 Cash`, `3000 Partners Capital`, `4100 Management Fee Income`), yet creating a child account under an active parent fails `400 "Parent account is not active"` (ES2022 shadowing on `GLAccount.isActive`).
  - `GET /accounts`, `GET /trial-balance`, and all journal entry endpoints return **`403`** to `admin` (`fund_manager`/`accountant` required; `admin` excluded from `/trial-balance`) and **`401 deactivated`** to real users. `GET /api/general-ledger/journal-entries` does not exist (`404`).
  - In UI, `/general-ledger/journal-entries` renders only the creation form with an empty account dropdown (`403`), and `/general-ledger/trial-balance` fails `403`. In code, `GeneralLedgerService.ts:477-482` silently drops abnormal balances so the trial balance will fail to foot, the Chart of Accounts has no `fundId` (no per-fund books), and zero operational services post journal entries.

### 5.5 Reporting, Analytics, Data Analysis, Documents & Configuration

- **Reports (`/reports/*`, `/api/reports/*`):**
  - All 4 report UI screens make **zero API calls**: `/reports` shows 6 fake reports (`Q4 2023 Performance Report by John Smith`), `/reports/builder` runs a 3-second `setTimeout` with `mockChartData`, `/reports/preview` renders hardcoded **`18.2% Net IRR | 2.8x Multiple of Money | $2.4B Total Value`**, and `/reports/1` shows only `"Report Viewer"`.
  - All 6 fund/investor/family API endpoints (`/fund/1/performance`, `/investor/1/portfolio`, `/fund/1/comprehensive`, `/fund-family/1/consolidation`, `/investor/1/positions`, `/fund/1/fees`) fail **`400 "\"id\" is required, \"fundId\" is not allowed"`** because `routes/report.ts:37-69` calls `schemas.id.rename('id', 'fundId')` backwards.
  - Every Excel export crashes **`500 "Unrecognized bookType |excel|"`** (`ReportController.ts:1194`, `ExportService.ts:310,375`); `/export/fee_calculations` crashes **`500 "Commitment is not associated to FeeCalculation!"`**.
- **Analytics, Scenarios & Investor Statements (`/api/analytics/*`):**
  - **Remote OOM Server Crash (DoS):** `POST /api/analytics/funds/1/scenarios` hung and killed the backend process with `FATAL ERROR: JavaScript heap out of memory` due to infinite recursion between `createScenario` → `performRiskAnalysis` (1,000 sims) → `runMonteCarloSimulation` → `createScenario` (`HypotheticalScenarioService.ts:131,268,501`).
  - **Investor Statements & Tax Packages (K-1s):** Both `GET /investors/1/funds/1/statements` and `/tax-package?taxYear=2025` crash **`500 "Fund is not associated to Fund!"`** because `InvestorStatementService.ts:224` includes `Fund` instead of `FundFamily`.
  - **Repo filesystem pollution:** `POST /api/analytics/export/pivot-table` and `GET /api/analytics/funds/1/export/visualization` ignore `UPLOAD_DIR` and write files straight into `stratcap/backend/exports/` inside the source tree (including a 56-byte fake `.png`).
- **Data Analysis (`/data-analysis/*`):** UI fails `403` on load and targets nonexistent `POST /api/data-analysis/pivot-tables/execute-temp` (`404`). Backend routes exclude `admin` (`403`) and lock out real `analyst`/`viewer` tokens (`401 deactivated`)—making the entire module unreachable to every user.
- **Documents (`/documents/*`):** All 4 UI routes are bare `<div>Document ...</div>` placeholders (`routes/index.tsx:255-260`). Live `curl --max-time 5` probes confirmed that `GET`/`POST /api/documents` return `404` and **every defined document route (`/upload`, `/search`, `/:id`, `/approvals/pending`, `/statistics`, `/entity/fund/1`) hangs indefinitely** due to the `validate` middleware bug.
- **Configuration (`/configuration/*`):** `/configuration/system` and `/configuration/preferences` both hit nonexistent `/api/configuration/*` (`404`); saving preferences fails `404 PUT /api/configuration/preferences`.

### 5.6 Security, Authentication & RBAC Live Exploit Matrix

Every vulnerability below was confirmed live against isolated test instances:

| Severity | Vulnerability / Exploit | Live Observed Proof | Exact Location |
| :---: | :--- | :--- | :--- |
| **CRITICAL** | **Hardcoded admin backdoor token works in production** | `Authorization: Bearer mock-jwt-token-for-testing` (header or `jwt` cookie) returns `200 admin` on protected routes with **no `NODE_ENV` check** | `stratcap/backend/src/middleware/auth.ts:61-80` |
| **CRITICAL** | **Passwords stored in plain text & echoed on registration** | `POST /api/auth/register` echoes `"password": "Passw0rd!Strong1"` in `201` JSON; DB `SELECT` confirmed plaintext storage (ES2022 shadowing bypasses bcrypt hook) | `models/User.ts:30,133-135`, `services/authService.ts:46` |
| **CRITICAL** | **Self-registration privilege escalation to `admin`** | `POST /api/auth/register` with `{"role":"admin"}` returned `201` creating an `admin` account | `middleware/validation.ts:65`, `services/authService.ts:42` |
| **CRITICAL** | **Password reset token leaked in HTTP response + email enumeration** | `POST /api/auth/password/forgot` returned `200 {"message":"bfdd5a46...4ccb"}` (raw token) for valid emails vs generic text for unknown emails | `services/authService.ts:249,268-270`, `controllers/authController.ts:258-262` |
| **CRITICAL** | **9 core API modules completely unauthenticated** | Unauthenticated `curl` got `200` with live data on `/api/funds`, `/investors`, `/fund-families`, `/commitments`, `/transactions`, `/reports/dashboard`, `/fees/health`, `/waterfall/fund/1`, `/capital-activities` | `stratcap/backend/src/app.ts:88-96` |
| **CRITICAL** | **One-request Remote DoS (OOM server crash)** | Single `POST /api/analytics/funds/1/scenarios` killed Node.js (`JavaScript heap out of memory`) | `services/HypotheticalScenarioService.ts:131,268,501` |
| **HIGH** | **Every real user permanently locked out** | Real signed JWTs for active DB users (`is_active=t`) rejected with `401 "Your account has been deactivated"` | `middleware/auth.ts:97`, `models/User.ts:33` |
| **HIGH** | **MFA disabled with arbitrary code (`000000`) & UI crashes on setup** | `POST /api/auth/mfa/disable` with `000000` returned `200 "MFA disabled successfully"`; `/auth/mfa-setup` crashed (`backupCodes.map` undefined) | `components/Auth/MFASetup.tsx:82,440`, `services/authService.ts:158-167` |
| **HIGH** | **Unauthenticated `/health/secrets` & stack traces in every error** | `GET /health/secrets` returned `200` with secret health status; every `400`/`404` leaks absolute server paths in `stack` | `app.ts:72-84`, `middleware/errorHandler.ts:58` |
| **HIGH** | **Zero tenant isolation, zero audit trail, plaintext TIN/Tax ID** | No query scopes funds/investors by user's `FundFamily`; `AuditLog.createAuditEntry` is never called; live `InvestorEntity.taxId` is plaintext (`InvestorEntitySecure` unused) | `models/InvestorEntity.ts:97-99`, `models/AuditLog.ts:127` |
| **MEDIUM** | **JWTs stored in `localStorage` + weak secret fallback + global rate limit** | Tokens persisted in `localStorage` (`store/slices/authSlice.ts:38-39`); fallback secret `'development-secret-key'` (`config/config.ts:60-65`); strict login rate limiter lives in unmounted `enhancedAuthRoutes.ts` | `routes/enhancedAuthRoutes.ts:23-26` |

---

## 6. Deep Asset-Class Gap Analysis (GP Perspective)

### Private Equity (Buyout / Growth / Venture)
StratCap's schema was clearly conceived around closed-end Private Equity, making PE the **only** strategy that can be salvaged without a ground-up data-model redesign—yet even for PE it lacks core institutional pillars:
1. **No Portfolio Deal Layer:** `stratcap/backend/src/models/Investment.ts` has zero API endpoints and no valuation history (cost, FMV marks by quarter, realized/unrealized proceeds, write-offs). Without deal-level cash flows and marks, **American deal-by-deal waterfalls**, deal IRR/MOIC, and true Fund NAV are impossible.
2. **Broken Carry, Catch-Up & Clawback:** Even after fixing ES2022 shadowing and the 100× rate bug, the GP needs a real European whole-fund waterfall (Return of Capital capped at contributed capital → compounded/IRR Preferred Return → configurable 50%/80%/100% GP Catch-Up on *profit*, not total distributions → 80/20 split), American deal-by-deal with loss carryforward, and GP **clawback/escrow tracking**.
3. **Missing PE Fund Operations:** No recallable distributions / capital recycling, no management fee step-down from committed capital to invested cost basis post-investment period, no fee-offset carryforward or percentage split (e.g., 80%/100% transaction & monitoring fee offsets), no LPAC/side-letter MFN election tracking, and no ILPA-compliant quarterly capital account or Schedule K-1 generation.
4. **No True Sub-Line Collateral Engine:** A PE subscription credit line requires a dynamic **Borrowing Base** tied to each LP's uncalled commitment, credit rating/advance rate (included vs. excluded investors), and concentration caps—not just static table stubs.

### Hedge Funds (Long/Short, Multi-Strategy, Credit, Quant)
StratCap is **fundamentally mismatched** for Hedge Funds. Attempting to administer a Hedge Fund on StratCap today forces a GP to abuse a closed-end commitment schema (required `vintage` and `preferredReturnRate`, opaque `settings` JSON):
1. **Open-Ended / Evergreen Capital Architecture:** Hedge funds do not operate on fixed commitments and capital calls; they require **monthly/quarterly subscriptions and redemptions**, notice periods, **hard/soft lock-ups**, investor-level and fund-level **gates**, and **side pockets** for illiquid holdings.
2. **Unitized NAV & Series / Equalization Accounting:** Every dealing date requires a fund-level and class-level **NAV per share/unit**, supporting either **Series Accounting** (each subscription date issues a new series rolled up at crystallization) or **Equalization Shares / Depreciation Deposit** adjustments so LPs entering at different NAVs pay exact incentive fees.
3. **Performance / Incentive Fees:** Requires per-investor/per-series **High-Water Mark (HWM)** tracking, loss carryforward recovery, optional benchmark/SOFR hurdles, and **crystallization** at fiscal year-end and on partial/full redemptions.
4. **Master-Feeder, Financing & Risk Analytics:** Requires linked onshore/offshore feeder-to-master allocation accounting (tax/P&L splits), prime-brokerage/margin/repo financing & FX share-class hedging, and true valuation-based **Time-Weighted Return (TWR)**, Sharpe, Sortino, beta, and peak-to-trough drawdown reporting.

### Real Estate (Core / Core-Plus / Value-Add / Opportunistic)
Real Estate sits between PE (closed-end Value-Add/Opportunistic) and Hedge Funds (open-end Core/ODCE), plus introduces a **property-asset layer** StratCap completely lacks:
1. **Property SPVs, Joint Ventures & Tax Blockers:** Real Estate GPs manage multi-tier legal trees (Fund → REIT/UBTI Blocker → HoldCo → JV with Operating Partner → Property SPV). StratCap has no parent-child entity graph, no JV waterfall (property-level promote distinct from fund-level carry), and no REIT/blocker modeling.
2. **Multi-Tier IRR & Equity-Multiple Promote Waterfalls:** Real Estate waterfalls routinely use 3–5 IRR and/or Equity-Multiple hurdles (e.g., 8% pref → 70/30 to 12% IRR / 1.5x EM → 60/40 to 18% IRR / 2.0x EM → 50/50). StratCap's `promote` tier throws `Unknown tier type` and IRR isn't connected to the waterfall engine at all.
3. **Operating Income vs. Capital / Refinancing Cash Flows:** RE funds distinguish recurring rental-income distributions (current yield) from return-of-capital, refinancing proceeds, and disposition gains—and charge distinct **acquisition, asset-management, property-management, construction/development, and disposition fees**.
4. **Property-Level Debt & Operational KPIs:** Unlike PE fund-level subscription lines, RE funds carry asset-level mortgages, mezzanine debt, and **construction loan draw schedules** monitored via **LTV, DSCR, debt yield, NOI, cap rate, occupancy, and WALT**—none of which exist anywhere in StratCap.

---

## 7. Prioritized Remediation Roadmap

### P0 — Stop the Bleeding & Unblock the Core Operational Loop (Week 1–2)
1. **Fix ES2022 Sequelize Class-Field Shadowing:** Set `"useDefineForClassFields": false` in `stratcap/backend/tsconfig.json` (or convert model attributes to `declare` fields) and add integration tests asserting `id`, `isActive`, `password` (bcrypt hash), `preferredReturnRate`, and `taxId` read/write cleanly.
2. **Close Critical Security Holes Immediately:**
   - Remove the unguarded `mock-jwt-token-for-testing` bypass from `stratcap/backend/src/middleware/auth.ts:61-80` and dev login bypass from production builds.
   - Attach `protect` across all 9 unauthenticated routers in `stratcap/backend/src/app.ts:88-96` and guard `/health/secrets`.
   - Remove plaintext password from register response, disallow `role: "admin"` on public self-registration, stop returning reset tokens in `/password/forgot`, enforce MFA code verification on `/mfa/disable`, and strip `stack` from error responses.
   - Fix infinite recursion OOM DoS in `stratcap/backend/src/services/HypotheticalScenarioService.ts:131,268,501` and stop overwriting global `Math.random`.
3. **Fix Hung Middleware & Unblock `InvestorClass`:**
   - Replace bare `validate` / `validateQuery` references in `stratcap/backend/src/routes/fees.ts` and `stratcap/backend/src/routes/document.ts` with invoked `validate(schema)` / `validateQuery(schema)` middleware, and make `validate()` write Joi's sanitized value back to `req.body`.
   - Add `InvestorClass` CRUD routes (plus auto-create a default class when a Fund is created) so Commitments, Capital Calls, Distributions, and Transactions are unblocked.
   - Align RBAC roles across all route files to `User.role` enum (`admin | manager | analyst | viewer`, or expand the enum consistently).

### P1 — Reconcile Contracts, Wire Built Modules & Purge Fake UI Data (Week 3–5)
4. **Fix Core CRUD & Form/API Contracts:**
   - Standardize rate storage/transport (e.g., `DECIMAL(8,6)` decimals in DB, explicit `%`↔decimal conversion at API/UI boundary—never divide decimals by 100 twice).
   - Fix `FundForm` & `InvestorForm` Edit mode (`useParams` + load record + `PATCH`), fix non-USD currency input and dynamic currency formatting in `FundDetails`, fix `FundFamilyForm` `MM-DD` input and double `/api/api/` URLs, fix `report.ts` reversed Joi `.rename()`, fix `ExportService` `xlsx` bookType + `UPLOAD_DIR` export path, fix `InvestorStatementService.ts:224` `FundFamily` association, and fix route-shadowing order (`/:id` after static paths).
   - Wire `CapitalActivityForm` to the real `/capital-calls` & `/distributions` endpoints, bind `CommitmentController` methods, mount `routes/closing.ts`, `routes/investorTransfer.ts`, and `routes/enhancedAuthRoutes.ts`, initialize the 7 uninitialized Sequelize models (fixing `CreditFacility.fundId` to `INTEGER`), and expose `Commitments`, `Transactions`, and `Configuration` in the router & sidebar.
5. **Eliminate Every Hardcoded / Simulated UI Fallback:** Delete fabricated `$1.25B` / `$2.4B` / `100% Simulated Carry` / `$500K Other Fees` / `setTimeout` saves across `FundFamilyList`, `CapitalActivityList`, `WaterfallCalculation`, `FeeManagementDashboard`, `FeeCalculationForm`, `FundConfigurationList`, `InvestorTransferWizard`, `ReportsList`, `ReportBuilder`, and `ReportPreview`; replace placeholder stubs (`InvestorDetails`, `CapitalActivityDetails`, `WaterfallHistory`, `Documents`) with real views and consolidate the duplicate component trees.

### P2 — Financial Math, Accounting & Compliance Hardening (Week 6–8)
6. **Rebuild Waterfall, Fee & Performance Math:** Fix European waterfall Tier 1 cap at contributed capital, fix compounding/IRR preferred return from actual contribution dates, fix GP catch-up on profit (`pref * c / (1 - c)`), stop allocating carry to LPs in `DistributionService`, add quarterly proration & step-down to `ManagementFeeService`, add cumulative offset carryforward, replace invented `NAV = totalCalled * 0.3` and float Newton-Raphson with real mark-to-market XIRR (`Decimal.js` + bracketing).
7. **Connect Subledger to Fund-Scoped General Ledger:** Add `fundId` to `GLAccount`/`JournalEntry`, fix abnormal-balance trial balance footing, and post automated double-entry journal entries on capital calls, distributions, fees, and credit drawdowns/paydowns. Enforce `FundFamily` tenant scoping, wire `AuditLog.createAuditEntry`, and encrypt PII (`taxId`) on the live `InvestorEntity` model.

### P3 — Multi-Strategy Asset-Class Expansion (Quarter 2+)
8. **Private Equity Completeness:** Build `Investment` (portfolio company) CRUD + valuation history, American deal-by-deal waterfall + clawback escrow, recallable distributions, LP-collateral borrowing base, ILPA quarterly templates, and K-1 tax packages.
9. **Real Estate Extension:** Add Property/SPV & JV entity hierarchy (linked to parent funds/REIT blockers), multi-tier IRR + Equity Multiple promote engine, operating-income vs. capital/refi distribution types, RE fee types (acquisition/asset-mgmt/dev/disposition), property debt/LTV/construction draws, and NOI/cap-rate/DSCR/occupancy tracking.
10. **Hedge Fund Extension (Dedicated Open-End Subledger):** Introduce an evergreen/open-ended fund archetype with unitized NAV, share classes & series/equalization-share accounting, subscriptions/redemptions with lock-ups/gates/side pockets, High-Water Mark & crystallization engine, prime-brokerage/margin financing, and valuation-based TWR/Sharpe/Sortino risk analytics.

---

## 8. Ephemeral Audit Evidence Index & Hygiene Notes

*Note: Raw `$verify-stratcap` run folders live under `/tmp/stratcap-verify/` on the audit host and do not persist across reboots.*

- **W1 (Core Structuring, Investors & Commitments):** `/tmp/stratcap-verify/gp-core-20261212-133430-4855` (31 screenshots, `baseline.json`, `after-funds.json`, `final.json`, `transcript.txt`)
- **W2 (Capital Activities, Waterfalls & Transactions):** `/tmp/stratcap-verify/gp-cap-wf-20261212-133430-253c` (9 screenshots, `final.json`, `backend-log-copy.txt`, `transcript.txt`)
- **W3 (Static Multi-Strategy Architecture, Math & Security Audit):** Full read-only source audit across `stratcap/backend/src` and `stratcap/frontend/src`
- **W4 (Fee Management, Credit Facilities & General Ledger):** `/tmp/stratcap-verify/gp-fcg-20261212-134844-7530` (17 screenshots, `manual-curl.txt`, `ui-drive-log.txt`, `final.json`, `transcript.txt`)
- **W5 (Reporting, Analytics, Documents, Config & Security):** `/tmp/stratcap-verify/gp-rao-20261212-134844-bca6` (`backend-oom.log`) and `/tmp/stratcap-verify/gp-rao2-20261212-135139-8978` (18 screenshots, `curl/`, `final.json`, `transcript.txt`)
- **Repo Hygiene Footnotes:**
  - Two runtime export files (`line_1_1797083428447.png` and `pivot_table_commitments_2026-12-12.json`) were written by `ExportService` into untracked `stratcap/backend/exports/` during W5 API export probes (ignoring `UPLOAD_DIR`).
  - `.claude/skills/verify-stratcap/scripts/ui:93` throws `TypeError: r.request is not a function` on Puppeteer `requestfailed` timeouts (`r` is already an `HTTPRequest`).

---

## 9. Remediation Progress Update (2026-12-12)

A coordinated P0/P1/core-P2 remediation pass was implemented across backend, frontend, and `$verify-stratcap` verification tooling, integrated cleanly (`npm run build` across `@stratcap/backend` and `@stratcap/frontend` exits `0`), and verified end to end across three isolated live `$verify-stratcap` runs.

### Completed & Live-Verified Fixes

- **P0 — ES2022 Sequelize Class-Field Shadowing & Model Initialization:**
  - Set `"useDefineForClassFields": false` in `stratcap/backend/tsconfig.json`.
  - Registered and initialized `CreditFacility`, `CreditDrawdown`, `CreditPaydown`, `BorrowingBase`, `UserSession`, `LoginAttempt`, `PasswordResetToken`, `GLAccount`, `GLAccountMapping`, `JournalEntry` in `stratcap/backend/src/models/index.ts`, and aligned `CreditFacility.fundId` and credit user FKs to `INTEGER`.
  - Widened percentage columns (`WaterfallTier`, `FeeWaiver`, `InvestorTransfer`, `DistributionEvent`, `DistributionAllocation`) so `100%` allocations no longer overflow Postgres.
- **P0 — Authentication, RBAC & Security Hardening:**
  - Removed the production `mock-jwt-token-for-testing` bypass (`middleware/auth.ts`) and dev-mode credential bypass (`controllers/authController.ts`); dev/verify boots now seed one genuine bcrypt-hashed admin user (`verify@example.com`) in `db/database.ts`.
  - Removed plaintext password echoes on registration, disallowed `'admin'` self-registration, stopped leaking reset tokens / email existence in `/password/forgot`, enforced TOTP/password proof on `/mfa/disable`, added 8 backup codes to `/mfa/setup`, stripped stack traces from HTTP error JSON responses, and stripped `kycStatus`/`amlStatus` from investor create/update schemas.
  - Protected `/health/secrets` and all 9 previously unauthenticated core API routers; aligned route RBAC roles with `User.role` (`admin | manager | analyst | viewer`).
  - Removed the `LoginNew.tsx` mock bypass and stopped the `401` refresh-token flood in `stratcap/frontend/src/services/api.ts` (redirecting cleanly to `/auth/login`).
  - Eliminated the `POST /api/analytics/funds/:id/scenarios` infinite-recursion OOM crash and global `Math.random` mutation in `HypotheticalScenarioService.ts`.
- **P0/P1 — Hung Middleware, Missing Routers & `InvestorClass` Unblocking:**
  - Replaced bare `validate` / `validateQuery` middleware references in `routes/fees.ts`, `document.ts`, `closing.ts`, `investorTransfer.ts` with `handleExpressValidator`, and reordered shadowed static paths before `/:id`.
  - Created `InvestorClassController.ts` + `routes/investorClass.ts` and auto-created `Class A (Default)` inside `FundController.createFund` — unblocking `seed` (`exit 0`), commitments, capital calls, distributions, and waterfalls end to end.
  - Mounted `investor-classes`, `closings`, and `investor-transfers`; added `GET /api/credit-facilities`, `GET /api/general-ledger/journal-entries`, `GET /api/global-entities/directory`, and `GET /api/documents`.
- **P1/P2 — Financial Math, Forms, Accounting & Mock Purge:**
  - Normalized percentage/decimal rate scaling (`toDecimalRate` in `PreferredReturnService.ts`), fixed preferred return & carried-interest hurdle math, repaired default 4-tier European waterfall & custom `promote` tier execution, wrapped waterfall persistence in a Sequelize transaction, prevented silent Return-of-Capital loss in `DistributionService.ts`, and stopped allocating GP carry to LPs.
  - Fixed GL journal entry read-back within active transactions, converted raw GL Trial Balance / Account Balance SQL to snake_case columns, and mapped abnormal balances using `Decimal`.
  - Fixed `ReportController` `this` binding, `report.ts` param schemas, `InvestorStatementService` `FundFamily` association, `ExportService` `xlsx` bookType + `UPLOAD_DIR` export isolation, `CapitalCallService` notification template handling & `400` status codes, and `FeeController` `Op.gte`/`Op.lte` date filters.
  - Rewrote/wired frontend pages (`Dashboard`, `FundFamilies`, `Funds` with Edit mode & multi-currency `€`/`£`, `Investors` + real `InvestorDetails`, `CommitmentsPage`, `TransactionsPage`, `CapitalActivities` + `CapitalActivityDetails`, `WaterfallCalculation` + `WaterfallHistory`, `FeeManagement`, `CreditFacilityList` + UUID `DrawdownForm`/`PaydownForm`, `Reports`, `UserRegistration`, `MFASetup`) and purged hardcoded `$1.25B` / `$2.4B` / `100% Simulated Carry` / `$500K Other Fees` / `setTimeout` fallbacks.
  - Fixed `.claude/skills/verify-stratcap/scripts/launch`, `doctor`, and `ui:93` (`r.method()`).

### Live Verification Summary (2026-12-12)
- **V1 (`/tmp/stratcap-verify/rem-e2e-20261212-144142-98b8`):** `71 / 81` checks passed; uncovered 10 remaining integration/UI issues.
- **V2 (`/tmp/stratcap-verify/rem-e2e-v2-20261212-151037-f11e`):** `24 / 25` checks passed after F1/F2 fixes; verified real UI login, zero refresh flood, KYC bypass closed, GL journal post + balanced Trial Balance (`$2,500,000.00`), Capital Call approve (`200` / repeat `400`), Reports (`200`), Fees (`200`, `$299,178` YTD), Scenarios (`201` in 0.31s), Documents (`200` in 7ms), Statements/Closings/Global Directory (`200`), EUR fund display, and RoC guard (`400`).
- **Final Smoke (`rem-final-20261212-152044-11ee`):** Confirmed the last 3 polish fixes live — Credit Facilities displays `Aurora Growth Fund I` (`0` errors), Waterfall validates cleanly (`LP Total $24,000,000.00` / `GP Total $6,000,000.00`), and tier splits render `100% / 0%` and `80% / 20%`.

### Completed Subsequent Milestones (Milestone 2 & Milestone 3)

#### Milestone 2 (`P2`) — Private Equity Core, Automated GL, Security & Operations UIs (Committed `c67ebfc`, Live-Verified 2026-12-12)
- **Automated Subledger-to-GL & Per-Fund Chart of Accounts:** Added nullable `fundId` on `GLAccount` and default accounts `1000`, `1100`, `2100`, `2200`, `3000`, `3100`, `5100`, `5200`; wired `safePostOperationalEvent()` and `safeRecordCashTransaction()` across capital call approvals/payments, distribution payments, management fees, and credit facility drawdowns/paydowns. Fixed paydowns `>$1M` (`senior_management` approval endpoint), invalid `paydownType` `400` validation before Postgres enum aborts, preview interest calculation, and Trial Balance fund scoping (`200`, balanced `$25,000,000.00` debits/credits in live `p2-dist-gl`).
- **Investments & PE Math:** Added `InvestmentValuation` (`models/InvestmentValuation.ts`) and `/api/investments` CRUD + valuation marks with `Decimal.js` XIRR; implemented management fee step-downs (`stepDownApplied: true` without manual `basisType`) and cumulative offset carryforward; added American deal-by-deal + compound preferred return + clawback waterfalls (with GP catch-up credited to GP: `$1,200,000.00` GP / `$14,800,000.00` LP in `p2-d1d6`); implemented recallable distributions restoring unfunded commitment; and added dynamic LP-collateral Borrowing Base calculation from `Commitment` records. Performance analytics (`GET /api/analytics/funds/:id/performance`) defaults `includeUnrealized=true` with cutoff-aware rolling periods.
- **Documents Persistence, Investor Transfers, Configuration & Security:** Wired `DocumentService` (`saveDocumentMetadata`, `loadDocumentMetadata`, `getAllDocuments`, `getDocumentHistory`, `DocumentModel`) to Postgres with `$UPLOAD_DIR/documents` storage isolation (`0` repo leaks), approval (`200`), download byte verification (`200`), and `404` on missing UUIDs (`p2-d6-final`); fixed `/api/investor-transfers` (`POST` `201` + `GET` `200`); mounted `/api/configuration` (`SystemConfiguration`, `WorkflowConfiguration`, `UserPreference`); added `/api` audit trail middleware, `FundFamily` tenant scoping, `InvestorEntity.taxId` field encryption, `HttpOnly` auth cookie support + session logout, Winston `LOG_DIR` path resolution, and rebuilt real UIs for Documents, Configuration, General Ledger tabs, Transfers, and Portfolio Investments (`/investments`).
- **Checks:** `npm run build` (`tsc` + Vite `13,591` modules) exited `0`; `tests/waterfall.test.ts` (`25/25`) and `npm run test:unit -w frontend` (`3` suites / `71/71`) passed.

#### Milestone 3 (`P3`) — Multi-Strategy Architecture: Real Estate & Hedge Funds (Committed `75ccb15`, Live-Verified 2026-12-12)
- **Multi-Strategy Fund Schema (`models/Fund.ts`, `validation.ts`, `FundController.ts`):** Added backward-compatible `assetClass` (`private_equity | real_estate | hedge_fund | credit | infrastructure | multi_strategy`), `liquidityStructure` (`closed_end | open_end | evergreen | interval`), `parentFundId` (self-FK hierarchy with cycle/self-parent rejection), and `taxStructure` (`partnership | reit | corp | blocker | offshore | other`), plus `?assetClass=` / `?liquidityStructure=` list filters.
- **Real Estate Engine (`/api/real-estate`):** Added `RealEstateProperty` and `PropertyDebt` models, ownership-weighted portfolio rollups (`GAV`, `Debt`, `Net Equity`, weighted Cap Rate, LTV, DSCR, NOI, occupancy), construction loan draw schedules with commitment checks (`400` over limit) and covenant breach alerts (`min_dscr` / `max_ltv`), RE fee calculator (`acquisition | asset_management | development | disposition`), and 4-tier IRR + Equity-Multiple promote waterfall (`Decimal.js`). Live `p3-e2e` proved JV 80% acquisition fee (`$160,000.00`), construction draw `$7M` -> LTV `0.6800` breach alert, `$20M` / `$13.6M` / `$6.4M` fund rollup, and 4-tier promote (`$2,000,000.00` GP / `$18,000,000.00` LP / `2.0000x` MOIC).
- **Hedge Fund Engine (`/api/hedge-funds`):** Added `HedgeShareClass`, `NavValuation`, `SubscriptionRedemption`, and `InvestorHighWaterMark` models (`49` total Postgres tables). Implemented unitized NAV strikes, subscriptions (`100,000` shares, lock-up expiry calculation), redemptions enforcing lock-ups (`400`), notice periods (`400`), investor & fund gates (`status: "gated"`, `$2.4M` approved / `$3.6M` gated), side-pocket transfers (`$1M` moved to `sidePocketBalance`), High-Water Mark & hurdle crystallization (`$286,666.67` fee crystallized, HWM advanced to `$120.0000`), and valuation-based TWR / Sharpe / Sortino / Max Drawdown / Exposure / Margin Utilization analytics.
- **Multi-Strategy Frontend UI:** Added `realEstateAPI` and `hedgeFundAPI`, extended `FundForm` / `FundDetails` / `FundsPage` with strategy/liquidity/tax/parent-fund controls and filters, built `/real-estate` (`RealEstatePage`, Properties & SPVs, Property Debt & Draws, Promote Waterfall & RE Fees) and `/hedge-funds` (`HedgeFundPage`, Share Classes & NAV Recharts curve, Orders w/ inline gate & lock-up feedback, HWM & Crystallization), and added a live `Portfolio by Strategy` table on `Dashboard`.
- **Verification & Evidence:** `npm run build` (`tsc` + Vite `13,601` modules) exited `0`; `tests/waterfall.test.ts` (`25/25`) and `npm run test:unit -w frontend` (`3` suites / `71/71`) passed; live `$verify-stratcap` run `/tmp/stratcap-verify/p3-e2e-20261212-180832-8592` passed all API assertions and UI page checks (`0` API errors, `0` JS errors; screenshots `p3-dashboard.png`, `p3-funds.png`, `p3-real-estate.png`, `p3-hedge-fund.png`).

### Tracks 1–4 — Migrations, Hardened Tests/CI, PR & P4 Institutional Expansion (Verified 2026-12-12)
- **Track 1 — Idempotent SQL/Sequelize Migrations & Production Boot (`a43f485`):**
  - Added [`20261212000100-baseline-core-schema.js`](stratcap/backend/src/db/migrations/20261212000100-baseline-core-schema.js) (42 baseline tables), [`20261212000200-p2-p3-multistrategy-schema.js`](stratcap/backend/src/db/migrations/20261212000200-p2-p3-multistrategy-schema.js) (7 P2/P3 tables + Fund/GL alterations), and [`20261212000300-p4-institutional-schema.js`](stratcap/backend/src/db/migrations/20261212000300-p4-institutional-schema.js) (`Users.investor_entity_id` FK & index).
  - Updated `src/config/database.js` (`DATABASE_URL` + configurable `DB_SSL`) and `src/db/database.ts` (`NODE_ENV=production` skips `drop()`/`sync()`). Verified `db:migrate`, idempotency, `db:migrate:undo`, re-apply, and live `NODE_ENV=production` API boot on isolated Postgres 15.
- **Track 2 — Test Suites, New Unit Coverage, Lint & CI Hardening (`2fab812`):**
  - Scoped `sequelize.sync` in `tests/setup.ts` to `RUN_DB_TESTS === 'true'`; split `test:unit` vs `test:integration` in `stratcap/backend/package.json`.
  - Repaired all 8 dormant backend suites to compile cleanly under `ts-jest` and added `tests/realEstate.test.ts` (`34` tests), `tests/hedgeFund.test.ts` (`21` tests), and `tests/p2Services.test.ts` (`24` tests) — bringing `npm run test:unit -w backend` to `9` suites, `214/214` passing.
  - Cleaned ESLint errors in `FundsPage.tsx`, `DashboardPage.tsx`, `LoginPage.tsx`, and all P2/P3 files (`0` errors on scoped files; `npm run test:unit -w frontend` `3` suites, `71/71` passing; removed plaintext password `console.log` in `SetupPassword.tsx`), and hardened `.github/workflows/ci-cd.yml` (Node 20, real `db:migrate` + fail-fast build & unit checks).
- **Track 3 — PR & Local Docker Stack Redeploy:**
  - Created and linked GitHub PR `#13` (`https://github.com/FredericoPerimLopes/StratCap/pull/13`) from `feat/gp-roadmap-remediation` -> `main`, and restarted/verified the local Docker Compose stack (`stratcap-api` + `stratcap-frontend` + `stratcap-db`).
- **Track 4 — P4 Institutional Expansion (`8353175`, Live-Verified `p4-e2e` & `p4-lp-scope`):**
  - **P3 GL Hooks & RE Distributions:** Added GL accounts `2150`, `2250`, `5150` and operational event hooks (`property_debt_draw`, `re_distribution`, `hedge_subscription`, `hedge_redemption`, `hedge_performance_fee`), plus `POST /api/real-estate/funds/:fundId/distributions` (`operating_income | refinancing_proceeds | return_of_capital | disposition_gain`) returning `201` with balanced GL entries.
  - **Hedge Fund Institutional Controls:** Added period-wide pro-rata multi-LP gate batching (`POST /api/hedge-funds/funds/:fundId/orders/process-batch`) and multi-series HWM consolidation (`POST /api/hedge-funds/funds/:fundId/series/roll-up`).
  - **ILPA v2.0, Schedule K-1 PDF & Scoped LP Portal:** Added `generateIlpaQuarterlyReport` (JSON/CSV), `generateScheduleK1Package` + `renderScheduleK1Pdf` (`pdfkit` `%PDF-` bytes), `User.investorEntityId` linking, strictly scoped `/api/lp-portal/*` endpoints (`overview`, `capital-notices`, `documents`, `hedge-positions`, `ilpa-statement/:fundId`, `k1/:fundId`), and `/lp-portal` UI + Real Estate / Hedge Fund P4 controls.
  - **Live Verification (`p4-e2e-20261212-194645-2faa`, `p4-lp-scope-20261212-194745-c5ad`):** Proved RE draw/dist GL trial balance (`$4,000,000.00` balanced), HF multi-LP batch gate (`approved: 2,400,000.00`, `gated: 2,600,000.00`), crystallize GL (`$320,000.00`, JE `#7`), series roll-up into `MAIN`, K-1 PDF (`3,134` bytes), strict LP `viewer` `403` rejection on cross-investor queries, and UI rendering on `/lp-portal`, `/real-estate`, and `/hedge-funds` (`0` API errors, `0` JS errors; screenshots `p4-lp-portal.png`, `p4-real-estate.png`, `p4-hedge-fund.png`).

### Tracks 2–5 — Production Docker, Integration CI, Frontend Quality & P5 Institutional Expansion (2026-12-13)
- **Track 2 — Persistent Production Containers & Demo Seeder (`2234224`):**
  - Replaced ephemeral dev mounts with multi-stage compiled production images ([`stratcap/backend/Dockerfile`](stratcap/backend/Dockerfile), [`stratcap/frontend/Dockerfile`](stratcap/frontend/Dockerfile)), runtime entrypoint [`docker-entrypoint.sh`](stratcap/backend/docker-entrypoint.sh), Nginx reverse proxy template [`nginx.conf.template`](stratcap/frontend/nginx.conf.template), [`stratcap/.dockerignore`](stratcap/.dockerignore), and hardened `docker-compose.yml`.
  - Made `SMTP_PASS` optional when unconfigured in [`secrets.ts`](stratcap/backend/src/config/secrets.ts), enabled reverse-proxy `trust proxy` (`ERR_ERL` clean), and added idempotent [`seedDemo.ts`](stratcap/backend/src/scripts/seedDemo.ts).
- **Track 3 — P4 Unit Coverage, Backend Fixes & 8 DB Integration Suites in CI (`29afc18`):**
  - Added [`p4Institutional.test.ts`](stratcap/backend/tests/p4Institutional.test.ts) (`12` tests), fixed `fundFamily` RBAC guards, `TransactionController` method binding, `CreditFacilityService` metrics/reload, `GeneralLedgerService` line-item validation & reversal, `JournalEntry` sequence collisions, and `globalEntityController` validation.
  - Enabled all `8` Postgres-backed integration suites (`141/141` tests) and real Dockerfile builds in [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml).
- **Track 4 — Zero ESLint Errors, Lazy Route Splitting & Vendor Chunks (`5321ad3`):**
  - Resolved all `283` legacy frontend ESLint errors (`0` errors, no blanket disables), converted route pages to `React.lazy()` + `Suspense` in [`routes/index.tsx`](stratcap/frontend/src/routes/index.tsx), added vendor `manualChunks` in [`vite.config.ts`](stratcap/frontend/vite.config.ts), and wired `npm run lint -w frontend` into CI (`3/3` suites / `71/71` unit tests passing).
- **Track 5 — P5 Institutional Expansion (`20261213000400`, Live-Verified):**
  - **Schema ([`20261213000400-p5-institutional-expansion.js`](stratcap/backend/src/db/migrations/20261213000400-p5-institutional-expansion.js)):** Added `"FXRates"`, multi-currency columns on `"JournalEntries"` and `"JournalEntryLineItems"`, `"PrivateCreditLoans"`, and `"InfrastructureAssets"` (`51` registered Sequelize models).
  - **Multi-Currency FX & GL Translation (`/api/fx`):** Added `FXRate` + `FXService` (direct/inverse lookup, conversions, ASC 830 / IAS 21 closing/average rate Trial Balance translation with CTA reserve on account `3200`) and added accounts `3200`/`4100`/`4300` to `GeneralLedgerService`.
  - **Private Credit (`/api/private-credit`) & Infrastructure (`/api/infrastructure`):** Implemented direct lending loans (`computeInterestAccrual` with SOFR floors + PIK + `ACT/360`, amortization schedules, covenant breach evaluation, GL posting) and real-asset tracking (`computeAssetMetrics`, 10-year inflation-adjusted DCF projections, cash distributions to GL).
  - **Automated PDF & Email Dispatch:** Added `pdfkit` capital call/distribution notice generation and Nodemailer dispatch (SMTP when `SMTP_HOST` is set, safe `jsonTransport` otherwise) backed by `NotificationQueue` audit rows on `POST /api/capital-activities/:id/dispatch-notices`, `POST /api/reports/funds/:fundId/k1/dispatch`, and `GET /api/reports/dispatch-history`.
  - **UI, Tests & E2E:** Added lazy pages [`PrivateCreditPage.tsx`](stratcap/frontend/src/pages/private-credit/PrivateCreditPage.tsx), [`InfrastructurePage.tsx`](stratcap/frontend/src/pages/infrastructure/InfrastructurePage.tsx), and [`FXManagementPage.tsx`](stratcap/frontend/src/pages/fx/FXManagementPage.tsx), dispatch buttons & history UI on capital activities and reports, [`p5Features.test.ts`](stratcap/backend/tests/p5Features.test.ts) (`11/11` backend unit suites = `236/236` passing), and Playwright E2E smoke specs (`e2e/smoke.spec.ts`) + CI `e2e` job.
  - **Live Stack Verification:** Redeployed persistent `stratcap-api` + `stratcap-frontend` preserving `stratcap-db`, applied `000400` (`0.184s`), seeded `SC-PC1`/`PC-LN-001`, `SC-INF1`/`INF-SOL-01`, and `8` FX pairs idempotently, verified `1000000 EUR -> 1085000.00 USD`, Schedule K-1 PDF queue dispatch (`sent`), LP Portal overview (`Apex Pension Fund`), and restart persistence across `docker restart stratcap-api`.

### Current Verification Status
- Frontend ESLint: `0` errors (`npm run lint -w frontend` enforced in CI).
- Backend Unit Tests: `11/11` suites, `236/236` tests passing.
- Backend DB Integration Tests: `8/8` suites, `141/141` tests passing against Postgres 15 (`test:integration` enforced in CI).
- Frontend Unit Tests: `3/3` suites, `71/71` tests passing (`npm run test:unit -w frontend`).
- Playwright E2E: `2` specs in `stratcap/frontend/e2e/smoke.spec.ts` (`npx playwright test --list` verified locally; browser execution runs in CI where Playwright Chromium is installed).

---

## 10. Production Hardening & P6 Institutional Expansion (2026-12-13)

Branch `feat/prod-hardening-p6`. Migrations `20261214000500` – `20261215001300` (nine files). Every item below was exercised against a real server and a throwaway Postgres unless it says otherwise.

### 10.1 Production hardening

| Area | What changed | Where |
|---|---|---|
| Redis | Shared `ioredis` client; the API runs without Redis and says so in `/ready` | `backend/src/utils/redis.ts` |
| Rate limiting | Redis-backed store shared across replicas, in-memory fallback, API keeps answering if Redis drops | `backend/src/middleware/rateLimiter.ts`, `backend/src/app.ts` |
| Session revocation | `jti` on access and refresh tokens; logout, `POST /api/auth/logout-all`, admin `POST /api/auth/users/:id/revoke-sessions`; password change, reset and deactivation revoke everything | `backend/src/services/TokenRevocationService.ts`, `backend/src/middleware/auth.ts` |
| Probes and metrics | `/health` (liveness), `/ready` (database, Redis, storage, notification worker), Prometheus `/metrics` (token or private network only) | `backend/src/routes/platform.ts`, `backend/src/utils/health.ts`, `backend/src/utils/metrics.ts` |
| Alerting and shutdown | Throttled webhook for 5xx and crashes (`ALERT_WEBHOOK_URL`); graceful shutdown with hooks | `backend/src/utils/alerting.ts`, `backend/src/utils/shutdown.ts` |
| Object storage | Local or S3/MinIO driver, signed downloads, magic-byte upload validation | `backend/src/services/storage/` |
| Notification outbox | Notices are queued in Postgres and sent by a worker (`FOR UPDATE SKIP LOCKED`), with backoff, dead-letter, retry and duplicate-send protection. Dispatch endpoints now answer `202` | `backend/src/services/notifications/` |
| Backups | `scripts/backup/pg-backup.sh`, `scripts/backup/pg-restore-test.sh`, compose `backup` service | `scripts/backup/`, `docker-compose.yml` |
| Accounts | Anonymous self-registration is closed in production (`ALLOW_PUBLIC_REGISTRATION`); first admin via `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD`; admins create staff through `POST /api/auth/register` | `backend/src/services/authService.ts`, `backend/src/services/bootstrapAdmin.ts` |
| Investor logins | A `viewer` tied to an investor entity can reach only its own API areas; everything GP-facing answers `403`, and the UI keeps it inside `/lp-portal` | `backend/src/middleware/accessBoundary.ts` |
| Tax IDs | Masked on every read of the investor model; `revealTaxId()` for code that needs the full value | `backend/src/models/InvestorEntity.ts` |

### 10.2 P6 product

| Capability | Summary | Entry points |
|---|---|---|
| FX feeds | ECB reference rates (no key) and Open Exchange Rates; scheduler with one-replica-per-tick locking; manual rates are never overwritten | `/api/fx/feeds/*`, `backend/src/services/fx/` |
| Period-end FX revaluation | Preview, post, reverse and auto-reverse of unrealized gains/losses on foreign-currency monetary balances (accounts `4900` / `5900`); CTA `3200` stays translation-only | `/api/fx/revaluations*`, FX page |
| Maker-checker | Approval policies and requests. Capital call approval, distribution approval, waterfall approval and journal posting ship **disabled**; wire-instruction changes and payment batch release are always four-eyes | `/api/governance/*`, `/governance` |
| Audit trail | Hash-chained rows, `GET /api/audit/verify`, CSV/JSONL export | `/api/audit/*`, `/governance` |
| Single sign-on | OIDC (code flow with PKCE) and SAML 2.0, account linking by provider subject, optional just-in-time provisioning | `/api/auth/sso/*`, login page |
| Investor bank accounts | Encrypted wire instructions; changes need a callback to a number already on file plus an independent approver, then a cooling-off period | `/api/banking/*`, `/banking`, LP portal |
| Payment files | Batches from distributions, NACHA and ISO 20022 pain.001, released only by a second approver, file hash recorded. Bank settlement pays the distribution through the same path as manual payment (allocation, commitment, investor ledger, GL); a bank return reverses it and closes the batch as `closed_with_returns` | `/api/banking/payment-batches*` |
| Bank reconciliation | CSV (saved mappings) and camt.053 import, matching by reference, `EndToEndId` and ACH trace number, receipts applied through the existing capital call payment path, reversible unmatch | `/api/reconciliation/*`, `/treasury` |
| Accounting export | Journal import files for QuickBooks Online, Xero and NetSuite with account mapping and export-once tracking | `/api/accounting-export/*`, `/treasury` |
| Subscription onboarding | Invitation, multi-step application, eligibility checks, KYC uploads, GP review, commitment created on countersignature | `/api/subscriptions/*`, `/subscriptions`, LP portal |
| E-signature | Built-in signing with re-authentication, executed PDF with certificate page, hash verification | `backend/src/services/esign/` |
| Notice preferences | Per-investor contacts and categories, honoured by notice dispatch | `/api/lp-portal/notice-preferences`, LP portal |

### 10.3 Defects fixed along the way

- Trial balance counted a reversal without its reversed original; reversals now keep the original currency and rate.
- Partial capital call payments failed on an allocation status that is not in the enum.
- Investor logins could read GP data (`/api/investors`, funds, ledger) and internal documents by id.
- A generic `PUT /api/capital-activities/:id` could set `status` and `approvedBy` directly, bypassing approval; distribution allocations could be marked paid before approval.
- Capital activity and investor write routes had no role check.
- Live invitation links were readable through the notification queue API.
- A distribution already paid by hand could be paid again through a bank batch.
- FX revaluation posting and automated journal entries skipped the journal-posting approval policy.
- Anyone could self-register as a `manager`; investor tax IDs were returned in full by the investor API.

### 10.4 Not built, or built with limits

- Direct API push to QuickBooks, Xero or NetSuite (needs vendor developer credentials). Export is by import file; the Xero column layout and the QuickBooks currency columns come from secondary sources and should be checked against a real import.
- No external e-signature vendor (DocuSign, Dropbox Sign) and no sanctions-screening vendor: the reviewer records that screening was done.
- Open Exchange Rates parsing is unit-tested only (no API key).
- The S3 driver was proven against MinIO in isolation; the local single-host stack runs the local driver on a named volume.
- Roles for existing GP endpoints were not audited one by one: a staff `viewer` can still call some older write endpoints outside capital activities and investors.
- Audit chain: deletion of the newest rows cannot be detected without anchoring the head hash externally.
- Re-paying an account whose last payment was returned needs `includePreviouslyReturned` plus a reason; the API enforces it but the batch screen has no control for it yet.
- NACHA trace numbers restart in every file, so a trace match is only auto-confirmed together with an exact amount and a single candidate. Bank returns are suggested, never auto-confirmed.
- The GP user who approves a subscription may also countersign it.
- The reworked bulk status menu on capital activities was type-checked and linted, not clicked through in a browser.

### 10.5 Verification status (2026-12-13)

- Backend unit tests: `20/20` suites, `499/499` tests (`npm run test:unit -w backend`).
- Backend DB integration tests: `8/8` suites, `141/141` tests against Postgres 15.
- Frontend unit tests: `3/3` suites, `71/71` tests. ESLint: `0` errors in both workspaces.
- Migrations: all 13 files apply to an empty Postgres 15, re-run as a no-op, undo and re-apply; the nine P6 files were also rehearsed on a restored copy of the local stack's database before it was upgraded.
- Cross-track journeys driven on one production-mode server: wire change → payment batch → NACHA file → bank statement → settlement and return; subscription → commitment → capital call → notices → bank receipt → balanced trial balance; four-eyes on each gated action; token revocation and investor-login confinement on every new router; audit chain intact at the end.
- New pages (`/governance`, `/treasury`, `/banking`, `/fx`, `/subscriptions`, `/lp-portal`) open in a headless browser with no API or JavaScript errors.
