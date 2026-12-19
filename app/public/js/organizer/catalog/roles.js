// Organizer: organizer and owner roles (system owners only).
import { t, esc, note, heading, badge, table, get, post, errorText, render, message, formError, onAction, onForm, isOwner } from '../../core.js';
import { registerAdminSection } from '../shell.js';

async function manageRoles() {
  if (!isOwner()) return heading(t('Brak dostępu', 'No access'), t('Role organizatorów zmieniają tylko właściciele systemu.', 'Only system owners can change organizer roles.'));
  const r = await get('/api/admin/users');
  if (!r.ok) return note(errorText(r.data), 'error');
  const rows = r.data.users.map((u) => {
    const org = u.roles.includes('organizer');
    const own = u.roles.includes('owner');
    const btn = (role, has, label) => '<button type="button" class="btn ghost" data-action="role" data-value="' + u.id + ':' + role + ':' + (has ? 'revoke' : 'grant') + '" aria-label="' + esc(label + ': ' + (u.name || u.email)) + '">' + esc(label) + '</button>';
    const cbtn = '<button type="button" class="btn ghost" data-action="contact" data-value="' + u.id + ':' + (u.contact ? 'off' : 'on') + '" aria-label="' + esc((u.contact ? t('Ukryj kontakt', 'Hide contact') : t('Pokaż jako kontakt', 'Show as contact')) + ': ' + (u.name || u.email)) + '">' + esc(u.contact ? t('Ukryj kontakt', 'Hide contact') : t('Pokaż jako kontakt', 'Show as contact')) + '</button>';
    return ['<strong>' + esc(u.name) + '</strong><br><span class="small muted">' + esc(u.email) + '</span>',
      (org ? badge(t('Organizator', 'Organizer'), 'success') + ' ' : '') + (own ? badge(t('Właściciel', 'Owner'), 'success') : '') + (u.contact ? ' ' + badge(t('Kontakt', 'Contact'), 'success') : '') + (!org && !own ? '<span class="muted">' + t('Uczestnik', 'Participant') + '</span>' : ''),
      '<div class="actions">' + btn('organizer', org, org ? t('Odbierz rolę organizatora', 'Revoke organizer') : t('Nadaj rolę organizatora', 'Grant organizer')) +
      btn('owner', own, own ? t('Odbierz rolę właściciela', 'Revoke owner') : t('Nadaj rolę właściciela', 'Grant owner')) + (org ? cbtn : '') + '</div>'];
  });
  return heading(t('Organizatorzy', 'Organizers'), t('Właściciele systemu zarządzają dostępem organizatorów. Zawsze muszą pozostać co najmniej dwaj właściciele. Organizatorzy oznaczeni jako kontakt są pokazani na stronie zasad.', 'System owners manage organizer access. At least two owners must always remain. Organizers marked as contacts are shown on the Rules page.')) +
    '<div class="stack"><form class="panel stack" data-form="add-user" novalidate><h2>' + t('Dodaj osobę', 'Add a person') + '</h2><div class="fields">' +
    '<label>' + t('Służbowy e-mail', 'Corporate email') + '<input name="email" type="email" required autocomplete="off"></label>' +
    '<label>' + t('Imię i nazwisko', 'Full name') + '<input name="name" type="text" autocomplete="off"></label></div>' +
    '<div><button class="btn primary" type="submit">' + t('Dodaj osobę', 'Add person') + '</button></div></form>' +
    table([t('Osoba', 'Person'), t('Role', 'Roles'), t('Akcje', 'Actions')], rows) + '</div>';
}

const ownText = (data) => ({
  at_least_two_owners: t('Nie można odebrać roli: w systemie muszą pozostać co najmniej dwaj właściciele.', 'Cannot revoke: at least two owners must remain in the system.'),
  not_organizer: t('Kontakt może być tylko organizator.', 'Only an organizer can be a contact.'),
  user_not_found: t('Nie znaleziono tej osoby.', 'That person was not found.'),
}[data?.error] ?? errorText(data));

onForm('add-user', async (form, data) => {
  const email = String(data.get('email') ?? '').trim();
  if (!email) return formError(form, t('Podaj służbowy adres e-mail.', 'Enter a corporate email address.'), 'email');
  const r = await post('/api/admin/users', { email, name: String(data.get('name') ?? '').trim() });
  if (!r.ok) return formError(form, ownText(r.data), 'email');
  message('Dodano osobę: ' + r.data.user.email + '.', 'Person added: ' + r.data.user.email + '.');
  render();
});

onAction('role', async (value) => {
  const [id, role, op] = value.split(':');
  const r = await post('/api/admin/users/' + id + '/roles', { role, grant: op === 'grant' });
  if (!r.ok) { const m = ownText(r.data); message(m, m, 'error'); }
  else message(op === 'grant' ? 'Nadano rolę.' : 'Odebrano rolę.', op === 'grant' ? 'Role granted.' : 'Role revoked.');
  render();
});

onAction('contact', async (value) => {
  const [id, op] = value.split(':');
  const r = await post('/api/admin/users/' + id + '/contact', { contact: op === 'on' });
  if (!r.ok) { const m = ownText(r.data); message(m, m, 'error'); }
  else message('Zapisano kontakt.', 'Contact saved.');
  render();
});

registerAdminSection('roles', () => (isOwner() ? t('Organizatorzy', 'Organizers') : ''), manageRoles, 70);
