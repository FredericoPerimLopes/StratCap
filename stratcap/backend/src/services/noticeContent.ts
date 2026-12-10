// What one investor's notice says: the figures read from the allocation, and the template
// merge that turns them into an email. The PDF (noticePdf.ts) is drawn from the same data.
import { Decimal } from 'decimal.js';

export type NoticeKind = 'capital_call' | 'distribution' | 'reminder';
export const NOTICE_KINDS: NoticeKind[] = ['capital_call', 'distribution', 'reminder'];
export const NOTICE_LABELS: Record<NoticeKind, string> = {
  capital_call: 'Capital call notice',
  distribution: 'Distribution notice',
  reminder: 'Payment reminder',
};

export interface NoticeLine {
  label: string;
  amount: string;
  strong?: boolean;
}

export interface NoticeData {
  kind: NoticeKind;
  title: string;
  allocationId: number;
  fund: { id: number; name: string; code: string; currency: string };
  investor: { id: number; name: string; legalName: string; contact: string; email: string | null; addressLines: string[] };
  activity: { id: number; number: string; status: string; date: string; description: string; purpose: string; total: string };
  amount: string;
  paid: string;
  outstanding: string;
  /** What is still owed on a call allocation; zero for a distribution. */
  outstandingValue: Decimal;
  dueDate: string;
  dueStatus: string;
  lines: NoticeLine[];
  /** Label and value pairs, empty when the fund has no wire instructions on file. */
  wire: Array<[string, string]>;
  commitment: { amount: string; unfunded: string };
  fields: Record<string, string>;
}

const ZERO = new Decimal(0);

const amountOf = (value: unknown): Decimal => {
  if (value === null || value === undefined || value === '') return ZERO;
  try {
    const amount = new Decimal(value as Decimal.Value);
    return amount.isFinite() ? amount : ZERO;
  } catch {
    return ZERO;
  }
};

// Allocations gain columns over time (the fee portion is one), so a field is read by name
// and a missing one counts as zero rather than failing the notice.
const read = (row: any, key: string): unknown => (typeof row?.get === 'function' ? row.get(key) : undefined) ?? row?.[key];

const NOT_AN_AMOUNT = /rate|percent|pct|id$|days|count|basis/i;

/** A portion kept in its own column, or in the allocation's JSON bag of the same kind. */
const portion = (row: any, columns: string[], bagName: string): Decimal => {
  for (const column of columns) {
    const amount = amountOf(read(row, column));
    if (amount.greaterThan(0)) return amount;
  }
  const bag = read(row, bagName);
  if (!bag || typeof bag !== 'object' || Array.isArray(bag)) return ZERO;
  for (const key of ['total', 'totalAmount', 'amount']) {
    const amount = amountOf((bag as Record<string, unknown>)[key]);
    if (amount.greaterThan(0)) return amount;
  }
  return Object.entries(bag as Record<string, unknown>)
    .filter(([key, value]) => !NOT_AN_AMOUNT.test(key) && (typeof value === 'number' || typeof value === 'string'))
    .reduce((sum, [, value]) => sum.add(amountOf(value)), ZERO);
};

const currencyPrefix = (currency: string): string => {
  try {
    const symbol = new Intl.NumberFormat('en-US', { style: 'currency', currency })
      .formatToParts(0)
      .find((part) => part.type === 'currency')?.value;
    return !symbol || /^[A-Z]{3}$/.test(symbol) ? `${currency} ` : symbol;
  } catch {
    return `${currency} `;
  }
};

export const formatMoney = (value: Decimal.Value, currency: string): string => {
  const amount = new Decimal(value).toDecimalPlaces(2);
  const [whole, cents] = amount.abs().toFixed(2).split('.');
  return `${amount.isNegative() ? '-' : ''}${currencyPrefix(currency)}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents}`;
};

// Dates are stored as UTC midnight; formatting them in local time can show the day before.
export const formatDate = (value?: Date | string | null): string =>
  value
    ? new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(value))
    : '';

