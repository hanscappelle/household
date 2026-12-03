'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const app = readFileSync(require.resolve('../app'), 'utf8');
const source = app.slice(app.indexOf('function openMember(id)'), app.indexOf("document.addEventListener('focusin'"));

function setup({ email = 'pending@example.test', apiError, confirmResult = true } = {}) {
  const callbacks = {};
  const requests = [];
  const messages = [];
  const content = { innerHTML: '' };
  const editError = { textContent: '' };
  const passwordError = { textContent: '' };
  const form = {
    elements: { name: { addEventListener() {} } },
    addEventListener() {},
    querySelector: () => ({ addEventListener: (event, handler) => { callbacks.delete = handler; } })
  };
  const confirmForm = {
    elements: { password: { value: 'eigen-wachtwoord', focus() { callbacks.focused = true; } } },
    addEventListener: (event, handler) => { callbacks.submit = handler; }
  };
  let confirms = 0;
  const state = { members: [{ id: 'm1', name: 'Sanne', email }] };
  const context = vm.createContext({
    state, householdInfo: { members: [] }, accountEmail: 'owner@example.test', demoMode: false,
    revision: 5, savedState: null, BACKUP_FORMAT: 'backup', structuredClone,
    escapeHtml: value => String(value), dateKey: () => '2026-01-01',
    document: { querySelector: selector => ({
      '#modal-content': content, '#member-form': form, '#member-deletion-confirm-form': confirmForm,
      '#member-deletion-error': passwordError, '#member-account-error': editError,
      '#modal': { showModal() {}, close() { callbacks.closed = true; } },
      '#app': {}
    })[selector] },
    confirm: () => { confirms++; return confirmResult; },
    api: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      if (apiError) throw new Error('Je wachtwoord is onjuist.');
      return { revision: 6, data: { members: [] } };
    },
    validateBackup: value => value.data,
    openAccount: async () => {}, render() {}, showToast: message => messages.push(message),
    console: { error() {} }
  });
  vm.runInContext(source, context);
  context.openMember('m1');
  return { callbacks, requests, messages, content, form, confirmForm, passwordError, getConfirms: () => confirms };
}

test('email profile opens password confirmation and submits the password', async () => {
  const view = setup();
  await view.callbacks.delete();
  assert.equal(view.getConfirms(), 0);
  assert.equal(view.requests.length, 0);
  assert.match(view.content.innerHTML, /Bevestig met je eigen wachtwoord/);
  assert.match(view.content.innerHTML, /andere huishoudens/);
  assert.equal(view.callbacks.focused, true);
  await view.callbacks.submit({ preventDefault() {} });
  assert.deepEqual(view.requests[0].body, { memberId: 'm1', revision: 5, password: 'eigen-wachtwoord' });
  assert.match(view.messages[0], /Gezinslid verwijderd/);
});

test('invalid password displays an error and allows retry', async () => {
  const view = setup({ apiError: true });
  await view.callbacks.delete();
  await view.callbacks.submit({ preventDefault() {} });
  assert.match(view.passwordError.textContent, /wachtwoord is onjuist/);
  assert.equal(view.confirmForm.inert, false);
  assert.equal(view.callbacks.closed, undefined);
});

test('profile without email also requires password confirmation', async () => {
  const view = setup({ email: null });
  await view.callbacks.delete();
  assert.equal(view.getConfirms(), 0);
  assert.equal(view.requests.length, 0);
  assert.match(view.content.innerHTML, /Bevestig met je eigen wachtwoord/);
  await view.callbacks.submit({ preventDefault() {} });
  assert.deepEqual(view.requests[0].body, { memberId: 'm1', revision: 5, password: 'eigen-wachtwoord' });
});

test('opening confirmation without submitting makes no request', async () => {
  const view = setup({ email: null });
  await view.callbacks.delete();
  assert.equal(view.requests.length, 0);
});
