// Post-auction mails: the ONLY place their wording lives. One bilingual mail (Polish, separator, English).
// Pure functions of their data. Drafts: inputs/post-auction-mails.md.
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface Bilingual { pl: string; en: string }
export interface MailContact { name: string; email: string }
export interface WinnerMailData {
  firstName: string | null;
  lots: { number: string; title: Bilingual; pledgeGrosz: number; paid: boolean }[];
  auctionTotalGrosz: number;
  contacts: MailContact[];
  benevityUrl: string;
  winsUrl: string;
  /** One transfer for every unpaid lot (the title lists their numbers); null when the direct bank transfer is not configured. */
  transfer: { recipient: string; accountDisplay: string; amountGrosz: number; title: string } | null;
}
export interface DonorMailData {
  firstName: string | null;
  lots: { number: string; title: Bilingual; outcome: 'sold' | 'unsold'; pledgeGrosz: number | null }[];
  auctionTotalGrosz: number;
  contacts: MailContact[];
}

type Lang = 'pl' | 'en';
type Seg = string | { b: string } | { a: string; text: string };
type Line = Seg[];
type Block =
  | { p: Line }
  | { h: string }
  | { ul: Line[] }
  | { ol: { lines: Line[]; bullets?: Line[] }[] };

const PL_FMT = [new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 0, maximumFractionDigits: 0 }), new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })];
const EN_FMT = [new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 }), new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })];
export function money(grosz: number, lang: Lang): string {
  const whole = grosz % 100 === 0;
  const v = grosz / 100;
  return lang === 'pl' ? (whole ? PL_FMT[0] : PL_FMT[1]).format(v) + ' zł' : 'PLN ' + (whole ? EN_FMT[0] : EN_FMT[1]).format(v);
}

const SEP = '----------------------------------------';

function segText(s: Seg): string {
  return typeof s === 'string' ? s : 'b' in s ? s.b : s.a === s.text || s.a.startsWith('mailto:') ? s.text : s.text + ' (' + s.a + ')';
}
const lineText = (l: Line) => l.map(segText).join('');
function segHtml(s: Seg): string {
  if (typeof s === 'string') return esc(s).replace(/\n/g, '<br>');
  if ('b' in s) return '<strong>' + esc(s.b) + '</strong>';
  return '<a href="' + esc(s.a) + '" style="color:#0b5cad">' + esc(s.text) + '</a>';
}
const lineHtml = (l: Line) => l.map(segHtml).join('');

function blocksText(bs: Block[]): string {
  const out: string[] = [];
  for (const b of bs) {
    if ('p' in b) out.push(lineText(b.p));
    else if ('h' in b) out.push(b.h);
    else if ('ul' in b) out.push(b.ul.map((l) => '- ' + lineText(l)).join('\n'));
    else out.push(b.ol.map((it, i) => {
      const head = it.lines.map((l, j) => (j === 0 ? i + 1 + '. ' : '   ') + lineText(l));
      return [...head, ...(it.bullets ?? []).map((l) => '   - ' + lineText(l))].join('\n');
    }).join('\n'));
  }
  return out.join('\n\n');
}
function blocksHtml(bs: Block[]): string {
  const P = 'margin:0 0 12px';
  return bs.map((b) => {
    if ('p' in b) return '<p style="' + P + '">' + lineHtml(b.p) + '</p>';
    if ('h' in b) return '<p style="' + P + ';font-weight:bold">' + esc(b.h) + '</p>';
    if ('ul' in b) return '<ul style="' + P + ';padding-left:22px">' + b.ul.map((l) => '<li style="margin:0 0 4px">' + lineHtml(l) + '</li>').join('') + '</ul>';
    return '<ol style="' + P + ';padding-left:22px">' + b.ol.map((it) =>
      '<li style="margin:0 0 8px">' + it.lines.map(lineHtml).join('<br>') +
      (it.bullets ? '<ul style="margin:4px 0 0;padding-left:20px">' + it.bullets.map((l) => '<li>' + lineHtml(l) + '</li>').join('') + '</ul>' : '') + '</li>').join('') + '</ol>';
  }).join('');
}

