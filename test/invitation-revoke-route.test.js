'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { scryptSync, scrypt: scryptCallback, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const vm = require('node:vm');
const { removeHouseholdMember } = require('../seed');

const server = readFileSync(require.resolve('../server'), 'utf8');
const source = server.slice(server.indexOf("router.delete('/api/invitations/:id'"), server.indexOf("router.post('/api/logout'"));
const salt = '0123456789abcdef0123456789abcdef';
const hash = scryptSync('password', salt, 64).toString('hex');

function setup({ created = true, role = 'parent', memberEmail = 'child@example.test', linked = false, other = false, missing = false } = {}) {
  let handler;
  const operations = [];
  const data = {
    members: missing ? [] : [{ id: 'm1', name: 'Kind', email: memberEmail }],
    tasks: [], appointments: [], mealIdeas: []
  };
  const connection = {
    async beginTransaction() {},
    async commit() { operations.push('commit'); },
    async rollback() { operations.push('rollback'); },
    release() {},
    async execute(sql, params) {
      operations.push({ sql, params });
      if (sql.startsWith('SELECT id, email, member_id')) return [[{ id: 4, email: 'child@example.test', member_id: 'm1', member_created: created }]];
      if (sql.startsWith('SELECT users.password_salt')) return [[{ role, password_salt: salt, password_hash: hash }]];
      if (sql.startsWith('SELECT data, revision')) return [[{ data: JSON.stringify(data), revision: 5 }]];
      if (sql.startsWith('SELECT users.id')) return [linked ? [{ id: 2 }] : []];
      if (sql.startsWith('SELECT id FROM invitations')) return [other ? [{ id: 5 }] : []];
      return [{ affectedRows: 1 }];
    }
  };
  vm.runInNewContext(source, {
    router: { delete: (path, auth, limit, callback) => { handler = callback; } },
    authenticate() {}, authLimit() {}, pool: { getConnection: async () => connection },
    scrypt: promisify(scryptCallback), timingSafeEqual, Buffer, removeHouseholdMember
  });
  return {
    operations,
    async revoke(body = { password: 'password', revision: 5 }) {
      const res = {
        statusCode: 200,
        status(value) { this.statusCode = value; return this; },
        json(value) { this.body = value; return this; }
      };
      await handler({ params: { id: '4' }, user: { id: 1, household_id: 7, household_role: 'parent' }, body }, res);
      return res;
    }
  };
}

test('revoking a created member removes both profile and invitation atomically', async () => {
  const route = setup();
  const result = await route.revoke();
  assert.equal(result.body.removedMember, true);
  const update = route.operations.find(item => item.sql?.startsWith('UPDATE households SET data'));
  assert.equal(JSON.parse(update.params[0]).members.length, 0);
  assert.ok(route.operations.some(item => item.sql?.startsWith('DELETE FROM invitations')));
  assert.ok(route.operations.includes('commit'));
});

test('legacy invitations do not remove their profiles', async () => {
  const route = setup({ created: false });
  const result = await route.revoke({});
  assert.equal(result.body.removedMember, false);
  assert.ok(!route.operations.some(item => item.sql?.startsWith('UPDATE households')));
});

test('incorrect password, stale revision, or changed links do not revoke or remove', async () => {
  for (const [options, body, status] of [
    [{}, {}, 400], [{}, { password: 'wrong', revision: 5 }, 401],
    [{}, { password: 'password', revision: 4 }, 409],
    [{ memberEmail: 'other@example.test' }, { password: 'password', revision: 5 }, 409],
    [{ linked: true }, { password: 'password', revision: 5 }, 409],
    [{ other: true }, { password: 'password', revision: 5 }, 409],
    [{ role: 'child' }, {}, 403]
  ]) {
    const route = setup(options);
    assert.equal((await route.revoke(body)).statusCode, status);
    assert.ok(!route.operations.includes('commit'));
    assert.ok(!route.operations.some(item => item.sql?.startsWith('DELETE FROM invitations')));
  }
});

test('missing profile still allows revocation after password confirmation', async () => {
  const route = setup({ missing: true });
  assert.equal((await route.revoke()).body.removedMember, false);
  assert.ok(route.operations.includes('commit'));
});
