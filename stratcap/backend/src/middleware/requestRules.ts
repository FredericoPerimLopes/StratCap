import { NextFunction, Request, Response } from 'express';
import Joi from 'joi';
import { AppError } from './errorHandler';
import { sendError } from '../utils/respond';

/**
 * Field rules for route parameters, query strings and bodies, as Joi schemas.
 *
 * These routes took their rules from express-validator, and callers rely on what those rules
 * accept: a check sees the value as text (5 and '5' are both an integer), a list is checked item
 * by item, and a field that is not optional is checked even when it is missing. The checks below
 * keep that, so moving the routes to Joi changed nothing a caller sees.
 */

type Location = 'params' | 'query' | 'body';
type Skip = 'undefined' | 'null' | 'falsy';
type Range = { min?: number; max?: number };

/** Stands for a field the request does not have, so that the field's checks still run. */
const MISSING = Symbol('missing');

/** A value as text, the way the checks have always read it. */
const asText = (value: unknown): string => {
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') return String(value);
  if (value == null || (typeof value === 'number' && Number.isNaN(value))) return '';
  return String(value);
};

const inRange = (n: number, { min, max }: Range): boolean => (min === undefined || n >= min) && (max === undefined || n <= max);

const ISO8601 = /^([+-]?\d{4}(?!\d{2}\b))((-?)((0[1-9]|1[0-2])(\3([12]\d|0[1-9]|3[01]))?|W([0-4]\d|5[0-3])(-?[1-7])?|(00[1-9]|0[1-9]\d|[12]\d{2}|3([0-5]\d|6[1-6])))([T\s]((([01]\d|2[0-3])((:?)[0-5]\d)?|24:?00)([.,]\d+(?!:))?)?(\17[0-5]\d([.,]\d+)?)?([zZ]|([+-])([01]\d|2[0-3]):?([0-5]\d)?)?)?)?$/;
const UUID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;
const FLOAT = /^(?:[-+])?(?:[0-9]+)?(?:\.[0-9]*)?(?:[eE][+-]?(?:[0-9]+))?$/;

/** Checks of the value as text; a list passes when every item does. */
const TEXT_CHECKS = {
  int: (text: string, range: Range = {}) => /^[-+]?[0-9]+$/.test(text) && inRange(Number(text), range),
  float: (text: string, range: Range = {}) =>
    !['', '.', ',', '-', '+'].includes(text) && FLOAT.test(text) && inRange(parseFloat(text), range),
  /** At most `places` decimals; any number of them when not given. */
  decimal: (text: string, places?: number) =>
    !['', '-', '+'].includes(text.replace(/ /g, '')) &&
    new RegExp(`^[-+]?([0-9]+)?(\\.[0-9]{${places === undefined ? '1,' : `0,${places}`}})?$`).test(text),
  iso8601: (text: string) => ISO8601.test(text),
  uuid: (text: string) => UUID.test(text),
  boolean: (text: string) => ['true', 'false', '1', '0'].includes(text),
  length: (text: string, range: Range = {}) => {
    const length = text.length - (text.match(/(️|︎)/g) || []).length - (text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g) || []).length;
    return inRange(length, { min: range.min ?? 0, max: range.max });
  },
  oneOf: (text: string, values: readonly unknown[]) => values.map(String).includes(text),
  matches: (text: string, pattern: RegExp) => pattern.test(text),
  notEmpty: (text: string) => text.length > 0,
};

/** Checks of the value itself. */
const VALUE_CHECKS = {
  string: (value: unknown) => typeof value === 'string',
  array: (value: unknown, range: Range = {}) => Array.isArray(value) && inRange(value.length, range),
  object: (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value),
  satisfies: (value: unknown, test: (value: unknown) => boolean) => test(value),
};

const skipped = (value: unknown, skip: Skip | undefined): boolean =>
  skip !== undefined && (value === undefined || (skip === 'null' && value === null) || (skip === 'falsy' && !value));

type CheckArgs = { name: string; args: unknown[] };

const runCheck = ({ name, args }: CheckArgs, value: unknown): boolean => {
  if (name in VALUE_CHECKS) {
    return (VALUE_CHECKS[name as keyof typeof VALUE_CHECKS] as (v: unknown, ...a: unknown[]) => boolean)(value, ...args);
  }
  const check = TEXT_CHECKS[name as keyof typeof TEXT_CHECKS] as (t: string, ...a: unknown[]) => boolean;
  return (Array.isArray(value) ? value : [value]).every((item) => check(asText(item), ...args));
};

