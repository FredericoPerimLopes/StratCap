import crypto from 'crypto';
import zlib from 'zlib';
import request from 'supertest';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { CapitalActivity, Commitment, Fund, FundFamily, InvestorClass, InvestorEntity, User } from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';
import DistributionAllocation from '../src/models/DistributionAllocation';
import MailMessage from '../src/models/MailMessage';
import MailAttachment from '../src/models/MailAttachment';
import mailer from '../src/services/Mailer';

type Role = 'admin' | 'manager' | 'analyst' | 'viewer';
const bearer: Record<string, string> = {};
let fundId: number;
let classId: number;
const investor: Record<string, any> = {};
const commitment: Record<string, any> = {};

const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object, as: Role = 'admin') =>
  request(app)[method](`/api${path}`).set('Authorization', bearer[as]).send(body);

/** The text drawn on a PDF's pages: pdfkit writes it as hex strings inside (usually deflated) content streams. */
const pdfText = (pdf: Buffer): string => {
  const raw = pdf.toString('latin1');
  const streams = Array.from(raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g), (match) => {
    const bytes = Buffer.from(match[1], 'latin1');
    try {
      return zlib.inflateSync(bytes).toString('latin1');
    } catch {
      return match[1];
    }
  });
  return streams
    .flatMap((stream) => Array.from(stream.matchAll(/\[((?:<[0-9a-fA-F]*>|[^\]])*)\]\s*TJ/g), (match) =>
      Array.from(match[1].matchAll(/<([0-9a-fA-F]*)>/g), (hex) => Buffer.from(hex[1], 'hex').toString('latin1')).join('')))
    .join('\n');
};

let sequence = 0;
/** A draft capital call of 10,000 split 5,000 / 3,000 / 2,000 between Alpha, Beta (no email) and Gamma. */
const draftCall = async (extra: object = {}) => {
  sequence += 1;
  const activity: any = await CapitalActivity.create({
    fundId, eventType: 'capital_call', eventNumber: `CC-N-${sequence}`, eventDate: new Date('2026-03-01'),
    dueDate: new Date('2026-03-15'), description: 'Acquisition of Harbor Logistics', totalAmount: '10000', baseAmount: '10000',
    status: 'draft', ...extra,
  } as any);
  const allocations: Record<string, any> = {};
  for (const [name, amount, more] of [['alpha', '5000', { feeAmount: '250' }], ['beta', '3000', {}], ['gamma', '2000', {}]] as const) {
    allocations[name] = await CapitalAllocation.create({
      capitalActivityId: activity.id, commitmentId: commitment[name].id, fundId, investorEntityId: investor[name].id,
      investorClassId: classId, allocationAmount: amount, percentageOfCommitment: '0.01', percentageOfTotal: '0.5',
      allocationDate: new Date('2026-03-01'), dueDate: new Date('2026-03-15'), status: 'pending', ...more,
    } as any);
  }
  return { activity, allocations };
};
const approve = async (activityId: number) => {
  const reply = await send('put', `/capital-activities/${activityId}/approve`, {}).expect(200);
  await mailer.settled();
  return reply.body.warnings as string[];
};
const mailFor = (activityId: number, kind = 'capital_call') =>
  MailMessage.findAll({ where: { capitalActivityId: activityId, kind }, order: [['id', 'ASC']] });

beforeAll(async () => {
  delete process.env.SMTP_HOST;
  for (const role of ['admin', 'manager', 'analyst', 'viewer'] as const) {
    const user: any = await User.create({
      email: `${role}@notices.test`, password: 'password123', firstName: role, lastName: 'User', role,
    } as any);
    bearer[role] = `Bearer ${generateToken(user)}`;
  }
  const family: any = await FundFamily.create({ name: 'F', code: 'NTC', managementCompany: 'M' } as any);
  const fund: any = await Fund.create({
    fundFamilyId: family.id, name: 'Aurora Growth Fund I', code: 'AGF1', type: 'master', vintage: 2024, targetSize: '10000000',
    managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD',
    settings: { wireInstructions: { bankName: 'First Harbor Bank', accountName: 'Aurora Growth Fund I LP', accountNumber: '000123456789', routingNumber: '021000021' } },
  } as any);
  fundId = fund.id;
  classId = ((await InvestorClass.create({
    fundId, name: 'A', code: 'A', managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08',
  } as any)) as any).id;
  const people: Array<[string, string, object]> = [
    ['alpha', 'Alpha Pension Plan', { primaryEmail: 'ops@alpha.example', primaryContact: 'Dana Reyes' }],
    ['beta', 'Beta Endowment', {}],
    ['gamma', 'Gamma Family Office', { primaryEmail: 'gamma@gamma.example' }],
  ];
  for (const [key, name, extra] of people) {
    investor[key] = await InvestorEntity.create({ name, legalName: `${name} LLC`, type: 'institution', domicile: 'US', ...extra } as any);
    commitment[key] = await Commitment.create({
      fundId, investorEntityId: investor[key].id, investorClassId: classId, commitmentAmount: '500000',
      commitmentDate: new Date('2024-01-01'), unfundedCommitment: '500000',
    } as any);
  }
});

