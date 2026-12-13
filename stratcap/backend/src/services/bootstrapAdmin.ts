import { User } from '../models';
import logger from '../utils/logger';

/**
 * Self-registration is closed in production, so a fresh deployment needs another way to get its
 * first administrator: set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD for the first boot.
 * Does nothing once any admin exists, so leaving the variables set cannot reset an account.
 */
export async function ensureBootstrapAdmin(): Promise<void> {
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) return;

  if (password.length < 12) {
    logger.error('BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters; no administrator created');
    return;
  }

  const existingAdmin = await User.findOne({ where: { role: 'admin' } });
  if (existingAdmin) return;

  if (await User.findOne({ where: { email } })) {
    logger.error(`Bootstrap administrator not created: ${email} already exists with another role`);
    return;
  }

  await User.create({
    email,
    password,
    firstName: process.env.BOOTSTRAP_ADMIN_FIRST_NAME || 'System',
    lastName: process.env.BOOTSTRAP_ADMIN_LAST_NAME || 'Administrator',
    role: 'admin',
  });
  logger.info(`Bootstrap administrator created: ${email}. Remove BOOTSTRAP_ADMIN_PASSWORD from the environment.`);
}
