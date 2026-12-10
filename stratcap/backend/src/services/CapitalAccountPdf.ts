// Renders an investor's Capital Account Statement as a clean PDF using pdfkit (same style as noticePdf.ts).
import PDFDocument from 'pdfkit';
import { InvestorCapitalAccountStatement } from './CapitalAccountService';

const INK = '#1f2933';
const MUTED = '#52606d';
const BRAND = '#1f3a5f';
const RULE = '#cbd2d9';

const formatMoney = (value: string, currency = 'USD'): string => {
  const num = Number(value || 0);
  const abs = Math.abs(num).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const symbol = currency === 'USD' ? '$' : `${currency} `;
  return num < 0 ? `(${symbol}${abs})` : `${symbol}${abs}`;
};

const formatMultiple = (value: number | null): string =>
  value === null ? 'N/A' : `${value.toFixed(2)}x`;

const formatPercent = (value: number | null): string =>
  value === null ? 'N/A' : `${(value * 100).toFixed(2)}%`;

export const capitalAccountFilename = (statement: InvestorCapitalAccountStatement): string => {
  const safe = (text: string) => text.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `Capital-Account-${safe(statement.fund.code)}-${safe(statement.investor.name)}-${statement.period.endDate}.pdf`;
};

/** `compress: false` leaves the page text readable in the PDF buffer, useful for tests. */
export const capitalAccountPdf = (
  statement: InvestorCapitalAccountStatement,
  options: { compress?: boolean } = {},
): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: 54,
      compress: options.compress ?? true,
      info: {
        Title: `Capital Account Statement - ${statement.fund.name} - ${statement.investor.name}`,
        Author: statement.fund.name,
        Subject: `Period ending ${statement.period.endDate}`,
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const ccy = statement.fund.currency || 'USD';
    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;

    const ensureSpace = (needed = 60) => {
      if (doc.y + needed > doc.page.height - doc.page.margins.bottom) {
        doc.addPage();
      }
    };

    const rule = (color = RULE, weight = 0.5) => {
      doc.moveTo(left, doc.y).lineTo(left + width, doc.y).lineWidth(weight).strokeColor(color).stroke();
      doc.moveDown(0.5);
    };

    const heading = (text: string) => {
      ensureSpace(70);
      doc.moveDown(0.7);
      doc.font('Helvetica-Bold').fontSize(10).fillColor(BRAND).text(text.toUpperCase(), left, doc.y, { characterSpacing: 0.5 });
      doc.moveDown(0.3);
    };

    const row = (label: string, value: string, strong = false, labelWidth = width * 0.62) => {
      ensureSpace(24);
      const y = doc.y;
      doc.font(strong ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor(INK);
      doc.text(label, left, y, { width: labelWidth });
      const afterLabel = doc.y;
      doc.text(value, left + labelWidth, y, { width: width - labelWidth, align: 'right' });
      doc.y = Math.max(afterLabel, doc.y) + 3;
    };

    const pair = (label: string, value: string) => {
      ensureSpace(22);
      const y = doc.y;
      doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(label, left, y, { width: 170 });
      const afterLabel = doc.y;
      doc.fillColor(INK).text(value, left + 175, y, { width: width - 175 });
      doc.y = Math.max(afterLabel, doc.y) + 3;
    };

    // Header
    doc.font('Helvetica-Bold').fontSize(18).fillColor(BRAND).text(statement.fund.name, left, doc.y);
    doc.font('Helvetica').fontSize(10).fillColor(MUTED)
      .text(`Fund Code: ${statement.fund.code}  |  Vintage: ${statement.fund.vintage}  |  Currency: ${ccy}`);
    doc.moveDown(0.4);
    rule(BRAND, 1.5);

    doc.font('Helvetica-Bold').fontSize(14).fillColor(INK).text('CAPITAL ACCOUNT STATEMENT');
    const periodLabel = statement.period.fromInception
      ? `Inception through ${statement.period.endDate}`
      : `${statement.period.startDate} through ${statement.period.endDate}`;
    doc.font('Helvetica').fontSize(10).fillColor(MUTED)
      .text(`Statement Period: ${periodLabel}  |  Generated: ${statement.generatedAt.slice(0, 10)}`);

    // Investor & Commitment Summary
    heading('Investor & Commitment Details');
    pair('Investor', statement.investor.legalName || statement.investor.name);
    pair('Investor Class', statement.investor.investorClass);
    pair('Commitment', formatMoney(statement.ownership.commitmentAmount, ccy));
    pair('Total Fund Commitments', formatMoney(statement.ownership.totalFundCommitments, ccy));
    pair('Ownership Percentage', `${Number(statement.ownership.ownershipPercentage).toFixed(2)}%`);
    pair('Unfunded Commitment', formatMoney(statement.endingPosition.unfundedCommitment, ccy));

    // Capital Account Roll-Forward
    heading('Capital Account Summary');
    row(
      statement.openingBalances.asOfDate
        ? `Opening Capital Account Balance (as of ${statement.openingBalances.asOfDate})`
        : 'Opening Capital Account Balance (Inception)',
      formatMoney(statement.openingBalances.capitalAccountBalance, ccy),
    );
    row('Period Capital Contributions', formatMoney(statement.periodActivity.contributionsTotal, ccy));
    row('Period Management Fees Charged (Memo)', formatMoney(statement.periodActivity.managementFeesCharged, ccy));
    row(
      'Less: Period Distributions (Net)',
      formatMoney(`-${statement.periodActivity.distributionsNet}`, ccy),
    );
    row('Net Unrealized / Valuation Change', formatMoney(statement.periodActivity.netValuationChange, ccy));
    rule();
    row(
      `Ending Capital Account Balance / NAV (as of ${statement.endingPosition.asOfDate})`,
      formatMoney(statement.endingPosition.endingCapitalAccount, ccy),
      true,
    );

    // Valuation Composition & Cumulative Position
    heading('Ending Valuation & Cumulative Position');
    row('Share of Unrealized Portfolio Value', formatMoney(statement.endingPosition.unrealizedPortfolioShare, ccy));
    row('Share of Uninvested Cash', formatMoney(statement.endingPosition.uninvestedCashShare, ccy));
    row('Cumulative Paid-In Capital', formatMoney(statement.endingPosition.cumulativePaidIn, ccy));
    row('Cumulative Distributions', formatMoney(statement.endingPosition.cumulativeDistributions, ccy));
    row('Cumulative Management Fees', formatMoney(statement.endingPosition.cumulativeFees, ccy));

    // Performance Metrics
    heading('Investor Performance Metrics');
    row('DPI (Distributed / Paid-In)', formatMultiple(statement.metrics.dpi));
    row('RVPI (Residual Value / Paid-In)', formatMultiple(statement.metrics.rvpi));
    row('TVPI (Total Value / Paid-In)', formatMultiple(statement.metrics.tvpi), true);
    row('Estimated Net IRR', formatPercent(statement.metrics.irr));

    // Period Contributions Schedule
    heading('Period Capital Contributions');
    if (statement.periodActivity.contributions.length === 0) {
      doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text('No capital contributions paid in this period.');
    } else {
      for (const item of statement.periodActivity.contributions) {
        row(
          `${item.date}  |  ${item.eventNumber} - ${item.description}`,
          formatMoney(item.totalAmount, ccy),
          false,
          width * 0.72,
        );
      }
    }

    // Period Management Fees Schedule
    heading('Period Management Fees');
    if (statement.periodActivity.fees.length === 0) {
      doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text('No management fees charged in this period.');
    } else {
      for (const item of statement.periodActivity.fees) {
        row(
          `${item.date}  |  ${item.description} (${item.periodStartDate} to ${item.periodEndDate})`,
          formatMoney(item.chargeAmount, ccy),
          false,
          width * 0.72,
        );
      }
    }

    // Period Distributions Schedule
    heading('Period Distributions');
    if (statement.periodActivity.distributions.length === 0) {
      doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text('No distributions paid in this period.');
    } else {
      for (const item of statement.periodActivity.distributions) {
        row(
          `${item.date}  |  ${item.eventNumber} - ${item.description} (ROC: ${formatMoney(item.returnOfCapital, ccy)}, Gain: ${formatMoney(item.capitalGains, ccy)})`,
          formatMoney(item.netDistribution, ccy),
          false,
          width * 0.72,
        );
      }
    }

    doc.moveDown(1.2);
    rule();
    doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(
      `Prepared by ${statement.fund.name}. Figures reflect recorded capital activities, portfolio valuations, and fee charges as of ${statement.endingPosition.asOfDate}.`,
      left,
      doc.y,
      { width },
    );

    doc.end();
  });