describe('the mailer', () => {
  const mail = { kind: 'reminder' as const, to: 'someone@lp.example', subject: 'Hello', html: '<p>Hello</p>', text: 'Hello' };

  it('holds a message in the outbox when no SMTP server is configured', async () => {
    expect(mailer.transportName()).toBe('outbox');
    const queued = await mailer.queue({ ...mail, attachments: [{ filename: 'a.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1.3 x') }] });
    expect(queued.status).toBe('queued');
    const delivered = await mailer.deliver(queued.id);
    expect(delivered).toMatchObject({ status: 'outboxed', transport: 'outbox', toAddress: 'someone@lp.example', subject: 'Hello', html: '<p>Hello</p>', text: 'Hello', attempts: 0 });
    const [attachment] = await MailAttachment.findAll({ where: { mailMessageId: queued.id } });
    expect(attachment).toMatchObject({ filename: 'a.pdf', contentType: 'application/pdf', size: 10 });
    expect(require('nodemailer').createTransport).not.toHaveBeenCalled();
  });

  it('records a message with no address instead of trying to send it', async () => {
    const message = await mailer.queue({ ...mail, to: '  ' });
    expect(message.status).toBe('no_address');
    expect((await mailer.deliver(message.id)).status).toBe('no_address');
  });

  describe('with SMTP configured', () => {
    const nodemailer = require('nodemailer');
    beforeEach(() => {
      Object.assign(process.env, { SMTP_HOST: 'smtp.test.invalid', SMTP_PORT: '2525', SMTP_FROM: 'funds@gp.example', SMTP_USER: `user-${Math.random()}` });
    });
    afterEach(() => {
      for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_FROM', 'SMTP_USER']) delete process.env[key];
    });

    it('sends through SMTP with its attachments and marks the message sent', async () => {
      const sendMail = jest.fn().mockResolvedValue({ messageId: '<abc@test>' });
      nodemailer.createTransport.mockReturnValueOnce({ sendMail });
      const queued = await mailer.queue({ ...mail, toName: 'Some One', attachments: [{ filename: 'n.pdf', contentType: 'application/pdf', content: Buffer.from('pdf') }] });
      const delivered = await mailer.deliver(queued.id);
      expect(delivered).toMatchObject({ status: 'sent', transport: 'smtp', attempts: 1, providerMessageId: '<abc@test>' });
      expect(delivered.sentAt).toBeTruthy();
      expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({ host: 'smtp.test.invalid', port: 2525, secure: false }));
      expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
        from: 'funds@gp.example', to: { name: 'Some One', address: 'someone@lp.example' }, subject: 'Hello',
        attachments: [expect.objectContaining({ filename: 'n.pdf', contentType: 'application/pdf' })],
      }));
      // A second delivery of a sent message does nothing.
      await mailer.deliver(queued.id);
      expect(sendMail).toHaveBeenCalledTimes(1);
    });

    it('marks a refused message failed, then retries it when its wait is over', async () => {
      const sendMail = jest.fn().mockRejectedValueOnce(new Error('connect ECONNREFUSED')).mockResolvedValue({ messageId: 'ok' });
      nodemailer.createTransport.mockReturnValueOnce({ sendMail });
      const queued = await mailer.queue(mail);
      const failed = await mailer.deliver(queued.id);
      expect(failed).toMatchObject({ status: 'failed', attempts: 1, lastError: 'connect ECONNREFUSED' });
      expect(failed.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());

      await mailer.retryDue(new Date());
      expect((await MailMessage.findByPk(queued.id))!.status).toBe('failed');
      await mailer.retryDue(new Date(Date.now() + 2 * 60_000));
      expect(await MailMessage.findByPk(queued.id)).toMatchObject({ status: 'sent', attempts: 2, lastError: null });
    });

    it('stops retrying by itself after four attempts', async () => {
      nodemailer.createTransport.mockReturnValueOnce({ sendMail: jest.fn().mockRejectedValue(new Error('550 mailbox unavailable')) });
      const queued = await mailer.queue(mail);
      await mailer.deliver(queued.id);
      for (let attempt = 0; attempt < 5; attempt += 1) await mailer.retryDue(new Date(Date.now() + 24 * 3600_000));
      expect(await MailMessage.findByPk(queued.id)).toMatchObject({ status: 'failed', attempts: 4, nextAttemptAt: null });
      await MailMessage.destroy({ where: { id: queued.id } });
    });
  });
});