const checkRule = (name: string) => ({
  multi: true,
  method(this: Joi.Schema & { $_addRule(rule: object): Joi.Schema }, ...args: unknown[]) {
    return this.$_addRule({ name, method: 'check', args: { check: { name, args } } });
  },
});

/** A field rule. Each check answers 'Invalid value' unless `.message()` follows it. */
export interface FieldRule extends Joi.AnySchema {
  /** Skip the checks when the field is missing (and, with 'null' or 'falsy', when it is null or falsy). */
  skip(mode?: Skip): this;
  int(range?: Range): this;
  float(range?: Range): this;
  decimal(places?: number): this;
  iso8601(): this;
  uuid(): this;
  boolean(): this;
  length(range: Range): this;
  oneOf(values: readonly unknown[]): this;
  matches(pattern: RegExp): this;
  notEmpty(): this;
  string(): this;
  array(range?: Range): this;
  object(): this;
  satisfies(test: (value: unknown) => boolean): this;
}

const fieldJoi = Joi.extend((joi: Joi.Root) => ({
  type: 'field',
  base: joi.any(),
  messages: { 'field.invalid': 'Invalid value' },
  rules: {
    skip: {
      method(this: Joi.Schema & { $_setFlag(name: string, value: unknown): Joi.Schema }, mode: Skip = 'undefined') {
        return this.$_setFlag('skip', mode);
      },
    },
    check: {
      method: false,
      args: [{ name: 'check', assert: (value: unknown) => typeof value === 'object' && value !== null, message: 'must be a check' }],
      validate(value: unknown, helpers: Joi.CustomHelpers, { check }: { check: CheckArgs }) {
        const actual = value === MISSING ? undefined : value;
        if (skipped(actual, helpers.schema.$_getFlag('skip'))) return value;
        return runCheck(check, actual) ? value : helpers.error('field.invalid');
      },
    },
    ...Object.fromEntries([...Object.keys(TEXT_CHECKS), ...Object.keys(VALUE_CHECKS)].map((name) => [name, checkRule(name)])),
  },
})) as Joi.Root & { field(): FieldRule };

/** A new field rule. */
export const field = (): FieldRule => fieldJoi.field();

export type RequestRules = Partial<Record<Location, Record<string, FieldRule>>>;

type Instance = { location: Location; path: string; value: unknown };

/** The fields a path names, with `*` standing for every item of a list or object. */
const instancesOf = (source: unknown, segments: string[], path: string[] = []): Array<{ path: string; value: unknown }> => {
  const format = (parts: string[]) =>
    parts.reduce((text, part) => text + (/^\d+$/.test(part) ? `[${part}]` : text ? `.${part}` : part), '');
  if (!segments.length) return [{ path: format(path), value: source }];
  const [key, ...rest] = segments;
  if (source != null && typeof source !== 'object') {
    return key === '*' ? [] : [{ path: format([...path, ...segments]), value: undefined }];
  }
  const node = (source ?? {}) as Record<string, unknown>;
  if (key === '*') return Object.keys(node).flatMap((k) => instancesOf(node[k], rest, [...path, k]));
  return instancesOf(node[key], rest, [...path, key]);
};

/**
 * Checks a request against its route's rules. A refusal is a 400: with `details`, the error is
 * 'Validation failed' and each failed check is listed; otherwise the error is the messages joined.
 */
export const checkRequest = (rules: RequestRules, answer: 'message' | 'details' = 'message') =>
  (req: Request, res: Response, next: NextFunction): void => {
    const keys: Record<string, Joi.Schema> = {};
    const values: Record<string, unknown> = {};
    const instances: Record<string, Instance> = {};
    for (const [location, fields] of Object.entries(rules) as Array<[Location, Record<string, FieldRule>]>) {
      for (const [name, rule] of Object.entries(fields)) {
        for (const { path, value } of instancesOf(req[location], name.split('.'))) {
          const key = `${location}:${path}`;
          keys[key] = rule;
          values[key] = value === undefined ? MISSING : value;
          instances[key] = { location, path, value };
        }
      }
    }
    const { error } = Joi.object(keys).validate(values, { abortEarly: false });
    if (!error) {
      next();
      return;
    }
    const failures = error.details.map((detail) => {
      const { location, path, value } = instances[String(detail.path[0])];
      return { type: 'field', value, msg: detail.message, path, location };
    });
    if (answer === 'details') {
      sendError(res, 400, 'Validation failed', failures);
      return;
    }
    next(new AppError(failures.map((failure) => failure.msg).join(', '), 400));
  };