const WIRE_LABELS: Array<[string, string]> = [
  ['bankName', 'Bank'],
  ['bankAddress', 'Bank address'],
  ['accountName', 'Account name'],
  ['accountNumber', 'Account number'],
  ['routingNumber', 'ABA / routing number'],
  ['swiftCode', 'SWIFT / BIC'],
  ['iban', 'IBAN'],
  ['reference', 'Reference'],
  ['notes', 'Further instructions'],
];
export const WIRE_FIELDS = WIRE_LABELS.map(([key]) => key);

/** The fund's wire instructions as label and value pairs. Fund settings may hold them as an object or as free text. */
export const wireInstructions = (fund: { settings?: Record<string, any> | null }, reference?: string): Array<[string, string]> => {
  const stored = fund.settings?.wireInstructions;
  if (typeof stored === 'string') {
    return stored.trim() ? [['Wire instructions', stored.trim()]] : [];
  }
  if (!stored || typeof stored !== 'object') return [];
  const rows = WIRE_LABELS
    .map(([key, label]): [string, string] => [label, String(stored[key] ?? '').trim()])
    .filter(([, value]) => value);
  if (rows.length && reference && !String(stored.reference ?? '').trim()) {
    rows.push(['Reference', reference]);
  }
  return rows;
};

const callLines = (allocation: any, currency: string, kind: NoticeKind) => {
  const due = amountOf(read(allocation, 'allocationAmount'));
  const paid = amountOf(read(allocation, 'paidAmount'));
  const fee = portion(allocation, ['feeAmount', 'feePortion', 'managementFeeAmount'], 'fees');
  const expenses = portion(allocation, ['expenseAmount', 'expensePortion'], 'expenses');
  const settled = ['paid', 'waived'].includes(String(read(allocation, 'status')));
  const outstanding = settled ? ZERO : Decimal.max(due.sub(paid), ZERO);
  const lines: NoticeLine[] = [];
  // The portions are parts of the amount due. If they do not fit inside it the split is not shown.
  if ((fee.greaterThan(0) || expenses.greaterThan(0)) && fee.add(expenses).lessThanOrEqualTo(due)) {
    lines.push({ label: 'Capital contribution', amount: formatMoney(due.sub(fee).sub(expenses), currency) });
    if (fee.greaterThan(0)) lines.push({ label: 'Management fee', amount: formatMoney(fee, currency) });
    if (expenses.greaterThan(0)) lines.push({ label: 'Fund expenses', amount: formatMoney(expenses, currency) });
  }
  lines.push({ label: 'Total due', amount: formatMoney(due, currency), strong: true });
  if (kind === 'reminder' || paid.greaterThan(0)) {
    lines.push({ label: 'Received to date', amount: formatMoney(paid, currency) });
    lines.push({ label: 'Outstanding', amount: formatMoney(outstanding, currency), strong: true });
  }
  return { due, paid, outstanding, lines };
};

const distributionLines = (allocation: any, currency: string) => {
  const pick = (key: string) => amountOf(read(allocation, key));
  const total = pick('totalDistribution');
  const net = pick('netDistribution');
  const lines: NoticeLine[] = [];
  if (pick('returnOfCapital').greaterThan(0)) lines.push({ label: 'Return of capital', amount: formatMoney(pick('returnOfCapital'), currency) });
  if (!pick('gain').isZero()) lines.push({ label: 'Gain', amount: formatMoney(pick('gain'), currency) });
  lines.push({ label: 'Total distribution', amount: formatMoney(total, currency), strong: true });

  const withheld = total.sub(net);
  const deductions: Array<[string, Decimal]> = [
    ['Management fees', pick('managementFees')],
    ['Other fees', pick('otherFees')],
    ['Expenses', pick('expenses')],
    ['Tax withholding', pick('taxWithholding')],
  ];
  const listed = deductions.reduce((sum, [, amount]) => sum.add(amount), ZERO);
  // Only itemize when the items account for the whole difference between total and net.
  if (listed.sub(withheld).abs().greaterThan('0.01') && listed.add(pick('carriedInterest')).sub(withheld).abs().lessThanOrEqualTo('0.01')) {
    deductions.unshift(['Carried interest', pick('carriedInterest')]);
  } else if (listed.sub(withheld).abs().greaterThan('0.01')) {
    deductions.splice(0, deductions.length, ['Fees, expenses and withholding', withheld]);
  }
  for (const [label, amount] of deductions) {
    if (!amount.isZero()) lines.push({ label: `Less: ${label.toLowerCase()}`, amount: formatMoney(amount.neg(), currency) });
  }
  lines.push({ label: 'Net distribution', amount: formatMoney(net, currency), strong: true });
  return { due: net, paid: read(allocation, 'status') === 'paid' ? net : ZERO, lines };
};