describe('approving a capital call', () => {
  it('writes one notice per investor with their own amounts, and says which were not emailed', async () => {
    const { activity, allocations } = await draftCall();
    const warnings = await approve(activity.id);
    expect(warnings).toEqual([
      expect.stringMatching(/^Mail is not set up .* 2 investor notices are held in the outbox and were not emailed$/),
      '1 investor notice not sent because the investor has no contact email: Beta Endowment',
    ]);

    const messages = await mailFor(activity.id);
    expect(messages.map((m) => [m.allocationId, m.status, m.toAddress])).toEqual([
      [allocations.alpha.id, 'outboxed', 'ops@alpha.example'],
      [allocations.beta.id, 'no_address', null],
      [allocations.gamma.id, 'outboxed', 'gamma@gamma.example'],
    ]);
    const [alpha, beta, gamma] = messages;
    expect(alpha.subject).toBe('Aurora Growth Fund I: capital call CC-N-1 - $5,000.00 due March 15, 2026');
    expect(alpha.toName).toBe('Dana Reyes');
    expect(alpha.text).toContain('Dear Dana Reyes,');
    expect(alpha.text).toContain('The amount due from Alpha Pension Plan LLC for capital call CC-N-1 is $5,000.00');
    expect(alpha.text).toContain('Acquisition of Harbor Logistics');
    // The fee portion on the allocation is split out of the amount due.
    expect(alpha.text).toMatch(/Capital contribution\s+\$4,750\.00/);
    expect(alpha.text).toMatch(/Management fee\s+\$250\.00/);
    expect(alpha.text).toMatch(/Total due\s+\$5,000\.00/);
    expect(alpha.text).toContain('Bank: First Harbor Bank');
    expect(alpha.text).toContain('Account number: 000123456789');
    expect(alpha.text).toContain('Reference: CC-N-1 - Alpha Pension Plan');
    expect(alpha.html).toContain('<td style="padding: 4px 12px 4px 0;">Management fee</td>');
    expect(beta.text).toContain('is $3,000.00');
    expect(gamma.text).toContain('is $2,000.00');
    expect(gamma.text).not.toContain('Management fee');
    expect(gamma.text).toContain('Dear Gamma Family Office,');

    const [pdf] = await MailAttachment.findAll({ where: { mailMessageId: alpha.id } });
    expect(pdf.filename).toBe('Capital-call-notice-CC-N-1-Alpha-Pension-Plan.pdf');
    expect(pdf.content.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdfText(pdf.content)).toContain('Alpha Pension Plan LLC');

    const shown = await send('get', `/notices/activities/${activity.id}`).expect(200);
    expect(shown.body.data).toMatchObject({ transport: 'outbox', hasWireInstructions: true });
    expect(shown.body.data.allocations.map((a: any) => [a.investor, a.email, a.notice?.status])).toEqual([
      ['Alpha Pension Plan', 'ops@alpha.example', 'outboxed'],
      ['Beta Endowment', null, 'no_address'],
      ['Gamma Family Office', 'gamma@gamma.example', 'outboxed'],
    ]);
  });

  it('does not wait for the mail server: the approval answers while the mail is still going out', async () => {
    const nodemailer = require('nodemailer');
    let release: (value: unknown) => void = () => undefined;
    const sendMail = jest.fn(() => new Promise((resolve) => { release = resolve; }));
    nodemailer.createTransport.mockReturnValueOnce({ sendMail });
    Object.assign(process.env, { SMTP_HOST: 'slow.test.invalid', SMTP_USER: 'slow' });
    try {
      const { activity } = await draftCall();
      const reply = await send('put', `/capital-activities/${activity.id}/approve`, {}).expect(200);
      expect(reply.body.warnings).toEqual(['1 investor notice not sent because the investor has no contact email: Beta Endowment']);
      expect((await CapitalActivity.findByPk(activity.id))!.status).toBe('approved');
      expect((await mailFor(activity.id)).map((m) => m.status).sort()).toEqual(['no_address', 'queued', 'sending']);
      while (sendMail.mock.calls.length < 2) {
        release({ messageId: 'late' });
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      release({ messageId: 'late' });
      await mailer.settled();
      expect((await mailFor(activity.id)).map((m) => m.status).sort()).toEqual(['no_address', 'sent', 'sent']);
    } finally {
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_USER;
    }
  });

  it('warns when the fund has no wire instructions, and still approves', async () => {
    const bare: any = await Fund.create({
      fundFamilyId: (await FundFamily.findOne() as any).id, name: 'Bare Fund', code: 'BARE', type: 'master', vintage: 2024,
      targetSize: '1000000', managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD',
    } as any);
    const activity: any = await CapitalActivity.create({
      fundId: bare.id, eventType: 'capital_call', eventNumber: 'CC-BARE', eventDate: new Date('2026-03-01'),
      description: 'call', totalAmount: '100', status: 'draft',
    } as any);
    await CapitalAllocation.create({
      capitalActivityId: activity.id, commitmentId: commitment.gamma.id, fundId: bare.id, investorEntityId: investor.gamma.id,
      investorClassId: classId, allocationAmount: '100', percentageOfCommitment: '0.01', percentageOfTotal: '1',
      allocationDate: new Date('2026-03-01'), status: 'pending',
    } as any);
    const warnings = await approve(activity.id);
    expect(warnings).toContain('Bare Fund has no wire instructions on file, so the notices do not say where to pay');
    const [message] = await mailFor(activity.id);
    expect(message.text).toContain('Wire instructions will be sent separately.');
    expect(message.text).toContain('Payment is due on receipt.');
  });
});

describe('approving a distribution', () => {
  it('writes a distribution notice with the net amount and its breakdown', async () => {
    const activity: any = await CapitalActivity.create({
      fundId, eventType: 'distribution', eventNumber: 'DIST-N-1', eventDate: new Date('2026-06-30'),
      description: 'Proceeds from the sale of Harbor Logistics', totalAmount: '8000', status: 'draft',
    } as any);
    await DistributionAllocation.create({
      capitalActivityId: activity.id, commitmentId: commitment.alpha.id, fundId, investorEntityId: investor.alpha.id,
      investorClassId: classId, totalDistribution: '8000', returnOfCapital: '5000', gain: '3000', carriedInterest: '0',
      managementFees: '150', otherFees: '0', expenses: '50', netDistribution: '7800', percentageOfTotal: '1',
      distributionDate: new Date('2026-06-30'), status: 'pending',
    } as any);
    await approve(activity.id);
    const [message] = await mailFor(activity.id, 'distribution');
    expect(message).toMatchObject({ status: 'outboxed', toAddress: 'ops@alpha.example', subject: 'Aurora Growth Fund I: distribution DIST-N-1 - $7,800.00' });
    expect(message.text).toMatch(/Return of capital\s+\$5,000\.00/);
    expect(message.text).toMatch(/Less: management fees\s+-\$150\.00/);
    expect(message.text).toMatch(/Net distribution\s+\$7,800\.00/);
    expect(message.text).toContain('payment date June 30, 2026');
    expect(message.text).not.toContain('First Harbor Bank');
    const [pdf] = await MailAttachment.findAll({ where: { mailMessageId: message.id } });
    expect(pdfText(pdf.content)).toContain('Distribution notice');
  });
});

describe('notice templates', () => {
  const body = 'Hello {{investor.contact}},\n\nPlease pay {{amount}} to {{fund.name}} by {{dueDate}}.\n\n{{breakdown}}\n\n{{wireInstructions}}';

  it("uses the fund's own template, then the default, then the built-in text", async () => {
    const other: any = await Fund.create({
      fundFamilyId: (await FundFamily.findOne() as any).id, name: 'Other Fund', code: 'OTH', type: 'master', vintage: 2024,
      targetSize: '1000000', managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD',
    } as any);
    const created = await send('post', '/notices/templates', { type: 'capital_call', fundId, subject: 'Call {{activity.number}}: {{amount}}', body }, 'manager').expect(201);
    expect(created.body.data).toMatchObject({ type: 'capital_call', fundId, fund: { code: 'AGF1' }, isActive: true, version: 1 });
    await send('post', '/notices/templates', { type: 'capital_call', subject: 'Default call {{activity.number}}', body: 'Default text for {{investor.name}}.' }).expect(201);

    const own = await send('post', '/notices/templates/preview', { type: 'capital_call', fundId }).expect(200);
    expect(own.body.data.subject).toMatch(/^Call CC-N-\d+: \$5,000\.00$/);
    expect(own.body.data.text).toContain('Hello Dana Reyes,\n\nPlease pay $5,000.00 to Aurora Growth Fund I by March 15, 2026.');
    expect(own.body.data.html).toContain('<p style="margin: 0 0 12px;">Hello Dana Reyes,</p>');
    expect(own.body.data.html).toContain('First Harbor Bank');

    const { activity } = await draftCall();
    await approve(activity.id);
    expect((await mailFor(activity.id))[0].subject).toBe(`Call ${activity.eventNumber}: $5,000.00`);

    const otherCall: any = await CapitalActivity.create({
      fundId: other.id, eventType: 'capital_call', eventNumber: 'CC-OTH', eventDate: new Date('2026-03-01'),
      description: 'call', totalAmount: '100', status: 'draft',
    } as any);
    await CapitalAllocation.create({
      capitalActivityId: otherCall.id, commitmentId: commitment.gamma.id, fundId: other.id, investorEntityId: investor.gamma.id,
      investorClassId: classId, allocationAmount: '100', percentageOfCommitment: '0.01', percentageOfTotal: '1',
      allocationDate: new Date('2026-03-01'), status: 'pending',
    } as any);
    const fallback = await send('post', '/notices/templates/preview', { type: 'capital_call', activityId: otherCall.id }).expect(200);
    expect(fallback.body.data).toMatchObject({ subject: 'Default call CC-OTH', text: 'Default text for Gamma Family Office.' });

    // Switched off, the fund's template gives way to the default; deleted, so does the default to the built-in.
    await send('patch', `/notices/templates/${created.body.data.id}`, { isActive: false }).expect(200);
    expect((await send('post', '/notices/templates/preview', { type: 'capital_call', fundId }).expect(200)).body.data.subject).toMatch(/^Default call/);
    const listed = await send('get', '/notices/templates').expect(200);
    expect(listed.body.data.templates).toHaveLength(2);
    expect(listed.body.data.fields.map((f: any) => f.name)).toEqual(expect.arrayContaining(['investor.name', 'amount', 'breakdown', 'wireInstructions']));
    for (const template of listed.body.data.templates) await send('delete', `/notices/templates/${template.id}`).expect(200);
    expect((await send('post', '/notices/templates/preview', { type: 'capital_call', fundId }).expect(200)).body.data.subject).toMatch(/^Aurora Growth Fund I: capital call/);
  });

  it('escapes what it merges into the HTML and leaves the text alone', async () => {
    await investor.gamma.update({ primaryContact: 'Tom & <Jerry>' });
    const { activity, allocations } = await draftCall();
    const preview = await send('post', '/notices/templates/preview', {
      type: 'capital_call', activityId: activity.id, allocationId: allocations.gamma.id, subject: 'S', body: 'Dear {{investor.contact}} <b>',
    }).expect(200);
    expect(preview.body.data.html).toContain('Dear Tom &amp; &lt;Jerry&gt; &lt;b&gt;');
    expect(preview.body.data.text).toBe('Dear Tom & <Jerry> <b>');
    await investor.gamma.update({ primaryContact: null });
  });

  it('refuses unknown merge fields, a second template for the same fund and type, and edits by other roles', async () => {
    const bad = await send('post', '/notices/templates', { type: 'reminder', subject: 'Hi {{breakdown}}', body: 'Pay {{amout}} {{investor.nmae}}' }).expect(400);
    expect(bad.body.error).toContain('Unknown merge fields: {{amout}}, {{investor.nmae}}');
    expect(bad.body.error).toContain('{{breakdown}} cannot be used in the subject');

    const first = await send('post', '/notices/templates', { type: 'reminder', fundId, subject: 'Reminder', body: 'Pay {{amount.outstanding}}' }).expect(201);
    const again = await send('post', '/notices/templates', { type: 'reminder', fundId, subject: 'Reminder 2', body: 'x' }).expect(409);
    expect(again.body.error).toBe('Aurora Growth Fund I already has a payment reminder template. Edit that one instead.');
    await send('patch', `/notices/templates/${first.body.data.id}`, { body: '{{nope}}' }).expect(400);
    const edited = await send('patch', `/notices/templates/${first.body.data.id}`, { subject: 'Reminder: {{activity.number}}' }).expect(200);
    expect(edited.body.data).toMatchObject({ subject: 'Reminder: {{activity.number}}', body: 'Pay {{amount.outstanding}}', version: 2 });

    await send('post', '/notices/templates', { type: 'distribution', subject: 's', body: 'b' }, 'analyst').expect(403);
    await send('patch', `/notices/templates/${first.body.data.id}`, { subject: 's' }, 'viewer').expect(403);
    await send('delete', `/notices/templates/${first.body.data.id}`).expect(200);
    await send('post', '/notices/templates', { type: 'capital_call', fundId: 99999, subject: 's', body: 'b' }).expect(404);
  });
});

describe('the notice PDF', () => {
  it('downloads per investor, with the investor, amounts, due date and wire instructions', async () => {
    const { activity, allocations } = await draftCall();
    const reply = await send('get', `/notices/activities/${activity.id}/allocations/${allocations.alpha.id}/pdf`)
      .buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(reply.headers['content-type']).toBe('application/pdf');
    expect(reply.headers['content-disposition']).toContain(`Capital-call-notice-${activity.eventNumber}-Alpha-Pension-Plan.pdf`);
    const pdf: Buffer = reply.body;
    expect(pdf.length).toBeGreaterThan(1000);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const text = pdfText(pdf);
    for (const expected of ['Aurora Growth Fund I', 'Alpha Pension Plan LLC', 'Attention: Dana Reyes', '$5,000.00', '$4,750.00', '$250.00', 'March 15, 2026', 'First Harbor Bank', '000123456789', 'DRAFT - NOT ISSUED']) {
      expect(text).toContain(expected);
    }

    await approve(activity.id);
    const issued = await send('get', `/notices/activities/${activity.id}/allocations/${allocations.alpha.id}/pdf`).buffer(true)
      .parse((res, done) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => done(null, Buffer.concat(chunks))); })
      .expect(200);
    expect(pdfText(issued.body)).not.toContain('DRAFT');
    await send('get', `/notices/activities/${activity.id}/allocations/999999/pdf`).expect(404);
    await send('get', `/notices/activities/${activity.id}/allocations/${allocations.alpha.id}/pdf`, undefined, 'viewer').expect(200);
  });
});