function assemble(subject: string, pl: Block[], en: Block[]) {
  const text = blocksText(pl) + '\n\n' + SEP + '\n\n' + blocksText(en);
  const html =
    '<!doctype html><html lang="pl"><body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#1d1d1f;background:#ffffff;line-height:1.45">' +
    '<div style="max-width:560px">' + '<div lang="pl">' + blocksHtml(pl) + '</div>' +
    '<hr style="border:0;border-top:1px solid #cccccc;margin:24px 0">' +
    '<div lang="en">' + blocksHtml(en) + '</div></div></body></html>';
  return { subject, text, html };
}

function contactsLine(contacts: MailContact[], lang: Lang): Block[] {
  if (!contacts.length) return [];
  return [{ p: [lang === 'pl' ? 'Pytania? Napisz do: ' : 'Questions? Write to: ', ...contactList(contacts), '.'] }];
}
const titleOf = (t: Bilingual, lang: Lang) => ((lang === 'pl' ? t.pl : t.en || t.pl).trim().replace(/\.+$/, ''));
const sign = (lang: Lang): Block => ({ p: [lang === 'pl' ? 'Zespół aukcji' : 'The auction team'] });
function contactList(contacts: MailContact[]): Line {
  const line: Line = [];
  contacts.forEach((c, i) => {
    if (i) line.push(', ');
    line.push(c.name ? c.name + ' (' : '', { a: 'mailto:' + c.email, text: c.email }, c.name ? ')' : '');
  });
  return line;
}
const greet = (first: string | null, lang: Lang): Block => ({ p: [lang === 'pl' ? 'Cześć!' : (first ? 'Hi ' + first + ',' : 'Hi,')] });

