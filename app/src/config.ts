// Configuration schema. Every value comes from the environment; .env.example documents them.
import { checkTransferConfig, normalizeAccount, type TransferConfig } from './domain/transfer.ts';

export type MailTransport = 'outbox' | 'smtp';

export interface Config {
  env: 'development' | 'test' | 'production';
  host: string;
  port: number;
  publicBaseUrl: string; // used in emails, QR codes and OIDC redirects
  dataDir: string;
  dbFile: string;
  uploadDir: string;
  allowedEmailDomain: string; // exact domain match, no subdomains
  sessionTtlHours: number;
  loginTtlMinutes: number;
  loginResendCooldownSec: number;
  loginCodeMaxAttempts: number;
  loginRequestsPerEmailPer15Min: number;
  mailTransport: MailTransport;
  mailFrom: string;
  smtpUrl: string;
  smtpFallbackUrl: string; // optional second relay, used when the primary refuses or hits its daily limit
  mailDailyLimitPrimary: number;
  cookieSecure: boolean;
  bootstrapOrganizers: string[]; // emails granted organizer + owner on first sign-in
  organizerPassword: string; // shared password letting organizers sign in without an email; empty = disabled
  defaults: {
    opensAt: string; // ISO 8601 with offset
    canteenClosesAt: string; // online close for canteen (stage and paper) lots
    closesAt: string; // online close for online-only lots
    openingPricePln: number;
    incrementPln: number;
  };
  // transfer: the direct bank transfer fallback; null (off) unless an approved account and recipient are configured.
  charity: { benevityUrl: string; shortUrl: string; transfer: TransferConfig | null };
  oidc: {
    enabled: boolean;
    issuer: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  };
  alerts: { telegramBotToken: string; telegramChatId: string; telegramApiBase: string; label: string }; // operator alerts via a Telegram bot
  devTools: boolean; // dev outbox viewer and test helpers; never in production
}

function transferConfig(env: Record<string, string | undefined>): TransferConfig | null {
  const account = normalizeAccount(str(env, 'TRANSFER_ACCOUNT', ''));
  const recipient = str(env, 'TRANSFER_RECIPIENT', '').trim();
  if (!account && !recipient) return null;
  const t = { account, recipient, titlePrefix: str(env, 'TRANSFER_TITLE_PREFIX', 'Aukcja demo').trim() };
  checkTransferConfig(t);
  return t;
}

