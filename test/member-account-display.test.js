'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const app = readFileSync(require.resolve('../app'), 'utf8');
const source = app.slice(app.indexOf('function openMember(id)'), app.indexOf("document.addEventListener('focusin'"));

function setup(id, options = {}) {
  const callbacks = {};
  const email = { value: '', addEventListener(event, callback) { callbacks.emailInput = callback; } };
  const form = {
    elements: {
      name: { value: 'Nieuw', setCustomValidity() {}, addEventListener() {} },
      birthDate: { value: '' }, createdAt: { value: '2026-01-01' }, email, role: { value: 'child' }
    },
    addEventListener(event, callback) { callbacks.submit = callback; },
    querySelector() { return null; }
  };
  const content = { innerHTML: '' };
  const errorBox = { textContent: '' };
  let saved;
  let request;
  const messages = [];
  const appElement = { inert: false };
  const submitButton = { disabled: false };
  form.querySelector = selector => selector === 'button[type="submit"]' ? submitButton : null;
  const state = { members: [
    { id: 'm1', name: 'Ouder 1', email: 'owner@example.test' },
    { id: 'm2', name: 'Ouder 2', email: 'linked@example.test' },
    { id: 'm3', name: 'Bestaand', email: 'pending@example.test' }
  ] };
  const context = vm.createContext({
    state, householdInfo: { members: [
      { role: 'owner', email: 'owner@example.test' },
      { role: 'parent', email: 'linked@example.test' },
      { role: 'parent', email: 'free@example.test' }
    ] },
    demoMode: options.demo === true, accountEmail: 'owner@example.test',
    document: { querySelector(selector) {
      return selector === '#modal-content' ? content : selector === '#member-form' ? form :
        selector === '#member-account-error' ? errorBox :
          selector === '#app' ? appElement :
          { showModal() {}, close() {} };
    } },
    escapeHtml: value => String(value),
    dateKey: () => '2026-01-01',
    capitalizedField: input => input.value,
    crypto: { randomUUID: () => 'new-id' },
    save: async next => { saved = next; return true; },
    api: async (url, requestOptions) => {
      request = { url, body: JSON.parse(requestOptions.body) };
      if (options.apiError) throw new Error('Verbinding mislukt');
      return { token: 'token', emailSent: options.emailSent !== false };
    },
    URL, location: { href: 'https://example.test/household/' },
    createdInvitationUrl: '', createdInvitationEmail: '', createdInvitationEmailSent: false,
    openAccount: async () => { if (options.refreshError) throw new Error('Vernieuwen mislukt'); },
    render() {}, showToast: message => messages.push(message), console: { error() {} }
  });
  vm.runInContext(source, context);
  context.openMember(id);
  return { callbacks, form, content, errorBox, messages, appElement, submitButton, getSaved: () => saved, getRequest: () => request };
}

test('new member accepts an email and sends an invitation with role and birth date', async () => {
  const { callbacks, form, content, getSaved, getRequest } = setup();
  assert.match(content.innerHTML, /<section class="field full" aria-labelledby="member-account-heading"><h3 id="member-account-heading">E-mailaccount \(optioneel\)<\/h3>/);
  const accountSection = content.innerHTML.slice(content.innerHTML.indexOf('<section class="field full"'), content.innerHTML.indexOf('</section>'));
  assert.doesNotMatch(accountSection, /id="member-name"|id="birth-date"/);
  assert.match(accountSection, /id="member-email"/);
  assert.match(accountSection, /id="member-role"/);
  assert.match(accountSection, /De rol geldt alleen als een e-mailadres is ingevuld\. Kinderen hebben beperkte rechten\./);
  assert.match(content.innerHTML, /<input id="member-email" name="email" type="email"/);
  assert.match(content.innerHTML, /<select id="member-role" name="role"/);
  assert.match(content.innerHTML, /option value="parent">Ouder/);
  assert.match(content.innerHTML, /option value="child">Kind/);
  form.elements.email.value = 'free@example.test';
  form.elements.birthDate.value = '2010-01-02';
  callbacks.emailInput();
  await callbacks.submit({ preventDefault() {} });
  assert.equal(getSaved(), undefined);
  assert.equal(getRequest().url, 'api/invitations');
  assert.deepEqual(getRequest().body, { memberName: 'Nieuw', birthDate: '2010-01-02', email: 'free@example.test', role: 'child' });
});

