import crypto from 'crypto';
import request from 'supertest';
import app from '../src/app';
import { User } from '../src/models';

const email = 'reset@example.com';
const reply = 'If an account exists with this email, a password reset link has been sent.';

beforeAll(async () => {
  await User.create({ email, password: 'password123', firstName: 'R', lastName: 'User', role: 'viewer' } as any);
});

describe('password reset', () => {
  it('gives the same reply for known and unknown emails, without the token', async () => {
    const known = await request(app).post('/api/auth/password/forgot').send({ email }).expect(200);
    const unknown = await request(app).post('/api/auth/password/forgot').send({ email: 'nobody@example.com' }).expect(200);
    expect(known.body).toEqual({ success: true, message: reply });
    expect(unknown.body).toEqual(known.body);
    const user: any = await User.findOne({ where: { email } });
    expect(user.passwordResetToken).toBeTruthy();
    expect(JSON.stringify(known.body)).not.toContain(user.passwordResetToken);
  });

  it('refuses a request without a valid email', async () => {
    await request(app).post('/api/auth/password/forgot').send({}).expect(400);
  });

  it('sets the password with the emailed token, once', async () => {
    const token = 'a'.repeat(64);
    const user: any = await User.findOne({ where: { email } });
    user.passwordResetToken = crypto.createHash('sha256').update(token).digest('hex');
    user.passwordResetExpires = new Date(Date.now() + 60_000);
    await user.save();

    await request(app).post('/api/auth/password/reset').send({ token, password: 'newpassword1' }).expect(200);
    // Outside production any credentials sign in as the development user, so check the real path.
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const signedIn = await request(app).post('/api/auth/login').send({ email, password: 'newpassword1' }).expect(200);
      expect(signedIn.body.data.user.email).toBe(email);
      await request(app).post('/api/auth/login').send({ email, password: 'password123' }).expect(401);
    } finally {
      process.env.NODE_ENV = env;
    }
    await request(app).post('/api/auth/password/reset').send({ token, password: 'another12' }).expect(400);
  });
});
