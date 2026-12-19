const FMT = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
/** Local date and time in Europe/Warsaw, for exports and print. */
export function warsawDateTime(iso: string | null): string {
  if (!iso) return '';
  return FMT.format(new Date(iso));
}