test('duplicate accounts are rejected and a member can be saved without an account', async () => {
  const added = setup();
  added.form.elements.email.value = ' OWNER@example.test ';
  await added.callbacks.submit({ preventDefault() {} });
  assert.match(added.errorBox.textContent, /al gekoppeld/);
  assert.equal(added.getSaved(), undefined);
  added.form.elements.email.value = '';
  added.callbacks.emailInput();
  await added.callbacks.submit({ preventDefault() {} });
  assert.equal(added.getSaved().members.at(-1).email, null);
  assert.equal(added.getSaved().members.at(-1).role, undefined);
  assert.equal(added.getRequest(), undefined);

  const edited = setup('m2');
  assert.doesNotMatch(edited.content.innerHTML, /member-account-heading/);
  assert.match(edited.content.innerHTML, /<span class="field-label">E-mailaccount<\/span><p>linked@example\.test<\/p>/);
  assert.doesNotMatch(edited.content.innerHTML, /<select id="member-account"/);
  assert.doesNotMatch(edited.content.innerHTML, /<input id="member-account"/);
  assert.doesNotMatch(edited.content.innerHTML, /Het e-mailadres kan niet worden gewijzigd bij het bewerken/);
  edited.form.elements.email.value = 'free@example.test';
  await edited.callbacks.submit({ preventDefault() {} });
  assert.equal(edited.getSaved().members.find(member => member.id === 'm2').email, 'linked@example.test');
});

test('editing preserves a previously assigned address without an active account', async () => {
  const edited = setup('m3');
  assert.match(edited.content.innerHTML, /<p>pending@example\.test<\/p>/);
  await edited.callbacks.submit({ preventDefault() {} });
  assert.equal(edited.getSaved().members.find(member => member.id === 'm3').email, 'pending@example.test');
});

test('owner message only explains that the creator cannot be removed', () => {
  const { content } = setup('m1');
  assert.match(content.innerHTML, /Dit is de gebruiker die het dashboard heeft aangemaakt en kan niet worden verwijderd\./);
  assert.doesNotMatch(content.innerHTML, /Deze gebruiker kan wel met het eigen account/);
});

test('invitation failures are reported without saving a duplicate profile', async () => {
  const failed = setup(undefined, { apiError: true });
  failed.form.elements.email.value = 'new@example.test';
  await failed.callbacks.submit({ preventDefault() {} });
  assert.match(failed.errorBox.textContent, /Uitnodiging niet bevestigd/);
  assert.equal(failed.form.inert, false);
  assert.equal(failed.getSaved(), undefined);
  const unsent = setup(undefined, { emailSent: false });
  unsent.form.elements.email.value = 'new@example.test';
  await unsent.callbacks.submit({ preventDefault() {} });
  assert.match(unsent.messages[0], /e-mail is niet verstuurd/);
});

test('refresh failure preserves the invitation link and prevents duplicate submission', async () => {
  const result = setup(undefined, { refreshError: true });
  result.form.elements.email.value = 'new@example.test';
  await result.callbacks.submit({ preventDefault() {} });
  assert.match(result.errorBox.innerHTML, /uitnodiging=token/);
  assert.equal(result.submitButton.disabled, true);
  assert.equal(result.form.inert, false);
  assert.equal(result.appElement.inert, true);
});

test('demo mode disables email invitations', () => {
  const { content } = setup(undefined, { demo: true });
  assert.match(content.innerHTML, /name="email" type="email"[^>]*disabled/);
  assert.match(content.innerHTML, /name="role" disabled/);
});