export function winnerThanksMail(d: WinnerMailData): { subject: string; text: string; html: string } {
  const unpaid = d.lots.filter((l) => !l.paid);
  const dueGrosz = unpaid.reduce((s, l) => s + l.pledgeGrosz, 0);
  const totalGrosz = d.lots.reduce((s, l) => s + l.pledgeGrosz, 0);
  const build = (lang: Lang): Block[] => {
    const pl = lang === 'pl';
    const bs: Block[] = [greet(d.firstName, lang)];
    bs.push({ p: [pl ? 'Gratulacje! Na aukcji charytatywnej zdobywasz:' : 'Congratulations! At the charity auction you won:'] });
    bs.push({ ul: d.lots.map((l) => [`#${l.number} ${titleOf(l.title, lang)}: ${money(l.pledgeGrosz, lang)}` + (l.paid ? (pl ? ' (wpłata potwierdzona)' : ' (payment verified)') : '')]) });
    if (d.lots.length > 1) bs.push({ p: [(pl ? 'Razem: ' : 'Total: ') + money(totalGrosz, lang)] });
    bs.push({ p: [pl
      ? `Dziękujemy! Łączna kwota zadeklarowana podczas aukcji to ${money(d.auctionTotalGrosz, lang)}.`
      : `Thank you! Together we pledged ${money(d.auctionTotalGrosz, lang)} at the auction.`] });
    if (unpaid.length) {
      bs.push({ h: pl ? 'Delikatne przypomnienie o wpłacie' : 'A gentle reminder about your donation' });
      bs.push({ p: [pl
        ? 'Wiemy, że część z Was już wpłaciła. Jeśli to także Ty, bardzo dziękujemy! Wpłaty potwierdzamy ręcznie, więc status w aplikacji może się zmienić dopiero po kilku dniach.'
        : 'We know many of you have already paid. If you have too, thank you! We verify donations by hand, so the status in the app can take a few days to update.'] });
      bs.push({ p: [pl
        ? `Jeśli wpłata jest jeszcze przed Tobą, prosimy o przekazanie ${money(dueGrosz, lang)} na rzecz beneficjenta aukcji:`
        : `If you haven't paid yet, please donate ${money(dueGrosz, lang)} to the auction beneficiary:`] });
      const items: { lines: Line[]; bullets?: Line[] }[] = [{ lines: [
        [{ b: pl ? 'Przez Benevity (zalecane):' : 'Through Benevity (recommended):' }, pl ? ' Wystarczy jedna wpłata na całą kwotę: ' : ' One donation for the whole amount is fine: ', { a: d.benevityUrl, text: d.benevityUrl }],
        [pl ? 'Jeśli portal wymaga służbowego urządzenia, otwórz link na komputerze.' : 'If the portal requires a corporate device, open the link on your laptop.'],
      ] }];
      if (d.transfer) {
        items.push({
          lines: [
            [{ b: pl ? 'Albo przelewem bankowym' : 'Or by bank transfer' }, pl ? ' (wystarczy jeden przelew na całą kwotę) z dokładnie takim tytułem:' : ' (one transfer for the whole amount is fine) with exactly this title:'],
            [(pl ? 'Odbiorca: ' : 'Recipient: ') + d.transfer.recipient],
            [(pl ? 'Numer konta: ' : 'Account number: ') + d.transfer.accountDisplay],
            [(pl ? 'Kwota: ' : 'Amount: ') + money(d.transfer.amountGrosz, lang)],
            [pl ? 'Tytuł: „' + d.transfer.title + '”' : 'Title: "' + d.transfer.title + '"'],
          ],
        });
      }
      bs.push({ ol: items });
      bs.push({ p: [pl
        ? (d.transfer ? 'Kwoty i kody QR do przelewu za poszczególne fanty znajdziesz też w zakładce Moje wygrane: ' : 'Kwoty i dane do wpłaty są też w zakładce Moje wygrane: ')
        : (d.transfer ? 'The amounts and bank QR codes for each lot are also under My wins: ' : 'The amounts and donation details are also under My wins: '), { a: d.winsUrl, text: d.winsUrl }] });
      if (d.contacts.length) bs.push({ p: [pl
        ? 'Po wpłacie prześlij, proszę, potwierdzenie (wystarczy zrzut ekranu) do organizatorów: '
        : 'After paying, please email the confirmation (a screenshot is fine) to the organizers: ', ...contactList(d.contacts), pl
        ? '. Jeśli potwierdzenie jest już u nas, nic więcej nie trzeba robić. Do organizatorów możesz też pisać z pytaniami.'
        : ". If we already have it, there's nothing more to do. You can also write to them with any questions."] });
    } else {
      bs.push({ p: [pl ? 'Twoja wpłata jest już potwierdzona. Bardzo dziękujemy!' : 'Your donation is already verified. Thank you very much!'] });
      bs.push(...contactsLine(d.contacts, lang));
    }
    bs.push(sign(lang));
    return bs;
  };
  return assemble('Gratulacje! Twoje wygrane na aukcji charytatywnej / Congratulations on your charity auction win', build('pl'), build('en'));
}