describe('payment reminders', () => {
  it('go only to investors who still owe money, and report what happened to each', async () => {
    const { activity, allocations } = await draftCall();
    const refused = await send('post', `/notices/activities/${activity.id}/reminders`, {}).expect(400);
    expect(refused.body.error).toMatch(/is draft\. Reminders can only be sent while a call is approved/);

    await approve(activity.id);
    await send('put', `/capital-allocations/${allocations.gamma.id}/payment`, { amountReceived: '2000', paidDate: '2026-03-10' }).expect(200);
    await send('put', `/capital-allocations/${allocations.alpha.id}/payment`, { amountReceived: '1500', paidDate: '2026-03-10' }).expect(200);

    const reply = await send('post', `/notices/activities/${activity.id}/reminders`, {}, 'manager').expect(200);
    expect(reply.body.data).toMatchObject({ total: 3, sent: 0, outboxed: 1, failed: 0, sending: 0, noAddress: 1, skipped: 1 });
    expect(reply.body.data.message).toBe(
      '1 reminder held in the outbox because mail is not set up, 1 investor skipped for having no contact email, 1 investor skipped as already paid or waived.'
    );

    const reminders = await mailFor(activity.id, 'reminder');
    expect(reminders.map((m) => [m.allocationId, m.status])).toEqual([[allocations.alpha.id, 'outboxed'], [allocations.beta.id, 'no_address']]);
    const [alpha] = reminders;
    expect(alpha.subject).toBe(`Reminder: Aurora Growth Fund I capital call ${activity.eventNumber} - $3,500.00 outstanding`);
    expect(alpha.text).toContain('$3,500.00 of the $5,000.00 due from Alpha Pension Plan LLC');
    expect(alpha.text).toContain('was due on March 15, 2026 and is now overdue');
    expect(alpha.text).toMatch(/Received to date\s+\$1,500\.00/);
    expect(alpha.text).toMatch(/Outstanding\s+\$3,500\.00/);
    expect(pdfText((await MailAttachment.findOne({ where: { mailMessageId: alpha.id } }))!.content)).toContain('Payment reminder');

    const shown = await send('get', `/notices/activities/${activity.id}`).expect(200);
    expect(shown.body.data.allocations.map((a: any) => [a.reminders, a.lastReminder?.status ?? null])).toEqual([[1, 'outboxed'], [1, 'no_address'], [0, null]]);

    // The per-allocation route: a paid allocation is refused, an unpaid one is reminded.
    await send('post', `/capital-allocations/${allocations.gamma.id}/send-reminder`, {}).expect(400);
    const one = await send('post', `/capital-allocations/${allocations.alpha.id}/send-reminder`, {}).expect(200);
    expect(one.body.data).toMatchObject({ total: 1, outboxed: 1 });
    expect(await MailMessage.count({ where: { capitalActivityId: activity.id, kind: 'reminder' } })).toBe(3);
    await send('post', `/notices/activities/${activity.id}/reminders`, {}, 'viewer').expect(403);
  });

  it('counts what SMTP accepted as sent', async () => {
    const { activity } = await draftCall();
    await approve(activity.id);
    require('nodemailer').createTransport.mockReturnValueOnce({ sendMail: jest.fn().mockResolvedValue({ messageId: 'r' }) });
    Object.assign(process.env, { SMTP_HOST: 'smtp.test.invalid', SMTP_USER: 'reminders' });
    try {
      const reply = await send('post', `/notices/activities/${activity.id}/reminders`, {}).expect(200);
      expect(reply.body.data).toMatchObject({ sent: 2, outboxed: 0, noAddress: 1, skipped: 0 });
      expect(reply.body.data.message).toBe('2 reminders sent, 1 investor skipped for having no contact email.');
    } finally {
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_USER;
    }
  });
});

