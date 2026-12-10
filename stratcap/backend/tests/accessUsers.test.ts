import request from 'supertest';
import speakeasy from 'speakeasy';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { User } from '../src/models';

const password = 'password123';
const bearer: Record<string, string> = {};
const ids: Record<string, number> = {};

const member = async (name: string, role: string, extra: object = {}) => {
  const user: any = await User.create({
    email: `${name}.users@example.com`, password, firstName: name, lastName: 'User', role, ...extra,
  } as any);
  bearer[name] = `Bearer ${generateToken(user)}`;
  ids[name] = user.id;
  return user;
};

const as = (name: string) => ({
  get: (path: string) => request(app).get(`/api${path}`).set('Authorization', bearer[name]),
  post: (path: string, body: object = {}) => request(app).post(`/api${path}`).set('Authorization', bearer[name]).send(body),
  patch: (path: string, body: object = {}) => request(app).patch(`/api${path}`).set('Authorization', bearer[name]).send(body),
});

// Outside production any credentials sign in as the development user, so sign-in rules are checked on the real path.
const signIn = async (email: string, extra: object = {}) => {
  const env = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    return await request(app).post('/api/auth/login').send({ email, password, ...extra });
  } finally {
    process.env.NODE_ENV = env;
  }
};

const refused = async (pending: request.Test, status: number, message: string | RegExp) => {
  const reply = await pending;
  expect(reply.status).toBe(status);
  expect(reply.body.error).toMatch(message);
  return reply;
};

beforeAll(async () => {
  await member('alice', 'admin');
  await member('mona', 'manager');
});

describe('a new account waits for approval', () => {
  const email = 'newcomer.users@example.com';
  let id: number;

  it('registers as pending and cannot sign in', async () => {
    const reply = await request(app).post('/api/auth/register')
      .send({ email, password, firstName: 'New', lastName: 'Comer' }).expect(201);
    expect(reply.body.data).toMatchObject({ email, role: 'viewer', isActive: false, status: 'pending' });
    expect(reply.body.data.password).toBeUndefined();
    id = reply.body.data.id;

    const signedIn = await signIn(email);
    expect(signedIn.status).toBe(403);
    expect(signedIn.body.error).toBe('Your account is waiting for an administrator to approve it');
    // The reason is given only with the right password.
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await refused(request(app).post('/api/auth/login').send({ email, password: 'wrong-password' }), 401, 'Invalid email or password');
    } finally {
      process.env.NODE_ENV = env;
    }
    // A token cut for the account is no use either.
    const pending = await User.findByPk(id);
    await request(app).get('/api/funds').set('Authorization', `Bearer ${generateToken(pending!)}`).expect(401);
  });

  it('is listed for administrators only', async () => {
    await refused(as('mona').get('/admin/users'), 403, 'Only an administrator can do this');
    await request(app).get('/api/admin/users').expect(401);
    const reply = await as('alice').get('/admin/users').expect(200);
    const row = reply.body.data.find((user: any) => user.id === id);
    expect(row).toMatchObject({ email, status: 'pending', role: 'viewer', lastLogin: null });
    expect(JSON.stringify(reply.body)).not.toMatch(/password|mfaSecret/i);
  });

  it('signs in once an administrator approves it, with the role they chose', async () => {
    await refused(as('mona').post(`/admin/users/${id}/approve`), 403, 'Only an administrator');
    await refused(as('alice').post(`/admin/users/${id}/approve`, { role: 'owner' }), 400, /role/);
    const approved = await as('alice').post(`/admin/users/${id}/approve`, { role: 'analyst' }).expect(200);
    expect(approved.body.data).toMatchObject({ status: 'active', role: 'analyst', approvedBy: ids.alice });
    expect(approved.body.data.approvedAt).toBeTruthy();
    await refused(as('alice').post(`/admin/users/${id}/approve`), 409, 'not waiting for approval');

    const signedIn = await signIn(email);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.data.user).toMatchObject({ email, role: 'analyst' });
    await request(app).get('/api/funds').set('Authorization', `Bearer ${signedIn.body.data.token}`).expect(200);

    const listed = await as('alice').get('/admin/users').expect(200);
    expect(listed.body.data.find((user: any) => user.id === id).lastLogin).toBeTruthy();
  });

  it('is shut out when disabled and let back in when enabled', async () => {
    const token = `Bearer ${generateToken((await User.findByPk(id))!)}`;
    const disabled = await as('alice').post(`/admin/users/${id}/disable`).expect(200);
    expect(disabled.body.data.status).toBe('disabled');
    await refused(as('alice').post(`/admin/users/${id}/disable`), 409, 'already disabled');

    const signedIn = await signIn(email);
    expect(signedIn.status).toBe(403);
    expect(signedIn.body.error).toBe('Your account has been disabled. Ask an administrator to enable it.');
    await request(app).get('/api/funds').set('Authorization', token).expect(401);

    const enabled = await as('alice').post(`/admin/users/${id}/enable`).expect(200);
    expect(enabled.body.data.status).toBe('active');
    expect((await signIn(email)).status).toBe(200);
  });

  it('takes a new role at once and only a known one', async () => {
    await refused(as('alice').patch(`/admin/users/${id}`, { role: 'superuser' }), 400, /role/);
    await refused(as('alice').patch(`/admin/users/${id}`, {}), 400, /role/);
    const changed = await as('alice').patch(`/admin/users/${id}`, { role: 'manager', isActive: false, email: 'x@y.z' }).expect(200);
    expect(changed.body.data).toMatchObject({ role: 'manager', status: 'active', email });
    await as('alice').patch('/admin/users/999999', { role: 'viewer' }).expect(404);
  });

  it('declines a registration by disabling the pending account', async () => {
    const other = await request(app).post('/api/auth/register')
      .send({ email: 'declined.users@example.com', password, firstName: 'De', lastName: 'Clined' }).expect(201);
    const declined = await as('alice').post(`/admin/users/${other.body.data.id}/disable`).expect(200);
    expect(declined.body.data.status).toBe('disabled');
    expect((await signIn('declined.users@example.com')).status).toBe(403);
  });

  it('sends a password reset on an administrator\'s request', async () => {
    const reply = await as('alice').post(`/admin/users/${id}/reset-password`).expect(200);
    expect(reply.body.message).toBe(`A password reset was requested for ${email}`);
    const user: any = await User.findByPk(id);
    expect(user.passwordResetToken).toBeTruthy();
    expect(JSON.stringify(reply.body)).not.toContain(user.passwordResetToken);
    await refused(as('mona').post(`/admin/users/${id}/reset-password`), 403, 'Only an administrator');
  });
});