export interface NoticeSource {
  kind: NoticeKind;
  fund: any;
  activity: any;
  allocation: any;
  investor: any;
  commitment?: any;
  now?: Date;
}

export const buildNoticeData = ({ kind, fund, activity, allocation, investor, commitment, now = new Date() }: NoticeSource): NoticeData => {
  const currency = String(activity.currency || fund.currency || 'USD');
  const isCall = kind !== 'distribution';
  const figures = isCall ? callLines(allocation, currency, kind) : distributionLines(allocation, currency);
  const outstandingValue = isCall ? (figures as ReturnType<typeof callLines>).outstanding : ZERO;

  const due = isCall
    ? read(allocation, 'dueDate') ?? activity.dueDate
    : read(allocation, 'paymentDate') ?? read(allocation, 'distributionDate') ?? activity.eventDate;
  const dueDate = due ? formatDate(due as Date) : 'on receipt';
  const overdue = isCall && due && new Date(due as Date).toISOString().slice(0, 10) < now.toISOString().slice(0, 10);
  const dueStatus = !due ? 'is due on receipt' : overdue ? `was due on ${dueDate} and is now overdue` : `is due on ${dueDate}`;

  const name = String(investor.name || investor.legalName || '');
  const legalName = String(investor.legalName || name);
  const contact = String(investor.primaryContact || '').trim() || name;
  const cityLine = [investor.city, [investor.state, investor.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const data: NoticeData = {
    kind,
    title: NOTICE_LABELS[kind],
    allocationId: Number(allocation.id),
    fund: { id: fund.id, name: fund.name, code: fund.code, currency },
    investor: {
      id: investor.id,
      name,
      legalName,
      contact,
      email: String(investor.primaryEmail || '').trim() || null,
      addressLines: [investor.address, cityLine, investor.country].map((line) => String(line || '').trim()).filter(Boolean),
    },
    activity: {
      id: activity.id,
      number: String(activity.eventNumber),
      status: String(activity.status),
      date: formatDate(activity.eventDate),
      description: String(activity.description || ''),
      purpose: String(activity.purpose || ''),
      total: formatMoney(amountOf(activity.totalAmount), currency),
    },
    amount: formatMoney(figures.due, currency),
    paid: formatMoney(figures.paid, currency),
    outstanding: formatMoney(outstandingValue, currency),
    outstandingValue,
    dueDate,
    dueStatus,
    lines: figures.lines,
    wire: isCall ? wireInstructions(fund, `${activity.eventNumber} - ${name}`) : [],
    commitment: {
      amount: commitment ? formatMoney(amountOf(commitment.commitmentAmount), currency) : '',
      unfunded: commitment ? formatMoney(amountOf(commitment.unfundedCommitment), currency) : '',
    },
    fields: {},
  };
  data.fields = {
    'investor.name': name,
    'investor.legalName': legalName,
    'investor.contact': contact,
    'fund.name': fund.name,
    'fund.code': fund.code,
    currency,
    'activity.number': data.activity.number,
    'activity.description': data.activity.description,
    'activity.purpose': data.activity.purpose,
    'activity.date': data.activity.date,
    'activity.total': data.activity.total,
    amount: data.amount,
    'amount.paid': data.paid,
    'amount.outstanding': data.outstanding,
    dueDate,
    dueStatus,
    'commitment.amount': data.commitment.amount,
    'commitment.unfunded': data.commitment.unfunded,
    today: formatDate(now),
  };
  return data;
};

/** Merge fields a template may use. `block` fields expand to a table and cannot go in a subject. */
export const MERGE_FIELDS: Array<{ name: string; description: string; block?: boolean }> = [
  { name: 'investor.name', description: 'Investor name' },
  { name: 'investor.legalName', description: 'Investor legal name' },
  { name: 'investor.contact', description: 'Contact person, or the investor name when no contact is on file' },
  { name: 'fund.name', description: 'Fund name' },
  { name: 'fund.code', description: 'Fund code' },
  { name: 'currency', description: 'Currency code of the activity' },
  { name: 'activity.number', description: 'Number of the capital call or distribution' },
  { name: 'activity.description', description: 'Description of the capital call or distribution' },
  { name: 'activity.purpose', description: 'Purpose, when one was entered' },
  { name: 'activity.date', description: 'Date of the capital call or distribution' },
  { name: 'activity.total', description: 'Total amount across all investors' },
  { name: 'amount', description: 'Amount due from this investor (call) or net amount paid to them (distribution)' },
  { name: 'amount.paid', description: 'Amount received from this investor so far' },
  { name: 'amount.outstanding', description: 'Amount this investor still owes' },
  { name: 'dueDate', description: 'Due date of the call, or payment date of the distribution' },
  { name: 'dueStatus', description: '"is due on ..." before the due date, "was due on ... and is now overdue" after it' },
  { name: 'commitment.amount', description: "The investor's commitment to the fund" },
  { name: 'commitment.unfunded', description: "The investor's unfunded commitment today" },
  { name: 'today', description: "Today's date" },
  { name: 'breakdown', description: "Table of the amounts in this investor's allocation, with the fee portion when it has one", block: true },
  { name: 'wireInstructions', description: "The fund's wire instructions", block: true },
];

const TOKEN = /\{\{\s*([A-Za-z][\w.]*)\s*\}\}/g;
const BLOCKS = MERGE_FIELDS.filter((field) => field.block).map((field) => field.name);
const KNOWN = new Set(MERGE_FIELDS.map((field) => field.name));

/** What is wrong with a template's merge fields, or an empty list. */
export const templateProblems = (subject: string, body: string): string[] => {
  const problems: string[] = [];
  const used = (text: string) => Array.from(text.matchAll(TOKEN), (match) => match[1]);
  const unknown = [...new Set([...used(subject), ...used(body)].filter((name) => !KNOWN.has(name)))];
  if (unknown.length) {
    problems.push(`Unknown merge field${unknown.length === 1 ? '' : 's'}: ${unknown.map((name) => `{{${name}}}`).join(', ')}`);
  }
  const blocks = used(subject).filter((name) => BLOCKS.includes(name));
  if (blocks.length) {
    problems.push(`${blocks.map((name) => `{{${name}}}`).join(', ')} cannot be used in the subject`);
  }
  return problems;
};

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const NO_WIRE = 'Wire instructions will be sent separately.';
const cell = 'padding: 4px 12px 4px 0;';

const blockHtml = (name: string, data: NoticeData): string => {
  if (name === 'breakdown') {
    const rows = data.lines.map(({ label, amount, strong }) => {
      const weight = strong ? ' font-weight: bold; border-top: 1px solid #cbd2d9;' : '';
      return `<tr><td style="${cell}${weight}">${escapeHtml(label)}</td><td style="${cell}${weight} text-align: right;">${escapeHtml(amount)}</td></tr>`;
    });
    return `<table style="border-collapse: collapse; margin: 12px 0;">${rows.join('')}</table>`;
  }
  if (data.wire.length === 0) return `<p>${NO_WIRE}</p>`;
  const rows = data.wire.map(
    ([label, value]) => `<tr><td style="${cell} color: #52606d;">${escapeHtml(label)}</td><td style="${cell}">${escapeHtml(value).replace(/\n/g, '<br>')}</td></tr>`
  );
  return `<table style="border-collapse: collapse; margin: 12px 0;">${rows.join('')}</table>`;
};

const blockText = (name: string, data: NoticeData): string => {
  if (name === 'breakdown') {
    const width = Math.max(...data.lines.map((line) => line.label.length));
    return data.lines.map(({ label, amount }) => `  ${label.padEnd(width)}  ${amount}`).join('\n');
  }
  return data.wire.length ? data.wire.map(([label, value]) => `  ${label}: ${value}`).join('\n') : NO_WIRE;
};

export interface RenderedNotice {
  subject: string;
  html: string;
  text: string;
}

/** Merges a template with one investor's figures. The body is plain text; blank lines separate paragraphs. */
export const renderNotice = (template: { subject: string; body: string }, data: NoticeData): RenderedNotice => {
  const scalar = (text: string, wrap: (value: string) => string) =>
    text.replace(TOKEN, (whole, name: string) => (name in data.fields ? wrap(data.fields[name]) : whole));
  const body = template.body.replace(/\r\n/g, '\n');
  const blockToken = new RegExp(`\\{\\{\\s*(${BLOCKS.join('|')})\\s*\\}\\}`);

  const text = body
    .split(new RegExp(`(\\{\\{\\s*(?:${BLOCKS.join('|')})\\s*\\}\\})`))
    .map((part) => {
      const block = part.match(blockToken);
      return block ? blockText(block[1], data) : scalar(part, (value) => value);
    })
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const paragraphs = body
    .split(new RegExp(`(\\{\\{\\s*(?:${BLOCKS.join('|')})\\s*\\}\\})`))
    .map((part) => {
      const block = part.match(blockToken);
      if (block) return blockHtml(block[1], data);
      return part
        .split(/\n\s*\n/)
        .map((paragraph) => scalar(escapeHtml(paragraph.trim()), escapeHtml).trim())
        .filter(Boolean)
        .map((paragraph) => `<p style="margin: 0 0 12px;">${paragraph.replace(/\n/g, '<br>')}</p>`)
        .join('\n');
    })
    .join('\n');

  const html = [
    '<div style="font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.5; color: #1f2933; max-width: 640px;">',
    '<div style="border-bottom: 2px solid #1f3a5f; padding-bottom: 8px; margin-bottom: 16px;">',
    `<div style="font-size: 18px; font-weight: bold; color: #1f3a5f;">${escapeHtml(data.fund.name)}</div>`,
    `<div style="color: #52606d;">${escapeHtml(data.title)} &middot; ${escapeHtml(data.activity.number)}</div>`,
    '</div>',
    paragraphs,
    '</div>',
  ].join('\n');

  return { subject: scalar(template.subject, (value) => value).replace(/\s+/g, ' ').trim(), html, text };
};

/** Used for a fund and notice type that has no template of its own and no default. */
export const BUILT_IN_TEMPLATES: Record<NoticeKind, { subject: string; body: string }> = {
  capital_call: {
    subject: '{{fund.name}}: capital call {{activity.number}} - {{amount}} due {{dueDate}}',
    body: [
      'Dear {{investor.contact}},',
      '{{fund.name}} is calling capital from its investors. The amount due from {{investor.legalName}} for capital call {{activity.number}} is {{amount}}. Payment {{dueStatus}}.',
      '{{activity.description}}',
      '{{breakdown}}',
      'Please wire the amount due to:',
      '{{wireInstructions}}',
      'Your commitment to the fund is {{commitment.amount}}, of which {{commitment.unfunded}} is unfunded as of {{today}}. The formal notice is attached as a PDF.',
      'Kind regards,\n{{fund.name}}',
    ].join('\n\n'),
  },
  distribution: {
    subject: '{{fund.name}}: distribution {{activity.number}} - {{amount}}',
    body: [
      'Dear {{investor.contact}},',
      '{{fund.name}} is making a distribution to its investors. The net amount payable to {{investor.legalName}} for distribution {{activity.number}} is {{amount}}, with payment date {{dueDate}}.',
      '{{activity.description}}',
      '{{breakdown}}',
      'Payment will be made to the bank account we hold on file for you. The formal notice is attached as a PDF.',
      'Kind regards,\n{{fund.name}}',
    ].join('\n\n'),
  },
  reminder: {
    subject: 'Reminder: {{fund.name}} capital call {{activity.number}} - {{amount.outstanding}} outstanding',
    body: [
      'Dear {{investor.contact}},',
      'Our records show that {{amount.outstanding}} of the {{amount}} due from {{investor.legalName}} for capital call {{activity.number}} has not been received. Payment {{dueStatus}}.',
      '{{breakdown}}',
      'Please wire the outstanding amount to:',
      '{{wireInstructions}}',
      'If you have already paid, please let us know the payment date and disregard this reminder.',
      'Kind regards,\n{{fund.name}}',
    ].join('\n\n'),
  },
};
