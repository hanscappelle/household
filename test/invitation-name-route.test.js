'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { randomBytes, randomUUID } = require('node:crypto');
const vm = require('node:vm');

const server = readFileSync(require.resolve('../server'), 'utf8');
const source = server.slice(server.indexOf('function addInvitedMember('), server.indexOf('async function createHousehold(')) +
  server.slice(server.indexOf("router.post('/api/invitations',"), server.indexOf("router.get('/api/invitations/:token'"));

function setup(members = []) {
  let handler;
  const operations = [];
  const connection = {
    async beginTransaction() {},
    async commit() { operations.push('commit'); },
    async rollback() { operations.push('rollback'); },
    release() {},
    async execute(sql, params) {
      operations.push({ sql, params });
      if (sql.startsWith('SELECT data FROM households')) return [[{ data: JSON.stringify({ members }) }]];
      if (sql.startsWith('SELECT users.id') || sql.startsWith('SELECT id FROM invitations')) return [[]];
      return [{ affectedRows: 1 }];
    }
  };
  vm.runInNewContext(source, {
    router: { post: (path, middleware, callback) => { handler = callback; } },
    authenticate() {}, pool: { getConnection: async () => connection },
    emailValid: email => email.includes('@'), randomBytes, randomUUID,
    hashToken: token => token, URL, origin: new URL('http://localhost'), basePath: '',
    process: { env: { SMTP_FROM: 'test@example.test' } },
    getMailTransport: () => ({ sendMail: async () => {} }), console
  });
  return {
    operations,
    async send(body) {
      const res = { statusCode: 200, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
      await handler({ body, user: { id: 1, household_id: 7, household_role: 'owner' } }, res);
      return res;
    }
  };
}

test('named invitation creates a new profile with the specified name', async () => {
  const route = setup([{ id: 'existing', name: 'Sanne', email: null }]);
  const res = await route.send({ memberName: '  Sam  ', birthDate: '2010-05-04', email: 'SAM@example.test', role: 'child' });
  assert.equal(res.statusCode, 201);
  const update = route.operations.find(item => item.sql?.startsWith('UPDATE households SET data'));
  const data = JSON.parse(update.params[0]);
  assert.equal(data.members.length, 2);
  assert.equal(data.members[1].name, 'Sam');
  assert.equal(data.members[1].email, 'sam@example.test');
  assert.equal(data.members[1].birthDate, '2010-05-04');
  const invitation = route.operations.find(item => item.sql?.startsWith('INSERT INTO invitations'));
  assert.equal(invitation.params[4], data.members[1].id);
});

test('named invitation rejects duplicate profile addresses and invalid names', async () => {
  const route = setup([{ id: 'existing', name: 'Oud', email: 'sam@example.test' }]);
  assert.equal((await route.send({ memberName: 'Sam', email: 'SAM@example.test', role: 'child' })).statusCode, 409);
  assert.equal((await route.send({ memberName: '  ', email: 'sam@example.test', role: 'child' })).statusCode, 400);
  assert.equal((await route.send({ memberName: 'x'.repeat(81), email: 'sam@example.test', role: 'child' })).statusCode, 400);
  assert.equal((await route.send({ memberName: 'Sam', memberId: 'existing', email: 'sam@example.test', role: 'child' })).statusCode, 400);
  assert.equal((await route.send({ memberName: 'Sam', birthDate: '2025-02-30', email: 'sam@example.test', role: 'child' })).statusCode, 400);
  assert.equal((await route.send({ memberName: 'Sam', birthDate: '2099-01-01', email: 'sam@example.test', role: 'child' })).statusCode, 400);
  assert.equal((await route.send({ memberName: 'Sam', birthDate: '1899-12-31', email: 'sam@example.test', role: 'child' })).statusCode, 400);
  assert.ok(!route.operations.includes('commit'));
});
