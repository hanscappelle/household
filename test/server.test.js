'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const net = require('node:net');
const mysql = require('mysql2/promise');

const configured = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'].every(key => process.env[key]);
const decodeQuotedPrintable = message => message
  .replace(/=\r\n/g, '')
  .replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

async function startSmtpTestServer() {
  const messages = [];
  let rejectNextMessage = false;
  const server = net.createServer(socket => {
    socket.setEncoding('utf8');
    socket.write('220 test SMTP ready\r\n');
    let buffer = '';
    let inData = false;
    let messageLines = [];
    socket.on('data', chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            if (rejectNextMessage) {
              rejectNextMessage = false;
              socket.write('550 message rejected\r\n');
            } else {
              messages.push(messageLines.join('\r\n'));
              socket.write('250 message accepted\r\n');
            }
            messageLines = [];
          } else {
            messageLines.push(line.startsWith('..') ? line.slice(1) : line);
          }
        } else if (/^(EHLO|HELO)\b/i.test(line)) {
          socket.write('250-test SMTP\r\n250 AUTH PLAIN LOGIN\r\n');
        } else if (/^AUTH\b/i.test(line)) {
          socket.write('235 authenticated\r\n');
        } else if (/^(MAIL FROM|RCPT TO|RSET|NOOP)\b/i.test(line)) {
          socket.write('250 ok\r\n');
        } else if (/^DATA\b/i.test(line)) {
          inData = true;
          socket.write('354 end with <CRLF>.<CRLF>\r\n');
        } else if (/^QUIT\b/i.test(line)) {
          socket.write('221 bye\r\n');
          socket.end();
        } else {
          socket.write('250 ok\r\n');
        }
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    messages,
    rejectNextMessage: () => { rejectNextMessage = true; },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

for (const basePath of ['', '/household']) {
test(`uitnodigingsmail op ${basePath || '/'}`, { skip: !configured, timeout: 30000 }, async t => {
  const port = Number(process.env.TEST_PORT || 19877) + (basePath ? 1 : 0);
  const origin = `http://127.0.0.1:${port}`;
  const smtp = await startSmtpTestServer();
  const server = spawn(process.execPath, ['server.js'], {
    cwd: require('node:path').join(__dirname, '..'),
    env: {
      ...process.env, APP_ORIGIN: origin, APP_BASE_PATH: basePath, IP: '127.0.0.1', PORT: String(port), TRUST_PROXY: '',
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_SECURE: 'false',
      SMTP_USER: 'test@example.test', SMTP_PASSWORD: 'test-password', SMTP_FROM: 'household@example.test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  server.stdout.on('data', chunk => { output += chunk; });
  server.stderr.on('data', chunk => { output += chunk; });
  const pool = mysql.createPool({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306),
    socketPath: process.env.DB_SOCKET || undefined,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME
  });
  const emails = Array.from({ length: 5 }, () => `${randomUUID()}@example.test`);
  t.after(async () => {
    await pool.execute('DELETE FROM users WHERE email IN (?, ?, ?, ?, ?)', emails);
    await pool.end();
    server.kill();
    if (server.exitCode === null) await new Promise(resolve => server.once('exit', resolve));
    await smtp.close();
  });
  for (let i = 0; i < 100 && !output.includes('Server luistert'); i++) {
    if (server.exitCode !== null) throw new Error(output);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.match(output, /Server luistert/);
  async function request(path, { method = 'GET', body, cookie } = {}) {
    const headers = {};
    if (method !== 'GET') headers.Origin = origin;
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + basePath + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, json: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }

  const credentials = { email: emails[0], password: 'een-veilig-testwachtwoord' };
  assert.equal((await request('/api/register', { method: 'POST', body: credentials })).status, 201);
  const verificationToken = decodeQuotedPrintable(smtp.messages.at(-1)).match(/email-verification=([A-Za-z0-9_-]{43})/)?.[1];
  assert.ok(verificationToken);
  assert.equal((await request('/api/email-verifications/complete', { method: 'POST', body: { token: verificationToken } })).status, 200);
  const parent = await request('/api/login', { method: 'POST', body: credentials });
  assert.equal(parent.status, 200);
  const originalState = (await request('/api/state', { cookie: parent.cookie })).json.data;
  assert.equal(originalState.members.length, 1);
  assert.equal(originalState.members[0].name, 'Ouder 1');
  assert.equal(originalState.members[0].email, emails[0]);
  const initial = (await request('/api/state', { cookie: parent.cookie })).json;
  const duplicate = structuredClone(initial.data);
  duplicate.members.push({ id: 'duplicate', name: 'Ander', birthDate: null, email: ` ${emails[0].toUpperCase()} ` });
  const duplicateResult = await request('/api/state', {
    method: 'PUT', cookie: parent.cookie, body: { data: duplicate, revision: initial.revision }
  });
  assert.equal(duplicateResult.status, 400);
  assert.match(duplicateResult.json.error, /al gekoppeld/);
  assert.equal((await request('/api/state', { cookie: parent.cookie })).json.data.members.length, 1);
  const [ownerHouseholdRows] = await pool.execute('SELECT household_id FROM users WHERE email = ?', [emails[0]]);
  const legacy = structuredClone(initial.data);
  legacy.members.push({ id: 'legacy-duplicate', name: 'Oud profiel', birthDate: null, email: emails[0] });
  await pool.execute('UPDATE households SET data = ? WHERE id = ?', [JSON.stringify(legacy), ownerHouseholdRows[0].household_id]);
  const legacyState = (await request('/api/state', { cookie: parent.cookie })).json;
  assert.equal((await request('/api/state', {
    method: 'PUT', cookie: parent.cookie, body: { data: legacyState.data, revision: legacyState.revision }
  })).status, 200);
  const repairState = (await request('/api/state', { cookie: parent.cookie })).json;
  repairState.data.members = repairState.data.members.filter(member => member.id !== 'legacy-duplicate');
  assert.equal((await request('/api/state', {
    method: 'PUT', cookie: parent.cookie, body: { data: repairState.data, revision: repairState.revision }
  })).status, 200);

  const inviteBody = { email: emails[1], role: 'child', memberName: 'Sanne', birthDate: '2010-05-04' };
  assert.equal((await request('/api/invitations', { method: 'POST', body: inviteBody })).status, 401);
  const beforeInvitation = smtp.messages.length;
  const invite = await request('/api/invitations', { method: 'POST', cookie: parent.cookie, body: inviteBody });
  assert.equal(invite.status, 201);
  assert.equal(invite.json.emailSent, true);
  assert.equal(smtp.messages.length, beforeInvitation + 1);
  const pendingState = (await request('/api/state', { cookie: parent.cookie })).json.data;
  const childProfile = pendingState.members.find(member => member.email === emails[1]);
  assert.equal(childProfile.name, 'Sanne');
  assert.equal(childProfile.birthDate, '2010-05-04');
  const message = decodeQuotedPrintable(smtp.messages.at(-1));
  assert.ok(message.includes(`To: ${emails[1]}`));
  assert.ok(message.includes(`${origin}${basePath}/?uitnodiging=${invite.json.token}`));
  assert.equal((await request('/api/invitations', { method: 'POST', cookie: parent.cookie, body: inviteBody })).status, 409);
  assert.equal(smtp.messages.length, beforeInvitation + 1);
  assert.equal((await request(`/api/invitations/${invite.json.token}`)).json.email, emails[1]);
  const child = await request('/api/invitations/accept', { method: 'POST', body: { token: invite.json.token, password: credentials.password } });
  assert.equal(child.status, 201);
  const childState = (await request('/api/state', { cookie: child.cookie })).json;
  assert.equal(childState.role, 'child');
  assert.equal(childState.data.members.find(member => member.id === childProfile.id).email, emails[1]);
  assert.equal((await request('/api/invitations', { method: 'POST', cookie: child.cookie, body: { email: emails[2], role: 'parent' } })).status, 403);
  assert.equal((await request(`/api/invitations/${invite.json.token}`)).status, 404);

  const existingCredentials = { email: emails[2], password: credentials.password };
  assert.equal((await request('/api/register', { method: 'POST', body: existingCredentials })).status, 201);
  const existingVerificationToken = decodeQuotedPrintable(smtp.messages.at(-1)).match(/email-verification=([A-Za-z0-9_-]{43})/)?.[1];
  assert.ok(existingVerificationToken);
  assert.equal((await request('/api/email-verifications/complete', {
    method: 'POST', body: { token: existingVerificationToken }
  })).status, 200);
  assert.equal((await request('/api/login', { method: 'POST', body: existingCredentials })).status, 200);

  const existingAccountInvite = await request('/api/invitations', {
    method: 'POST', cookie: parent.cookie, body: { email: emails[2], role: 'parent', memberId: null }
  });
  assert.equal(existingAccountInvite.status, 201);
  assert.equal((await request('/api/state', { cookie: parent.cookie })).json.data.members.find(member => member.email === emails[2]).name, 'Ouder 2');
  assert.equal((await request(`/api/invitations/${existingAccountInvite.json.token}`)).json.existingAccount, true);
  const linkedAccount = await request('/api/invitations/accept', {
    method: 'POST', body: { token: existingAccountInvite.json.token }
  });
  assert.equal(linkedAccount.status, 201);
  assert.ok(linkedAccount.cookie);
  assert.equal((await request('/api/state', { cookie: linkedAccount.cookie })).json.role, 'parent');

  const householdChoice = await request('/api/login', { method: 'POST', body: existingCredentials });
  assert.equal(householdChoice.status, 200);
  assert.equal(householdChoice.cookie, undefined);
  assert.equal(householdChoice.json.households.length, 2);
  assert.ok(householdChoice.json.households.every(household => household.label));
  const [invitedId, ownId] = householdChoice.json.households.map(household => household.id);
  const ownHousehold = await request('/api/login', {
    method: 'POST', body: { ...existingCredentials, householdId: ownId }
  });
  const invitedHousehold = await request('/api/login', {
    method: 'POST', body: { ...existingCredentials, householdId: invitedId }
  });
  assert.equal(ownHousehold.status, 200);
  assert.equal(invitedHousehold.status, 200);
  assert.deepEqual((await request('/api/household', { cookie: ownHousehold.cookie })).json.members.map(member => member.email), [emails[2]]);
  const invitedHouseholdEmails = (await request('/api/household', { cookie: invitedHousehold.cookie })).json.members.map(member => member.email);
  assert.ok(invitedHouseholdEmails.includes(emails[0]));
  assert.ok(invitedHouseholdEmails.includes(emails[2]));
  assert.equal((await request('/api/login', {
    method: 'POST', body: { ...existingCredentials, householdId: '99999999999999999999' }
  })).status, 400);

  const stateBeforeSelected = (await request('/api/state', { cookie: parent.cookie })).json;
  stateBeforeSelected.data.members.push({ id: 'existing-profile', name: 'Bestaand', birthDate: null });
  assert.equal((await request('/api/state', {
    method: 'PUT', cookie: parent.cookie, body: { data: stateBeforeSelected.data, revision: stateBeforeSelected.revision }
  })).status, 200);
  const selectedInvitation = await request('/api/invitations', {
    method: 'POST', cookie: parent.cookie, body: { email: emails[4], role: 'child', memberId: 'existing-profile' }
  });
  assert.equal(selectedInvitation.status, 201);
  const selectedState = (await request('/api/state', { cookie: parent.cookie })).json.data;
  assert.equal(selectedState.members.find(member => member.id === 'existing-profile').email, emails[4]);
  assert.equal(selectedState.members.filter(member => member.email === emails[4]).length, 1);
  assert.equal((await request('/api/invitations', {
    method: 'POST', cookie: parent.cookie, body: { email: emails[3], role: 'parent', memberId: 'existing-profile' }
  })).status, 409);

  smtp.rejectNextMessage();
  const failed = await request('/api/invitations', {
    method: 'POST', cookie: parent.cookie, body: { email: emails[3], role: 'parent', memberId: null }
  });
  assert.equal(failed.status, 201);
  assert.equal(failed.json.emailSent, false);
  assert.equal((await request(`/api/invitations/${failed.json.token}`)).json.email, emails[3]);
  const household = await request('/api/household', { cookie: parent.cookie });
  const pending = household.json.invitations.find(item => item.email === emails[3]);
  assert.ok(pending);
  const failedProfile = (await request('/api/state', { cookie: parent.cookie })).json.data.members.find(member => member.email === emails[3]);
  assert.equal(failedProfile.name, 'Ouder 3');
  const beforeRevoke = (await request('/api/state', { cookie: parent.cookie })).json;
  assert.equal((await request(`/api/invitations/${pending.id}`, { method: 'DELETE', cookie: parent.cookie, body: { revision: beforeRevoke.revision, password: 'wrong-password' } })).status, 401);
  assert.equal((await request(`/api/invitations/${pending.id}`, { method: 'DELETE', cookie: parent.cookie, body: { revision: beforeRevoke.revision, password: credentials.password } })).status, 200);
  assert.equal((await request(`/api/invitations/${failed.json.token}`)).status, 404);
  const retry = await request('/api/invitations', {
    method: 'POST', cookie: parent.cookie, body: { email: emails[3], role: 'parent', memberId: null }
  });
  assert.equal(retry.status, 201);
  const retryProfiles = (await request('/api/state', { cookie: parent.cookie })).json.data.members.filter(member => member.email === emails[3]);
  assert.equal(retryProfiles.length, 1);
  assert.notEqual(retryProfiles[0].id, failedProfile.id);
});

test(`huishouden verwijderen op ${basePath || '/'}`, { skip: !configured, timeout: 60000 }, async t => {
  const port = Number(process.env.TEST_PORT || 19877) + (basePath ? 1 : 0);
  const origin = `http://127.0.0.1:${port}`;
  const smtp = await startSmtpTestServer();
  const pool = mysql.createPool({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306),
    socketPath: process.env.DB_SOCKET || undefined,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME
  });
  const emails = Array.from({ length: 5 }, () => `${randomUUID()}@example.test`);
  const password = 'een-veilig-testwachtwoord';
  let server;
  let output;
  async function startServer() {
    output = '';
    server = spawn(process.execPath, ['server.js'], {
      cwd: require('node:path').join(__dirname, '..'),
      env: {
        ...process.env, APP_ORIGIN: origin, APP_BASE_PATH: basePath, IP: '127.0.0.1', PORT: String(port), TRUST_PROXY: '',
        SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_SECURE: 'false',
        SMTP_USER: 'test@example.test', SMTP_PASSWORD: 'test-password', SMTP_FROM: 'household@example.test'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    server.stdout.on('data', chunk => { output += chunk; });
    server.stderr.on('data', chunk => { output += chunk; });
    for (let i = 0; i < 100 && !output.includes('Server luistert'); i++) {
      if (server.exitCode !== null) throw new Error(output);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.match(output, /Server luistert/);
  }
  async function stopServer() {
    if (server && server.exitCode === null) {
      server.kill();
      await new Promise(resolve => server.once('exit', resolve));
    }
  }
  t.after(async () => {
    await stopServer();
    await pool.execute('DELETE FROM users WHERE email IN (?, ?, ?, ?, ?)', emails);
    await pool.end();
    await smtp.close();
  });
  await startServer();
  async function request(path, { method = 'GET', body, cookie } = {}) {
    const headers = {};
    if (method !== 'GET') headers.Origin = origin;
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + basePath + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, json: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  async function register(email) {
    assert.equal((await request('/api/register', { method: 'POST', body: { email, password } })).status, 201);
    const token = decodeQuotedPrintable(smtp.messages.at(-1)).match(/email-verification=([A-Za-z0-9_-]{43})/)?.[1];
    assert.ok(token);
    assert.equal((await request('/api/email-verifications/complete', { method: 'POST', body: { token } })).status, 200);
    return request('/api/login', { method: 'POST', body: { email, password } });
  }
  async function invite(cookie, email, role = 'parent', newAccount = false, memberId = null) {
    const created = await request('/api/invitations', { method: 'POST', cookie, body: { email, role, memberId } });
    assert.equal(created.status, 201);
    const accepted = await request('/api/invitations/accept', {
      method: 'POST', body: { token: created.json.token, ...(newAccount ? { password } : {}) }
    });
    assert.equal(accepted.status, 201);
    return accepted.cookie;
  }
  const owner = await register(emails[0]);
  const otherOwner = await register(emails[1]);
  const ownerHousehold = (await request('/api/household', { cookie: owner.cookie })).json;
  assert.equal(ownerHousehold.canDelete, true);
  const otherMember = await invite(owner.cookie, emails[1]);
  assert.equal((await request('/api/household', { cookie: otherMember })).json.canDelete, false);
  assert.equal((await request('/api/household-deletions', {
    method: 'POST', cookie: otherMember, body: { householdId: ownerHousehold.householdId, email: emails[1], password }
  })).status, 403);
  assert.equal((await request('/api/household-deletions', { method: 'POST' })).status, 401);
  assert.equal((await request('/api/account-deletions', {
    method: 'POST', cookie: owner.cookie, body: { email: emails[1] }
  })).status, 409);

  let account = await invite(owner.cookie, emails[4], 'child', true);
  const otherAccount = await invite(otherOwner.cookie, emails[4], 'child', false);
  let memberState = (await request('/api/state', { cookie: owner.cookie })).json;
  const childMember = memberState.data.members.find(member => member.email === emails[4]);
  assert.equal((await request('/api/household/members/remove', {
    method: 'POST', cookie: account, body: { memberId: childMember.id, revision: memberState.revision }
  })).status, 403);
  assert.equal((await request('/api/household/members/remove', {
    method: 'POST', cookie: owner.cookie, body: { memberId: childMember.id, revision: memberState.revision - 1 }
  })).status, 409);
  assert.equal((await request('/api/household/members/remove', {
    method: 'POST', cookie: owner.cookie, body: { memberId: childMember.id, revision: memberState.revision, password: 'wrong-password' }
  })).status, 401);
  assert.equal((await request('/api/household/members/remove', {
    method: 'POST', cookie: owner.cookie, body: { memberId: childMember.id, revision: memberState.revision, password }
  })).status, 200);
  assert.equal((await request('/api/state', { cookie: account })).status, 401);
  assert.equal((await request('/api/state', { cookie: otherAccount })).status, 200);
  assert.equal((await request('/api/household', { cookie: owner.cookie })).json.members.some(member => member.email === emails[4]), false);
  assert.equal((await request('/api/state', { cookie: otherOwner.cookie })).json.data.members.some(member => member.email === emails[4]), true);
  account = await invite(owner.cookie, emails[4], 'child', false);

  const onlyAccount = await invite(owner.cookie, emails[3], 'child', true);
  memberState = (await request('/api/state', { cookie: owner.cookie })).json;
  const onlyMember = memberState.data.members.find(member => member.email === emails[3]);
  assert.equal((await request('/api/household/members/remove', {
    method: 'POST', cookie: owner.cookie, body: { memberId: onlyMember.id, revision: memberState.revision, password }
  })).status, 200);
  assert.equal((await request('/api/state', { cookie: onlyAccount })).status, 401);
  assert.equal((await pool.execute('SELECT id FROM users WHERE email = ?', [emails[3]]))[0].length, 0);

  assert.equal((await request('/api/account-deletions/direct', {
    method: 'POST', cookie: owner.cookie, body: { email: emails[4], password: 'verkeerd-wachtwoord' }
  })).status, 401);
  const [targetRows] = await pool.execute('SELECT id FROM users WHERE email = ?', [emails[4]]);
  const targetId = targetRows[0].id;
  await pool.execute('UPDATE households JOIN household_memberships ON household_memberships.household_id = households.id SET notification_recipient_ids = ? WHERE household_memberships.user_id = ?', [JSON.stringify([String(targetId)]), targetId]);
  const [beforeAccountDeletion] = await pool.execute('SELECT households.id, households.revision FROM households JOIN household_memberships ON household_memberships.household_id = households.id WHERE household_memberships.user_id = ? ORDER BY households.id', [targetId]);
  assert.equal((await request('/api/account-deletions', {
    method: 'POST', body: { email: emails[4] }
  })).status, 401);
  assert.equal((await request('/api/account-deletions', {
    method: 'POST', cookie: owner.cookie, body: { email: emails[0] }
  })).status, 400);
  assert.equal((await request('/api/account-deletions', {
    method: 'POST', cookie: owner.cookie, body: { email: emails[3] }
  })).status, 404);
  assert.equal((await request('/api/account-deletions', {
    method: 'POST', cookie: account, body: { email: emails[0] }
  })).status, 403);
  assert.equal((await request('/api/household', { cookie: owner.cookie })).json.members.find(member => member.email === emails[4]).canDeleteAccount, true);
  smtp.rejectNextMessage();
  assert.equal((await request('/api/account-deletions', {
    method: 'POST', cookie: owner.cookie, body: { email: emails[4] }
  })).status, 502);
  assert.equal((await request('/api/account-deletions', {
    method: 'POST', cookie: owner.cookie, body: { email: emails[4] }
  })).status, 202);
  const accountMail = decodeQuotedPrintable(smtp.messages.at(-1));
  assert.ok(accountMail.includes(`To: ${emails[0]}`));
  const accountToken = accountMail.match(/account-verwijderen=([A-Za-z0-9_-]{43})/)?.[1];
  assert.ok(accountToken);
  assert.equal((await request(`/api/account-deletions/${accountToken}`)).json.targetEmail, emails[4]);
  assert.equal((await request('/api/account-deletions/complete', {
    method: 'POST', body: { token: accountToken, password: 'verkeerd-wachtwoord' }
  })).status, 401);
  await pool.execute("UPDATE household_memberships JOIN users ON users.id = household_memberships.user_id SET household_memberships.role = 'child' WHERE users.email = ?", [emails[0]]);
  assert.equal((await request('/api/account-deletions/complete', {
    method: 'POST', body: { token: accountToken, password }
  })).status, 409);
  await pool.execute("UPDATE household_memberships JOIN users ON users.id = household_memberships.user_id SET household_memberships.role = 'owner' WHERE users.email = ?", [emails[0]]);
  await pool.execute('UPDATE households JOIN users AS owner ON owner.id = households.owner_user_id JOIN users AS target ON target.email = ? SET households.owner_user_id = target.id WHERE owner.email = ?', [emails[4], emails[1]]);
  assert.equal((await request('/api/account-deletions/complete', {
    method: 'POST', body: { token: accountToken, password }
  })).status, 409);
  await pool.execute('UPDATE households JOIN users AS owner ON owner.email = ? JOIN users AS target ON target.id = households.owner_user_id SET households.owner_user_id = owner.id WHERE target.email = ?', [emails[1], emails[4]]);
  const mailCountBeforeDirectDeletion = smtp.messages.length;
  assert.equal((await request('/api/account-deletions/direct', {
    method: 'POST', cookie: owner.cookie, body: { email: emails[4], password }
  })).status, 200);
  assert.equal(smtp.messages.length, mailCountBeforeDirectDeletion);
  assert.equal((await request('/api/state', { cookie: account })).status, 401);
  assert.equal((await request(`/api/account-deletions/${accountToken}`)).status, 404);
  assert.equal((await request('/api/state', { cookie: owner.cookie })).json.data.members.some(member => member.email === emails[4]), false);
  assert.equal((await request('/api/state', { cookie: otherOwner.cookie })).json.data.members.some(member => member.email === emails[4]), false);
  for (const household of beforeAccountDeletion) {
    const [rows] = await pool.execute('SELECT revision, notification_recipient_ids FROM households WHERE id = ?', [household.id]);
    assert.equal(Number(rows[0].revision), Number(household.revision) + 1);
    assert.deepEqual(JSON.parse(rows[0].notification_recipient_ids), []);
  }
  await stopServer();
  await startServer();

  assert.equal((await request('/api/household-deletions', {
    method: 'POST', cookie: owner.cookie, body: { householdId: ownerHousehold.householdId, email: emails[1], password }
  })).status, 401);
  assert.equal((await request('/api/household-deletions', {
    method: 'POST', cookie: owner.cookie, body: { householdId: ownerHousehold.householdId, email: emails[0], password: 'verkeerd-wachtwoord' }
  })).status, 401);
  assert.equal((await request('/api/household-deletions', {
    method: 'POST', cookie: owner.cookie, body: { householdId: ownerHousehold.householdId, email: emails[0] }
  })).status, 400);
  assert.equal((await request('/api/household-deletions', {
    method: 'POST', cookie: owner.cookie, body: { householdId: '999999999', email: emails[0], password }
  })).status, 409);
  assert.equal((await request('/api/state', { cookie: owner.cookie })).status, 200);
  const child = await invite(owner.cookie, emails[2], 'child', true);
  const pending = await request('/api/invitations', {
    method: 'POST', cookie: owner.cookie, body: { email: emails[3], role: 'parent' }
  });
  assert.equal(pending.status, 201);
  const [before] = await pool.execute('SELECT id FROM users WHERE email = ?', [emails[0]]);
  const mailCount = smtp.messages.length;
  const deleted = await request('/api/household-deletions', {
    method: 'POST', cookie: owner.cookie, body: { householdId: ownerHousehold.householdId, email: emails[0].toUpperCase(), password }
  });
  assert.equal(deleted.status, 200);
  assert.equal(smtp.messages.length, mailCount);
  assert.equal(deleted.json.ownerAccountDeleted, true);
  assert.equal((await request('/api/state', { cookie: owner.cookie })).status, 401);
  assert.equal((await request('/api/state', { cookie: child })).status, 401);
  assert.equal((await request('/api/state', { cookie: otherOwner.cookie })).status, 200);
  assert.equal((await request(`/api/invitations/${pending.json.token}`)).status, 404);
  assert.equal((await request('/api/household-deletions', {
    method: 'POST', cookie: owner.cookie, body: { householdId: ownerHousehold.householdId, email: emails[0], password }
  })).status, 401);
  const [remaining] = await pool.execute('SELECT email FROM users WHERE email IN (?, ?, ?) ORDER BY email', emails.slice(0, 3));
  assert.deepEqual(remaining.map(user => user.email), [emails[1]]);
  await stopServer();
  await startServer();
  const survivor = await request('/api/login', { method: 'POST', body: { email: emails[1], password } });
  assert.equal(survivor.status, 200);
  assert.equal((await request('/api/state', { cookie: survivor.cookie })).status, 200);
  assert.equal((await request('/api/login', { method: 'POST', body: { email: emails[0], password } })).status, 401);
  const newOwner = await register(emails[0]);
  assert.equal(newOwner.status, 200);
  const [after] = await pool.execute('SELECT id FROM users WHERE email = ?', [emails[0]]);
  assert.notEqual(after[0].id, before[0].id);
  const newState = await request('/api/state', { cookie: newOwner.cookie });
  assert.equal(newState.status, 200);
  assert.equal(newState.json.revision, 1);
  assert.equal(newState.json.data.members.some(member => member.email === emails[2]), false);
  await invite(survivor.cookie, emails[0]);
  await pool.execute('UPDATE users SET data = ? WHERE email = ?', [JSON.stringify({ privateLegacyData: 'verwijderen' }), emails[0]]);
  const newHousehold = (await request('/api/household', { cookie: newOwner.cookie })).json;
  const secondDeletion = await request('/api/household-deletions', {
    method: 'POST', cookie: newOwner.cookie, body: { householdId: newHousehold.householdId, email: emails[0], password }
  });
  assert.equal(secondDeletion.status, 200);
  assert.equal(secondDeletion.json.ownerAccountDeleted, false);
  const [retained] = await pool.execute('SELECT data, household_id FROM users WHERE email = ?', [emails[0]]);
  assert.equal(retained.length, 1);
  assert.equal(JSON.parse(retained[0].data).privateLegacyData, undefined);
  await stopServer();
  await startServer();
  const retainedLogin = await request('/api/login', { method: 'POST', body: { email: emails[0], password } });
  assert.equal(retainedLogin.status, 200);
  assert.equal((await request('/api/state', { cookie: retainedLogin.cookie })).status, 200);
});

test(`accounts en opslag op ${basePath || '/'}`, { skip: !configured, timeout: 30000 }, async t => {
  const port = Number(process.env.TEST_PORT || 19877) + (basePath ? 1 : 0);
  const origin = `http://127.0.0.1:${port}`;
  const smtp = await startSmtpTestServer();
  const server = spawn(process.execPath, ['server.js'], {
    cwd: require('node:path').join(__dirname, '..'),
    env: {
      ...process.env, APP_ORIGIN: origin, APP_BASE_PATH: basePath, IP: '127.0.0.1', PORT: String(port), TRUST_PROXY: '',
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_SECURE: 'false',
      SMTP_USER: 'test@example.test', SMTP_PASSWORD: 'test-password', SMTP_FROM: 'household@example.test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  server.stdout.on('data', chunk => { output += chunk; });
  server.stderr.on('data', chunk => { output += chunk; });
  const pool = mysql.createPool({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306),
    socketPath: process.env.DB_SOCKET || undefined,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME
  });
  const emails = Array.from({ length: 5 }, () => `${randomUUID()}@example.test`);
  t.after(async () => {
    await pool.execute('DELETE FROM users WHERE email IN (?, ?, ?, ?, ?)', emails);
    await pool.end();
    server.kill();
    if (server.exitCode === null) await new Promise(resolve => server.once('exit', resolve));
    await smtp.close();
  });
  for (let i = 0; i < 100 && !output.includes('Server luistert'); i++) {
    if (server.exitCode !== null) throw new Error(output);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.match(output, /Server luistert/);

  async function request(path, { method = 'GET', body, cookie, requestOrigin = origin } = {}) {
    const headers = {};
    if (method !== 'GET') headers.Origin = requestOrigin;
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + basePath + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = await response.json();
    return { status: response.status, json, cookie: response.headers.get('set-cookie')?.split(';')[0], headers: response.headers };
  }

  assert.equal((await request('/api/state')).status, 401);
  assert.equal((await request('/api/preferences')).status, 401);
  assert.equal((await request('/api/register', { method: 'POST', requestOrigin: 'https://evil.example', body: {} })).status, 403);
  assert.equal((await request('/api/register', { method: 'POST', body: { email: emails[0], password: 'kort' } })).status, 400);
  const credentials = { email: emails[0], password: 'een-veilig-testwachtwoord' };
  const firstRegistration = await request('/api/register', { method: 'POST', body: credentials });
  assert.equal(firstRegistration.status, 201);
  assert.deepEqual(firstRegistration.json, { email: emails[0], verificationRequired: true });
  assert.equal(firstRegistration.cookie, undefined);
  assert.equal((await request('/api/login', { method: 'POST', body: credentials })).status, 403);
  assert.match(smtp.messages[0], new RegExp(`To: ${emails[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'));
  const invalidatedVerificationToken = decodeQuotedPrintable(smtp.messages[0]).match(/email-verification=([A-Za-z0-9_-]{43})/)?.[1];
  assert.ok(invalidatedVerificationToken, 'registration email contains an email verification URL');
  assert.equal((await request('/api/email-verifications/resend', {
    method: 'POST', body: { email: emails[0] }
  })).status, 202);
  assert.match(smtp.messages[1], new RegExp(`To: ${emails[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'));
  const firstVerificationToken = decodeQuotedPrintable(smtp.messages[1]).match(/email-verification=([A-Za-z0-9_-]{43})/)?.[1];
  assert.ok(firstVerificationToken);
  assert.equal((await request('/api/email-verifications/complete', {
    method: 'POST', body: { token: invalidatedVerificationToken }
  })).status, 404);
  assert.equal((await request('/api/email-verifications/complete', {
    method: 'POST', body: { token: firstVerificationToken }
  })).status, 200);
  assert.equal((await request('/api/email-verifications/complete', {
    method: 'POST', body: { token: firstVerificationToken }
  })).status, 404);
  const first = await request('/api/login', { method: 'POST', body: credentials });
  assert.equal(first.status, 200);
  assert.match(first.headers.get('set-cookie'), /HttpOnly/);
  assert.match(first.headers.get('set-cookie'), /SameSite=Strict/);
  assert.ok(first.headers.get('set-cookie').includes(`Path=${basePath || '/'}`));
  assert.equal((await request('/api/register', { method: 'POST', body: credentials })).status, 409);
  assert.equal((await request('/api/login', { method: 'POST', body: { ...credentials, password: 'een-fout-wachtwoord' } })).status, 401);
  const secondRegistration = await request('/api/register', { method: 'POST', body: { email: emails[1], password: credentials.password } });
  assert.equal(secondRegistration.status, 201);
  const secondVerificationToken = decodeQuotedPrintable(smtp.messages[2]).match(/email-verification=([A-Za-z0-9_-]{43})/)?.[1];
  assert.ok(secondVerificationToken);
  assert.equal((await request('/api/email-verifications/complete', {
    method: 'POST', body: { token: secondVerificationToken }
  })).status, 200);
  const second = await request('/api/login', { method: 'POST', body: { email: emails[1], password: credentials.password } });
  assert.equal(second.status, 200);
  const defaultPreferences = {
    colorPalette: 'forest', textSize: 'normal', largeText: false,
    notificationImportant: true, notificationRegular: false, notificationLateTasks: false,
    notificationImportantNotes: true
  };
  assert.deepEqual((await request('/api/preferences', { cookie: first.cookie })).json, defaultPreferences);
  assert.deepEqual((await request('/api/preferences', { cookie: second.cookie })).json, defaultPreferences);
  const initialHousehold = await request('/api/state', { cookie: first.cookie });
  assert.equal((await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie, body: { colorPalette: 'not-a-palette' }
  })).status, 400);
  assert.equal((await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie, body: { colorPalette: 'forest', largeText: 'true' }
  })).status, 400);
  assert.equal((await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie, body: { colorPalette: 'forest', textSize: 'giant' }
  })).status, 400);
  assert.equal((await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie, body: { colorPalette: 'forest', notificationImportant: 'true' }
  })).status, 400);
  assert.equal((await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie, body: { colorPalette: 'forest', notificationImportantNotes: 'true' }
  })).status, 400);
  const firstPalette = await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie, body: { colorPalette: 'ocean', textSize: 'large' }
  });
  assert.equal(firstPalette.status, 200);
  assert.deepEqual(firstPalette.json, {
    colorPalette: 'ocean', textSize: 'large', largeText: true,
    notificationImportant: true, notificationRegular: false, notificationLateTasks: false,
    notificationImportantNotes: true
  });
  assert.deepEqual((await request('/api/preferences', { cookie: first.cookie })).json, firstPalette.json);
  assert.deepEqual((await request('/api/preferences', { cookie: second.cookie })).json, defaultPreferences);
  const largerTextUpdate = await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie, body: { colorPalette: 'ocean', textSize: 'larger' }
  });
  assert.deepEqual(largerTextUpdate.json, {
    colorPalette: 'ocean', textSize: 'larger', largeText: true,
    notificationImportant: true, notificationRegular: false, notificationLateTasks: false,
    notificationImportantNotes: true
  });
  const paletteOnlyUpdate = await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie, body: { colorPalette: 'lavender' }
  });
  assert.deepEqual(paletteOnlyUpdate.json, {
    colorPalette: 'lavender', textSize: 'larger', largeText: true,
    notificationImportant: true, notificationRegular: false, notificationLateTasks: false,
    notificationImportantNotes: true
  });
  const importantNotePreferenceDisabled = await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie,
    body: { colorPalette: 'lavender', notificationImportantNotes: false }
  });
  assert.equal(importantNotePreferenceDisabled.json.notificationImportantNotes, false);
  assert.equal((await request('/api/preferences', { cookie: first.cookie })).json.notificationImportantNotes, false);
  const importantNotePreferenceEnabled = await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie,
    body: { colorPalette: 'lavender', notificationImportantNotes: true }
  });
  assert.equal(importantNotePreferenceEnabled.json.notificationImportantNotes, true);
  const lateTaskPreference = await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie, body: { colorPalette: 'lavender', notificationLateTasks: true }
  });
  assert.equal(lateTaskPreference.json.notificationLateTasks, true);
  assert.equal((await request('/api/state', { cookie: first.cookie })).json.revision, initialHousehold.json.revision);
  const state = await request('/api/state', { cookie: first.cookie });
  assert.equal(state.status, 200);
  assert.equal(state.json.data.members.length, 1);
  const ownerLinked = structuredClone(state.json.data);
  ownerLinked.members[0].email = emails[0];
  ownerLinked.members.push(
    { id: 'member-2', name: 'Papa', birthDate: null },
    { id: 'member-3', name: 'Kind', birthDate: null }
  );
  assert.equal((await request('/api/state', {
    method: 'PUT', cookie: first.cookie, body: { data: ownerLinked, revision: state.json.revision }
  })).status, 200);
  const ownerLinkedState = await request('/api/state', { cookie: first.cookie });
  const ownerRemoved = structuredClone(ownerLinkedState.json.data);
  ownerRemoved.members = ownerRemoved.members.filter(member => member.id !== ownerLinked.members[0].id);
  assert.equal((await request('/api/state', {
    method: 'PUT', cookie: first.cookie, body: { data: ownerRemoved, revision: ownerLinkedState.json.revision }
  })).status, 403);
  state.json.revision = ownerLinkedState.json.revision;
  state.json.data = ownerLinkedState.json.data;
  const invalidCustomization = structuredClone(state.json.data);
  invalidCustomization.customization = { ...invalidCustomization.customization, websiteTitle: '' };
  assert.equal((await request('/api/state', {
    method: 'PUT', cookie: first.cookie, body: { data: invalidCustomization, revision: state.json.revision }
  })).status, 400);
  const invalidAdultSpeechSetting = structuredClone(state.json.data);
  invalidAdultSpeechSetting.customization.speakButtonsForAdults = 'true';
  assert.equal((await request('/api/state', {
    method: 'PUT', cookie: first.cookie, body: { data: invalidAdultSpeechSetting, revision: state.json.revision }
  })).status, 400);
  const invalidNotes = structuredClone(state.json.data);
  invalidNotes.notes = [{ id: 'invalid-note', title: '', description: 'Beschrijving', author: 'Gebruiker', archived: false }];
  assert.equal((await request('/api/state', {
    method: 'PUT', cookie: first.cookie, body: { data: invalidNotes, revision: state.json.revision }
  })).status, 400);
  const invalidNoteImportance = structuredClone(state.json.data);
  invalidNoteImportance.notes = [{ id: 'invalid-note', title: 'Titel', description: 'Beschrijving', author: 'Gebruiker', archived: false, important: 'true' }];
  assert.equal((await request('/api/state', {
    method: 'PUT', cookie: first.cookie, body: { data: invalidNoteImportance, revision: state.json.revision }
  })).status, 400);
  const invalidAppointment = structuredClone(state.json.data);
  invalidAppointment.appointments = [{ id: 'a1', title: 'Afspraak', memberId: 'unknown', allDay: true,
    startDate: '2026-11-18', endDate: '2026-11-18', startTime: '', endTime: '' }];
  assert.equal((await request('/api/state', {
    method: 'PUT', cookie: first.cookie, body: { data: invalidAppointment, revision: state.json.revision }
  })).status, 400);
  assert.equal((await request('/api/invitations', {
    method: 'POST', cookie: first.cookie, body: { email: emails[2], role: 'parent', memberId: 'not-a-family-member' }
  })).status, 400);
  const changed = structuredClone(state.json.data);
  changed.customization.websiteTitle = 'De familie test';
  changed.customization.brandSubtitle = 'SAMEN STERK';
  changed.customization.speakButtonsForAdults = true;
  changed.tasks[0].important = true;
  const completedAt = new Date().toISOString().slice(0, 10);
  const dueDate = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  changed.completed[`${changed.tasks[0].id}|${dueDate}`] = {
    completedAt,
    completedByUserId: 'spoofed-user'
  };
  const spoofedCompletionActor = structuredClone(changed);
  spoofedCompletionActor.completed[`${changed.tasks[0].id}|${dueDate}`].completedByMemberId = 'spoofed-member';
  assert.equal((await request('/api/state', {
    method: 'PUT', cookie: first.cookie, body: { data: spoofedCompletionActor, revision: state.json.revision }
  })).status, 400);
  changed.groceries.push({ id: 'test', name: 'Melk', done: false, urgent: false });
  changed.appointments.push({ id: 'a1', title: 'Afspraak', memberIds: ['member-1', 'member-2'], allDay: true,
    startDate: '2026-11-18', endDate: '2026-11-18', startTime: '', endTime: '',
    recurrence: { frequency: 'biweekly', until: '', exceptions: { '2026-12-02': null } } });
  changed.notes = [
    { id: 'note-test', title: 'Testnotitie', description: 'Een beschrijving', author: 'Niet vertrouwen', archived: false, important: true },
    { id: 'note-default', title: 'Standaardnotitie', description: 'Niet belangrijk', author: 'Niet vertrouwen', archived: false }
  ];
  const messagesBeforeLateTask = smtp.messages.length;
  const saved = await request('/api/state', { method: 'PUT', cookie: first.cookie, body: { data: changed, revision: state.json.revision } });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.notificationWarning, false);
  assert.equal(smtp.messages.length, messagesBeforeLateTask + 2);
  const initialNotifications = smtp.messages.slice(messagesBeforeLateTask).map(decodeQuotedPrintable);
  assert.ok(initialNotifications.some(message =>
    message.includes(`To: ${emails[0]}`) && message.includes(changed.tasks[0].title)));
  assert.ok(initialNotifications.some(message =>
    message.includes(`To: ${emails[0]}`) && message.includes('Testnotitie')));
  const lateTaskPreferenceDisabled = await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie, body: { colorPalette: 'lavender', notificationLateTasks: false }
  });
  assert.equal(lateTaskPreferenceDisabled.json.notificationLateTasks, false);
  assert.deepEqual(saved.json.data, (await request('/api/state', { cookie: first.cookie })).json.data);
  assert.equal(saved.json.revision, state.json.revision + 1);
  assert.deepEqual(saved.json.data.appointments, changed.appointments);
  assert.equal((await request('/api/state', { method: 'PUT', cookie: first.cookie, body: { data: changed, revision: state.json.revision } })).status, 409);
  assert.deepEqual((await request('/api/state', { cookie: first.cookie })).json.data.groceries, changed.groceries);
  assert.equal((await request('/api/state', { cookie: first.cookie })).json.data.customization.websiteTitle, 'De familie test');
  assert.equal((await request('/api/state', { cookie: first.cookie })).json.data.customization.brandSubtitle, 'SAMEN STERK');
  assert.equal((await request('/api/state', { cookie: first.cookie })).json.data.tasks[0].important, true);
  const savedCompletion = (await request('/api/state', { cookie: first.cookie })).json.data.completed[
    `${changed.tasks[0].id}|${dueDate}`
  ];
  assert.equal(savedCompletion.completedAt, completedAt);
  const householdMembers = (await request('/api/household', { cookie: first.cookie })).json.members;
  assert.equal(String(savedCompletion.completedByUserId), String(householdMembers.find(member => member.email === emails[0]).id));
  assert.equal((await request('/api/state', { cookie: first.cookie })).json.data.notes[0].author, 'Ouder 1');
  assert.equal((await request('/api/state', { cookie: first.cookie })).json.data.notes[0].important, true);
  assert.equal((await request('/api/state', { cookie: first.cookie })).json.data.notes[1].important, false);
  const beforeEmailNote = await request('/api/state', { cookie: first.cookie });
  const createEmailNoteData = structuredClone(beforeEmailNote.json.data);
  createEmailNoteData.notes.push({
    id: 'email-note', title: 'E-mailnotitie', description: 'Bericht bij aanmaken', author: 'Gebruiker',
    archived: false
  });
  const messagesBeforeEmailNote = smtp.messages.length;
  const createdEmailNote = await request('/api/state', {
    method: 'PUT', cookie: first.cookie, body: { data: createEmailNoteData, revision: beforeEmailNote.json.revision }
  });
  assert.equal(createdEmailNote.status, 200);
  assert.equal(smtp.messages.length, messagesBeforeEmailNote);
  assert.equal(Object.hasOwn(createdEmailNote.json.data.notes.find(note => note.id === 'email-note'), 'emailNotifications'), false);
  const updateEmailNoteData = structuredClone(createdEmailNote.json.data);
  const noteToMakeImportant = updateEmailNoteData.notes.find(note => note.id === 'email-note');
  noteToMakeImportant.description = 'Bericht bij belangrijk maken';
  noteToMakeImportant.important = true;
  const messagesBeforeEmailNoteUpdate = smtp.messages.length;
  const updatedEmailNote = await request('/api/state', {
    method: 'PUT', cookie: first.cookie,
    body: { data: updateEmailNoteData, revision: createdEmailNote.json.revision }
  });
  assert.equal(updatedEmailNote.status, 200);
  assert.equal(smtp.messages.length, messagesBeforeEmailNoteUpdate + 1);
  assert.match(decodeQuotedPrintable(smtp.messages.at(-1)), /Subject: Notitie bijgewerkt: E-mailnotitie/);
  assert.match(decodeQuotedPrintable(smtp.messages.at(-1)), /Bericht bij belangrijk maken/);
  const updateImportantNoteData = structuredClone(updatedEmailNote.json.data);
  updateImportantNoteData.notes.find(note => note.id === 'email-note').description = 'Bericht bij wijzigen';
  const messagesBeforeImportantNoteUpdate = smtp.messages.length;
  const updatedImportantNote = await request('/api/state', {
    method: 'PUT', cookie: first.cookie,
    body: { data: updateImportantNoteData, revision: updatedEmailNote.json.revision }
  });
  assert.equal(updatedImportantNote.status, 200);
  assert.equal(smtp.messages.length, messagesBeforeImportantNoteUpdate + 1);
  assert.match(decodeQuotedPrintable(smtp.messages.at(-1)), /Bericht bij wijzigen/);
  await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie,
    body: { colorPalette: 'lavender', notificationImportantNotes: false }
  });
  const updateWithNotesDisabled = structuredClone(updatedImportantNote.json.data);
  updateWithNotesDisabled.notes.find(note => note.id === 'email-note').description = 'Niet mailen';
  const messagesBeforeNotesDisabled = smtp.messages.length;
  const updatedWithNotesDisabled = await request('/api/state', {
    method: 'PUT', cookie: first.cookie,
    body: { data: updateWithNotesDisabled, revision: updatedImportantNote.json.revision }
  });
  assert.equal(updatedWithNotesDisabled.status, 200);
  assert.equal(smtp.messages.length, messagesBeforeNotesDisabled);
  await request('/api/preferences', {
    method: 'PUT', cookie: first.cookie,
    body: { colorPalette: 'lavender', notificationImportantNotes: true }
  });
  const archiveEmailNoteData = structuredClone(updatedWithNotesDisabled.json.data);
  const emailNoteToArchive = archiveEmailNoteData.notes.find(note => note.id === 'email-note');
  emailNoteToArchive.archived = true;
  emailNoteToArchive.description = 'Gewijzigd in het archief';
  const messagesBeforeArchivingEmailNote = smtp.messages.length;
  const archivedEmailNote = await request('/api/state', {
    method: 'PUT', cookie: first.cookie,
    body: { data: archiveEmailNoteData, revision: updatedWithNotesDisabled.json.revision }
  });
  assert.equal(archivedEmailNote.status, 200);
  assert.equal(smtp.messages.length, messagesBeforeArchivingEmailNote);
  assert.equal(Object.hasOwn(archivedEmailNote.json.data.notes.find(note => note.id === 'email-note'), 'emailNotifications'), false);
  assert.deepEqual((await request('/api/state', { cookie: second.cookie })).json.data.groceries, []);
  const invitation = await request('/api/invitations', {
    method: 'POST', cookie: first.cookie, body: { email: emails[2], role: 'parent', memberId: 'member-3' }
  });
  assert.equal(invitation.status, 201);
  assert.equal(invitation.json.emailSent, true);
  const invitationMessage = smtp.messages.at(-1);
  assert.match(invitationMessage, new RegExp(`To: ${emails[2].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'));
  const emailedInvitationUrl = decodeQuotedPrintable(invitationMessage).match(/https?:\/\/[^\s<>]+\/\?uitnodiging=[A-Za-z0-9_-]{43}/)?.[0];
  assert.equal(emailedInvitationUrl, `${origin}${basePath}/?uitnodiging=${invitation.json.token}`);
  assert.equal((await request('/api/invitations', {
    method: 'POST', cookie: first.cookie, body: { email: emails[2], role: 'parent', memberId: 'member-3' }
  })).status, 409);
  const inviteInfo = await request(`/api/invitations/${invitation.json.token}`);
  assert.equal(inviteInfo.status, 200);
  assert.equal(inviteInfo.json.email, emails[2]);
  const invited = await request('/api/invitations/accept', {
    method: 'POST', body: { token: invitation.json.token, password: credentials.password }
  });
  assert.equal(invited.status, 201);
  assert.equal((await request('/api/preferences', { cookie: invited.cookie })).json.colorPalette, 'forest');
  let invitedState = await request('/api/state', { cookie: invited.cookie });
  assert.deepEqual(invitedState.json.data.groceries, changed.groceries);
  assert.equal(invitedState.json.data.members.find(member => member.id === 'member-3').email, emails[2]);
  assert.equal((await request('/api/invitations', {
    method: 'POST', cookie: invited.cookie, body: { email: emails[4], role: 'parent' }
  })).status, 403);
  assert.equal((await request(`/api/invitations/${invitation.json.token}`)).status, 404);
  const family = await request('/api/household', { cookie: invited.cookie });
  assert.equal(family.status, 200);
  assert.equal(family.json.members.length, 2);
  assert.deepEqual(family.json.members.map(member => member.role).sort(), ['owner', 'parent']);
  const childInvitation = await request('/api/invitations', {
    method: 'POST', cookie: first.cookie, body: { email: emails[3], role: 'child', memberId: null }
  });
  assert.equal(childInvitation.status, 201);
  assert.equal(childInvitation.json.emailSent, true);
  assert.match(smtp.messages.at(-1), new RegExp(`To: ${emails[3].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'));
  assert.ok(decodeQuotedPrintable(smtp.messages.at(-1)).includes(`?uitnodiging=${childInvitation.json.token}`));
  const childAccount = await request('/api/invitations/accept', {
    method: 'POST', body: { token: childInvitation.json.token, password: credentials.password }
  });
  assert.equal(childAccount.status, 201);
  const childFamily = await request('/api/household', { cookie: childAccount.cookie });
  assert.equal(childFamily.json.canInvite, false);
  const parentAccounts = childFamily.json.members.filter(member => member.role !== 'child');
  assert.deepEqual(childFamily.json.notificationRecipients, parentAccounts.map(member => String(member.id)));
  assert.equal((await request('/api/household/notification-recipients', {
    method: 'PUT',
    cookie: first.cookie,
    body: { userIds: ['99999999999999999999'] }
  })).status, 400);
  assert.equal((await request('/api/household/notification-recipients', {
    method: 'PUT',
    cookie: childAccount.cookie,
    body: { userIds: parentAccounts.map(member => String(member.id)) }
  })).status, 403);
  const childState = await request('/api/state', { cookie: childAccount.cookie });
  assert.equal(childState.json.role, 'child');
  assert.equal((await request('/api/preferences', {
    method: 'PUT', cookie: childAccount.cookie, body: { colorPalette: 'ocean' }
  })).status, 200);
  assert.equal((await request('/api/preferences', {
    method: 'PUT', cookie: childAccount.cookie, body: { colorPalette: 'ocean', notificationLateTasks: true }
  })).status, 400);
  for (const change of [
    data => { data.tasks[0].title = 'Anders'; },
    data => { data.members[0].name = 'Anders'; },
    data => { data.groceries = []; },
    data => { data.mealIdeas = []; },
    data => { data.notes = []; },
    data => { data.customization.websiteTitle = 'Anders'; }
  ]) {
    const data = structuredClone(childState.json.data);
    change(data);
    assert.equal((await request('/api/state', {
      method: 'PUT', cookie: childAccount.cookie, body: { data, revision: childState.json.revision }
    })).status, 403);
  }
  const childChanges = structuredClone(childState.json.data);
  childChanges.completed[`${childChanges.tasks[0].id}|2026-11-16`] = true;
  childChanges.groceries[0].done = true;
  childChanges.groceries.push(
    { id: 'child-grocery', name: 'Brood', done: false, urgent: false },
    { id: 'child-important-grocery', name: 'Koffie', done: false, urgent: true }
  );
  childChanges.mealIdeas[0].wishedBy.push(childChanges.members[0].id);
  childChanges.mealIdeas.push({ id: 'child-meal', name: 'Soep', wishedBy: [] });
  childChanges.notes.push({ id: 'child-note', title: 'Hallo', description: 'Bericht', author: 'Kind', archived: false });
  const messagesBeforeGroceries = smtp.messages.length;
  const childSaved = await request('/api/state', {
    method: 'PUT', cookie: childAccount.cookie, body: { data: childChanges, revision: childState.json.revision }
  });
  assert.equal(childSaved.status, 200);
  assert.equal(childSaved.json.notificationWarning, false);
  assert.equal(smtp.messages.length, messagesBeforeGroceries + 2);
  const groceryMessages = smtp.messages.slice(messagesBeforeGroceries).map(decodeQuotedPrintable);
  for (const recipient of [emails[0], emails[2]]) {
    assert.ok(groceryMessages.some(message => message.includes(`To: ${recipient}`)));
  }
  assert.ok(groceryMessages.every(message => !message.includes(`To: ${emails[3]}`)));
  assert.ok(groceryMessages.every(message => message.includes('Koffie')));
  assert.ok(groceryMessages.every(message => message.includes('Andere boodschappen die nog niet zijn afgevinkt')));
  assert.ok(groceryMessages.every(message => message.includes('Brood')));
  assert.ok(groceryMessages.every(message => message.includes('Melk')));
  const stateAfterChildSave = (await request('/api/state', { cookie: childAccount.cookie })).json.data;
  const completedImportantGrocery = structuredClone(stateAfterChildSave);
  completedImportantGrocery.groceries.find(item => item.id === 'child-important-grocery').done = true;
  const messagesBeforeCompletingGrocery = smtp.messages.length;
  const completedGrocerySave = await request('/api/state', {
    method: 'PUT',
    cookie: childAccount.cookie,
    body: { data: completedImportantGrocery, revision: childSaved.json.revision }
  });
  assert.equal(completedGrocerySave.status, 200);
  assert.equal(smtp.messages.length, messagesBeforeCompletingGrocery);
  const restoredImportantGrocery = structuredClone(completedImportantGrocery);
  restoredImportantGrocery.groceries.find(item => item.id === 'child-important-grocery').done = false;
  const messagesBeforeRestoringGrocery = smtp.messages.length;
  const restoredGrocerySave = await request('/api/state', {
    method: 'PUT',
    cookie: childAccount.cookie,
    body: { data: restoredImportantGrocery, revision: completedGrocerySave.json.revision }
  });
  assert.equal(restoredGrocerySave.status, 200);
  assert.equal(smtp.messages.length, messagesBeforeRestoringGrocery + 2);
  const childUserId = childFamily.json.members.find(member => member.email === emails[3]).id;
  for (const item of [
    ...stateAfterChildSave.groceries.filter(item => item.id === 'child-grocery'),
    ...stateAfterChildSave.mealIdeas.filter(item => item.id === 'child-meal'),
    ...stateAfterChildSave.notes.filter(item => item.id === 'child-note')
  ]) {
    assert.match(item.createdAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(String(item.createdByUserId), String(childUserId));
  }
  assert.equal((await request('/api/state', {
    method: 'PUT', cookie: first.cookie, body: { data: childState.json.data, revision: childSaved.json.revision }
  })).status, 200);
  invitedState = await request('/api/state', { cookie: invited.cookie });
  assert.equal((await request('/api/password-resets', {
    method: 'POST', cookie: childAccount.cookie, body: { email: emails[0] }
  })).status, 403);
  const selfPasswordReset = await request('/api/password-resets', {
    method: 'POST', cookie: first.cookie, body: { email: emails[0] }
  });
  assert.equal(selfPasswordReset.status, 202);
  assert.match(smtp.messages.at(-1), new RegExp(`To: ${emails[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'));
  const passwordReset = await request('/api/password-resets', {
    method: 'POST', cookie: first.cookie, body: { email: emails[3] }
  });
  assert.equal(passwordReset.status, 202);
  assert.deepEqual(passwordReset.json, { sent: true });
  assert.match(smtp.messages.at(-1), new RegExp(`To: ${emails[3].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'));
  const resetToken = decodeQuotedPrintable(smtp.messages.at(-1)).match(/wachtwoord-reset=([A-Za-z0-9_-]{43})/)?.[1];
  assert.ok(resetToken, 'resetmail contains a one-time reset URL');
  assert.equal((await request(`/api/password-resets/${resetToken}`)).json.email, emails[3]);
  const changedPassword = 'een-nieuw-veilig-testwachtwoord';
  assert.equal((await request('/api/password-resets/complete', {
    method: 'POST', body: { token: resetToken, password: changedPassword }
  })).status, 200);
  assert.equal((await request('/api/state', { cookie: childAccount.cookie })).status, 401);
  assert.equal((await request(`/api/password-resets/${resetToken}`)).status, 404);
  assert.equal((await request('/api/login', {
    method: 'POST', body: { email: emails[3], password: credentials.password }
  })).status, 401);
  assert.equal((await request('/api/login', {
    method: 'POST', body: { email: emails[3], password: changedPassword }
  })).status, 200);
  smtp.rejectNextMessage();
  const revoked = await request('/api/invitations', {
    method: 'POST', cookie: first.cookie, body: { email: emails[4], role: 'parent', memberId: null }
  });
  assert.equal(revoked.status, 201);
  assert.equal(revoked.json.emailSent, false);
  assert.equal((await request(`/api/invitations/${revoked.json.token}`)).json.email, emails[4]);
  const pending = await request('/api/household', { cookie: first.cookie });
  assert.equal(pending.json.invitations.length, 1);
  const beforeRevoke = (await request('/api/state', { cookie: first.cookie })).json;
  assert.equal((await request(`/api/invitations/${pending.json.invitations[0].id}`, {
    method: 'DELETE', cookie: first.cookie, body: { revision: beforeRevoke.revision, password: credentials.password }
  })).status, 200);
  assert.equal((await request(`/api/invitations/${revoked.json.token}`)).status, 404);
  invitedState = await request('/api/state', { cookie: invited.cookie });
  const invitedChanged = structuredClone(invitedState.json.data);
  invitedChanged.groceries.push({ id: 'guest-test', name: 'Brood', done: false, urgent: false });
  invitedChanged.notes[0].description = 'Aangepast door een ander gezinslid';
  const invitedSave = await request('/api/state', {
    method: 'PUT', cookie: invited.cookie, body: { data: invitedChanged, revision: invitedState.json.revision }
  });
  assert.equal(invitedSave.status, 200);
  const noteAfterEdit = (await request('/api/state', { cookie: first.cookie })).json.data.notes[0];
  assert.equal(noteAfterEdit.author, emails[0]);
  assert.equal(noteAfterEdit.important, true);
  assert.equal(noteAfterEdit.editedBy, invitedState.json.data.members.find(member => member.email === emails[2]).name);
  assert.deepEqual((await request('/api/state', { cookie: first.cookie })).json.data.groceries, invitedChanged.groceries);
  const login = await request('/api/login', { method: 'POST', body: credentials });
  assert.equal(login.status, 200);
  assert.deepEqual((await request('/api/preferences', { cookie: login.cookie })).json, {
    colorPalette: 'lavender', textSize: 'larger', largeText: true,
    notificationImportant: true, notificationRegular: false, notificationLateTasks: false,
    notificationImportantNotes: true
  });
  assert.deepEqual((await request('/api/state', { cookie: login.cookie })).json.data.groceries, invitedChanged.groceries);
  assert.equal((await request('/api/logout', { method: 'POST', cookie: login.cookie })).status, 200);
  assert.equal((await request('/api/state', { cookie: login.cookie })).status, 401);
  assert.equal((await fetch(origin + basePath + '/server.js')).status, 404);
  assert.equal((await fetch(origin + basePath + '/')).status, 200);
  assert.equal((await fetch(origin + basePath + '/app.js')).status, 200);
  assert.equal((await fetch(origin + basePath + '/style.css')).status, 200);
  if (basePath) {
    const redirect = await fetch(origin + basePath + '?test=1', { redirect: 'manual' });
    assert.equal(redirect.status, 308);
    assert.equal(redirect.headers.get('location'), `${basePath}/?test=1`);
    assert.equal((await fetch(origin + '/api/state')).status, 404);
  }
});
}