function str(env: Record<string, string | undefined>, key: string, fallback: string): string {
  const v = env[key];
  return v === undefined || v === '' ? fallback : v;
}
function num(env: Record<string, string | undefined>, key: string, fallback: number): number {
  const v = env[key];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error('Config ' + key + ' must be a number');
  return n;
}
function bool(env: Record<string, string | undefined>, key: string, fallback: boolean): boolean {
  const v = env[key];
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

/** First label of the public hostname (aukcja.example.org -> aukcja); 'local' for localhost and IP addresses. */
function defaultAlertLabel(publicBaseUrl: string): string {
  try {
    const h = new URL(publicBaseUrl).hostname;
    if (h === 'localhost' || h.includes(':') || /^\d+(\.\d+){3}$/.test(h)) return 'local';
    return h.split('.')[0] || 'local';
  } catch { return 'local'; }
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const nodeEnv = str(env, 'NODE_ENV', 'development');
  const appEnv = (['development', 'test', 'production'].includes(nodeEnv) ? nodeEnv : 'development') as Config['env'];
  const port = num(env, 'PORT', 8130);
  const host = str(env, 'HOST', '127.0.0.1');
  const dataDir = str(env, 'DATA_DIR', 'data');
  const publicBaseUrl = str(env, 'PUBLIC_BASE_URL', 'http://' + (host === '0.0.0.0' ? '127.0.0.1' : host) + ':' + port).replace(/\/$/, '');
  const mailTransport = str(env, 'MAIL_TRANSPORT', 'outbox') as MailTransport;
  if (!['outbox', 'smtp'].includes(mailTransport)) throw new Error('MAIL_TRANSPORT must be outbox or smtp');
  const closesAt = str(env, 'ONLINE_CLOSES_AT', '2099-01-02T12:00:00Z');
  const cfg: Config = {
    env: appEnv,
    host,
    port,
    publicBaseUrl,
    dataDir,
    dbFile: str(env, 'DB_FILE', dataDir + '/auction.db'),
    uploadDir: str(env, 'UPLOAD_DIR', dataDir + '/uploads'),
    allowedEmailDomain: str(env, 'ALLOWED_EMAIL_DOMAIN', 'example.com').toLowerCase(),
    sessionTtlHours: num(env, 'SESSION_TTL_HOURS', 72),
    loginTtlMinutes: num(env, 'LOGIN_TTL_MINUTES', 30),
    loginResendCooldownSec: num(env, 'LOGIN_RESEND_COOLDOWN_SEC', 60),
    loginCodeMaxAttempts: num(env, 'LOGIN_CODE_MAX_ATTEMPTS', 5),
    loginRequestsPerEmailPer15Min: num(env, 'LOGIN_REQUESTS_PER_EMAIL_PER_15MIN', 5),
    mailTransport,
    mailFrom: str(env, 'MAIL_FROM', 'Aukcja charytatywna <no-reply@localhost>'),
    smtpUrl: str(env, 'SMTP_URL', ''),
    smtpFallbackUrl: str(env, 'SMTP_FALLBACK_URL', ''),
    mailDailyLimitPrimary: num(env, 'MAIL_DAILY_LIMIT_PRIMARY', 100),
    cookieSecure: bool(env, 'COOKIE_SECURE', publicBaseUrl.startsWith('https://')),
    bootstrapOrganizers: str(env, 'BOOTSTRAP_ORGANIZERS', '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    organizerPassword: str(env, 'ORGANIZER_PASSWORD', ''),
    defaults: {
      opensAt: str(env, 'ONLINE_OPENS_AT', '2099-01-01T12:00:00Z'),
      canteenClosesAt: str(env, 'ONLINE_CANTEEN_CLOSES_AT', closesAt),
      closesAt,
      openingPricePln: num(env, 'DEFAULT_OPENING_PRICE_PLN', 50),
      incrementPln: num(env, 'DEFAULT_INCREMENT_PLN', 10),
    },
    charity: {
      benevityUrl: str(env, 'BENEVITY_URL', 'https://example.org/donate'),
      shortUrl: str(env, 'CHARITY_SHORT_URL', ''),
      transfer: transferConfig(env),
    },
    oidc: {
      enabled: bool(env, 'OIDC_ENABLED', false),
      issuer: str(env, 'OIDC_ISSUER', ''),
      clientId: str(env, 'OIDC_CLIENT_ID', ''),
      clientSecret: str(env, 'OIDC_CLIENT_SECRET', ''),
      redirectUri: str(env, 'OIDC_REDIRECT_URI', publicBaseUrl + '/auth/oidc/callback'),
    },
    alerts: {
      telegramBotToken: str(env, 'TELEGRAM_BOT_TOKEN', ''),
      telegramChatId: str(env, 'TELEGRAM_CHAT_ID', ''),
      telegramApiBase: str(env, 'TELEGRAM_API_BASE', 'https://api.telegram.org').replace(/\/$/, ''),
      label: str(env, 'ALERT_LABEL', defaultAlertLabel(publicBaseUrl)),
    },
    devTools: bool(env, 'DEV_TOOLS', appEnv !== 'production'),
  };
  if (cfg.env === 'production' && cfg.devTools) throw new Error('DEV_TOOLS must be off in production');
  if (cfg.env === 'production' && cfg.mailTransport === 'outbox') throw new Error('MAIL_TRANSPORT=outbox is for development only');
  if (cfg.env === 'production' && cfg.organizerPassword && cfg.organizerPassword.length < 16) throw new Error('ORGANIZER_PASSWORD must be at least 16 characters in production');
  for (const k of ['opensAt', 'canteenClosesAt', 'closesAt'] as const) {
    if (Number.isNaN(Date.parse(cfg.defaults[k]))) throw new Error('Invalid date for ' + k);
  }
  return cfg;
}
