// Exact-domain mailbox check. Only local@<allowedDomain> passes: no subdomains, no look-alikes,
// no trailing dots, no Unicode (IDN homographs), no quoted local parts.
const LOCAL = /^[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9])?$/;

export function normalizeEmail(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const s = input.trim().toLowerCase();
  if (s.length > 254 || !/^[\x21-\x7e]+$/.test(s)) return null; // printable ASCII only
  const at = s.lastIndexOf('@');
  if (at <= 0 || s.indexOf('@') !== at) return null;
  return s;
}

export function isAllowedEmail(email: string | null, allowedDomain: string): boolean {
  if (!email) return false;
  const at = email.lastIndexOf('@');
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (domain !== allowedDomain.toLowerCase()) return false;
  if (!LOCAL.test(local) || local.includes('..')) return false;
  return true;
}
