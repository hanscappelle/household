'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const app = readFileSync(require.resolve('../app'), 'utf8');
const source = app.slice(app.indexOf('function renderBackup()'), app.indexOf('function renderHelp()')) +
  app.slice(app.indexOf('function renderHelp()'), app.indexOf('function render()'));

function render({ canDelete, child = false, demo = false }) {
  const context = vm.createContext({
    isChild: () => child,
    demoMode: demo,
    householdInfo: { members: [], canDelete },
    state: { customization: {} },
    notificationRecipients: [],
    notificationImportant: false,
    notificationRegular: false,
    notificationLateTasks: false,
    notificationImportantNotes: true,
    sharedAccount: false,
    COLOR_PALETTES: [],
    CUSTOM_TEXT_LIMITS: {},
    textSize: 'normal',
    colorPalette: 'forest',
    escapeHtml: value => String(value)
  });
  vm.runInContext(source, context);
  return { settings: context.renderBackup(), help: context.renderHelp() };
}

test('only the household owner sees the deletion request', () => {
  assert.match(render({ canDelete: true }).settings, /data-action="request-household-deletion"/);
  assert.doesNotMatch(render({ canDelete: false }).settings, /data-action="request-household-deletion"/);
  assert.doesNotMatch(render({ canDelete: true, child: true }).settings, /data-action="request-household-deletion"/);
  assert.doesNotMatch(render({ canDelete: true, demo: true }).settings, /data-action="request-household-deletion"/);
});

test('privacy help distinguishes local removal, household data, accounts and backups', () => {
  const { help } = render({ canDelete: false });
  assert.match(help, /Privacy en verwijderen/);
  assert.match(help, /eigen e-mailadres en wachtwoord/);
  assert.match(help, /geen bevestigingsmail nodig/);
  assert.match(help, /Ouder 1 met het e-mailadres van de aanmaker/);
  assert.match(help, /meteen een profiel met de ingevulde naam/);
  assert.match(help, /niet je account of huishoudgegevens op de server/);
  assert.match(help, /Accounts van leden die daarna geen ander huishouden hebben worden eveneens verwijderd/);
  assert.match(help, /back-upbestanden apart/);
  assert.match(help, /met hetzelfde e-mailadres opnieuw een account aanmaken/);
  assert.match(help, /gekoppelde gezinsprofielen uit alle huishoudens/);
});

test('account deletion asks for confirmation before submitting', async () => {
  let handler;
  let calls = 0;
  const form = {
    elements: { password: { value: 'password' } },
    addEventListener: (event, callback) => { handler = callback; },
    reset() {}
  };
  const elements = {
    '#account-deletion-error': { textContent: '' },
    '#account-deletion-warning': {},
    '#account-deletion-description': {},
    '#account-deletion-return': {}
  };
  const context = vm.createContext({
    accountDeletionForm: form,
    accountDeletionToken: 'token',
    document: { querySelector: selector => elements[selector] },
    confirm: () => false,
    api: async () => { calls++; return { ok: true }; },
    history: { replaceState() {} },
    location: { pathname: '/' },
    console
  });
  const start = app.indexOf("accountDeletionForm.addEventListener('submit'");
  const end = app.indexOf("passwordResetForm.addEventListener('submit'", start);
  vm.runInContext(app.slice(start, end), context);
  await handler({ preventDefault() {} });
  assert.equal(calls, 0);
  context.confirm = () => true;
  await handler({ preventDefault() {} });
  assert.equal(calls, 1);
});

test('household confirmation submits the current household and owner credentials', async () => {
  const html = readFileSync(require.resolve('../index.html'), 'utf8');
  assert.match(html, /id="household-deletion-email" name="email"/);
  assert.match(html, /id="household-deletion-password" name="password"/);
  const handlers = {};
  const elements = {
    '#household-deletion-error': { textContent: '' },
    '#household-deletion-warning': { hidden: false },
    '#household-deletion-description': { textContent: '' },
    '#household-deletion-return': { hidden: true },
    '#household-deletion-screen': { hidden: false },
    '#app': { hidden: true },
    '#household-deletion-cancel': { addEventListener: (event, handler) => { handlers.cancel = handler; } }
  };
  const form = {
    elements: { email: { value: 'owner@example.test' }, password: { value: 'test-password' } },
    addEventListener: (event, handler) => { handlers.submit = handler; },
    reset() { this.resetCalled = true; }
  };
  let submitted;
  const context = vm.createContext({
    householdDeletionForm: form,
    householdInfo: { householdId: '123' },
    document: { querySelector: selector => elements[selector] },
    api: async (url, options) => {
      submitted = { url, body: JSON.parse(options.body) };
      return { ok: true, ownerAccountDeleted: true };
    },
    history: { replaceState() {} },
    location: { pathname: '/' },
    confirm: () => false,
    console
  });
  const start = app.indexOf("document.querySelector('#household-deletion-cancel').addEventListener");
  const end = app.indexOf("accountDeletionForm.addEventListener('submit'", start);
  vm.runInContext(app.slice(start, end), context);
  await handlers.submit({ preventDefault() {} });
  assert.equal(submitted, undefined);
  context.confirm = () => true;
  await handlers.submit({ preventDefault() {} });
  assert.equal(submitted.url, 'api/household-deletions');
  assert.deepEqual(submitted.body, { householdId: '123', email: 'owner@example.test', password: 'test-password' });
  assert.equal(form.hidden, true);
  assert.equal(form.resetCalled, true);
  assert.equal(elements['#household-deletion-return'].hidden, false);
  assert.match(elements['#household-deletion-description'].textContent, /je account zijn verwijderd/);
});
