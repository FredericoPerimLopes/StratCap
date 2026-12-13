import PDFDocument from 'pdfkit';

export interface NoticePdfData {
  fundName: string;
  fundCode: string;
  currency: string;
  eventType: string;
  eventNumber: string;
  eventDate: string;
  dueDate?: string;
  description: string;
  totalAmount: string;
  investorName: string;
  allocationAmount: string;
  unfundedCommitment?: string;
}

/** Render an official Capital Call / Distribution Notice PDF buffer via pdfkit. */
export function renderCapitalCallNoticePdf(data: NoticePdfData): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const title =
      data.eventType === 'distribution' ? 'Distribution Notice' : 'Capital Call Notice';
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: 50,
      info: {
        Title: `${title} ${data.eventNumber} - ${data.investorName}`,
        Author: 'StratCap',
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.font('Helvetica-Bold').fontSize(18).text(data.fundName, { align: 'left' });
    doc.font('Helvetica').fontSize(12).text(`${title} #${data.eventNumber} (${data.fundCode})`);
    doc.moveDown(0.5);
    doc.moveTo(50, doc.y).lineTo(560, doc.y).stroke();
    doc.moveDown(0.8);

    const line = (label: string, value: string) => {
      doc.font('Helvetica-Bold').fontSize(10).text(`${label}: `, { continued: true });
      doc.font('Helvetica').text(value);
    };

    line('Investor', data.investorName);
    line('Event Date', data.eventDate);
    if (data.dueDate) line('Due Date', data.dueDate);
    line('Currency', data.currency);
    line('Total Event Amount', `${data.currency} ${data.totalAmount}`);
    line('Investor Allocation', `${data.currency} ${data.allocationAmount}`);
    if (data.unfundedCommitment !== undefined) {
      line('Remaining Unfunded Commitment', `${data.currency} ${data.unfundedCommitment}`);
    }
    doc.moveDown(0.8);
    doc.font('Helvetica-Bold').text('Purpose / Description');
    doc.font('Helvetica').text(data.description || title);
    doc.moveDown(1.5);
    doc.fontSize(9).text('Issued via StratCap Institutional Platform.', { align: 'left' });

    doc.end();
  });
}
