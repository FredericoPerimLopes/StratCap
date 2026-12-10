// Notice templates: one per fund and notice type, a default per type for funds without their
// own, and a built-in text behind both so a notice can always be written.
import { Op, UniqueConstraintError } from 'sequelize';
import NotificationTemplate from '../models/NotificationTemplate';
import Fund from '../models/Fund';
import { AppError } from '../middleware/errorHandler';
import { BUILT_IN_TEMPLATES, MERGE_FIELDS, NOTICE_KINDS, NOTICE_LABELS, NoticeKind, templateProblems } from './noticeContent';

export interface TemplateInput {
  type: NoticeKind;
  fundId?: number | null;
  name?: string;
  subject: string;
  body: string;
  isActive?: boolean;
}

export interface ResolvedTemplate {
  subject: string;
  body: string;
  /** Where the text came from: the fund's own template, the default for all funds, or the built-in one. */
  source: 'fund' | 'default' | 'built_in';
  templateId?: number;
}

const present = (template: NotificationTemplate) => {
  const row: any = template.toJSON();
  return {
    id: row.id,
    type: row.type as NoticeKind,
    fundId: row.fundId ?? null,
    fund: row.fund ? { id: row.fund.id, name: row.fund.name, code: row.fund.code } : null,
    name: row.name,
    subject: row.subject,
    body: row.bodyTemplate,
    isActive: row.isActive,
    version: row.version,
    updatedAt: row.updatedAt,
  };
};

const check = (subject: string, body: string) => {
  const problems = templateProblems(subject, body);
  if (problems.length) {
    throw new AppError(`${problems.join('. ')}. See the list of merge fields for the names you can use.`, 400);
  }
};

class NoticeTemplateService {
  /** The notice types, their built-in text and the merge fields, for the editor. */
  catalog() {
    return {
      types: NOTICE_KINDS.map((type) => ({ type, label: NOTICE_LABELS[type], builtIn: BUILT_IN_TEMPLATES[type] })),
      fields: MERGE_FIELDS,
    };
  }

  async list() {
    const templates = await NotificationTemplate.findAll({
      where: { type: NOTICE_KINDS },
      include: [{ model: Fund, as: 'fund', attributes: ['id', 'name', 'code'] }],
      order: [['type', 'ASC'], ['fundId', 'ASC']],
    });
    return templates.map(present);
  }

  /** The text to use for a fund's notice: its own active template, else the active default, else the built-in. */
  async resolve(fundId: number, type: NoticeKind): Promise<ResolvedTemplate> {
    const candidates = await NotificationTemplate.findAll({
      where: { type, isActive: true, [Op.or]: [{ fundId }, { fundId: null }] } as any,
    });
    const own = candidates.find((template) => template.fundId === fundId);
    const fallback = candidates.find((template) => template.fundId === null || template.fundId === undefined);
    const chosen = own ?? fallback;
    if (!chosen) {
      return { ...BUILT_IN_TEMPLATES[type], source: 'built_in' };
    }
    return { subject: chosen.subject, body: chosen.bodyTemplate, source: own ? 'fund' : 'default', templateId: chosen.id };
  }

  async create(input: TemplateInput, userId: number) {
    check(input.subject, input.body);
    const fund = input.fundId ? await Fund.findByPk(input.fundId) : null;
    if (input.fundId && !fund) {
      throw new AppError('Fund not found', 404);
    }
    const label = NOTICE_LABELS[input.type].toLowerCase();
    const owner = fund ? fund.name : 'The default for all funds';
    const taken = new AppError(`${owner} already has a ${label} template. Edit that one instead.`, 409);
    if (await NotificationTemplate.findOne({ where: { type: input.type, fundId: fund ? fund.id : null } as any })) {
      throw taken;
    }
    try {
      const created = await NotificationTemplate.create({
        type: input.type,
        fundId: fund ? fund.id : null,
        name: input.name?.trim() || `${NOTICE_LABELS[input.type]} - ${fund ? fund.name : 'default'}`,
        subject: input.subject.trim(),
        bodyTemplate: input.body,
        variables: {},
        isActive: input.isActive ?? true,
        createdBy: userId,
        version: 1,
      });
      return this.get(created.id);
    } catch (error) {
      if (error instanceof UniqueConstraintError) throw taken;
      throw error;
    }
  }

  async update(id: number, changes: Partial<Omit<TemplateInput, 'type' | 'fundId'>>, userId: number) {
    const template = await this.find(id);
    const subject = changes.subject?.trim() ?? template.subject;
    const body = changes.body ?? template.bodyTemplate;
    check(subject, body);
    await template.update({
      subject,
      bodyTemplate: body,
      name: changes.name?.trim() || template.name,
      isActive: changes.isActive ?? template.isActive,
      lastModifiedBy: userId,
      version: template.version + 1,
    });
    return this.get(id);
  }

  async remove(id: number): Promise<void> {
    await (await this.find(id)).destroy();
  }

  async get(id: number) {
    const template = await NotificationTemplate.findOne({
      where: { id, type: NOTICE_KINDS },
      include: [{ model: Fund, as: 'fund', attributes: ['id', 'name', 'code'] }],
    });
    if (!template) throw new AppError('Template not found', 404);
    return present(template);
  }

  private async find(id: number): Promise<NotificationTemplate> {
    const template = await NotificationTemplate.findOne({ where: { id, type: NOTICE_KINDS } });
    if (!template) throw new AppError('Template not found', 404);
    return template;
  }
}

export default new NoticeTemplateService();
