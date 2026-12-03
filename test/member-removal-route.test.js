'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { scryptSync, scrypt: scryptCallback, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const vm = require('node:vm');
const { removeHouseholdMember } = require('../seed');

const server = readFileSync(require.resolve('../server'), 'utf8');
const source = server.slice(server.indexOf("router.post('/api/household/members/remove'"),
  server.indexOf("router.put('/api/household/notification-recipients'"));

const salt = '0123456789abcdef0123456789abcdef';
const hash = scryptSync('password', salt, 64).toString('hex');
function setup({ alternatives = [], linked = true, role = 'parent', ownerId = 1, owned = [], email = 'child@example.test' } = {}) {
  let handler;
  const operations = [];
  const data = {
    members: [{ id: 'm1', name: 'Kind', email }],
    tasks: [], appointments: [], mealIdeas: []
  };
  const connection = {
    async beginTransaction() { operations.push('begin'); },
    async commit() { operations.push('commit'); },
    async rollback() { operations.push('rollback'); },
    release() { operations.push('release'); },
    async execute(sql, params) {
      operations.push({ sql, params });
      if (sql.startsWith('SELECT data, revision')) return [[{ data: JSON.stringify(data), revision: 5, owner_user_id: ownerId, notification_recipient_ids: '["2","3"]' }]];
      if (sql.startsWith('SELECT users.password_salt')) return [[{ role, password_salt: salt, password_hash: hash }]];
      if (sql.startsWith('SELECT users.id FROM users JOIN household_memberships')) return [linked ? [{ id: 2 }] : []];
      if (sql.startsWith('SELECT household_id, role')) return [alternatives];
      if (sql.startsWith('SELECT id FROM households')) return [owned];
      return [{ affectedRows: 1 }];
    }
  };
  const context = vm.createContext({
    router: { post: (path, auth, limit, callback) => { handler = callback; } },
    authenticate() {}, authLimit() {}, pool: { getConnection: async () => connection }, removeHouseholdMember,
    scrypt: promisify(scryptCallback), timingSafeEqual, Buffer
  });
  vm.runInContext(source, context);
  return {
    operations,
    async remove({ revision = 5, memberId = 'm1', userId = 1, userRole = 'parent', password = 'password' } = {}) {
      const res = {
        statusCode: 200,
        status(value) { this.statusCode = value; return this; },
        json(value) { this.body = value; return this; }
      };
      await handler({ body: { memberId, revision, password }, user: { id: userId, household_id: 7, household_role: userRole } }, res);
      return res;
    }
  };
}

test('removing a member preserves an account belonging to another household', async () => {
  const route = setup({ alternatives: [{ household_id: 9, role: 'child' }] });
  const result = await route.remove();
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.data.members.length, 0);
  assert.equal(result.body.revision, 6);
  const sql = route.operations.filter(item => item.sql);
  assert.ok(sql.some(item => item.sql.startsWith('DELETE FROM sessions WHERE user_id = ? AND household_id = ?')));
  assert.ok(sql.some(item => item.sql.startsWith('DELETE FROM household_memberships')));
  assert.ok(!sql.some(item => item.sql.startsWith('DELETE FROM users')));
  assert.equal(sql.find(item => item.sql.startsWith('UPDATE households SET data')).params[1], '["3"]');
  assert.ok(sql.some(item => item.sql.startsWith('DELETE FROM invitations')));
  assert.ok(route.operations.includes('commit'));
});

test('removing a member deletes an account with no other households', async () => {
  const route = setup();
  assert.equal((await route.remove()).statusCode, 200);
  assert.ok(route.operations.some(item => item.sql?.startsWith('DELETE FROM users WHERE id')));
});

test('unlinked profiles are removed without deleting an account', async () => {
  const route = setup({ linked: false });
  assert.equal((await route.remove()).statusCode, 200);
  assert.ok(!route.operations.some(item => item.sql?.startsWith('DELETE FROM users')));
});

test('email profiles require a valid password even before account activation', async () => {
  for (const linked of [true, false]) {
    for (const [password, status] of [[null, 400], ['wrong', 401]]) {
      const route = setup({ linked });
      assert.equal((await route.remove({ password })).statusCode, status);
      assert.ok(!route.operations.includes('commit'));
      assert.ok(!route.operations.some(item => item.sql?.startsWith('DELETE FROM')));
    }
  }
});

test('profiles without email require a valid password', async () => {
  const route = setup({ email: null });
  assert.equal((await route.remove({ password: null })).statusCode, 400);
  assert.equal((await route.remove({ password: 'wrong' })).statusCode, 401);
  assert.ok(!route.operations.some(item => item.sql?.startsWith('DELETE FROM')));
  assert.equal((await route.remove()).statusCode, 200);
});

test('owner, own account, children and stale revisions cannot be removed', async () => {
  for (const [options, request, status] of [
    [{ ownerId: 2 }, {}, 403],
    [{}, { userId: 2 }, 403],
    [{ role: 'child' }, {}, 403],
    [{}, { userRole: 'child' }, 403],
    [{}, { revision: 4 }, 409],
    [{ owned: [{ id: 9 }] }, {}, 409]
  ]) {
    const route = setup(options);
    assert.equal((await route.remove(request)).statusCode, status);
    assert.ok(!route.operations.includes('commit'));
  }
});
