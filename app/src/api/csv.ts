// UTF-8 CSV with a BOM and CRLF, so Excel opens Polish characters correctly.
// Cells starting with = + - @ are prefixed with ' to block formula injection.
const BOM = String.fromCharCode(0xfeff);
export function csv(rows: unknown[][]): string {
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s)) s = "'" + s;
    return /[",;\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return BOM + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
