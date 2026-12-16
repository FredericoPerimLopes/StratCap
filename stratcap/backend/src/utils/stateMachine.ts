import type { Sequelize } from 'sequelize';

/** In a table: this status may change to every other one, because no rule has been declared for it yet. */
export const ANY = '*';

/**
 * The statuses a record can have and the changes between them that are allowed.
 * The tables for every model are in models/lifecycles.ts; the database refuses any other change.
 */
export interface Machine<S extends string = string> {
  /** How the record is named in a refusal, with its article: "a journal entry". */
  readonly entity: string;
  readonly states: readonly S[];
  /** For each status, the statuses it may change to. */
  readonly transitions: Readonly<Record<S, readonly S[]>>;
  /** Statuses nothing leaves. */
  readonly terminal: readonly S[];
  /** Statuses declared ANY. */
  readonly open: readonly S[];
  can(from: S, to: S): boolean;
  /** Throws IllegalTransitionError unless `from` may change to `to`. */
  assert(from: S, to: S): void;
}

/** Answered as HTTP 409 by the error handler. */
export class IllegalTransitionError extends Error {
  readonly statusCode = 409;
  constructor(readonly entity: string, readonly from: string, readonly to: string, allowed: readonly string[] | undefined) {
    super(
      `Cannot move ${entity} from ${from} to ${to}. ` +
        (allowed === undefined
          ? `${from} is not one of its statuses.`
          : allowed.length
            ? `From ${from} it can go to: ${allowed.join(', ')}.`
            : `${from} is final.`),
    );
    this.name = 'IllegalTransitionError';
  }
}

/** A machine from its table: each status, and the statuses it may change to (`[]` final, `ANY` no rule yet). */
export const defineMachine = <S extends string>(entity: string, table: Record<S, readonly S[] | typeof ANY>): Machine<S> => {
  const states = Object.keys(table) as S[];
  const open = states.filter((s) => table[s] === ANY);
  const transitions = Object.fromEntries(
    states.map((s) => [s, table[s] === ANY ? states.filter((other) => other !== s) : table[s]]),
  ) as Record<S, readonly S[]>;
  const can = (from: S, to: S): boolean => (transitions[from] || []).includes(to);
  return {
    entity,
    states,
    transitions,
    terminal: states.filter((s) => transitions[s].length === 0),
    open,
    can,
    assert(from, to) {
      if (!can(from, to)) throw new IllegalTransitionError(entity, from, to, transitions[from]);
    },
  };
};

/**
 * For a raw SQL UPDATE, which the hooks below do not see: checks the change from each status in
 * `from` to `to` against the machine, then returns them as replacements. Write the statement with
 * `status IN (:fromStatuses)` and `SET status = :toStatus`, so it can set only what was checked.
 */
export const checkedStatusChange = <S extends string>(machine: Machine<S>, from: readonly S[], to: S): { fromStatuses: S[]; toStatus: S } => {
  for (const status of from) {
    if (status !== to) machine.assert(status, to);
  }
  return { fromStatuses: [...from], toStatus: to };
};

interface StatusRecord {
  constructor: { name: string; findOne(options: object): Promise<unknown> };
  isNewRecord: boolean;
  changed(key: string): boolean;
  previous(key: string): unknown;
  get(key: string): unknown;
  where(): object;
}

interface BulkUpdateOptions {
  model?: { name: string; findAll(options: object): Promise<unknown[]> };
  attributes?: Record<string, unknown>;
  where?: unknown;
  transaction?: unknown;
  paranoid?: boolean;
}

/**
 * Makes the database layer refuse a status change that the model's machine does not allow, however
 * the change is written: `record.update(...)`, `record.save()` or `Model.update(..., { where })`.
 * A raw SQL UPDATE is not seen here: it checks its change with `checkedStatusChange`.
 */
export const enforceLifecycles = (sequelize: Sequelize, lifecycles: Readonly<Record<string, Machine>>): void => {
  sequelize.addHook('beforeUpdate', 'lifecycle', async (instance: unknown, options: unknown) => {
    const record = instance as StatusRecord;
    const machine = lifecycles[record.constructor.name];
    if (!machine || record.isNewRecord || !record.changed('status')) return;
    let from = record.previous('status');
    if (typeof from !== 'string') {
      // The record was loaded without its status: read the stored one.
      const { transaction } = (options ?? {}) as { transaction?: unknown };
      const stored = (await record.constructor.findOne({ attributes: ['status'], where: record.where(), transaction, raw: true, paranoid: false })) as { status?: string } | null;
      from = stored?.status;
    }
    const to = String(record.get('status'));
    if (typeof from === 'string' && from !== to) machine.assert(from, to);
  });

  sequelize.addHook('beforeBulkUpdate', 'lifecycle', async (options: unknown) => {
    const { model, attributes, where, transaction, paranoid } = options as BulkUpdateOptions;
    const machine = model && lifecycles[model.name];
    const to = attributes?.status;
    if (!model || !machine || typeof to !== 'string') return;
    const current = (await model.findAll({ attributes: ['status'], where, group: ['status'], raw: true, transaction, paranoid })) as { status: string }[];
    for (const { status } of current) {
      if (status !== to) machine.assert(status, to);
    }
  });
};