describe('the outbox and sent mail screen', () => {
  it('lists messages for admins and managers, shows one in full and resends it', async () => {
    const { activity, allocations } = await draftCall();
    await approve(activity.id);
    await send('get', '/notices/mail', undefined, 'analyst').expect(403);
    await send('get', '/notices/mail', undefined, 'viewer').expect(403);

    const list = await send('get', `/notices/mail?capitalActivityId=${activity.id}`, undefined, 'manager').expect(200);
    expect(list.body.data).toMatchObject({ transport: 'outbox', pagination: { total: 3 } });
    expect(list.body.data.counts.outboxed).toBeGreaterThan(0);
    expect(list.body.data.messages[0]).not.toHaveProperty('html');
    expect(list.body.data.messages.map((m: any) => m.investorEntity.name).sort()).toEqual(['Alpha Pension Plan', 'Beta Endowment', 'Gamma Family Office']);
    const held = await send('get', '/notices/mail?status=no_address', undefined, 'manager').expect(200);
    expect(held.body.data.messages.every((m: any) => m.status === 'no_address')).toBe(true);

    const beta = list.body.data.messages.find((m: any) => m.allocationId === allocations.beta.id);
    const full = await send('get', `/notices/mail/${beta.id}`, undefined, 'manager').expect(200);
    expect(full.body.data.html).toContain('Beta Endowment LLC');
    expect(full.body.data.attachments).toEqual([expect.objectContaining({ contentType: 'application/pdf', filename: expect.stringContaining('Beta-Endowment.pdf') })]);
    expect(full.body.data.attachments[0]).not.toHaveProperty('content');
    const file = await send('get', `/notices/mail/${beta.id}/attachments/${full.body.data.attachments[0].id}`).buffer(true)
      .parse((res, done) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => done(null, Buffer.concat(chunks))); })
      .expect(200);
    expect(file.body.subarray(0, 5).toString()).toBe('%PDF-');

    // No address yet: the resend is refused. Once the investor has one, the same message goes out to it.
    const refused = await send('post', `/notices/mail/${beta.id}/resend`, {}).expect(400);
    expect(refused.body.error).toBe('Beta Endowment still has no contact email. Add one on the investor page, then resend.');
    await investor.beta.update({ primaryEmail: 'treasury@beta.example' });
    const resent = await send('post', `/notices/mail/${beta.id}/resend`, {}, 'manager').expect(200);
    expect(resent.body.data.message).toMatchObject({ id: beta.id, status: 'outboxed', toAddress: 'treasury@beta.example' });
    expect(resent.body.data.note).toContain('The message is held for treasury@beta.example');
    await investor.beta.update({ primaryEmail: null });

    await send('post', '/notices/mail/send-held', {}).expect(400);
    await send('get', '/notices/mail/999999').expect(404);
  });

  it('copies a sent message when it is resent, and sends what the outbox holds once SMTP is configured', async () => {
    const { activity, allocations } = await draftCall();
    await approve(activity.id);
    const sendMail = jest.fn().mockResolvedValue({ messageId: 'x' });
    require('nodemailer').createTransport.mockReturnValueOnce({ sendMail });
    Object.assign(process.env, { SMTP_HOST: 'smtp.test.invalid', SMTP_USER: 'held' });
    try {
      const before = await MailMessage.count({ where: { status: 'outboxed', sensitive: false } });
      expect(before).toBeGreaterThanOrEqual(2);
      const released = await send('post', '/notices/mail/send-held', {}, 'manager').expect(200);
      expect(released.body.data.queued).toBe(before);
      await mailer.settled();
      expect(await MailMessage.count({ where: { status: 'outboxed', sensitive: false } })).toBe(0);

      const original = (await mailFor(activity.id)).find((m) => m.allocationId === allocations.alpha.id)!;
      expect(original.status).toBe('sent');
      const firstSentAt = original.sentAt;
      const resent = await send('post', `/notices/mail/${original.id}/resend`, {}).expect(200);
      expect(resent.body.data.message).toMatchObject({ status: 'sent', resendOfId: original.id, toAddress: 'ops@alpha.example', subject: original.subject });
      expect(resent.body.data.message.id).not.toBe(original.id);
      expect(resent.body.data.message.attachments).toHaveLength(1);
      expect((await MailMessage.findByPk(original.id))!.sentAt).toEqual(firstSentAt);
    } finally {
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_USER;
    }
  });
});

