'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const app = readFileSync(require.resolve('../app'), 'utf8');
const source = app.slice(app.indexOf('function capitalizeFirst('), app.indexOf('function dateKey(')) +
  app.slice(app.indexOf("document.addEventListener('submit', async event =>"),
    app.indexOf("document.addEventListener('input', event =>"));

test('invitation submits the entered name and role instead of an existing profile', async () => {
  let handler;
  let request;
  const form = {
    id: 'household-invite-form',
    elements: {
      memberName: { value: '  sanne  ', maxLength: 80 },
      email: { value: 'sanne@example.test' },
      role: { value: 'child' }
    },
    querySelector: () => ({ textContent: '' })
  };
  const context = vm.createContext({
    document: { addEventListener: (event, callback) => { handler = callback; } },
    api: async (url, options) => { request = { url, body: JSON.parse(options.body) }; return { token: 'token', emailSent: true }; },
    URL, location: { href: 'https://example.test/household/' },
    openAccount: async () => {}, render() {}, showToast() {}, console,
    createdInvitationUrl: '', createdInvitationEmail: '', createdInvitationEmailSent: false
  });
  vm.runInContext(source, context);
  await handler({ target: form, preventDefault() {} });
  assert.equal(request.url, 'api/invitations');
  assert.deepEqual(request.body, { email: 'sanne@example.test', role: 'child', memberName: 'Sanne' });
});
