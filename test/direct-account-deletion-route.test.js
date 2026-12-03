'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { scryptSync, scrypt: scryptCallback, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const vm = require('node:vm');
const { removeHouseholdMember } = require('../seed');

const server = readFileSync(require.resolve('../server'), 'utf8');
const source = server.slice(server.indexOf("router.post('/api/account-deletions/direct'"),
  server.indexOf("router.post('/api/account-deletions',"));
const salt = '0123456789abcdef0123456789abcdef';
const hash = scryptSync('password', salt, 64).toString('hex');

function setup({ role = 'parent', targetId = 2, owned = [] } = {}) {
  let handler;
  const operations = [];
  const data = { members: [{ id: 'm1', name: 'Kind', email: 'child@example.test' }], tasks: [], mealIdeas: [], appointments: [] };
  const connection = {
    async beginTransaction() { operations.push('begin'); },
    async rollback() { operations.push('rollback'); },
    async commit() { operations.push('commit'); },
    release() {},
    async execute(sql, params) {
      operations.push({ sql, params });
      if (sql.startsWith('SELECT users.password_salt')) return [[{ password_salt: salt, password_hash: hash, role }]];
      if (sql.startsWith('SELECT users.id, users.email')) return [[{ id: targetId, email: 'child@example.test' }]];
      if (sql.startsWith('SELECT id FROM households')) return [owned];
      if (sql.startsWith('SELECT households.id, households.data')) return [[
        { id: 7, data: JSON.stringify(data), notification_recipient_ids: '["2","3"]' },
        { id: 9, data: JSON.stringify(data), notification_recipient_ids: null }
      ]];
      return [{ affectedRows: 1 }];
    }
  };
  const context = vm.createContext({
    router: { post: (path, auth, limit, callback) => { handler = callback; } },
    authenticate() {}, authLimit() {}, pool: { getConnection: async () => connection },
    emailValid: email => email.includes('@'), scrypt: promisify(scryptCallback), timingSafeEqual,
    Buffer, removeHouseholdMember
  });
  vm.runInContext(source, context);
  return {
    operations,
    async remove(password = 'password') {
      const res = {
        statusCode: 200,
        status(value) { this.statusCode = value; return this; },
        json(value) { this.body = value; return this; }
      };
      await handler({ body: { email: 'child@example.test', password }, user: { id: 1, household_id: 7 } }, res);
      return res;
    }
  };
}

test('direct account deletion removes linked profiles in every household', async () => {
  const route = setup();
  const res = await route.remove();
  assert.equal(res.body.ok, true);
  const updates = route.operations.filter(item => item.sql?.startsWith('UPDATE households SET data'));
  assert.equal(updates.length, 2);
  for (const update of updates) assert.equal(JSON.parse(update.params[0]).members.length, 0);
  assert.equal(updates[0].params[1], '["3"]');
  assert.ok(route.operations.some(item => item.sql?.startsWith('DELETE FROM users')));
  assert.ok(route.operations.includes('commit'));
});

test('direct account deletion rejects wrong passwords, children, owners and self', async () => {
  for (const [options, password, expected] of [
    [{}, 'wrong', 401], [{ role: 'child' }, 'password', 403],
    [{ targetId: 1 }, 'password', 409], [{ owned: [{ id: 9 }] }, 'password', 409]
  ]) {
    const route = setup(options);
    assert.equal((await route.remove(password)).statusCode, expected);
    assert.ok(!route.operations.includes('commit'));
    assert.ok(!route.operations.some(item => item.sql?.startsWith('DELETE FROM users')));
  }
});
