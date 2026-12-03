'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const app = readFileSync(require.resolve('../app'), 'utf8');
const source = app.slice(app.indexOf('function openAccountDeletion('), app.indexOf('function openMember('));
const clickSource = app.slice(app.indexOf("document.addEventListener('click', async event =>"),
  app.indexOf("document.addEventListener('change', async event =>"));

function setup({ result = { ok: true }, error, refreshError } = {}) {
  let submit;
  const requests = [];
  const messages = [];
  const errorBox = { textContent: '' };
  const content = { innerHTML: '' };
  const form = {
    elements: { password: { value: 'eigen-wachtwoord', focus() {} } },
    inert: false,
    addEventListener: (event, callback) => { submit = callback; }
  };
  const modal = { showModal() {}, close() { this.closed = true; } };
  const appElement = { inert: false };
  const context = vm.createContext({
    document: { querySelector: selector => ({
      '#modal-content': content, '#modal': modal, '#app': appElement,
      '#account-deletion-confirm-form': form, '#account-deletion-confirm-error': errorBox
    })[selector] },
    escapeHtml: value => String(value),
    api: async (url, options) => {
      requests.push({ url, options, inert: form.inert });
      if (error) throw error;
      return result;
    },
    openAccount: async () => { if (refreshError) throw refreshError; },
    showToast: message => messages.push(message),
    console: { error() {} }
  });
  vm.runInContext(source, context);
  context.openAccountDeletion('member@example.test');
  return { form, modal, content, requests, messages, errorBox, appElement, submit: () => submit({ preventDefault() {} }) };
}

test('account deletion button opens the password confirmation', async () => {
  let click;
  let email;
  const button = { dataset: { action: 'request-account-deletion', email: 'member@example.test' } };
  const context = vm.createContext({
    document: { addEventListener: (event, callback) => { click = callback; } },
    isChild: () => false, closeNoteMenus() {},
    openAccountDeletion: value => { email = value; }
  });
  vm.runInContext(clickSource, context);
  await click({ target: { closest: () => button } });
  assert.equal(email, 'member@example.test');
});

test('account deletion submits the password without sending email', async () => {
  const action = setup();
  assert.match(action.content.innerHTML, /alle huishoudens/);
  await action.submit();
  assert.equal(action.requests[0].url, 'api/account-deletions/direct');
  assert.deepEqual(JSON.parse(action.requests[0].options.body), {
    email: 'member@example.test', password: 'eigen-wachtwoord'
  });
  assert.equal(action.requests[0].inert, true);
  assert.equal(action.modal.closed, true);
  assert.match(action.messages[0], /Account verwijderd/);
});

test('account deletion displays failures and permits retry', async () => {
  for (const options of [{ error: new Error('Wachtwoord onjuist') }, { result: {} }]) {
    const action = setup(options);
    await action.submit();
    assert.ok(action.errorBox.textContent);
    assert.equal(action.form.inert, false);
    assert.equal(action.modal.closed, undefined);
  }
});

test('account deletion reports refresh errors after success', async () => {
  const action = setup({ refreshError: new Error('Netwerkfout') });
  await action.submit();
  assert.match(action.messages[0], /Account verwijderd.*Herlaad/);
  assert.equal(action.appElement.inert, true);
});
