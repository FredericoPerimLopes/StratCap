import express, { Router } from 'express';
import app from '../src/app';
import { authorize, protect } from '../src/middleware/auth';
import { assertRoutePolicies, callerScoped, describeRoutes, publicRoute } from '../src/middleware/routePolicy';

const handler = (_req: unknown, res: { end: () => void }) => res.end();
const build = (mount: (app: express.Application) => void) => {
  const built = express();
  mount(built);
  return built;
};
const problemsOf = (built: express.Application) =>
  describeRoutes(built).flatMap((r) => r.problems.map((p) => `${r.method} ${r.path}: ${p}`));

describe('route access declarations', () => {
  it('refuses a route with no session check', () => {
    const built = build((a) => a.get('/api/things', handler));
    expect(problemsOf(built)).toEqual([expect.stringContaining('GET /api/things: no session check')]);
    expect(() => assertRoutePolicies(built)).toThrow(/1 route\(s\) have no valid access declaration/);
  });

  it('refuses a signed-in write that names no role, wherever the session check sits', () => {
    const inRouter = Router();
    inRouter.use(protect);
    inRouter.post('/', handler);
    const atMount = Router();
    atMount.delete('/:id', handler);
    const built = build((a) => {
      a.use('/api/a', inRouter);
      a.use('/api/b', protect, atMount);
      a.patch('/api/c', protect, handler);
    });
    expect(problemsOf(built)).toEqual([
      expect.stringContaining('POST /api/a: a write with no role'),
      expect.stringContaining('DELETE /api/b/:id: a write with no role'),
      expect.stringContaining('PATCH /api/c: a write with no role'),
    ]);
  });

  it('does not let a guard on one router cover the next one', () => {
    const guarded = Router();
    guarded.use(protect, authorize('admin'));
    guarded.post('/', handler);
    const bare = Router();
    bare.post('/', handler);
    const built = build((a) => {
      a.use('/api/guarded', guarded);
      a.use('/api/bare', bare);
    });
    expect(problemsOf(built)).toEqual([expect.stringContaining('POST /api/bare: no session check')]);
  });

  it('accepts each kind of declaration and reports the access it grants', () => {
    const router = Router();
    router.post('/login', publicRoute('sign-in'), handler);
    router.use(protect);
    router.get('/', handler);
    router.post('/', authorize('admin', 'manager'), handler);
    router.put('/me', callerScoped('own record'), handler);
    const built = build((a) => a.use('/api/things', router));
    expect(() => assertRoutePolicies(built)).not.toThrow();
    expect(describeRoutes(built).map((r) => `${r.method} ${r.path} -> ${r.access}`)).toEqual([
      'POST /api/things/login -> public',
      'GET /api/things -> signed-in',
      'POST /api/things -> admin, manager',
      'PUT /api/things/me -> caller',
    ]);
  });

  it('refuses contradictions', () => {
    const built = build((a) => {
      a.post('/api/a', publicRoute('x'), protect, handler);
      a.post('/api/b', protect, authorize('admin'), authorize('viewer'), handler);
    });
    expect(problemsOf(built)).toEqual([
      expect.stringContaining('POST /api/a: declared public and guarded at the same time'),
      expect.stringContaining('POST /api/b: its authorize(...) checks share no role'),
    ]);
  });
});

describe('the StratCap API', () => {
  const routes = describeRoutes(app);

  it('has an access declaration on every route', () => {
    expect(routes.filter((r) => r.problems.length)).toEqual([]);
  });

  // Calculations and exports that store nothing, plus an investor's own wire-change request.
  it('keeps the reviewed list of non-GET routes a viewer may call', () => {
    const writes = routes.filter((r) => r.method !== 'GET' && r.access.split(', ').includes('viewer'));
    expect(writes.map((r) => `${r.method} ${r.path}`)).toMatchSnapshot();
  });

  // The whole access table. A change here is a change to who can do what: review it as one.
  it('matches the reviewed access table', () => {
    expect(routes.map((r) => `${r.method.padEnd(6)} ${r.path}  ->  ${r.access}`)).toMatchSnapshot();
  });
});
