// The email that carries a password reset link.
import mailer from './Mailer';
import logger from '../utils/logger';

/**
 * Queues the reset link for the user and sends it in the background, so the reply to the
 * request takes the same time whether or not mail goes out. Never throws: the request must
 * answer the same way for every email address.
 */
export const sendPasswordResetLink = async (
  user: { id: number; email: string; firstName?: string },
  link: string
): Promise<void> => {
  try {
    const greeting = user.firstName ? `Hello ${user.firstName},` : 'Hello,';
    const lines = [
      greeting,
      'We received a request to reset the password of your StratCap account. Use the link below to choose a new password. It works once and expires in one hour.',
      link,
      'If you did not ask for this, you can ignore this email and your password stays as it is.',
    ];
    const html = [
      '<div style="font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.5; color: #1f2933; max-width: 640px;">',
      `<p>${greeting}</p>`,
      `<p>${lines[1]}</p>`,
      `<p><a href="${link}">Reset your password</a></p>`,
      `<p style="color: #52606d;">If the link does not open, copy this address into your browser:<br>${link}</p>`,
      `<p>${lines[3]}</p>`,
      '</div>',
    ].join('\n');
    const message = await mailer.queue({
      kind: 'password_reset',
      to: user.email,
      subject: 'Reset your StratCap password',
      html,
      text: lines.join('\n\n'),
      sensitive: true,
      userId: user.id,
    });
    mailer.deliverLater([message.id]);
  } catch (error) {
    logger.error(`Password reset email could not be queued: ${error instanceof Error ? error.message : error}`);
  }
};