describe('wire instructions', () => {
  it('are kept in the fund settings beside whatever else is there', async () => {
    await Fund.update({ settings: { wireInstructions: { bankName: 'Old' }, other: 'kept' } }, { where: { code: 'OTH' } });
    const other: any = await Fund.findOne({ where: { code: 'OTH' } });
    const saved = await send('put', `/notices/funds/${other.id}/wire-instructions`, { bankName: ' New Bank ', accountNumber: '42', swiftCode: '', madeUp: 'x' }, 'manager').expect(200);
    expect(saved.body.data.wireInstructions).toEqual({ bankName: 'New Bank', accountNumber: '42' });
    expect((await other.reload()).settings).toEqual({ other: 'kept', wireInstructions: { bankName: 'New Bank', accountNumber: '42' } });
    await send('put', `/notices/funds/${other.id}/wire-instructions`, { bankName: 'x' }, 'analyst').expect(403);
    await send('get', '/notices/funds/999999/wire-instructions').expect(404);
  });
});

describe('password reset', () => {
  it('puts the reset link in the outbox, for admins only, and never in the reply', async () => {
    const user: any = await User.create({ email: 'forgot@example.com', password: 'password123', firstName: 'Fay', lastName: 'User', role: 'analyst' } as any);
    const reply = await request(app).post('/api/auth/password/forgot').send({ email: user.email }).expect(200);
    await mailer.settled();

    const [message] = await MailMessage.findAll({ where: { kind: 'password_reset', userId: user.id } });
    expect(message).toMatchObject({ status: 'outboxed', toAddress: 'forgot@example.com', subject: 'Reset your StratCap password', sensitive: true });
    const link = message.text.match(/http\S+\/auth\/reset-password\?token=([0-9a-f]{64})/);
    expect(link).toBeTruthy();
    expect(message.html).toContain(`href="${link![0]}"`);
    await user.reload();
    expect(crypto.createHash('sha256').update(link![1]).digest('hex')).toBe(user.passwordResetToken);
    expect(JSON.stringify(reply.body)).not.toContain(link![1]);
    expect(reply.body.message).toBe('If an account exists with this email, a password reset link has been sent.');

    // The link in the email sets the password.
    await request(app).post('/api/auth/password/reset').send({ token: link![1], password: 'brandnew123' }).expect(200);

    const count = await MailMessage.count({ where: { kind: 'password_reset' } });
    await request(app).post('/api/auth/password/forgot').send({ email: 'nobody@example.net' }).expect(200);
    await mailer.settled();
    expect(await MailMessage.count({ where: { kind: 'password_reset' } })).toBe(count);

    await send('get', `/notices/mail/${message.id}`, undefined, 'manager').expect(404);
    const forManager = await send('get', '/notices/mail?kind=password_reset', undefined, 'manager').expect(200);
    expect(forManager.body.data.messages).toEqual([]);
    const forAdmin = await send('get', `/notices/mail/${message.id}`).expect(200);
    expect(forAdmin.body.data.text).toContain(link![0]);
  });

  it('removes the link from the stored message once SMTP has sent it', async () => {
    const user: any = await User.create({ email: 'sent@example.org', password: 'password123', firstName: 'Sam', lastName: 'User', role: 'viewer' } as any);
    const sendMail = jest.fn().mockResolvedValue({ messageId: 'reset' });
    require('nodemailer').createTransport.mockReturnValueOnce({ sendMail });
    Object.assign(process.env, { SMTP_HOST: 'smtp.test.invalid', SMTP_USER: 'reset' });
    try {
      await request(app).post('/api/auth/password/forgot').send({ email: user.email }).expect(200);
      await mailer.settled();
      expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'sent@example.org', text: expect.stringMatching(/reset-password\?token=[0-9a-f]{64}/) }));
      const [message] = await MailMessage.findAll({ where: { kind: 'password_reset', userId: user.id } });
      expect(message.status).toBe('sent');
      expect(message.text).not.toContain('token=');
      expect(message.html).not.toContain('token=');
      const again = await send('post', `/notices/mail/${message.id}/resend`, {}).expect(400);
      expect(again.body.error).toContain('Ask the user to request a new link');
    } finally {
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_USER;
    }
  });
});
