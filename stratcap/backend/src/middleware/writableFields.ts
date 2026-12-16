import Joi from 'joi';
import type { Attributes, Model, ModelStatic } from 'sequelize';
import { AppError } from './errorHandler';

/** The keys a Joi object schema lists. */
export const fieldsOf = (schema: Joi.ObjectSchema): string[] => Object.keys(schema.describe().keys ?? {});

/**
 * What a request body may write to `model`: the `writable` keys it carries, and nothing else. A key
 * that is one of the model's other columns answers 400 naming it; a key that is no column is dropped.
 */
export const writableFields = <M extends Model>(
  model: ModelStatic<M>,
  body: unknown,
  writable: readonly string[]
): Partial<Attributes<M>> => {
  const source = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const columns = model.getAttributes();
  const refused = Object.keys(source).filter((key) => !writable.includes(key) && key in columns);
  if (refused.length) {
    throw new AppError(`These fields cannot be changed here: ${refused.join(', ')}`, 400);
  }
  return Object.fromEntries(writable.filter((key) => key in source).map((key) => [key, source[key]])) as Partial<Attributes<M>>;
};
