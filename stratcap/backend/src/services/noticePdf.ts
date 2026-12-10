// The formal notice for one investor on one capital call or distribution, as a PDF.
import PDFDocument from 'pdfkit';
import { NoticeData } from './noticeContent';

const INK = '#1f2933';
const MUTED = '#52606d';
const BRAND = '#1f3a5f';
const RULE = '#cbd2d9';

// The activity statuses whose notice has not been issued, or no longer stands.
const STAMPS: Record<string, string> = {
  draft: 'DRAFT - NOT ISSUED',
  pending: 'DRAFT - NOT ISSUED',
  cancelled: 'CANCELLED',
};

export const noticeFilename = (data: NoticeData): string => {
  const safe = (text: string) => text.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${safe(data.title)}-${safe(data.activity.number)}-${safe(data.investor.name)}.pdf`;
};

/** `compress: false` leaves the page text readable in the file, which tests use. */
export const noticePdf = (data: NoticeData, options: { compress?: boolean } = {}): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: 54,
      compress: options.compress ?? true,
      info: { Title: `${data.title} ${data.activity.number}`, Author: data.fund.name, Subject: data.investor.legalName },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const rule = (color = RULE, weight = 0.5) => {
      doc.moveTo(left, doc.y).lineTo(left + width, doc.y).lineWidth(weight).strokeColor(color).stroke();
      doc.moveDown(0.6);
    };
    const heading = (text: string) => {
      doc.moveDown(0.8);
      doc.font('Helvetica-Bold').fontSize(10).fillColor(BRAND).text(text.toUpperCase(), left, doc.y, { characterSpacing: 0.5 });
      doc.moveDown(0.3);
    };
    // Label on the left, value on the right, on one line.
    const row = (label: string, value: string, strong = false, labelWidth = width * 0.6) => {
      const y = doc.y;
      doc.font(strong ? 'Helvetica-Bold' : 'Helvetica').fontSize(10.5).fillColor(INK);
      doc.text(label, left, y, { width: labelWidth });
      const afterLabel = doc.y;
      doc.text(value, left + labelWidth, y, { width: width - labelWidth, align: 'right' });
      doc.y = Math.max(afterLabel, doc.y) + 3;
    };
    const pair = (label: string, value: string) => {
      const y = doc.y;
      doc.font('Helvetica').fontSize(10.5).fillColor(MUTED).text(label, left, y, { width: 150 });
      const afterLabel = doc.y;
      doc.fillColor(INK).text(value, left + 160, y, { width: width - 160 });
      doc.y = Math.max(afterLabel, doc.y) + 3;
    };

    doc.font('Helvetica-Bold').fontSize(18).fillColor(BRAND).text(data.fund.name, left, doc.y);
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(`Fund code ${data.fund.code}`);
    doc.moveDown(0.4);
    rule(BRAND, 1.5);

    doc.font('Helvetica-Bold').fontSize(15).fillColor(INK).text(data.title);
    doc.font('Helvetica').fontSize(10.5).fillColor(MUTED)
      .text(`${data.activity.number}  |  dated ${data.activity.date}  |  issued ${data.fields.today}`);
    const stamp = STAMPS[data.activity.status];
    if (stamp) {
      doc.moveDown(0.3);
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#b42318').text(stamp);
    }

    heading('To');
    doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(data.investor.legalName);
    doc.font('Helvetica').fontSize(10.5);
    if (data.investor.contact && data.investor.contact !== data.investor.name) {
      doc.text(`Attention: ${data.investor.contact}`);
    }
    for (const line of data.investor.addressLines) doc.text(line);
    if (data.investor.email) doc.fillColor(MUTED).text(data.investor.email);

    heading('Summary');
    const isCall = data.kind !== 'distribution';
    pair(isCall ? 'Amount due' : 'Net distribution', data.amount);
    if (data.kind === 'reminder') pair('Outstanding', data.outstanding);
    pair(isCall ? 'Due date' : 'Payment date', data.dueDate);
    if (data.activity.description) pair('Description', data.activity.description);
    if (data.activity.purpose) pair('Purpose', data.activity.purpose);
    pair(isCall ? 'Total called from all investors' : 'Total distributed to all investors', data.activity.total);

    heading('Breakdown');
    for (const line of data.lines) {
      if (line.strong) rule();
      row(line.label, line.amount, line.strong);
    }

    if (isCall) {
      heading('Wire instructions');
      if (data.wire.length === 0) {
        doc.font('Helvetica').fontSize(10.5).fillColor(INK).text('Wire instructions will be sent separately.', left, doc.y);
      }
      for (const [label, value] of data.wire) pair(label, value);
    } else {
      heading('Payment');
      doc.font('Helvetica').fontSize(10.5).fillColor(INK)
        .text('Payment will be made to the bank account held on file for the investor.', left, doc.y, { width });
    }

    if (data.commitment.amount) {
      heading('Commitment');
      pair('Commitment', data.commitment.amount);
      pair(`Unfunded as of ${data.fields.today}`, data.commitment.unfunded);
    }

    doc.moveDown(1.5);
    rule();
    doc.font('Helvetica').fontSize(8.5).fillColor(MUTED)
      .text(`Issued by ${data.fund.name}. Questions about this notice should be sent to the fund's investor relations contact.`, left, doc.y, { width });
    doc.end();
  });
