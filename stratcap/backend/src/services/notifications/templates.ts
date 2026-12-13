/**
 * Email bodies for LP notices: an HTML part and a plain-text alternative. Every interpolated value
 * is HTML-escaped in the HTML part; nothing caller-supplied is ever treated as markup.
 */

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Subjects are headers: strip CR/LF so a value can never inject another header. */
const headerSafe = (value: string): string => value.replace(/[\r\n]+/g, ' ').trim().slice(0, 250);

const formatAmount = (currency: string, amount: string): string => `${currency} ${amount}`;

function layout(title: string, rows: Array<[string, string]>, paragraphs: string[], signature: string): string {
  const rowHtml = rows
    .map(([label, value]) =>
      `<tr><td style="padding:4px 12px 4px 0;color:#555">${escapeHtml(label)}</td>`
      + `<td style="padding:4px 0;font-weight:600">${escapeHtml(value)}</td></tr>`)
    .join('');
  const paraHtml = paragraphs.map((p) => `<p style="margin:0 0 12px">${escapeHtml(p)}</p>`).join('');
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>'
    + escapeHtml(title)
    + '</title></head><body style="font-family:Helvetica,Arial,sans-serif;font-size:14px;color:#222;line-height:1.45">'
    + `<h2 style="margin:0 0 16px;font-size:18px">${escapeHtml(title)}</h2>`
    + paraHtml
    + (rowHtml ? `<table style="border-collapse:collapse;margin:8px 0 16px">${rowHtml}</table>` : '')
    + `<p style="margin:16px 0 0">${escapeHtml(signature)}</p>`
    + '</body></html>';
}

function plain(title: string, rows: Array<[string, string]>, paragraphs: string[], signature: string): string {
  const rowText = rows.map(([label, value]) => `${label}: ${value}`).join('\n');
  return [title, '', ...paragraphs.flatMap((p) => [p, '']), rowText, '', signature].join('\n').replace(/\n{3,}/g, '\n\n');
}

export interface ActivityNoticeData {
  eventType: string;
  fundName: string;
  fundCode: string;
  currency: string;
  eventNumber: string;
  eventDate: string;
  dueDate?: string;
  investorName: string;
  amount: string;
  description?: string;
}

/** Capital call notice (default) or distribution notice when eventType is 'distribution'. */
export function renderActivityNoticeEmail(d: ActivityNoticeData): RenderedEmail {
  const isDistribution = d.eventType === 'distribution';
  const noticeTitle = isDistribution ? 'Distribution Notice' : 'Capital Call Notice';
  const subject = headerSafe(`${d.fundCode || 'Fund'} - ${noticeTitle} ${d.eventNumber}`);
  const rows: Array<[string, string]> = [
    ['Fund', d.fundName],
    ['Notice', `${noticeTitle} ${d.eventNumber}`],
    ['Event date', d.eventDate],
    ...(d.dueDate && !isDistribution ? [['Payment due', d.dueDate] as [string, string]] : []),
    [isDistribution ? 'Your distribution' : 'Amount called', formatAmount(d.currency, d.amount)],
  ];
  const paragraphs = [
    `Dear ${d.investorName},`,
    `Attached please find your ${noticeTitle} (${d.eventNumber}) for ${d.fundName || 'the fund'} in the amount of ${formatAmount(d.currency, d.amount)}.`,
    ...(isDistribution
      ? ['The distribution will be paid to the bank account on file.']
      : ['Please wire the amount above by the due date using the instructions in the attached notice.']),
    ...(d.description ? [`Purpose: ${d.description}`] : []),
  ];
  const signature = 'StratCap Operations';
  return { subject, text: plain(noticeTitle, rows, paragraphs, signature), html: layout(noticeTitle, rows, paragraphs, signature) };
}

export interface K1DeliveryData {
  fundName: string;
  fundCode: string;
  taxYear: number;
  investorName: string;
}

export function renderK1DeliveryEmail(d: K1DeliveryData): RenderedEmail {
  const title = `Schedule K-1 Package (Tax Year ${d.taxYear})`;
  const subject = headerSafe(`${d.fundCode} - ${title}`);
  const rows: Array<[string, string]> = [
    ['Fund', d.fundName],
    ['Tax year', String(d.taxYear)],
    ['Form', 'Schedule K-1 (Form 1065)'],
  ];
  const paragraphs = [
    `Dear ${d.investorName},`,
    `Attached is your Tax Year ${d.taxYear} Schedule K-1 (Form 1065) tax package for ${d.fundName}.`,
    'Please share it with your tax advisor. Contact us if any investor details are incorrect.',
  ];
  const signature = 'StratCap Tax & Reporting';
  return { subject, text: plain(title, rows, paragraphs, signature), html: layout(title, rows, paragraphs, signature) };
}
