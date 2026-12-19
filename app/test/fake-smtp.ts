// Tiny SMTP server for tests: plain TCP on 127.0.0.1, no TLS, no AUTH.
// Use `smtp://127.0.0.1:<port>?ignoreTLS=true` so nodemailer does not try STARTTLS.
import net from 'node:net';

export type SmtpMode = 'deliver' | 'refuse' | 'drop';
export interface Delivered { to: string; data: string }

export interface FakeSmtp {
  port: number;
  url: string;
  mode: SmtpMode;
  refusal: string;          // reply line used in 'refuse' mode
  delivered: Delivered[];   // accepted messages
  refused: number;          // messages refused after DATA
  connections: number;      // TCP connections accepted
  close(): Promise<void>;
}

export async function startFakeSmtp(opts: { mode?: SmtpMode; refusal?: string } = {}): Promise<FakeSmtp> {
  const sockets = new Set<net.Socket>();
  const s: FakeSmtp = {
    port: 0, url: '', mode: opts.mode ?? 'deliver', refusal: opts.refusal ?? '550 5.7.1 Daily sending quota exceeded',
    delivered: [], refused: 0, connections: 0, close: async () => {},
  };
  const server = net.createServer((sock) => {
    s.connections++;
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => {});
    if (s.mode === 'drop') { sock.destroy(); return; }
    let buf = '', inData = false, rcpt = '', data = '';
    const w = (l: string) => sock.write(l + '\r\n');
    w('220 fake-smtp ready');
    sock.on('data', (chunk) => {
      buf += chunk.toString('latin1');
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          data = buf.slice(0, end + 2);
          buf = buf.slice(end + 5);
          inData = false;
          if (s.mode === 'refuse') { s.refused++; w(s.refusal); }
          else { s.delivered.push({ to: rcpt, data: data.replace(/^\./gm, '') }); w('250 2.0.0 queued'); }
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl); buf = buf.slice(nl + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') w('250 fake-smtp');
        else if (cmd === 'MAIL') w('250 ok');
        else if (cmd === 'RCPT') { rcpt = /<([^>]*)>/.exec(line)?.[1] ?? ''; w('250 ok'); }
        else if (cmd === 'DATA') { inData = true; w('354 go ahead'); }
        else if (cmd === 'QUIT') { w('221 bye'); sock.end(); }
        else if (cmd === 'RSET' || cmd === 'NOOP') w('250 ok');
        else w('502 not implemented');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  s.port = (server.address() as net.AddressInfo).port;
  s.url = 'smtp://127.0.0.1:' + s.port + '?ignoreTLS=true';
  s.close = () => new Promise<void>((r) => { for (const k of sockets) k.destroy(); server.close(() => r()); });
  return s;
}

/** Decodes quoted-printable (soft line breaks and =XX), as nodemailer uses for non-ASCII or long lines. */
export function decodeQp(s: string): string {
  return s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/** Pulls the sign-in code and link token from a stored message (works on the raw MIME data). */
export function parseSignIn(data: string) {
  const body = decodeQp(data);
  const token = /\/auth\/verify\?t=([A-Za-z0-9_-]+)/.exec(body)?.[1];
  const code = /Subject: [^\r\n]*?(\d{6})/.exec(body)?.[1];
  return { body, token, code, hasText: /content-type: text\/plain/i.test(data), hasHtml: /content-type: text\/html/i.test(data) };
}
