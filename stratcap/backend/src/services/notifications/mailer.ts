import nodemailer from 'nodemailer';

export type TransportMode = 'smtp' | 'json';

/**
 * Real SMTP when SMTP_HOST is set (outside tests); otherwise nodemailer's jsonTransport, which
 * "sends" by serialising the message, so development and CI work without a mail server.
 */
export function createMailTransporter() {
  if (process.env.SMTP_HOST && process.env.SMTP_HOST.trim() && process.env.NODE_ENV !== 'test') {
    const timeout = Number(process.env.SMTP_TIMEOUT_MS || 30000);
    return {
      transportMode: 'smtp' as const,
      transporter: nodemailer.createTransport({
        host: process.env.SMTP_HOST.trim(),
        port: Number(process.env.SMTP_PORT || 587),
        secure: process.env.SMTP_SECURE === 'true',
        // Bounded, so a hung server cannot outlive the outbox visibility timeout.
        connectionTimeout: timeout,
        greetingTimeout: timeout,
        socketTimeout: timeout,
        ...(process.env.SMTP_USER
          ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' } }
          : {}),
      }),
    };
  }

  return {
    transportMode: 'json' as const,
    transporter: nodemailer.createTransport({ jsonTransport: true }),
  };
}

export const mailFrom = (): string => process.env.SMTP_FROM || 'notices@stratcap.local';
