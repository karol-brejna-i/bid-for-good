// Direct bank transfer fallback for winners: the Polish bank QR ("Rekomendacja ZBP dla kodów 2D").
// Payload: NIP|country|account|amount in grosze (6 digits)|recipient (≤20)|title (≤32)|||
// Nothing winner-identifying goes into the payload: only the beneficiary, the amount and the lot title.

export interface TransferConfig { recipient: string; account: string; titlePrefix: string }

export const RECIPIENT_MAX = 20;
export const TITLE_MAX = 32;
export const AMOUNT_MAX_GROSZ = 999_999; // six digits in the QR amount field

/** A 26-digit Polish NRB account (spaces and an optional PL prefix are ignored). */
export function normalizeAccount(input: string): string {
  return input.replace(/\s+/g, '').replace(/^PL/i, '');
}

/** IBAN mod-97 check for a Polish NRB. A valid checksum does not prove who owns the account. */
export function validPolishAccount(nrb: string): boolean {
  if (!/^\d{26}$/.test(nrb)) return false;
  const digits = nrb.slice(2) + '2521' + nrb.slice(0, 2); // P=25, L=21
  let rem = 0;
  for (const ch of digits) rem = (rem * 10 + Number(ch)) % 97;
  return rem === 1;
}

/** Group a Polish bank account number as two check digits and six groups of four. */
export function formatAccount(nrb: string): string {
  return nrb.slice(0, 2) + ' ' + nrb.slice(2).replace(/(\d{4})(?=\d)/g, '$1 ');
}

/** The lot number is kept exactly as displayed, leading zeroes included. */
export function transferTitle(prefix: string, lotNumber: string): string {
  return prefix + ', nr ' + lotNumber;
}

/** Throws on a configuration that would produce a broken QR. */
export function checkTransferConfig(t: TransferConfig) {
  if (!validPolishAccount(t.account)) throw new Error('TRANSFER_ACCOUNT must be a 26-digit Polish account number with a valid checksum');
  if (!t.recipient || t.recipient.length > RECIPIENT_MAX || t.recipient.includes('|')) throw new Error('TRANSFER_RECIPIENT must be 1-' + RECIPIENT_MAX + ' characters without "|"');
  // Lot numbers have up to three digits.
  if (transferTitle(t.titlePrefix, '000').length > TITLE_MAX || t.titlePrefix.includes('|')) throw new Error('TRANSFER_TITLE_PREFIX is too long for a ' + TITLE_MAX + '-character transfer title');
}

/** The QR text, or null when the amount does not fit the six-digit field. */
export function transferQrPayload(t: { account: string; recipient: string; title: string; amountGrosz: number }): string | null {
  if (!Number.isInteger(t.amountGrosz) || t.amountGrosz <= 0 || t.amountGrosz > AMOUNT_MAX_GROSZ) return null;
  return ['', 'PL', t.account, String(t.amountGrosz).padStart(6, '0'), t.recipient, t.title, '', '', ''].join('|');
}
