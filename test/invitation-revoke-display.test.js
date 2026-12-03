'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const app = readFileSync(require.resolve('../app'), 'utf8');
const source = app.slice(app.indexOf('function openInvitationRevocation('), app.indexOf('function openAccountDeletion('));
const clickSource = app.slice(app.indexOf("document.addEventListener('click', async event =>"),
  app.indexOf("document.addEventListener('change', async event =>"));

test('revocation button opens confirmation for a newly created profile', async () => {
  let handler;
  let selected;
  const invitation = { id: 4, email: 'child@example.test', memberCreated: 1 };
  const button = { dataset: { action: 'revoke-invitation', id: '4' } };
  const context = vm.createContext({
    document: { addEventListener: (event, callback) => { handler = callback; } },
    isChild: () => false, closeNoteMenus() {},
    householdInfo: { invitations: [invitation] },
    openInvitationRevocation: value => { selected = value; }
  });
  vm.runInContext(clickSource, context);
  await handler({ target: { closest: () => button } });
  assert.equal(selected, invitation);
});

function setup({ fail = false, refreshFail = false } = {}) {
  let submit;
  const requests = [];
  const messages = [];
  const content = { innerHTML: '' };
  const errorBox = { textContent: '' };
  const modal = { showModal() {}, close() { this.closed = true; } };
  const appElement = { inert: false };
  const form = {
    elements: { password: { value: 'password', focus() {} } },
    addEventListener: (event, handler) => { submit = handler; }
  };
  const context = vm.createContext({
    revision: 5, createdInvitationUrl: 'url', createdInvitationEmail: 'child@example.test', createdInvitationEmailSent: true,
    document: { querySelector: selector => ({
      '#modal-content': content, '#modal': modal, '#app': appElement,
      '#invitation-revoke-form': form, '#invitation-revoke-error': errorBox
    })[selector] },
    escapeHtml: value => String(value),
    api: async (url, options) => {
      requests.push({ url, options });
      if (fail) throw new Error('Je wachtwoord is onjuist.');
      return { ok: true, removedMember: true };
    },
    openAccount: async () => { if (refreshFail) throw new Error('Netwerkfout'); },
    showToast: message => messages.push(message), console: { error() {} }
  });
  vm.runInContext(source, context);
  context.openInvitationRevocation({ id: 4, email: 'child@example.test' });
  return { context, content, form, modal, appElement, errorBox, requests, messages, submit: () => submit({ preventDefault() {} }) };
}

test('revocation asks for password and refreshes the removed member', async () => {
  const view = setup();
  assert.match(view.content.innerHTML, /aangemaakte gezinslid worden verwijderd/);
  assert.equal(view.requests.length, 0);
  await view.submit();
  assert.equal(view.requests[0].url, 'api/invitations/4');
  assert.deepEqual(JSON.parse(view.requests[0].options.body), { password: 'password', revision: 5 });
  assert.equal(view.context.createdInvitationUrl, '');
  assert.match(view.messages[0], /gezinslid verwijderd/);
});

test('invalid password shows an error without closing the modal', async () => {
  const view = setup({ fail: true });
  await view.submit();
  assert.match(view.errorBox.textContent, /wachtwoord is onjuist/);
  assert.equal(view.form.inert, false);
  assert.equal(view.modal.closed, undefined);
});

test('refresh failure prevents editing stale state', async () => {
  const view = setup({ refreshFail: true });
  await view.submit();
  assert.equal(view.appElement.inert, true);
  assert.match(view.messages[0], /Herlaad/);
});
