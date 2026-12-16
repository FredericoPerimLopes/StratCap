import request from 'supertest';
import { Router } from 'express';
import cases from './fixtures/validationCases.json';
import { buildApp } from './helpers/validationHarness';
import sequelize from '../src/db/database';

// What a caller sees when a request is validated: for every route that validates its input, a request
// that passes, then each field missing or set to each of a fixed set of bad values. The answers are
// in the snapshot; a change to validation that changes any of them shows there.

jest.mock('../src/middleware/auth', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return { protect: pass, auth: pass, authorize: () => pass };
});
for (const name of ['Closing', 'InvestorTransfer', 'Fee', 'Document', 'Audit', 'Governance', 'NotificationQueue']) {
  jest.doMock(`../src/controllers/${name}Controller`, () => jest.requireActual('./helpers/validationHarness').stubController());
}
jest.mock('../src/services/CapitalCallService');
jest.mock('../src/services/DistributionService');
jest.mock('../src/services/AllocationService');
jest.mock('../src/services/NotificationService');
jest.mock('../src/services/governance/gate', () => ({ holdForApproval: jest.fn(async () => false) }));

type Field = { location: 'body' | 'params' | 'query'; path: string; good: unknown };
type Case = { method: 'get' | 'post' | 'put' | 'delete' | 'patch'; path: string; router: string; fields: Field[] };

const MISSING = Symbol('missing');
const BAD_VALUES: unknown[] = [MISSING, null, '', 'abc', 0, -1, '1.5', 1.5, '2024-13-45', [], {}, true, '1', 'x'.repeat(1001)];

const setPath = (target: Record<string, unknown>, dotted: string, value: unknown) => {
  const keys = dotted.replace(/\*/g, '0').split('.');
  let node = target;
  keys.slice(0, -1).forEach((key, i) => {
    if (node[key] === null || typeof node[key] !== 'object') node[key] = /^\d+$/.test(keys[i + 1]) ? [] : {};
    node = node[key] as Record<string, unknown>;
  });
  const last = keys[keys.length - 1];
  if (value === MISSING) delete node[last];
  else node[last] = value;
};

const send = (app: ReturnType<typeof buildApp>, route: Case, override?: { field: Field; value: unknown }) => {
  const parts: Record<string, Record<string, unknown>> = { body: {}, params: {}, query: {} };
  for (const field of route.fields) setPath(parts[field.location], field.path, field.good);
  if (override) setPath(parts[override.field.location], override.field.path, override.value);
  const url = route.path.replace(/:(\w+)/g, (_m, name) => {
    const value = parts.params[name];
    return value === undefined ? '%20' : encodeURIComponent(typeof value === 'object' ? JSON.stringify(value) : String(value));
  });
  const query = Object.fromEntries(
    Object.entries(parts.query).map(([key, value]) => [key, typeof value === 'object' && value !== null && !Array.isArray(value) ? JSON.stringify(value) : value])
  );
  const req = request(app)[route.method](url).query(query as Record<string, string>);
  return route.method === 'get' ? req : req.send(parts.body);
};

const label = (value: unknown) => (value === MISSING ? 'missing' : typeof value === 'string' && value.length > 50 ? `"x" x ${value.length}` : JSON.stringify(value));

describe('request validation answers', () => {
  // A route that passes validation may reach the real CapitalActivityController: every query it
  // makes fails here, without opening a connection.
  beforeAll(() => {
    const noDatabase = () => Promise.reject(new Error('This suite has no database'));
    jest.spyOn(sequelize, 'query').mockImplementation(noDatabase);
    jest.spyOn(sequelize, 'transaction').mockImplementation(noDatabase as never);
    jest.spyOn(sequelize.connectionManager, 'getConnection').mockImplementation(noDatabase);
  });

  const app = buildApp((name) => (jest.requireActual(`../src/routes/${name}`) as { default: Router }).default);

  for (const route of cases as Case[]) {
    it(`${route.method.toUpperCase()} ${route.path}`, async () => {
      const answers: Record<string, unknown> = {};
      const good = await send(app, route);
      answers.good = { status: good.status, error: good.body.error, details: good.body.details };
      for (const field of route.fields) {
        for (const value of BAD_VALUES) {
          if (field.location === 'params' && (value === MISSING || typeof value === 'object' || typeof value === 'boolean')) continue;
          const res = await send(app, route, { field, value });
          answers[`${field.location}.${field.path} = ${label(value)}`] = { status: res.status, error: res.body.error, details: res.body.details };
        }
      }
      expect(answers).toMatchSnapshot();
    });
  }
});
