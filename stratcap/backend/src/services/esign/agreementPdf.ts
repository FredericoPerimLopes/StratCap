import PDFDocument from 'pdfkit';
import { amountInWords } from './amountWords';

/** Everything printed on the agreement. Identifiers arrive already masked. */
export interface AgreementInput {
  applicationId: number;
  fund: { name: string; code: string; currency: string };
  investor: {
    legalName: string;
    investorTypeLabel: string;
    jurisdiction: string;
    address: string;
    email?: string | null;
    jointHolderName?: string | null;
  };
  signatory: { name: string; title?: string | null };
  commitment: { amount: string; currency: string; shareClassName?: string | null };
  eligibility: { accredited: string[]; qualifiedPurchaser: string[]; requirement: string };
  representations: Array<{ label: string; accepted: boolean }>;
  tax: {
    form: string;
    usPerson: boolean;
    classification?: string | null;
    countryOfTaxResidence?: string | null;
    taxIdMasked: string;
    treatyClaim?: string | null;
  };
  beneficialOwners: Array<{ name: string; ownershipPercent: string; country?: string | null; controlPerson?: boolean }>;
  sourceOfFunds: string;
  dataHash: string;
  generatedAt: Date;
}

const formatAmount = (amount: string): string => {
  const [whole, frac = '00'] = amount.split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.padEnd(2, '0').slice(0, 2)}`;
};

export function renderSubscriptionAgreementPdf(input: AgreementInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: 54,
      info: {
        Title: `Subscription Agreement - ${input.fund.name}`,
        Subject: `Subscription application #${input.applicationId}`,
        Author: 'StratCap',
        CreationDate: input.generatedAt,
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const heading = (text: string) => {
      doc.moveDown(0.8).font('Helvetica-Bold').fontSize(11).text(text).moveDown(0.3).font('Helvetica').fontSize(9.5);
    };
    const field = (label: string, value: string) => {
      doc.font('Helvetica-Bold').text(`${label}: `, { continued: true }).font('Helvetica').text(value || '-');
    };

    doc.font('Helvetica-Bold').fontSize(16).text('Subscription Agreement', { align: 'center' });
    doc.font('Helvetica').fontSize(10).text(`${input.fund.name} (${input.fund.code})`, { align: 'center' });
    doc.fontSize(8).fillColor('#555').text(`Application #${input.applicationId}`, { align: 'center' }).fillColor('#000');

    heading('1. Parties');
    doc.text(
      `This Subscription Agreement is entered into between ${input.fund.name} (the "Fund"), acting through its general `
      + `partner (the "General Partner"), and the subscriber identified below (the "Subscriber").`,
    );
    doc.moveDown(0.3);
    field('Subscriber', input.investor.legalName);
    if (input.investor.jointHolderName) field('Joint holder', input.investor.jointHolderName);
    field('Investor type', input.investor.investorTypeLabel);
    field('Jurisdiction', input.investor.jurisdiction);
    field('Address', input.investor.address);
    if (input.investor.email) field('Notice email', input.investor.email);
    field('Authorized signatory', `${input.signatory.name}${input.signatory.title ? `, ${input.signatory.title}` : ''}`);

    heading('2. Capital Commitment');
    field('Commitment amount', `${input.commitment.currency} ${formatAmount(input.commitment.amount)}`);
    field('In words', amountInWords(input.commitment.amount, input.commitment.currency));
    if (input.commitment.shareClassName) field('Share class', input.commitment.shareClassName);
    doc.moveDown(0.3).text(
      'The Subscriber irrevocably subscribes for an interest in the Fund and agrees to contribute capital up to the '
      + 'commitment amount when called by the General Partner in accordance with the Fund\'s limited partnership '
      + 'agreement. This subscription becomes binding on the Fund only upon countersignature by the General Partner.',
    );

    heading('3. Investor Status');
    field('Fund requirement', input.eligibility.requirement);
    field('Accredited investor basis', input.eligibility.accredited.join('; ') || 'none claimed');
    field('Qualified purchaser basis', input.eligibility.qualifiedPurchaser.join('; ') || 'none claimed');

    heading('4. Representations and Warranties');
    for (const rep of input.representations) {
      doc.text(`[${rep.accepted ? 'X' : ' '}] ${rep.label}`);
    }

    heading('5. Tax Certification');
    field('Form', input.tax.form);
    field('U.S. person', input.tax.usPerson ? 'Yes' : 'No');
    if (input.tax.classification) field('Tax classification', input.tax.classification);
    if (input.tax.countryOfTaxResidence) field('Country of tax residence', input.tax.countryOfTaxResidence);
    field('Taxpayer identification number', input.tax.taxIdMasked);
    if (input.tax.treatyClaim) field('Treaty claim', input.tax.treatyClaim);
    doc.moveDown(0.3).text(
      input.tax.usPerson
        ? 'Under penalties of perjury, the Subscriber certifies that the taxpayer identification number provided to the '
          + 'administrator is correct, that it is not subject to backup withholding, and that it is a U.S. person. '
          + 'The full number is held encrypted by the administrator and appears here masked.'
        : 'Under penalties of perjury, the Subscriber certifies that it is not a U.S. person, that it is the beneficial '
          + 'owner of the income to which this certification relates, and that the information provided is correct. '
          + 'The full foreign tax identifier is held encrypted by the administrator and appears here masked.',
    );

    if (input.beneficialOwners.length) {
      heading('6. Beneficial Owners (25% or more, and control persons)');
      for (const owner of input.beneficialOwners) {
        doc.text(
          `${owner.name} - ${owner.ownershipPercent}%${owner.country ? `, ${owner.country}` : ''}${owner.controlPerson ? ' (control person)' : ''}`,
        );
      }
    }

    heading(`${input.beneficialOwners.length ? '7' : '6'}. Source of Funds`);
    doc.text(input.sourceOfFunds || '-');

    heading('Signatures');
    doc.text('Signatures to this agreement are applied electronically. The signature certificate appended to the '
      + 'executed copy lists each signer, the time, and the SHA-256 fingerprint of this document.');
    doc.moveDown(0.8);
    doc.font('Helvetica-Bold').text('SUBSCRIBER').font('Helvetica');
    doc.text(`${input.investor.legalName}`);
    doc.text(`By: ______________________________   Name: ${input.signatory.name}${input.signatory.title ? `   Title: ${input.signatory.title}` : ''}`);
    doc.moveDown(0.8);
    doc.font('Helvetica-Bold').text('ACCEPTED BY THE FUND').font('Helvetica');
    doc.text(`${input.fund.name}, by its General Partner`);
    doc.text('By: ______________________________   Name and title: as recorded on the signature certificate');

    doc.moveDown(1.2).fontSize(7).fillColor('#666').text(
      `Generated ${input.generatedAt.toISOString()} from application data fingerprint ${input.dataHash}.`,
    );
    doc.end();
  });
}
