import { Request, Response, NextFunction } from 'express';
import reportingService from '../services/ReportingService';
import capitalAccountService from '../services/CapitalAccountService';
import { capitalAccountPdf, capitalAccountFilename } from '../services/CapitalAccountPdf';
import { dashboardSummary } from '../services/DashboardService';

const safeFilename = (name: string) => name.replace(/[^\w.-]/g, '_');

export class ReportController {
  getDashboardMetrics = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const asOf = typeof req.query.asOfDate === 'string' ? req.query.asOfDate.slice(0, 10) : undefined;
      const data = await dashboardSummary(asOf);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getFundPerformanceReport = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = Number(req.params.fundId);
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const data = await reportingService.getFundPerformanceReport(fundId, startDate, endDate);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getInvestorPortfolioReport = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const investorId = Number(req.params.investorId);
      const asOfDate = req.query.asOfDate ? String(req.query.asOfDate) : undefined;
      const data = await reportingService.getInvestorPortfolioReport(investorId, asOfDate);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getCapitalActivityReport = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await reportingService.getCapitalActivityReport({
        fundId: req.query.fundId ? Number(req.query.fundId) : undefined,
        startDate: req.query.startDate ? String(req.query.startDate) : undefined,
        endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        eventType: req.query.eventType ? String(req.query.eventType) : undefined,
      });
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getCommitmentReport = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await reportingService.getCommitmentReport({
        fundId: req.query.fundId ? Number(req.query.fundId) : undefined,
        investorId: req.query.investorId ? Number(req.query.investorId) : undefined,
        status: req.query.status ? String(req.query.status) : undefined,
        asOfDate: req.query.asOfDate ? String(req.query.asOfDate) : undefined,
      });
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getFeeSummaryReport = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = Number(req.params.fundId);
      const data = await reportingService.getFeeSummaryReport(fundId, {
        startDate: req.query.startDate ? String(req.query.startDate) : undefined,
        endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        feeType: req.query.feeType ? String(req.query.feeType) : undefined,
      });
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getComprehensiveFundReport = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = Number(req.params.fundId);
      const asOfDate = req.query.asOfDate ? String(req.query.asOfDate) : undefined;
      const [performance, capitalActivities, fees] = await Promise.all([
        reportingService.getFundPerformanceReport(fundId, undefined, asOfDate),
        reportingService.getCapitalActivityReport({ fundId, endDate: asOfDate }),
        reportingService.getFeeSummaryReport(fundId, { endDate: asOfDate }),
      ]);
      res.status(200).json({
        success: true,
        data: {
          ...performance,
          capitalActivitiesSummary: capitalActivities.summary,
          feeSummary: fees.summary,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  getFundFamilyReport = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundFamilyId = Number(req.params.fundFamilyId);
      const asOfDate = req.query.asOfDate ? String(req.query.asOfDate) : undefined;
      const data = await reportingService.getFundFamilyReport(fundFamilyId, asOfDate);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getInvestorPositionReport = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const investorId = Number(req.params.investorId);
      const asOfDate = req.query.asOfDate ? String(req.query.asOfDate) : undefined;
      const data = await reportingService.getInvestorPortfolioReport(investorId, asOfDate);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getFundCapitalAccounts = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = Number(req.params.fundId);
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const data = await capitalAccountService.getFundCapitalAccounts(fundId, startDate, endDate);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getInvestorCapitalAccount = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = Number(req.params.fundId);
      const investorId = Number(req.params.investorId);
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const data = await capitalAccountService.getInvestorStatement(fundId, investorId, startDate, endDate);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  getInvestorCapitalAccountPdf = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = Number(req.params.fundId);
      const investorId = Number(req.params.investorId);
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const statement = await capitalAccountService.getInvestorStatement(fundId, investorId, startDate, endDate);
      const pdf = await capitalAccountPdf(statement);
      const filename = safeFilename(capitalAccountFilename(statement));
      res
        .status(200)
        .setHeader('Content-Type', 'application/pdf')
        .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
        .setHeader('Content-Length', String(pdf.length))
        .end(pdf);
    } catch (error) {
      next(error);
    }
  };

  getInvestorCapitalAccountCsv = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const fundId = Number(req.params.fundId);
      const investorId = Number(req.params.investorId);
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const statement = await capitalAccountService.getInvestorStatement(fundId, investorId, startDate, endDate);
      const csv = capitalAccountService.formatStatementCsv(statement);
      const filename = safeFilename(
        `Capital-Account-${statement.fund.code}-${statement.investor.name}-${statement.period.endDate}.csv`,
      );
      res
        .status(200)
        .setHeader('Content-Type', 'text/csv; charset=utf-8')
        .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
        .send(csv);
    } catch (error) {
      next(error);
    }
  };

  exportReport = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { reportType } = req.params;
      const { filename, csv } = await reportingService.exportReportCsv(reportType, {
        fundId: req.query.fundId ? Number(req.query.fundId) : undefined,
        investorId: req.query.investorId ? Number(req.query.investorId) : undefined,
        startDate: req.query.startDate ? String(req.query.startDate) : undefined,
        endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        eventType: req.query.eventType ? String(req.query.eventType) : undefined,
        status: req.query.status ? String(req.query.status) : undefined,
        feeType: req.query.feeType ? String(req.query.feeType) : undefined,
      });

      res
        .status(200)
        .setHeader('Content-Type', 'text/csv; charset=utf-8')
        .setHeader('Content-Disposition', `attachment; filename="${safeFilename(filename)}"`)
        .send(csv);
    } catch (error) {
      next(error);
    }
  };
}

export default new ReportController();
