// Organizer workspace shell. Surfaces register their sections here. Ported from mock app.js:941-990.
import { app, t, esc, flash, foot, registerRoute } from '../core.js';

const sections = []; // { key, label: () => string, render: (parts) => Promise<string>|string, order, aliases }
export function registerAdminSection(key, label, render, order = 50, aliases = []) {
  sections.push({ key, label, render, order, aliases });
  sections.sort((a, b) => a.order - b.order);
}

function adminNavigation(current) {
  return '<nav class="side-nav" aria-label="' + t('Organizacja', 'Organizer') + '">' +
    sections.filter((s) => s.label && s.label()).map((s) => '<a href="#admin/' + s.key + '"' + (s.key === current ? ' aria-current="page"' : '') + '>' + esc(s.label()) + '</a>').join('') + '</nav>';
}

async function admin(parts) {
  const key = parts[1] ?? 'bidding';
  const s = sections.find((x) => x.key === key || x.aliases.includes(key)) ?? sections.find((x) => x.key === 'bidding');
  const body = await s.render(parts);
  return '<div class="admin-shell">' + adminNavigation(s.label ? s.key : (sections.find((x) => x.aliases.includes(s.key))?.key ?? s.key)) +
    '<main id="main" tabindex="-1" class="admin-main">' + flash() + body + '</main></div>' + foot();
}
registerRoute('admin', admin, { auth: 'organizer' });
void app;