export function donorThanksMail(d: DonorMailData): { subject: string; text: string; html: string } {
  const sold = d.lots.filter((l) => l.outcome === 'sold');
  const donorTotal = sold.reduce((s, l) => s + (l.pledgeGrosz ?? 0), 0);
  const single = d.lots.length === 1;
  const unsold = d.lots.length - sold.length;
  const build = (lang: Lang): Block[] => {
    const pl = lang === 'pl';
    const bs: Block[] = [greet(d.firstName, lang)];
    bs.push({ p: [pl
      ? (single ? 'Dziękujemy za fant przekazany na aukcję charytatywną! Oto jak poszedł:' : 'Dziękujemy za fanty przekazane na aukcję charytatywną! Oto jak poszły:')
      : (single ? 'Thank you for the lot you gave to the charity auction! Here is how it did:' : 'Thank you for the lots you gave to the charity auction! Here is how they did:')] });
    bs.push({ ul: d.lots.map((l) => {
      const title = titleOf(l.title, lang);
      const what = l.outcome === 'sold'
        ? (pl ? 'wylicytowany za ' : 'sold for ') + money(l.pledgeGrosz ?? 0, lang)
        : (pl ? 'tym razem bez nabywcy' : 'not sold this time');
      return [`#${l.number} ${title}: ${what}`];
    }) });
    if (sold.length) {
      bs.push({ p: [pl
        ? `Wylicytowano ${money(donorTotal, lang)} za Twoje fanty. Łącznie zadeklarowano ${money(d.auctionTotalGrosz, lang)}.`
        : `Bidders pledged ${money(donorTotal, lang)} for your lots. Altogether we pledged ${money(d.auctionTotalGrosz, lang)}.`] });
      if (unsold) bs.push({ p: [pl
        ? (unsold === 1 ? 'Dziękujemy też za fant, który tym razem nie znalazł nabywcy. Skontaktujemy się w sprawie dalszych kroków.' : 'Dziękujemy też za fanty, które tym razem nie znalazły nabywcy. Skontaktujemy się w sprawie dalszych kroków.')
        : (unsold === 1 ? "Thank you also for the lot that didn't find a buyer this time. We'll be in touch about the next steps." : "Thank you also for the lots that didn't find a buyer this time. We'll be in touch about the next steps.")] });
    } else {
      bs.push({ p: [pl
        ? (single ? 'Tym razem Twój fant nie znalazł nabywcy, ale bardzo dziękujemy za dobrą wolę i chęć pomocy. Skontaktujemy się w sprawie dalszych kroków.' : 'Tym razem Twoje fanty nie znalazły nabywcy, ale bardzo dziękujemy za dobrą wolę i chęć pomocy. Skontaktujemy się w sprawie dalszych kroków.')
        : (single ? "Your lot didn't find a buyer this time, but thank you very much for your good will and generosity. We'll be in touch about the next steps." : "Your lots didn't find a buyer this time, but thank you very much for your good will and generosity. We'll be in touch about the next steps.")] });
    }
    bs.push(sign(lang));
    return bs;
  };
  return assemble('Dziękujemy za Twój fant na aukcję / Thank you for your gift to the charity auction', build('pl'), build('en'));
}

const LINK_RE = /https?:\/\/[^\s<>"']+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
function linkify(raw: string): string {
  let out = ''; let last = 0;
  for (const m of raw.matchAll(LINK_RE)) {
    let url = m[0]; const start = m.index!;
    const trail = /[.,;:!?)]+$/.exec(url)?.[0] ?? '';
    if (trail) url = url.slice(0, -trail.length);
    out += esc(raw.slice(last, start));
    const href = /^https?:/.test(url) ? url : 'mailto:' + url;
    out += '<a href="' + esc(href) + '" style="color:#0b5cad">' + esc(url) + '</a>';
    last = start + url.length;
  }
  return out + esc(raw.slice(last));
}

/** An operator-edited mail: the text as given, rendered into the same HTML shell as the generated mails. */
export function editedMail(subject: string, text: string): { subject: string; text: string; html: string } {
  const clean = text.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trimEnd();
  const paras = clean.split(/\n{2,}/).map((p) => p.replace(/^\n+|\n+$/g, '')).filter(Boolean);
  const html =
    '<!doctype html><html lang="pl"><body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#1d1d1f;background:#ffffff;line-height:1.45">' +
    '<div style="max-width:560px">' + paras.map((p) => '<p style="margin:0 0 12px">' + linkify(p).replace(/\n/g, '<br>') + '</p>').join('') + '</div></body></html>';
  return { subject, text: clean, html };
}
