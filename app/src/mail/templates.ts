// Sign-in email in Polish or English, as plain text plus a minimal HTML part.
// The link only opens a confirmation page (approval needs a POST), so link scanners that prefetch it are harmless.
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function signInMail(o: { en: boolean; link: string; code: string; until: string }) {
  const L = o.en
    ? {
        subject: 'Charity auction sign-in code: ' + o.code,
        title: 'Sign in to the charity auction',
        linkIntro: 'Open this link on any device and confirm:',
        button: 'Sign in',
        codeIntro: 'Or type this code in the browser where you started:',
        validity: 'The link and code are valid until ' + o.until + ' (Warsaw time) and work once.',
        ignore: 'If you did not request this, ignore this message.',
      }
    : {
        subject: 'Kod logowania do aukcji: ' + o.code,
        title: 'Logowanie do aukcji charytatywnej',
        linkIntro: 'Otwórz ten link na dowolnym urządzeniu i potwierdź:',
        button: 'Zaloguj się',
        codeIntro: 'Albo wpisz ten kod w przeglądarce, w której zaczęto logowanie:',
        validity: 'Link i kod są ważne do ' + o.until + ' (czas Warszawy) i działają jeden raz.',
        ignore: 'Jeśli to nie Ty, zignoruj tę wiadomość.',
      };
  const text = L.title + '.\n\n' + L.linkIntro + '\n' + o.link + '\n\n' + L.codeIntro + ' ' + o.code + '\n\n' + L.validity + ' ' + L.ignore;
  const html =
    '<!doctype html><html lang="' + (o.en ? 'en' : 'pl') + '"><body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#1d1d1f;background:#ffffff">' +
    '<div style="max-width:520px">' +
    '<h1 style="font-size:20px;margin:0 0 16px">' + esc(L.title) + '</h1>' +
    '<p style="margin:0 0 12px">' + esc(L.linkIntro) + '</p>' +
    '<p style="margin:0 0 20px"><a href="' + esc(o.link) + '" style="display:inline-block;padding:12px 20px;background:#0b5cad;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold">' + esc(L.button) + '</a></p>' +
    '<p style="margin:0 0 8px">' + esc(L.codeIntro) + '</p>' +
    '<p style="margin:0 0 20px;font-size:28px;letter-spacing:4px;font-weight:bold;font-family:Consolas,monospace">' + esc(o.code) + '</p>' +
    '<p style="margin:0 0 8px;color:#555;font-size:13px">' + esc(L.validity) + ' ' + esc(L.ignore) + '</p>' +
    '<p style="margin:0;color:#888;font-size:12px;word-break:break-all">' + esc(o.link) + '</p>' +
    '</div></body></html>';
  return { subject: L.subject, text, html };
}

export function testMail(o: { provider: string; publicBaseUrl: string }) {
  const at = new Date().toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw' });
  return {
    subject: 'Aukcja charytatywna: wiadomość testowa / test message (' + o.provider + ')',
    text: 'To jest wiadomość testowa z aukcji charytatywnej (' + o.publicBaseUrl + '), wysłana ' + at + ' przez dostawcę: ' + o.provider + '.\n\n' +
      'This is a test message from the charity auction, sent ' + at + ' (Warsaw time) through provider: ' + o.provider + '.',
  };
}