describe('the last administrator', () => {
  it('cannot be demoted or disabled', async () => {
    await refused(as('alice').patch(`/admin/users/${ids.alice}`, { role: 'manager' }), 409, 'You are the only active administrator');
    await refused(as('alice').post(`/admin/users/${ids.alice}/disable`), 409, 'You cannot disable your own account');
    expect(((await User.findByPk(ids.alice)) as any).role).toBe('admin');
  });

  it('may step down once there is another, who then becomes the last', async () => {
    await member('bob', 'viewer');
    await as('alice').patch(`/admin/users/${ids.bob}`, { role: 'admin' }).expect(200);
    await as('alice').patch(`/admin/users/${ids.alice}`, { role: 'manager' }).expect(200);
    await refused(as('alice').get('/admin/users'), 403, 'Only an administrator');

    await refused(as('bob').patch(`/admin/users/${ids.bob}`, { role: 'analyst' }), 409, 'You are the only active administrator');
    // A disabled administrator does not count as one that remains.
    await as('bob').patch(`/admin/users/${ids.alice}`, { role: 'admin' }).expect(200);
    await as('bob').post(`/admin/users/${ids.alice}/disable`).expect(200);
    await refused(as('bob').patch(`/admin/users/${ids.bob}`, { role: 'analyst' }), 409, 'You are the only active administrator');
    await as('bob').post(`/admin/users/${ids.alice}/enable`).expect(200);
  });
});

describe('two-step sign-in', () => {
  const email = 'tessa.users@example.com';
  const code = (secret: string) => speakeasy.totp({ secret, encoding: 'base32' });
  let secret: string;

  beforeAll(async () => {
    await member('tessa', 'analyst');
  });

  it('is off until a code from the authenticator confirms the enrolment', async () => {
    expect((await as('tessa').get('/auth/mfa/status').expect(200)).body.data).toEqual({ enabled: false });
    const setup = await as('tessa').post('/auth/mfa/setup').expect(200);
    secret = setup.body.data.secret;
    expect(setup.body.data.qrCode).toMatch(/^data:image\/png;base64,/);
    // Not on yet: the password alone still signs in.
    expect((await signIn(email)).status).toBe(200);

    await refused(as('tessa').post('/auth/mfa/verify', { token: '000000' }), 400, 'Invalid MFA token');
    await as('tessa').post('/auth/mfa/verify', { token: code(secret) }).expect(200);
    expect((await as('tessa').get('/auth/mfa/status').expect(200)).body.data).toEqual({ enabled: true });
    await refused(as('tessa').post('/auth/mfa/setup'), 409, 'already on');
  });

  it('then asks for the code at sign-in', async () => {
    const asked = await signIn(email);
    expect(asked.status).toBe(401);
    expect(asked.body).toMatchObject({ mfaRequired: true, error: 'Enter the six-digit code from your authenticator app' });
    const wrong = await signIn(email, { mfaToken: '000000' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.mfaRequired).toBeUndefined();
    const right = await signIn(email, { mfaToken: code(secret) });
    expect(right.status).toBe(200);
    expect(right.body.data.user.email).toBe(email);
    expect(JSON.stringify(right.body)).not.toContain(secret);
  });

  it('never sends the secret or the password hash with the profile', async () => {
    const profile = await as('tessa').get('/auth/profile').expect(200);
    expect(profile.body.data).toMatchObject({ email, mfaEnabled: true, status: 'active' });
    expect(Object.keys(profile.body.data)).not.toEqual(expect.arrayContaining(['password', 'mfaSecret', 'passwordResetToken']));
  });

  it('is turned off with a current code, or by an administrator for a lost device', async () => {
    await refused(as('tessa').post('/auth/mfa/disable'), 400, 'Enter the current code');
    await as('tessa').post('/auth/mfa/disable', { token: code(secret) }).expect(200);
    expect((await signIn(email)).status).toBe(200);

    const again = await as('tessa').post('/auth/mfa/setup').expect(200);
    await as('tessa').post('/auth/mfa/verify', { token: code(again.body.data.secret) }).expect(200);
    expect((await signIn(email)).status).toBe(401);
    const reset = await as('bob').post(`/admin/users/${ids.tessa}/reset-two-step`).expect(200);
    expect(reset.body.data.mfaEnabled).toBe(false);
    expect((await signIn(email)).status).toBe(200);
  });
});
