'use strict';

const express = require('express');
const { rateLimit } = require('express-rate-limit');
const mysql = require('mysql2/promise');
const nodemailer = require('nodemailer');
const { randomBytes, randomUUID, scrypt: scryptCallback, timingSafeEqual, createHash } = require('node:crypto');
const { promisify, isDeepStrictEqual } = require('node:util');
const path = require('node:path');
const { SEED_MEMBERS, SEED_TASKS, SEED_MEAL_IDEAS, validAppointments, removeHouseholdMember } = require('./seed');
const { registerCreatedItems } = require('./creation-metadata');
const { childChangesAllowed } = require('./child-permissions');

const scrypt = promisify(scryptCallback);
const app = express();
const router = express.Router();
const required = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'APP_ORIGIN'];
for (const name of required) {
  if (!process.env[name]) throw new Error(`${name} moet ingesteld zijn.`);
}
const origin = new URL(process.env.APP_ORIGIN);
if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== process.env.APP_ORIGIN) {
  throw new Error('APP_ORIGIN moet een volledige origin zonder afsluitende slash zijn.');
}
const secureCookie = origin.protocol === 'https:';
if (!secureCookie && !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) {
  throw new Error('APP_ORIGIN moet HTTPS gebruiken, behalve lokaal.');
}
const basePath = process.env.APP_BASE_PATH || '';
if (basePath && !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(basePath)) {
  throw new Error('APP_BASE_PATH moet leeg zijn of een pad zoals /household zonder afsluitende slash.');
}
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY);
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  ...(process.env.DB_SOCKET ? { socketPath: process.env.DB_SOCKET } : {}),
  port: Number(process.env.DB_PORT || 3306),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  charset: 'utf8mb4',
  connectionLimit: 10,
  ...(process.env.DB_SSL === 'true' ? { ssl: { rejectUnauthorized: true } } : {})
});

app.disable('x-powered-by');
if (basePath) {
  app.get(basePath, (req, res, next) => {
    if (req.path !== basePath) return next();
    const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    res.redirect(308, `${basePath}/${query}`);
  });
}
app.use(basePath || '/', router);
app.use((req, res, next) => {
  res.status(404).send('Niet gevonden');
});
router.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    'Cache-Control': 'no-store'
  });
  next();
});
router.use('/api', (req, res, next) => {
  if (!['GET', 'HEAD'].includes(req.method) && req.get('origin') !== origin.origin) {
    return res.status(403).json({ error: 'Ongeldige herkomst van het verzoek.' });
  }
  next();
});
router.use('/api', express.json({ limit: '2mb', strict: true }));

const authLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Te veel aanmeldpogingen. Probeer het later opnieuw.' }
});
const hashToken = token => createHash('sha256').update(token).digest('hex');
const cookieName = basePath ? 'household_session' : 'session';
const cookieOptions = { httpOnly: true, secure: secureCookie, sameSite: 'strict', path: basePath || '/', maxAge: 7 * 24 * 60 * 60 * 1000 };
const emailValid = email => typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
let mailTransport;
function getMailTransport() {
  const requiredMailSettings = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM'];
  const missingSettings = requiredMailSettings.filter(name => !process.env[name]);
  if (missingSettings.length) throw new Error(`Ontbrekende SMTP-instellingen: ${missingSettings.join(', ')}`);
  const port = Number(process.env.SMTP_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      !['true', 'false'].includes(process.env.SMTP_SECURE) || !emailValid(process.env.SMTP_FROM)) {
    throw new Error('Ongeldige SMTP-instellingen: controleer SMTP_PORT, SMTP_SECURE en SMTP_FROM.');
  }
  if (!mailTransport) {
    mailTransport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE === 'true',
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD }
    });
  }
  return mailTransport;
}
async function sendEmailVerification(userId, email) {
  const mailer = getMailTransport();
  const token = randomBytes(32).toString('base64url');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      'UPDATE email_verifications SET used_at = UTC_TIMESTAMP() WHERE user_id = ? AND used_at IS NULL',
      [userId]
    );
    await connection.execute(
      'INSERT INTO email_verifications (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 24 HOUR))',
      [hashToken(token), userId]
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  const verificationUrl = new URL(basePath ? `${basePath}/` : '/', origin.origin);
  verificationUrl.searchParams.set('email-verification', token);
  try {
    await mailer.sendMail({
      from: process.env.SMTP_FROM,
      to: email,
      subject: 'Bevestig je e-mailadres voor Ons huishouden',
      text: `Bedankt voor het aanmaken van een account bij Ons huishouden.\n\nBevestig je e-mailadres binnen 24 uur via deze link:\n${verificationUrl}\n\nHeb je geen account aangemaakt? Dan kun je deze e-mail negeren.`,
      html: `<p>Bedankt voor het aanmaken van een account bij Ons huishouden.</p><p>Bevestig je e-mailadres binnen 24 uur via deze link:</p><p><a href="${verificationUrl}">E-mailadres bevestigen</a></p><p>Heb je geen account aangemaakt? Dan kun je deze e-mail negeren.</p>`
    });
  } catch (error) {
    try {
      await pool.execute(
        'UPDATE email_verifications SET used_at = UTC_TIMESTAMP() WHERE token_hash = ? AND used_at IS NULL',
        [hashToken(token)]
      );
    } catch (cleanupError) {
      console.error('Verificatielink ongeldig maken na mailfout mislukt:', cleanupError);
      throw new Error('Verificatiemail versturen is mislukt en de verificatielink kon niet veilig worden ingetrokken.', { cause: error });
    }
    throw error;
  }
}
function escapeEmailHtml(value) {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}
async function sendHouseholdNotifications(householdId, importantItems, regularItems, lateTaskCompletions, openGroceries) {
  if (!importantItems.length && !regularItems.length && !lateTaskCompletions.length) return false;
  try {
    const [users] = await pool.execute(
      'SELECT users.id, users.email, household_memberships.role AS household_role, users.notification_important, users.notification_regular, users.notification_late_tasks, households.notification_recipient_ids FROM household_memberships JOIN users ON users.id = household_memberships.user_id JOIN households ON households.id = household_memberships.household_id WHERE household_memberships.household_id = ? AND users.email_verified = 1',
      [householdId]
    );
    const recipientIds = users[0]?.notification_recipient_ids == null
      ? new Set(users.filter(user => user.household_role !== 'child').map(user => String(user.id)))
      : new Set(JSON.parse(users[0].notification_recipient_ids));
    const messages = users.filter(user => recipientIds.has(String(user.id))).flatMap(user => [
      ...(user.notification_important ? [{
        user,
        items: importantItems,
        subject: 'Dringende boodschappen op de lijst',
        label: 'Deze dringende boodschappen zijn toegevoegd of opnieuw op de lijst gezet'
      }] : []),
      ...(user.notification_regular ? [{
        user,
        items: regularItems,
        subject: 'Boodschappen toegevoegd',
        label: 'Deze boodschappen zijn toegevoegd'
      }] : []),
      ...(user.household_role !== 'child' && user.notification_late_tasks && lateTaskCompletions.length
        ? [{
          user,
          subject: 'Een taak is te laat afgerond',
          text: `Een of meer taken zijn te laat afgerond:\n\n${lateTaskCompletions.map(item =>
            `- ${item.title}: gepland op ${item.plannedDate}, afgerond op ${item.completedAt}`).join('\n')}\n`,
          html: `<p>Een of meer taken zijn te laat afgerond:</p><ul>${lateTaskCompletions.map(item =>
            `<li>${escapeEmailHtml(item.title)}: gepland op ${item.plannedDate}, afgerond op ${item.completedAt}</li>`).join('')}</ul>`
        }] : [])
    ].filter(message => !message.items || message.items.length));
    if (!messages.length) return false;
    const mailer = getMailTransport();
    let failed = false;
    for (const message of messages) {
      const { user, subject } = message;
      if (!message.items) {
        try {
          await mailer.sendMail({
            from: process.env.SMTP_FROM,
            to: user.email,
            subject,
            text: message.text,
            html: message.html
          });
        } catch (error) {
          failed = true;
          console.error(`Taakmelding versturen naar account ${user.id} mislukt:`, error);
        }
        continue;
      }
      const { items, label } = message;
      const changedIds = new Set(items.map(item => item.id));
      const otherItems = openGroceries.filter(item => !changedIds.has(item.id));
      const itemList = items.map(item => `- ${item.name}`).join('\n');
      const otherItemList = otherItems.length
        ? otherItems.map(item => `- ${item.name}`).join('\n')
        : '- Geen andere open boodschappen';
      try {
        await mailer.sendMail({
          from: process.env.SMTP_FROM,
          to: user.email,
          subject,
          text: `${label}:\n\n${itemList}\n\nAndere boodschappen die nog niet zijn afgevinkt:\n${otherItemList}\n`,
          html: `<p>${label}:</p><ul>${items.map(item => `<li>${escapeEmailHtml(item.name)}</li>`).join('')}</ul><p>Andere boodschappen die nog niet zijn afgevinkt:</p><ul>${otherItems.length
            ? otherItems.map(item => `<li>${escapeEmailHtml(item.name)}</li>`).join('')
            : '<li>Geen andere open boodschappen</li>'}</ul>`
        });
      } catch (error) {
        failed = true;
        console.error(`Boodschappenmelding versturen naar account ${user.id} mislukt:`, error);
      }
    }

    return failed;
  } catch (error) {
    console.error('Boodschappenmeldingen versturen mislukt:', error);
    return true;
  }
}

async function sendNoteNotifications(householdId, notes) {
  const importantNotes = notes.filter(note => note.important === true && !note.archived);
  if (!importantNotes.length) return false;
  try {
    const [users] = await pool.execute(
      'SELECT users.id, users.email, users.notification_important_notes, household_memberships.role AS household_role, households.notification_recipient_ids FROM household_memberships JOIN users ON users.id = household_memberships.user_id JOIN households ON households.id = household_memberships.household_id WHERE household_memberships.household_id = ? AND users.email_verified = 1',
      [householdId]
    );
    const recipientIds = users[0]?.notification_recipient_ids == null
      ? new Set(users.filter(user => user.household_role !== 'child').map(user => String(user.id)))
      : new Set(JSON.parse(users[0].notification_recipient_ids));
    const recipients = users.filter(user =>
      recipientIds.has(String(user.id)) && user.notification_important_notes);
    if (!recipients.length) return false;
    const mailer = getMailTransport();
    let failed = false;
    for (const note of importantNotes) {
      const eventLabel = note.created ? 'Nieuwe notitie' : 'Notitie bijgewerkt';
      for (const user of recipients) {
        try {
          await mailer.sendMail({
            from: process.env.SMTP_FROM,
            to: user.email,
            subject: `${eventLabel}: ${note.title}`,
            text: `${eventLabel}:\n\n${note.title}\n\n${note.description}\n`,
            html: `<p>${eventLabel}:</p><h2>${escapeEmailHtml(note.title)}</h2><p>${escapeEmailHtml(note.description).replace(/\n/g, '<br>')}</p>`
          });
        } catch (error) {
          failed = true;
          console.error(`Notitiemail versturen naar account ${user.id} mislukt:`, error);
        }
      }
    }
    return failed;
  } catch (error) {
    console.error('Notitiemails versturen mislukt:', error);
    return true;
  }
}
const passwordValid = password => typeof password === 'string' && password.length >= 12 && Buffer.byteLength(password, 'utf8') <= 1024;
const colorPalettes = new Set(['forest', 'ocean', 'lavender', 'terracotta']);
const notesValid = notes => Array.isArray(notes) && notes.length <= 1000 &&
  new Set(notes.map(note => note?.id)).size === notes.length &&
  notes.every(note => note && typeof note === 'object' && !Array.isArray(note) &&
    typeof note.id === 'string' && Boolean(note.id.trim()) && note.id.length <= 100 && !note.id.includes('|') &&
    typeof note.title === 'string' && Boolean(note.title.trim()) && note.title.length <= 120 &&
    typeof note.description === 'string' && Boolean(note.description.trim()) && note.description.length <= 2000 &&
    typeof note.author === 'string' && Boolean(note.author.trim()) && note.author.length <= 254 &&
    typeof note.archived === 'boolean' &&
    (note.important === undefined || typeof note.important === 'boolean') &&
    (note.authorUserId == null || ['string', 'number'].includes(typeof note.authorUserId)) &&
    (note.editedByUserId == null || ['string', 'number'].includes(typeof note.editedByUserId)) &&
    (note.editedBy == null || typeof note.editedBy === 'string' && note.editedBy.length <= 254) &&
    (note.editedAt == null || typeof note.editedAt === 'string' &&
      (note.editedAt === '' || Number.isFinite(Date.parse(note.editedAt)))));
const validCompletion = value => {
  if (typeof value === 'boolean') return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  const validActor = actor => actor == null ||
    typeof actor === 'string' && actor.trim() !== '' ||
    typeof actor === 'number' && Number.isSafeInteger(actor) && actor > 0;
  const validRecord = record => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
    const fields = Object.keys(record);
    const validDate = typeof record.completedAt === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(record.completedAt) &&
      !Number.isNaN(Date.parse(`${record.completedAt}T00:00:00Z`)) &&
      new Date(`${record.completedAt}T00:00:00Z`).toISOString().slice(0, 10) === record.completedAt;
    return fields.length > 0 &&
      fields.every(field => ['completedAt', 'completedByUserId', 'completedByMemberId'].includes(field)) &&
      validDate && validActor(record.completedByUserId) && validActor(record.completedByMemberId);
  };
  if (Object.hasOwn(value, 'memberCompletions')) {
    const memberCompletions = value.memberCompletions;
    return keys.length === 1 && memberCompletions && typeof memberCompletions === 'object' &&
      !Array.isArray(memberCompletions) && Object.keys(memberCompletions).length > 0 &&
      Object.entries(memberCompletions).every(([memberId, record]) =>
        memberId.trim() !== '' && !memberId.includes('|') && (record === true || validRecord(record)));
  }
  return validRecord(value);
};
const customizationLimits = { websiteTitle: 60, brandSubtitle: 40, welcomeTitle: 80, welcomeText: 160, sidebarTitle: 100, sidebarText: 200 };
const defaultCustomization = {
  websiteTitle: 'Ons huishouden',
  brandSubtitle: 'SAMEN THUIS',
  welcomeTitle: 'Fijn dat je er bent',
  welcomeText: 'Samen maken we van ons huis een fijne plek.',
  sidebarTitle: 'Een fijn thuis, doen we samen.',
  sidebarText: 'Een beetje overzicht maakt ruimte voor de leuke dingen.',
  speakButtonsForAdults: false
};
const initialState = () => ({
  members: SEED_MEMBERS.map(member => ({ ...member, createdAt: new Date().toISOString().slice(0, 10) })),
  tasks: SEED_TASKS, completed: {}, groceries: [], notes: [], mealIdeas: SEED_MEAL_IDEAS, appointments: [],
  customization: { ...defaultCustomization }
});

function newHouseholdState(email) {
  let data = initialState();
  for (const member of data.members.slice(1)) data = removeHouseholdMember(data, member.id);
  data.members[0] = { ...data.members[0], name: 'Ouder 1', email };
  return data;
}

function addInvitedMember(data, email, role, name, birthDate = null) {
  const label = role === 'child' ? 'Kind' : 'Ouder';
  const names = new Set(data.members.map(member => member.name.toLowerCase()));
  let number = 1;
  while (names.has(`${label} ${number}`.toLowerCase())) number++;
  const member = { id: randomUUID(), name: name || `${label} ${number}`, birthDate, email, createdAt: new Date().toISOString().slice(0, 10) };
  data.members.push(member);
  return member;
}

async function createHousehold(userId, connection, data = initialState(), revision = 1) {
  const [result] = await connection.execute('INSERT INTO households (owner_user_id, data, revision) VALUES (?, ?, ?)', [userId, JSON.stringify(data), revision]);
  await connection.execute("UPDATE users SET household_id = ?, household_role = 'owner' WHERE id = ?", [result.insertId, userId]);
  await connection.execute("INSERT INTO household_memberships (user_id, household_id, role) VALUES (?, ?, 'owner')", [userId, result.insertId]);
  return result.insertId;
}

async function createSession(res, userId, householdId) {
  const token = randomBytes(32).toString('hex');
  await pool.execute('DELETE FROM sessions WHERE expires_at <= UTC_TIMESTAMP()');
  await pool.execute('INSERT INTO sessions (token_hash, user_id, household_id, expires_at) VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY))', [hashToken(token), userId, householdId]);
  res.cookie(cookieName, token, cookieOptions);
}

async function authenticate(req, res, next) {
  const cookies = (req.headers.cookie || '').split(';').map(part => part.trim());
  const token = cookies.find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return res.status(401).json({ error: 'Meld je opnieuw aan.' });
  const [rows] = await pool.execute('SELECT users.id, users.email, sessions.household_id, household_memberships.role AS household_role FROM sessions JOIN users ON users.id = sessions.user_id JOIN household_memberships ON household_memberships.user_id = sessions.user_id AND household_memberships.household_id = sessions.household_id WHERE sessions.token_hash = ? AND sessions.expires_at > UTC_TIMESTAMP()', [hashToken(token)]);
  if (!rows.length) return res.status(401).json({ error: 'Meld je opnieuw aan.' });
  req.user = rows[0];
  req.sessionToken = token;
  next();
}

router.post('/api/register', authLimit, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = req.body?.password;
  if (!emailValid(email) || !passwordValid(password)) {
    return res.status(400).json({ error: 'Vul een geldig e-mailadres en een wachtwoord van minimaal 12 tekens in.' });
  }
  const salt = randomBytes(16).toString('hex');
  const passwordHash = (await scrypt(password, salt, 64)).toString('hex');
  const connection = await pool.getConnection();
  let userId;
  try {
    await connection.beginTransaction();
    const [result] = await connection.execute('INSERT INTO users (email, password_salt, password_hash, data, revision, email_verified) VALUES (?, ?, ?, ?, 1, 0)', [email, salt, passwordHash, JSON.stringify(initialState())]);
    userId = result.insertId;
    await createHousehold(userId, connection, newHouseholdState(email));
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Dit e-mailadres is al in gebruik.' });
    throw error;
  } finally {
    connection.release();
  }
  try {
    await sendEmailVerification(userId, email);
  } catch (error) {
    console.error('Verificatiemail versturen mislukt:', error);
    return res.status(502).json({ error: 'Je account is aangemaakt, maar de verificatiemail kon niet worden verzonden. Probeer de mail opnieuw te versturen.' });
  }
  res.status(201).json({ email, verificationRequired: true });
});

router.post('/api/login', authLimit, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = req.body?.password;
  const householdId = req.body?.householdId;
  if (!emailValid(email) || typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 1024) {
    return res.status(400).json({ error: 'Ongeldig e-mailadres of wachtwoord.' });
  }
  if (householdId !== undefined && (typeof householdId !== 'string' || !/^[1-9]\d{0,19}$/.test(householdId))) {
    return res.status(400).json({ error: 'Kies een geldig huishouden.' });
  }
  const [rows] = await pool.execute('SELECT id, password_salt, password_hash, email_verified FROM users WHERE email = ?', [email]);
  const user = rows[0];
  const calculated = await scrypt(password, user?.password_salt || '00000000000000000000000000000000', 64);
  const expected = Buffer.from(user?.password_hash || '0'.repeat(128), 'hex');
  if (!timingSafeEqual(calculated, expected) || !user) return res.status(401).json({ error: 'Ongeldig e-mailadres of wachtwoord.' });
  if (!user.email_verified) return res.status(403).json({ error: 'Bevestig eerst je e-mailadres via de verificatiemail.' });
  const [memberships] = await pool.execute(
    'SELECT household_memberships.household_id, households.data, household_owner.email AS owner_email FROM household_memberships JOIN households ON households.id = household_memberships.household_id JOIN users AS household_owner ON household_owner.id = households.owner_user_id WHERE household_memberships.user_id = ? ORDER BY household_memberships.household_id',
    [user.id]
  );
  if (!memberships.length) return res.status(403).json({ error: 'Dit account is niet gekoppeld aan een huishouden.' });
  if (householdId === undefined && memberships.length > 1) {
    return res.json({
      email,
      households: memberships.map(membership => {
        const household = JSON.parse(membership.data);
        const names = household.members.map(member => member.name).filter(Boolean).join(', ');
        const title = household.customization?.websiteTitle || 'Huishouden';
        return { id: String(membership.household_id), label: `${title} — ${membership.owner_email}${names ? ` · ${names}` : ''} (${membership.household_id})` };
      })
    });
  }
  const selectedMembership = householdId === undefined
    ? memberships[0]
    : memberships.find(membership => String(membership.household_id) === householdId);
  if (!selectedMembership) return res.status(400).json({ error: 'Dit account hoort niet bij het gekozen huishouden.' });
  await createSession(res, user.id, selectedMembership.household_id);
  res.json({ email });
});

router.post('/api/email-verifications/resend', authLimit, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!emailValid(email)) return res.status(400).json({ error: 'Vul een geldig e-mailadres in.' });
  const [users] = await pool.execute('SELECT id FROM users WHERE email = ? AND email_verified = 0', [email]);
  if (users.length) {
    try {
      await sendEmailVerification(users[0].id, email);
    } catch (error) {
      console.error('Verificatiemail opnieuw versturen mislukt:', error);
      return res.status(502).json({ error: 'De verificatiemail kon niet worden verzonden. Probeer het later opnieuw.' });
    }
  }
  res.status(202).json({ sent: true });
});

router.post('/api/email-verifications/complete', authLimit, async (req, res) => {
  const token = req.body?.token;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return res.status(400).json({ error: 'Deze verificatielink is ongeldig of verlopen.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT user_id FROM email_verifications WHERE token_hash = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP() FOR UPDATE',
      [hashToken(token)]
    );
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Deze verificatielink is ongeldig of verlopen.' });
    }
    const userId = rows[0].user_id;
    await connection.execute('UPDATE users SET email_verified = 1 WHERE id = ?', [userId]);
    await connection.execute('UPDATE email_verifications SET used_at = UTC_TIMESTAMP() WHERE user_id = ? AND used_at IS NULL', [userId]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  res.json({ verified: true });
});

router.get('/api/preferences', authenticate, async (req, res) => {
  const [rows] = await pool.execute('SELECT color_palette, large_text, notification_important, notification_regular, notification_late_tasks, notification_important_notes FROM users WHERE id = ?', [req.user.id]);
  const textSize = ['normal', 'large', 'larger'][rows[0].large_text] || 'normal';
  res.json({
    colorPalette: rows[0].color_palette,
    textSize,
    largeText: textSize !== 'normal',
    notificationImportant: Boolean(rows[0].notification_important),
    notificationRegular: Boolean(rows[0].notification_regular),
    notificationLateTasks: Boolean(rows[0].notification_late_tasks),
    notificationImportantNotes: Boolean(rows[0].notification_important_notes)
  });
});

router.put('/api/preferences', authenticate, async (req, res) => {
  const colorPalette = req.body?.colorPalette;
  const largeText = req.body?.largeText;
  const textSize = req.body?.textSize;
  const notificationImportant = req.body?.notificationImportant;
  const notificationRegular = req.body?.notificationRegular;
  const notificationLateTasks = req.body?.notificationLateTasks;
  const notificationImportantNotes = req.body?.notificationImportantNotes;
  if (!colorPalettes.has(colorPalette) ||
      (largeText !== undefined && typeof largeText !== 'boolean') ||
      (textSize !== undefined && !['normal', 'large', 'larger'].includes(textSize)) ||
      (notificationImportant !== undefined && typeof notificationImportant !== 'boolean') ||
      (notificationRegular !== undefined && typeof notificationRegular !== 'boolean') ||
      (notificationLateTasks !== undefined && typeof notificationLateTasks !== 'boolean') ||
      (notificationImportantNotes !== undefined && typeof notificationImportantNotes !== 'boolean') ||
      (req.user.household_role === 'child' && notificationLateTasks === true)) {
    return res.status(400).json({ error: 'Kies geldige weergavevoorkeuren.' });
  }
  if (textSize !== undefined && largeText !== undefined) {
    return res.status(400).json({ error: 'Geef één keuze voor de tekstgrootte op.' });
  }
  const textSizeValue = textSize === undefined ? (largeText === undefined ? null : Number(largeText)) : ['normal', 'large', 'larger'].indexOf(textSize);
  await pool.execute(
    'UPDATE users SET color_palette = ?, large_text = COALESCE(?, large_text), notification_important = COALESCE(?, notification_important), notification_regular = COALESCE(?, notification_regular), notification_late_tasks = COALESCE(?, notification_late_tasks), notification_important_notes = COALESCE(?, notification_important_notes) WHERE id = ?',
    [
      colorPalette,
      textSizeValue,
      notificationImportant === undefined ? null : Number(notificationImportant),
      notificationRegular === undefined ? null : Number(notificationRegular),
      notificationLateTasks === undefined ? null : Number(notificationLateTasks),
      notificationImportantNotes === undefined ? null : Number(notificationImportantNotes),
      req.user.id
    ]
  );
  const [rows] = await pool.execute('SELECT large_text, notification_important, notification_regular, notification_late_tasks, notification_important_notes FROM users WHERE id = ?', [req.user.id]);
  const savedTextSize = ['normal', 'large', 'larger'][rows[0].large_text] || 'normal';
  res.json({
    colorPalette,
    textSize: savedTextSize,
    largeText: savedTextSize !== 'normal',
    notificationImportant: Boolean(rows[0].notification_important),
    notificationRegular: Boolean(rows[0].notification_regular),
    notificationLateTasks: Boolean(rows[0].notification_late_tasks),
    notificationImportantNotes: Boolean(rows[0].notification_important_notes)
  });
});

router.post('/api/password-resets', authenticate, authLimit, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!emailValid(email)) {
    return res.status(400).json({ error: 'Vul een geldig e-mailadres in.' });
  }
  if (req.user.household_role === 'child') {
    return res.status(403).json({ error: 'Alleen ouders kunnen wachtwoorden van andere gezinsaccounts resetten.' });
  }
  let mailer;
  try {
    mailer = getMailTransport();
  } catch (error) {
    console.error('SMTP-configuratie controleren mislukt:', error);
    return res.status(503).json({ error: 'E-mail is niet geconfigureerd of de SMTP-instellingen zijn ongeldig.' });
  }
  const token = randomBytes(32).toString('base64url');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [users] = await connection.execute(
      'SELECT users.id FROM users JOIN household_memberships ON household_memberships.user_id = users.id WHERE users.email = ? AND household_memberships.household_id = ? FOR UPDATE',
      [email, req.user.household_id]
    );
    if (!users.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Dit account is niet gevonden in je huishouden.' });
    }
    await connection.execute(
      'UPDATE password_resets SET used_at = UTC_TIMESTAMP() WHERE user_id = ? AND used_at IS NULL',
      [users[0].id]
    );
    await connection.execute(
      'INSERT INTO password_resets (token_hash, user_id, household_id, requested_by_user_id, expires_at) VALUES (?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 HOUR))',
      [hashToken(token), users[0].id, req.user.household_id, req.user.id]
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  const resetUrl = new URL(basePath ? `${basePath}/` : '/', origin.origin);
  resetUrl.searchParams.set('wachtwoord-reset', token);
  try {
    await mailer.sendMail({
      from: process.env.SMTP_FROM,
      to: email,
      subject: 'Wachtwoord resetten voor Ons huishouden',
      text: `Er is een wachtwoordreset aangevraagd voor je account bij Ons huishouden.\n\nKies binnen een uur een nieuw wachtwoord via deze eenmalige link:\n${resetUrl}\n\nHeb je deze reset niet verwacht? Neem dan contact op met een ouder of beheerder van je huishouden.`,
      html: `<p>Er is een wachtwoordreset aangevraagd voor je account bij Ons huishouden.</p><p>Kies binnen een uur een nieuw wachtwoord via deze eenmalige link:</p><p><a href="${resetUrl}">Wachtwoord resetten</a></p><p>Heb je deze reset niet verwacht? Neem dan contact op met een ouder of beheerder van je huishouden.</p>`
    });
  } catch (error) {
    console.error('Resetmail versturen mislukt:', error);
    try {
      await pool.execute(
        'UPDATE password_resets SET used_at = UTC_TIMESTAMP() WHERE token_hash = ? AND used_at IS NULL',
        [hashToken(token)]
      );
    } catch (cleanupError) {
      console.error('Resetlink ongeldig maken na mailfout mislukt:', cleanupError);
      return res.status(500).json({ error: 'De resetmail kon niet worden verzonden en de resetlink kon niet veilig worden ingetrokken. Neem contact op met de beheerder.' });
    }
    return res.status(502).json({ error: 'De resetmail kon niet worden verzonden. Controleer de SMTP-instellingen en probeer het opnieuw.' });
  }
  res.status(202).json({ sent: true });
});

router.get('/api/password-resets/:token', async (req, res) => {
  const token = req.params.token;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return res.status(404).json({ error: 'Deze resetlink is ongeldig of verlopen.' });
  const [rows] = await pool.execute(
    'SELECT users.email FROM password_resets JOIN users ON users.id = password_resets.user_id WHERE password_resets.token_hash = ? AND password_resets.used_at IS NULL AND password_resets.expires_at > UTC_TIMESTAMP()',
    [hashToken(token)]
  );
  if (!rows.length) return res.status(404).json({ error: 'Deze resetlink is ongeldig of verlopen.' });
  res.json({ email: rows[0].email });
});

router.post('/api/password-resets/complete', authLimit, async (req, res) => {
  const { token, password } = req.body || {};
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) || !passwordValid(password)) {
    return res.status(400).json({ error: 'Deze resetlink of dit wachtwoord is ongeldig.' });
  }
  const salt = randomBytes(16).toString('hex');
  const passwordHash = (await scrypt(password, salt, 64)).toString('hex');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT user_id FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP() FOR UPDATE',
      [hashToken(token)]
    );
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Deze resetlink is ongeldig of verlopen.' });
    }
    const userId = rows[0].user_id;
    await connection.execute('UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?', [salt, passwordHash, userId]);
    await connection.execute('DELETE FROM sessions WHERE user_id = ?', [userId]);
    await connection.execute('UPDATE password_resets SET used_at = UTC_TIMESTAMP() WHERE token_hash = ?', [hashToken(token)]);
    await connection.execute(
      'UPDATE password_resets SET used_at = UTC_TIMESTAMP() WHERE user_id = ? AND used_at IS NULL',
      [userId]
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  res.json({ ok: true });
});

router.post('/api/invitations', authenticate, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const role = req.body?.role;
  const memberId = req.body?.memberId;
  const memberName = req.body?.memberName;
  const birthDate = req.body?.birthDate;
  const birthDateValue = typeof birthDate === 'string' ? new Date(`${birthDate}T00:00:00Z`) : null;
  if (!emailValid(email) || !['parent', 'child'].includes(role) ||
      (memberId !== null && memberId !== undefined && (typeof memberId !== 'string' || !memberId.trim())) ||
      (memberName !== undefined && (typeof memberName !== 'string' || !memberName.trim() || memberName.trim().length > 80 || memberId)) ||
      (birthDate != null && (!memberName || !birthDateValue || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate) ||
        Number.isNaN(birthDateValue.getTime()) || birthDateValue.toISOString().slice(0, 10) !== birthDate ||
        birthDate < '1900-01-01' || birthDate > new Date().toISOString().slice(0, 10)))) {
    return res.status(400).json({ error: 'Vul een geldige naam, geboortedatum, e-mailadres en rol in.' });
  }
  if (req.user.household_role === 'child') return res.status(403).json({ error: 'Alleen ouders kunnen gezinsleden uitnodigen.' });
  const token = randomBytes(32).toString('base64url');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [households] = await connection.execute('SELECT data FROM households WHERE id = ? FOR UPDATE', [req.user.household_id]);
    if (!households.length) {
      await connection.rollback();
      return res.status(409).json({ error: 'Dit huishouden bestaat niet meer.' });
    }
    const data = JSON.parse(households[0].data);
    const [existing] = await connection.execute(
      'SELECT users.id FROM users JOIN household_memberships ON household_memberships.user_id = users.id WHERE users.email = ? AND household_memberships.household_id = ?',
      [email, req.user.household_id]
    );
    if (existing.length) {
      await connection.rollback();
      return res.status(409).json({ error: 'Dit account hoort al bij dit huishouden.' });
    }
    const [pending] = await connection.execute('SELECT id FROM invitations WHERE household_id = ? AND email = ? AND accepted_at IS NULL AND expires_at > UTC_TIMESTAMP()', [req.user.household_id, email]);
    if (pending.length) {
      await connection.rollback();
      return res.status(409).json({ error: 'Voor dit e-mailadres staat al een uitnodiging open.' });
    }
    const profileWithEmail = data.members.find(item => typeof item.email === 'string' && item.email.trim().toLowerCase() === email);
    if (memberName !== undefined && profileWithEmail) {
      await connection.rollback();
      return res.status(409).json({ error: 'Dit e-mailadres is al gekoppeld aan een gezinslid. Verwijder eerst dat gezinslid om een nieuwe uitnodiging te maken.' });
    }
    let member = memberName !== undefined ? null : memberId ? data.members.find(item => item.id === memberId) : profileWithEmail;
    if (memberId && !member) {
      await connection.rollback();
      return res.status(400).json({ error: 'Kies een bestaand gezinslid of nodig een nieuw gezinslid uit.' });
    }
    if (member && member.email && member.email.toLowerCase() !== email) {
      await connection.rollback();
      return res.status(409).json({ error: 'Dit gezinslid heeft al een ander e-mailadres. Pas dit eerst aan bij het gezinslid.' });
    }
    if (member && data.members.some(item => item.id !== member.id && typeof item.email === 'string' && item.email.toLowerCase() === email)) {
      await connection.rollback();
      return res.status(409).json({ error: 'Dit e-mailadres is al aan een ander gezinslid gekoppeld.' });
    }
    const createdMember = !member;
    if (member) {
      member.email = email;
    } else {
      member = addInvitedMember(data, email, role, memberName?.trim(), birthDate ?? null);
    }
    await connection.execute('UPDATE households SET data = ?, revision = revision + 1 WHERE id = ?', [JSON.stringify(data), req.user.household_id]);
    await connection.execute(
      'INSERT INTO invitations (token_hash, household_id, email, role, member_id, member_created, invited_by_user_id, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY))',
      [hashToken(token), req.user.household_id, email, role, member.id, createdMember, req.user.id]
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  const invitationUrl = new URL(basePath ? `${basePath}/` : '/', origin.origin);
  invitationUrl.searchParams.set('uitnodiging', token);
  try {
    await getMailTransport().sendMail({
      from: process.env.SMTP_FROM,
      to: email,
      subject: 'Uitnodiging voor Ons huishouden',
      text: `Je bent uitgenodigd om deel te nemen aan een dashboard bij Ons huishouden.\n\nGebruik deze persoonlijke link binnen zeven dagen om de uitnodiging te accepteren. Heb je nog geen account, dan kun je daar een wachtwoord kiezen:\n${invitationUrl}\n\nHeb je deze uitnodiging niet verwacht? Dan kun je deze e-mail negeren.`,
      html: `<p>Je bent uitgenodigd om deel te nemen aan een dashboard bij Ons huishouden.</p><p>Gebruik deze persoonlijke link binnen zeven dagen om de uitnodiging te accepteren. Heb je nog geen account, dan kun je daar een wachtwoord kiezen:</p><p><a href="${invitationUrl}">Uitnodiging accepteren</a></p><p>Heb je deze uitnodiging niet verwacht? Dan kun je deze e-mail negeren.</p>`
    });
  } catch (error) {
    console.error('Uitnodigingsmail versturen mislukt:', error);
    return res.status(201).json({ token, emailSent: false });
  }
  res.status(201).json({ token, emailSent: true });
});

router.get('/api/invitations/:token', async (req, res) => {
  const token = req.params.token;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return res.status(404).json({ error: 'Deze uitnodiging is ongeldig of verlopen.' });
  const [rows] = await pool.execute(
    'SELECT invitations.email, users.id IS NOT NULL AS existingAccount, users.email_verified AS emailVerified FROM invitations LEFT JOIN users ON users.email = invitations.email WHERE invitations.token_hash = ? AND invitations.accepted_at IS NULL AND invitations.expires_at > UTC_TIMESTAMP()',
    [hashToken(token)]
  );
  if (!rows.length) return res.status(404).json({ error: 'Deze uitnodiging is ongeldig of verlopen.' });
  res.json({
    email: rows[0].email,
    existingAccount: Boolean(rows[0].existingAccount),
    emailVerified: Boolean(rows[0].emailVerified)
  });
});

router.post('/api/invitations/accept', authLimit, async (req, res) => {
  const { token, password } = req.body || {};
  const validPassword = passwordValid(password);
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) ||
      (password !== undefined && !validPassword)) {
    return res.status(400).json({ error: 'Deze uitnodiging of dit wachtwoord is ongeldig.' });
  }
  const connection = await pool.getConnection();
  let userId;
  let email;
  let householdId;
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT id, household_id, email, role, member_id FROM invitations WHERE token_hash = ? AND accepted_at IS NULL AND expires_at > UTC_TIMESTAMP() FOR UPDATE',
      [hashToken(token)]
    );
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Deze uitnodiging is ongeldig of verlopen.' });
    }
    const invitation = rows[0];
    email = invitation.email;
    householdId = invitation.household_id;
    const [existingUsers] = await connection.execute('SELECT id, email_verified FROM users WHERE email = ? FOR UPDATE', [email]);
    if (existingUsers.length) {
      if (!existingUsers[0].email_verified) {
        await connection.rollback();
        return res.status(403).json({ error: 'Bevestig eerst het e-mailadres van je bestaande account en open daarna deze uitnodiging opnieuw.' });
      }
      if (password !== undefined) {
        await connection.rollback();
        return res.status(409).json({ error: 'Er bestaat inmiddels een account voor dit e-mailadres. Herlaad de pagina en accepteer de uitnodiging opnieuw.' });
      }
      userId = existingUsers[0].id;
      const [existingMembership] = await connection.execute(
        'SELECT user_id FROM household_memberships WHERE user_id = ? AND household_id = ? FOR UPDATE',
        [userId, householdId]
      );
      if (existingMembership.length) {
        await connection.rollback();
        return res.status(409).json({ error: 'Dit account hoort al bij dit huishouden.' });
      }
    } else {
      if (!validPassword) {
        await connection.rollback();
        return res.status(400).json({ error: 'Kies een wachtwoord van minimaal 12 tekens.' });
      }
      const salt = randomBytes(16).toString('hex');
      const passwordHash = (await scrypt(password, salt, 64)).toString('hex');
      const [result] = await connection.execute(
        'INSERT INTO users (email, password_salt, password_hash, data, revision, household_id, household_role) VALUES (?, ?, ?, ?, 1, ?, ?)',
        [invitation.email, salt, passwordHash, JSON.stringify(initialState()), householdId, invitation.role]
      );
      userId = result.insertId;
    }
    await connection.execute(
      'INSERT INTO household_memberships (user_id, household_id, role) VALUES (?, ?, ?)',
      [userId, householdId, invitation.role]
    );
    if (invitation.role !== 'child') {
      const [households] = await connection.execute(
        'SELECT notification_recipient_ids FROM households WHERE id = ? FOR UPDATE',
        [householdId]
      );
      if (households[0].notification_recipient_ids != null) {
        const recipients = JSON.parse(households[0].notification_recipient_ids);
        if (!recipients.includes(String(userId))) recipients.push(String(userId));
        await connection.execute(
          'UPDATE households SET notification_recipient_ids = ? WHERE id = ?',
          [JSON.stringify(recipients), householdId]
        );
      }
    }
    if (invitation.member_id) {
      const [households] = await connection.execute('SELECT data, revision FROM households WHERE id = ? FOR UPDATE', [householdId]);
      const data = JSON.parse(households[0].data);
      const member = data.members.find(item => item.id === invitation.member_id);
      if (!member) {
        await connection.rollback();
        return res.status(409).json({ error: 'Het gekozen gezinslid bestaat niet meer.' });
      }
      if (member.email && member.email.toLowerCase() !== invitation.email.toLowerCase()) {
        await connection.rollback();
        return res.status(409).json({ error: 'Het e-mailadres van het gekozen gezinslid is gewijzigd. Vraag een nieuwe uitnodiging aan.' });
      }
      member.email = invitation.email;
      await connection.execute('UPDATE households SET data = ?, revision = revision + 1 WHERE id = ?', [JSON.stringify(data), householdId]);
    }
    await connection.execute('UPDATE invitations SET accepted_at = UTC_TIMESTAMP() WHERE id = ?', [invitation.id]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Dit e-mailadres heeft al een account.' });
    throw error;
  } finally {
    connection.release();
  }
  await createSession(res, userId, householdId);
  res.status(201).json({ email });
});

router.get('/api/household', authenticate, async (req, res) => {
  const [members] = await pool.execute(
    "SELECT users.id, users.email, household_memberships.role, EXISTS (SELECT 1 FROM households WHERE owner_user_id = users.id) AS ownsHousehold FROM household_memberships JOIN users ON users.id = household_memberships.user_id WHERE household_memberships.household_id = ? ORDER BY FIELD(household_memberships.role, 'owner', 'partner', 'child'), users.email",
    [req.user.household_id]
  );
  const [households] = await pool.execute('SELECT owner_user_id, notification_recipient_ids FROM households WHERE id = ?', [req.user.household_id]);
  const notificationRecipients = households[0].notification_recipient_ids == null
    ? members.filter(member => member.role !== 'child').map(member => String(member.id))
    : JSON.parse(households[0].notification_recipient_ids);
  const [invitations] = await pool.execute(
    "SELECT id, email, role, member_created AS memberCreated, DATE_FORMAT(expires_at, '%Y-%m-%dT%H:%i:%sZ') AS expiresAt FROM invitations WHERE household_id = ? AND accepted_at IS NULL AND expires_at > UTC_TIMESTAMP() ORDER BY id DESC",
    [req.user.household_id]
  );
  res.json({
    householdId: String(req.user.household_id),
    members: members.map(({ ownsHousehold, ...member }) => ({
      ...member,
      canReset: req.user.household_role !== 'child' && member.id !== req.user.id,
      canDeleteAccount: req.user.household_role !== 'child' && member.id !== req.user.id && !ownsHousehold
    })),
    invitations,
    canInvite: req.user.household_role !== 'child',
    canDelete: String(households[0].owner_user_id) === String(req.user.id),
    notificationRecipients
  });
});

router.post('/api/account-deletions/direct', authenticate, authLimit, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = req.body?.password;
  if (!emailValid(email) || typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 1024) {
    return res.status(400).json({ error: 'Vul een geldig e-mailadres en wachtwoord in.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [requesters] = await connection.execute(
      'SELECT users.password_salt, users.password_hash, household_memberships.role FROM users JOIN household_memberships ON household_memberships.user_id = users.id WHERE users.id = ? AND household_memberships.household_id = ? FOR UPDATE',
      [req.user.id, req.user.household_id]
    );
    if (!requesters.length || requesters[0].role === 'child') {
      await connection.rollback();
      return res.status(403).json({ error: 'Alleen volwassenen kunnen accounts verwijderen.' });
    }
    const calculated = await scrypt(password, requesters[0].password_salt, 64);
    if (!timingSafeEqual(calculated, Buffer.from(requesters[0].password_hash, 'hex'))) {
      await connection.rollback();
      return res.status(401).json({ error: 'Je wachtwoord is onjuist.' });
    }
    const [targets] = await connection.execute(
      'SELECT users.id, users.email FROM users JOIN household_memberships ON household_memberships.user_id = users.id WHERE users.email = ? AND household_memberships.household_id = ? FOR UPDATE',
      [email, req.user.household_id]
    );
    if (!targets.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Dit account is niet gevonden in je huishouden.' });
    }
    const target = targets[0];
    const [owned] = await connection.execute('SELECT id FROM households WHERE owner_user_id = ? FOR UPDATE', [target.id]);
    if (String(target.id) === String(req.user.id) || owned.length) {
      await connection.rollback();
      return res.status(409).json({ error: 'Dit account kan niet worden verwijderd omdat het je eigen account is of een huishouden beheert.' });
    }
    await removeAccountFromHouseholds(connection, target.id, target.email);
    await connection.execute('DELETE FROM users WHERE id = ?', [target.id]);
    await connection.commit();
    return res.json({ ok: true });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
});

async function removeAccountFromHouseholds(connection, targetId, targetEmail) {
  const [households] = await connection.execute(
    'SELECT households.id, households.data, households.notification_recipient_ids FROM household_memberships JOIN households ON households.id = household_memberships.household_id WHERE household_memberships.user_id = ? ORDER BY households.id FOR UPDATE',
    [targetId]
  );
  for (const household of households) {
    let data = JSON.parse(household.data);
    const members = data.members.filter(member => typeof member.email === 'string' && member.email.trim().toLowerCase() === targetEmail.toLowerCase());
    for (const member of members) data = removeHouseholdMember(data, member.id);
    const recipients = household.notification_recipient_ids == null ? null :
      JSON.stringify(JSON.parse(household.notification_recipient_ids).filter(id => String(id) !== String(targetId)));
    await connection.execute('UPDATE households SET data = ?, revision = revision + 1, notification_recipient_ids = ? WHERE id = ?', [
      JSON.stringify(data), recipients, household.id
    ]);
  }
}

router.post('/api/account-deletions', authenticate, authLimit, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!emailValid(email)) return res.status(400).json({ error: 'Vul een geldig e-mailadres in.' });
  if (req.user.household_role === 'child') return res.status(403).json({ error: 'Alleen volwassenen kunnen accounts verwijderen.' });
  const [targets] = await pool.execute(
    'SELECT users.id, EXISTS (SELECT 1 FROM households WHERE owner_user_id = users.id) AS ownsHousehold FROM users JOIN household_memberships ON household_memberships.user_id = users.id WHERE users.email = ? AND household_memberships.household_id = ?',
    [email, req.user.household_id]
  );
  if (!targets.length) return res.status(404).json({ error: 'Dit account is niet gevonden in je huishouden.' });
  if (String(targets[0].id) === String(req.user.id)) return res.status(400).json({ error: 'Je kunt niet je eigen account via deze actie verwijderen.' });
  if (targets[0].ownsHousehold) return res.status(409).json({ error: 'Dit account heeft een eigen huishouden. De eigenaar moet dat huishouden eerst zelf verwijderen.' });
  let mailer;
  try {
    mailer = getMailTransport();
  } catch (error) {
    console.error('SMTP-configuratie controleren mislukt:', error);
    return res.status(503).json({ error: 'E-mail is niet geconfigureerd of de SMTP-instellingen zijn ongeldig.' });
  }
  const token = randomBytes(32).toString('base64url');
  await pool.execute(
    'INSERT INTO account_deletions (token_hash, household_id, requester_id, target_id, expires_at) VALUES (?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 HOUR))',
    [hashToken(token), req.user.household_id, req.user.id, targets[0].id]
  );
  const url = new URL(basePath ? `${basePath}/` : '/', origin.origin);
  url.searchParams.set('account-verwijderen', token);
  try {
    await mailer.sendMail({
      from: process.env.SMTP_FROM,
      to: req.user.email,
      subject: 'Bevestig het verwijderen van een gezinsaccount',
      text: `Je hebt gevraagd om het account ${email} definitief te verwijderen. De login, alle sessies en gekoppelde gezinsprofielen in alle huishoudens verdwijnen. De huishoudens blijven bestaan, maar toewijzingen aan deze profielen worden verwijderd. Bestaande back-ups blijven bestaan.\n\nOpen binnen een uur deze persoonlijke link en bevestig met je eigen wachtwoord:\n${url}\n\nHeb je dit niet aangevraagd? Negeer deze e-mail.`,
      html: `<p>Je hebt gevraagd om het account ${escapeEmailHtml(email)} definitief te verwijderen. De login, alle sessies en gekoppelde gezinsprofielen in alle huishoudens verdwijnen. De huishoudens blijven bestaan, maar toewijzingen aan deze profielen worden verwijderd. Bestaande back-ups blijven bestaan.</p><p><a href="${url}">Bevestig binnen een uur met je eigen wachtwoord</a>.</p><p>Heb je dit niet aangevraagd? Negeer deze e-mail.</p>`
    });
  } catch (error) {
    console.error('Bevestigingsmail voor account verwijderen mislukt:', error);
    try {
      await pool.execute('DELETE FROM account_deletions WHERE token_hash = ?', [hashToken(token)]);
    } catch (cleanupError) {
      console.error('Accountverwijderlink intrekken mislukt:', cleanupError);
      return res.status(500).json({ error: 'De mail kon niet worden verzonden en de link kon niet veilig worden ingetrokken. Neem contact op met de beheerder.' });
    }
    return res.status(502).json({ error: 'De bevestigingsmail kon niet worden verzonden. Probeer het later opnieuw.' });
  }
  res.status(202).json({ sent: true });
});

router.get('/api/account-deletions/:token', authLimit, async (req, res) => {
  if (!/^[A-Za-z0-9_-]{43}$/.test(req.params.token)) return res.status(404).json({ error: 'Deze bevestigingslink is ongeldig of verlopen.' });
  const [rows] = await pool.execute(
    'SELECT requester.email AS requester_email, target.email AS target_email FROM account_deletions JOIN users AS requester ON requester.id = account_deletions.requester_id JOIN users AS target ON target.id = account_deletions.target_id WHERE account_deletions.token_hash = ? AND account_deletions.expires_at > UTC_TIMESTAMP()',
    [hashToken(req.params.token)]
  );
  if (!rows.length) return res.status(404).json({ error: 'Deze bevestigingslink is ongeldig of verlopen.' });
  res.json({ requesterEmail: rows[0].requester_email, targetEmail: rows[0].target_email });
});

router.post('/api/account-deletions/complete', authLimit, async (req, res) => {
  const { token, password } = req.body || {};
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) ||
      typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 1024) {
    return res.status(400).json({ error: 'De bevestigingslink of het wachtwoord is ongeldig.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT account_deletions.household_id, account_deletions.requester_id, account_deletions.target_id, requester.password_salt, requester.password_hash, target.email AS target_email FROM account_deletions JOIN users AS requester ON requester.id = account_deletions.requester_id JOIN users AS target ON target.id = account_deletions.target_id WHERE account_deletions.token_hash = ? AND account_deletions.expires_at > UTC_TIMESTAMP() FOR UPDATE',
      [hashToken(token)]
    );
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Deze bevestigingslink is ongeldig of verlopen.' });
    }
    const request = rows[0];
    const calculated = await scrypt(password, request.password_salt, 64);
    if (!timingSafeEqual(calculated, Buffer.from(request.password_hash, 'hex'))) {
      await connection.rollback();
      return res.status(401).json({ error: 'Het wachtwoord van de aanvrager is onjuist.' });
    }
    const [requesters] = await connection.execute(
      "SELECT role FROM household_memberships WHERE user_id = ? AND household_id = ? AND role <> 'child' FOR UPDATE",
      [request.requester_id, request.household_id]
    );
    const [targets] = await connection.execute(
      'SELECT user_id FROM household_memberships WHERE user_id = ? AND household_id = ? FOR UPDATE',
      [request.target_id, request.household_id]
    );
    const [owned] = await connection.execute('SELECT id FROM households WHERE owner_user_id = ? FOR UPDATE', [request.target_id]);
    if (!requesters.length || !targets.length || owned.length || String(request.requester_id) === String(request.target_id)) {
      await connection.rollback();
      return res.status(409).json({ error: 'Dit account kan niet meer worden verwijderd. Controleer het lidmaatschap en of het account een huishouden beheert.' });
    }
    await removeAccountFromHouseholds(connection, request.target_id, request.target_email);
    await connection.execute('DELETE FROM users WHERE id = ?', [request.target_id]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  res.json({ ok: true });
});

router.post('/api/household-deletions', authenticate, authLimit, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = req.body?.password;
  const householdId = req.body?.householdId;
  if (!emailValid(email) || typeof password !== 'string' || !password || Buffer.byteLength(password, 'utf8') > 1024 ||
      typeof householdId !== 'string' || !/^[1-9]\d{0,19}$/.test(householdId)) {
    return res.status(400).json({ error: 'Vul een geldig e-mailadres en wachtwoord in.' });
  }
  if (householdId !== String(req.user.household_id)) {
    return res.status(409).json({ error: 'Het actieve huishouden is gewijzigd. Herlaad de pagina en probeer opnieuw.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT households.id AS household_id, users.id AS owner_id, users.email, users.password_salt, users.password_hash FROM households JOIN users ON users.id = households.owner_user_id WHERE households.id = ? FOR UPDATE',
      [req.user.household_id]
    );
    if (!rows.length) {
      await connection.rollback();
      return res.status(403).json({ error: 'Alleen de oorspronkelijke eigenaar kan dit huishouden verwijderen.' });
    }
    const request = rows[0];
    if (String(request.owner_id) !== String(req.user.id)) {
      await connection.rollback();
      return res.status(403).json({ error: 'Alleen de oorspronkelijke eigenaar kan dit huishouden verwijderen.' });
    }
    const calculated = await scrypt(password, request.password_salt, 64);
    if (email !== request.email.toLowerCase() || !timingSafeEqual(calculated, Buffer.from(request.password_hash, 'hex'))) {
      await connection.rollback();
      return res.status(401).json({ error: 'Het e-mailadres of wachtwoord van de eigenaar is onjuist.' });
    }
    const [members] = await connection.execute(
      'SELECT users.id, users.email FROM household_memberships JOIN users ON users.id = household_memberships.user_id WHERE household_memberships.household_id = ? ORDER BY users.id FOR UPDATE',
      [request.household_id]
    );
    const accountsToDelete = [];
    for (const member of members) {
      const [alternatives] = await connection.execute(
        'SELECT household_id, role FROM household_memberships WHERE user_id = ? AND household_id <> ? ORDER BY household_id FOR UPDATE',
        [member.id, request.household_id]
      );
      if (!alternatives.length) {
        accountsToDelete.push(member.id);
      } else {
        await connection.execute(
          'UPDATE users SET household_id = ?, household_role = ?, data = ?, revision = 1 WHERE id = ? AND household_id = ?',
          [alternatives[0].household_id, alternatives[0].role, JSON.stringify(initialState()), member.id, request.household_id]
        );
      }
    }
    await connection.execute('DELETE FROM sessions WHERE household_id = ?', [request.household_id]);
    await connection.execute('DELETE FROM households WHERE id = ? AND owner_user_id = ?', [request.household_id, request.owner_id]);
    for (const userId of accountsToDelete) {
      await connection.execute('DELETE FROM users WHERE id = ?', [userId]);
    }
    await connection.commit();
    return res.json({ ok: true, ownerAccountDeleted: accountsToDelete.some(id => String(id) === String(request.owner_id)) });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
});

router.post('/api/household/members/remove', authenticate, authLimit, async (req, res) => {
  const { memberId, revision, password } = req.body || {};
  if (typeof memberId !== 'string' || !memberId.trim() || !Number.isSafeInteger(revision) || revision < 1) {
    return res.status(400).json({ error: 'Ongeldig gezinslid of revisie.' });
  }
  if (req.user.household_role === 'child') return res.status(403).json({ error: 'Alleen ouders kunnen gezinsleden verwijderen.' });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [households] = await connection.execute(
      'SELECT data, revision, owner_user_id, notification_recipient_ids FROM households WHERE id = ? FOR UPDATE',
      [req.user.household_id]
    );
    if (!households.length || Number(households[0].revision) !== revision) {
      await connection.rollback();
      return res.status(409).json({ error: 'De gegevens zijn ondertussen op een ander apparaat gewijzigd. Herlaad en probeer opnieuw.' });
    }
    const [requesters] = await connection.execute(
      'SELECT users.password_salt, users.password_hash, household_memberships.role FROM users JOIN household_memberships ON household_memberships.user_id = users.id WHERE users.id = ? AND household_memberships.household_id = ? FOR UPDATE',
      [req.user.id, req.user.household_id]
    );
    if (!requesters.length || requesters[0].role === 'child') {
      await connection.rollback();
      return res.status(403).json({ error: 'Alleen ouders kunnen gezinsleden verwijderen.' });
    }
    const household = households[0];
    const data = JSON.parse(household.data);
    const member = data.members.find(item => item.id === memberId);
    if (!member) {
      await connection.rollback();
      return res.status(404).json({ error: 'Dit gezinslid bestaat niet meer.' });
    }
    if (typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 1024) {
      await connection.rollback();
      return res.status(400).json({ error: 'Vul je eigen wachtwoord in.' });
    }
    const calculated = await scrypt(password, requesters[0].password_salt, 64);
    if (!timingSafeEqual(calculated, Buffer.from(requesters[0].password_hash, 'hex'))) {
      await connection.rollback();
      return res.status(401).json({ error: 'Je wachtwoord is onjuist.' });
    }
    const email = typeof member.email === 'string' ? member.email.trim().toLowerCase() : '';
    const [accounts] = email ? await connection.execute(
      'SELECT users.id FROM users JOIN household_memberships ON household_memberships.user_id = users.id WHERE users.email = ? AND household_memberships.household_id = ? FOR UPDATE',
      [email, req.user.household_id]
    ) : [[]];
    let recipients = household.notification_recipient_ids;
    if (accounts.length) {
      const targetId = accounts[0].id;
      if (String(targetId) === String(household.owner_user_id) || String(targetId) === String(req.user.id)) {
        await connection.rollback();
        return res.status(403).json({ error: 'De eigenaar of je eigen account kan niet op deze manier worden verwijderd.' });
      }
      if (data.members.some(item => item.id !== memberId && typeof item.email === 'string' && item.email.trim().toLowerCase() === email)) {
        await connection.rollback();
        return res.status(409).json({ error: 'Dit e-mailadres is aan meerdere gezinsleden gekoppeld. Los dit eerst op.' });
      }
      const [alternatives] = await connection.execute(
        'SELECT household_id, role FROM household_memberships WHERE user_id = ? AND household_id <> ? ORDER BY household_id FOR UPDATE',
        [targetId, req.user.household_id]
      );
      if (!alternatives.length) {
        const [owned] = await connection.execute('SELECT id FROM households WHERE owner_user_id = ? FOR UPDATE', [targetId]);
        if (owned.length) {
          await connection.rollback();
          return res.status(409).json({ error: 'Dit account beheert een huishouden en kan niet worden verwijderd.' });
        }
        await connection.execute('DELETE FROM users WHERE id = ?', [targetId]);
      } else {
        await connection.execute(
          'UPDATE users SET household_id = ?, household_role = ? WHERE id = ? AND household_id = ?',
          [alternatives[0].household_id, alternatives[0].role, targetId, req.user.household_id]
        );
        await connection.execute('DELETE FROM sessions WHERE user_id = ? AND household_id = ?', [targetId, req.user.household_id]);
        await connection.execute('DELETE FROM household_memberships WHERE user_id = ? AND household_id = ?', [targetId, req.user.household_id]);
      }
      if (recipients != null) recipients = JSON.stringify(JSON.parse(recipients).filter(id => String(id) !== String(targetId)));
    }
    await connection.execute('DELETE FROM invitations WHERE household_id = ? AND member_id = ? AND accepted_at IS NULL', [req.user.household_id, memberId]);
    const nextData = removeHouseholdMember(data, memberId);
    await connection.execute('UPDATE households SET data = ?, revision = revision + 1, notification_recipient_ids = ? WHERE id = ?', [
      JSON.stringify(nextData), recipients, req.user.household_id
    ]);
    await connection.commit();
    return res.json({ data: nextData, revision: revision + 1 });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
});

router.put('/api/household/notification-recipients', authenticate, async (req, res) => {
  if (req.user.household_role === 'child') {
    return res.status(403).json({ error: 'Alleen ouders kunnen e-mailontvangers wijzigen.' });
  }
  const userIds = req.body?.userIds;
  if (!Array.isArray(userIds) || userIds.length > 100 ||
      userIds.some(id => typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id)) ||
      new Set(userIds).size !== userIds.length) {
    return res.status(400).json({ error: 'Kies geldige e-mailontvangers.' });
  }
  const [members] = await pool.execute('SELECT user_id AS id FROM household_memberships WHERE household_id = ?', [req.user.household_id]);
  const memberIds = new Set(members.map(member => String(member.id)));
  if (userIds.some(id => !memberIds.has(id))) {
    return res.status(400).json({ error: 'Een gekozen e-mailontvanger hoort niet bij dit huishouden.' });
  }
  await pool.execute(
    'UPDATE households SET notification_recipient_ids = ? WHERE id = ?',
    [JSON.stringify(userIds), req.user.household_id]
  );
  res.json({ notificationRecipients: userIds });
});

router.delete('/api/invitations/:id', authenticate, authLimit, async (req, res) => {
  if (req.user.household_role === 'child' || !/^\d+$/.test(req.params.id)) {
    return res.status(403).json({ error: 'Deze uitnodiging kan niet worden ingetrokken.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [invitations] = await connection.execute(
      'SELECT id, email, member_id, member_created FROM invitations WHERE id = ? AND household_id = ? AND accepted_at IS NULL FOR UPDATE',
      [req.params.id, req.user.household_id]
    );
    if (!invitations.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Deze uitnodiging is niet meer beschikbaar.' });
    }
    const invitation = invitations[0];
    const [requesters] = await connection.execute(
      'SELECT users.password_salt, users.password_hash, household_memberships.role FROM users JOIN household_memberships ON household_memberships.user_id = users.id WHERE users.id = ? AND household_memberships.household_id = ? FOR UPDATE',
      [req.user.id, req.user.household_id]
    );
    if (!requesters.length || requesters[0].role === 'child') {
      await connection.rollback();
      return res.status(403).json({ error: 'Alleen ouders kunnen uitnodigingen intrekken.' });
    }
    let removedMember = false;
    if (invitation.member_created) {
      const { password, revision } = req.body || {};
      if (typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 1024 || !Number.isSafeInteger(revision) || revision < 1) {
        await connection.rollback();
        return res.status(400).json({ error: 'Vul je eigen wachtwoord in en herlaad de gegevens.' });
      }
      const calculated = await scrypt(password, requesters[0].password_salt, 64);
      if (!timingSafeEqual(calculated, Buffer.from(requesters[0].password_hash, 'hex'))) {
        await connection.rollback();
        return res.status(401).json({ error: 'Je wachtwoord is onjuist.' });
      }
      const [households] = await connection.execute('SELECT data, revision FROM households WHERE id = ? FOR UPDATE', [req.user.household_id]);
      if (!households.length || Number(households[0].revision) !== revision) {
        await connection.rollback();
        return res.status(409).json({ error: 'De gegevens zijn ondertussen op een ander apparaat gewijzigd. Herlaad en probeer opnieuw.' });
      }
      const data = JSON.parse(households[0].data);
      const member = data.members.find(item => item.id === invitation.member_id);
      if (member) {
        const [linked] = await connection.execute(
          'SELECT users.id FROM users JOIN household_memberships ON household_memberships.user_id = users.id WHERE users.email = ? AND household_memberships.household_id = ? FOR UPDATE',
          [invitation.email, req.user.household_id]
        );
        const [otherInvitations] = await connection.execute(
          'SELECT id FROM invitations WHERE household_id = ? AND member_id = ? AND id <> ? AND accepted_at IS NULL AND expires_at > UTC_TIMESTAMP() FOR UPDATE',
          [req.user.household_id, invitation.member_id, invitation.id]
        );
        if (typeof member.email !== 'string' || member.email.trim().toLowerCase() !== invitation.email.toLowerCase() || linked.length || otherInvitations.length) {
          await connection.rollback();
          return res.status(409).json({ error: 'Het gekoppelde gezinslid is gewijzigd of heeft een andere koppeling. Controleer het gezinslid voordat je de uitnodiging intrekt.' });
        }
        await connection.execute('UPDATE households SET data = ?, revision = revision + 1 WHERE id = ?', [
          JSON.stringify(removeHouseholdMember(data, member.id)), req.user.household_id
        ]);
        removedMember = true;
      }
    }
    await connection.execute('DELETE FROM invitations WHERE id = ? AND household_id = ? AND accepted_at IS NULL', [invitation.id, req.user.household_id]);
    await connection.commit();
    res.json({ ok: true, removedMember });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
});

router.post('/api/logout', authenticate, async (req, res) => {
  await pool.execute('DELETE FROM sessions WHERE token_hash = ?', [hashToken(req.sessionToken)]);
  res.clearCookie(cookieName, { ...cookieOptions, maxAge: undefined });
  res.json({ ok: true });
});

router.get('/api/state', authenticate, async (req, res) => {
  const [rows] = await pool.execute('SELECT data, revision FROM households WHERE id = ?', [req.user.household_id]);
  res.json({ email: req.user.email, role: req.user.household_role, data: JSON.parse(rows[0].data), revision: rows[0].revision });
});

router.put('/api/state', authenticate, async (req, res) => {
  const { data, revision } = req.body || {};
  const notesInvalid = data?.notes !== undefined && !notesValid(data.notes);
  const groceryIds = new Set();
  const groceriesInvalid = !Array.isArray(data?.groceries) || data.groceries.some(item => {
    const invalid = !item || typeof item !== 'object' || Array.isArray(item) ||
      typeof item.id !== 'string' || !item.id.trim() || item.id.length > 100 ||
      groceryIds.has(item.id) || typeof item.name !== 'string' || !item.name.trim() ||
      item.name.length > 120 || typeof item.done !== 'boolean' ||
      (item.urgent !== undefined && typeof item.urgent !== 'boolean');
    if (!invalid) groceryIds.add(item.id);
    return invalid;
  });
  if (!Number.isSafeInteger(revision) || revision < 1 || !data || typeof data !== 'object' || Array.isArray(data) ||
      !Array.isArray(data.members) || !Array.isArray(data.tasks) || groceriesInvalid ||
      !Array.isArray(data.mealIdeas) || !data.completed || typeof data.completed !== 'object' || Array.isArray(data.completed) ||
      !Object.values(data.completed).every(validCompletion) || notesInvalid) {
    return res.status(400).json({ error: 'Ongeldige gegevens of revisie.' });
  }
  const [currentRows] = await pool.execute(
    'SELECT households.data, households.revision, users.email AS owner_email FROM households JOIN users ON users.id = households.owner_user_id WHERE households.id = ? AND households.revision = ?',
    [req.user.household_id, revision]
  );
  if (!currentRows.length) return res.status(409).json({ error: 'De gegevens zijn ondertussen op een ander apparaat gewijzigd.' });
  const currentData = JSON.parse(currentRows[0].data);
  const memberEmailGroups = members => {
    const groups = new Map();
    for (const member of members) {
      if (typeof member?.email !== 'string' || !member.email.trim()) continue;
      const email = member.email.trim().toLowerCase();
      if (!groups.has(email)) groups.set(email, new Set());
      groups.get(email).add(member.id);
    }
    return groups;
  };
  const previousEmails = memberEmailGroups(currentData.members);
  for (const [email, ids] of memberEmailGroups(data.members)) {
    if (ids.size > 1 && [...ids].some(id => !previousEmails.get(email)?.has(id))) {
      return res.status(400).json({ error: 'Dit e-mailadres is al gekoppeld aan een ander gezinslid.' });
    }
  }
  const previousGroceriesById = new Map((currentData.groceries || []).map(item => [item.id, item]));
  const importantGroceries = data.groceries.filter(item =>
    item.urgent === true && (
      !previousGroceriesById.has(item.id) ||
      previousGroceriesById.get(item.id).urgent !== true ||
      (previousGroceriesById.get(item.id).done && !item.done)
    ));
  const regularGroceries = data.groceries.filter(item =>
    !previousGroceriesById.has(item.id) && item.urgent !== true);
  const lateTaskCompletions = [];
  for (const [key, value] of Object.entries(data.completed)) {
    const separator = key.lastIndexOf('|');
    if (separator <= 0) continue;
    const taskId = key.slice(0, separator);
    const plannedDate = key.slice(separator + 1);
    const plannedDateValue = new Date(`${plannedDate}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(plannedDate) || Number.isNaN(plannedDateValue.getTime()) ||
        plannedDateValue.toISOString().slice(0, 10) !== plannedDate) continue;
    const task = data.tasks.find(item => item.id === taskId);
    if (!task || typeof task.title !== 'string') continue;
    const previousValue = currentData.completed?.[key];
    const records = value?.memberCompletions
      ? Object.entries(value.memberCompletions)
      : [[null, value]];
    for (const [memberId, record] of records) {
      if (!record || typeof record !== 'object' || typeof record.completedAt !== 'string' ||
          record.completedAt <= plannedDate) continue;
      const previousRecord = memberId === null
        ? previousValue
        : previousValue?.memberCompletions?.[memberId] ??
          (previousValue?.memberCompletions ? undefined : previousValue);
      if (typeof previousRecord?.completedAt === 'string' && previousRecord.completedAt > plannedDate) continue;
      lateTaskCompletions.push({ title: task.title, plannedDate, completedAt: record.completedAt });
    }
  }
  const ownerEmail = String(currentRows[0].owner_email || '').toLowerCase();
  const ownerMember = ownerEmail ? currentData.members.find(member =>
    typeof member.email === 'string' && member.email.toLowerCase() === ownerEmail) : null;
  if (ownerMember && !data.members.some(member => String(member.id) === String(ownerMember.id))) {
    return res.status(403).json({ error: 'De gebruiker die het dashboard heeft aangemaakt kan niet worden verwijderd.' });
  }

  const appointments = data.appointments === undefined ? currentData.appointments || [] : data.appointments;
  if (!validAppointments(appointments, data.members)) {
    return res.status(400).json({ error: 'De afspraken bevatten ongeldige gegevens of onbekende gezinsleden.' });
  }
  if (req.user.household_role === 'child' && !childChangesAllowed(currentData, { ...data, appointments }, defaultCustomization)) {
    return res.status(403).json({ error: 'Je hebt geen toestemming voor deze wijziging.' });
  }
  const previousNotes = currentData.notes || [];
  const submittedNotes = data.notes || previousNotes;
  const author = currentData.members.find(member =>
    typeof member.email === 'string' && member.email.toLowerCase() === req.user.email.toLowerCase())?.name || req.user.email;
  const currentMemberId = currentData.members.find(member =>
    typeof member.email === 'string' && member.email.toLowerCase() === req.user.email.toLowerCase())?.id;
  const previousById = new Map(previousNotes.map(note => [note.id, note]));
  const notes = submittedNotes.map(note => {
    const noteData = { ...note };
    delete noteData.emailNotifications;
    const previous = previousById.get(note.id);
    if (!previous) return {
      ...noteData,
      important: note.important === true,
      author,
      authorUserId: req.user.id,
      archived: false,
      editedBy: '',
      editedByUserId: '',
      editedAt: ''
    };
    const important = note.important === undefined ? previous.important === true : note.important;
    const changed = note.title !== previous.title || note.description !== previous.description || important !== (previous.important === true);
    const editorIsAuthor = previous.authorUserId != null
      ? String(previous.authorUserId) === String(req.user.id)
      : author === previous.author;
    return {
      ...noteData,
      important,
      author: previous.author,
      authorUserId: previous.authorUserId,
      editedBy: changed ? (editorIsAuthor ? '' : author) : previous.editedBy || '',
      editedByUserId: changed ? (editorIsAuthor ? '' : req.user.id) : previous.editedByUserId || '',
      editedAt: changed ? (editorIsAuthor ? '' : new Date().toISOString()) : previous.editedAt || ''
    };
  });
  const noteNotifications = notes.flatMap(note => {
    if (note.archived || !note.important) return [];
    const previous = previousById.get(note.id);
    const changed = !previous || note.title !== previous.title || note.description !== previous.description ||
      note.important !== (previous.important === true);
    return changed ? [{ ...note, created: !previous }] : [];
  });
  const createdAt = new Date().toISOString().slice(0, 10);
  let invalidCompletionActor = false;
  const completed = Object.fromEntries(Object.entries(data.completed).map(([key, value]) => {
    if (value?.memberCompletions) {
      const previous = currentData.completed?.[key];
      const previousMembers = previous?.memberCompletions || {};
      const memberCompletions = Object.fromEntries(Object.entries(value.memberCompletions).map(([memberId, record]) => {
        const previousRecord = previousMembers[memberId] ?? previous;
        if (record === true || isDeepStrictEqual(record, previousRecord)) return [memberId, record];
        if (record.completedByMemberId != null && String(record.completedByMemberId) !== String(currentMemberId)) {
          invalidCompletionActor = true;
        }
        return [memberId, {
          completedAt: record.completedAt,
          completedByUserId: req.user.id,
          ...(record.completedByMemberId == null ? {} : { completedByMemberId: record.completedByMemberId })
        }];
      }));
      return [key, { memberCompletions }];
    }
    if (!value || typeof value !== 'object' || isDeepStrictEqual(value, currentData.completed?.[key])) {
      return [key, value];
    }
    if (value.completedByMemberId != null && String(value.completedByMemberId) !== String(currentMemberId)) {
      invalidCompletionActor = true;
    }
    return [key, {
      completedAt: value.completedAt,
      completedByUserId: req.user.id,
      ...(value.completedByMemberId == null ? {} : { completedByMemberId: value.completedByMemberId })
    }];
  }));
  if (invalidCompletionActor) {
    return res.status(400).json({ error: 'Een afvinkje kan alleen aan het gezinslid van je eigen login worden gekoppeld.' });
  }
  let nextData = { ...data, completed, notes, appointments };
  for (const collection of ['tasks', 'groceries', 'mealIdeas', 'notes']) {
    nextData[collection] = registerCreatedItems(currentData[collection], nextData[collection], req.user.id, createdAt);
  }
  if (data.customization !== undefined) {
    if (!data.customization || typeof data.customization !== 'object' || Array.isArray(data.customization) ||
        (data.customization.speakButtonsForAdults !== undefined && typeof data.customization.speakButtonsForAdults !== 'boolean') ||
        Object.entries(customizationLimits).some(([key, limit]) =>
          typeof data.customization[key] !== 'string' || !data.customization[key].trim() || data.customization[key].length > limit)) {
      return res.status(400).json({ error: 'De persoonlijke teksten bevatten ongeldige gegevens.' });
    }
  } else {
    nextData.customization = currentData.customization || { ...defaultCustomization };
  }
  const [result] = await pool.execute('UPDATE households SET data = ?, revision = revision + 1 WHERE id = ? AND revision = ?', [JSON.stringify(nextData), req.user.household_id, revision]);
  if (!result.affectedRows) return res.status(409).json({ error: 'De gegevens zijn ondertussen op een ander apparaat gewijzigd.' });
  const notificationWarning = await sendHouseholdNotifications(
    req.user.household_id,
    importantGroceries,
    regularGroceries,
    lateTaskCompletions,
    data.groceries.filter(item => !item.done)
  );
  const noteNotificationWarning = await sendNoteNotifications(req.user.household_id, noteNotifications);
  res.json({ revision: revision + 1, data: nextData, notificationWarning: notificationWarning || noteNotificationWarning });
});

for (const file of ['index.html', 'style.css', 'seed.js', 'task-scheduling.js', 'state-merge.js', 'app.js']) {
  router.get(file === 'index.html' ? ['/', '/index.html'] : `/${file}`, (req, res) => res.sendFile(path.join(__dirname, file)));
}
router.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  const status = error.status === 413 ? 413 : error.status === 400 ? 400 : 500;
  res.status(status).json({ error: status === 413 ? 'De gegevens zijn te groot.' : status === 400 ? 'Ongeldig verzoek.' : 'Er is een serverfout opgetreden.' });
});

async function start() {
  await pool.query(`CREATE TABLE IF NOT EXISTS users (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL UNIQUE,
    password_salt CHAR(32) NOT NULL,
    password_hash CHAR(128) NOT NULL,
    data LONGTEXT NOT NULL,
    revision INT UNSIGNED NOT NULL,
    color_palette VARCHAR(20) NOT NULL DEFAULT 'forest',
    large_text TINYINT(1) NOT NULL DEFAULT 0,
    notification_important TINYINT(1) NOT NULL DEFAULT 1,
    notification_regular TINYINT(1) NOT NULL DEFAULT 0,
    notification_late_tasks TINYINT(1) NOT NULL DEFAULT 0,
    notification_important_notes TINYINT(1) NOT NULL DEFAULT 1,
    email_verified TINYINT(1) NOT NULL DEFAULT 1
  ) ENGINE=InnoDB`);
  const [userColumns] = await pool.execute("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'");
  if (!userColumns.some(column => column.COLUMN_NAME === 'color_palette')) {
    await pool.query("ALTER TABLE users ADD COLUMN color_palette VARCHAR(20) NOT NULL DEFAULT 'forest'");
  }
  if (!userColumns.some(column => column.COLUMN_NAME === 'large_text')) {
    await pool.query('ALTER TABLE users ADD COLUMN large_text TINYINT(1) NOT NULL DEFAULT 0');
  }
  if (!userColumns.some(column => column.COLUMN_NAME === 'notification_important')) {
    await pool.query('ALTER TABLE users ADD COLUMN notification_important TINYINT(1) NOT NULL DEFAULT 1');
  }
  if (!userColumns.some(column => column.COLUMN_NAME === 'notification_regular')) {
    await pool.query('ALTER TABLE users ADD COLUMN notification_regular TINYINT(1) NOT NULL DEFAULT 0');
  }
  if (!userColumns.some(column => column.COLUMN_NAME === 'notification_late_tasks')) {
    await pool.query('ALTER TABLE users ADD COLUMN notification_late_tasks TINYINT(1) NOT NULL DEFAULT 0');
  }
  if (!userColumns.some(column => column.COLUMN_NAME === 'notification_important_notes')) {
    await pool.query('ALTER TABLE users ADD COLUMN notification_important_notes TINYINT(1) NOT NULL DEFAULT 1');
  }
  if (!userColumns.some(column => column.COLUMN_NAME === 'email_verified')) {
    await pool.query('ALTER TABLE users ADD COLUMN email_verified TINYINT(1) NOT NULL DEFAULT 1');
  }
  await pool.query(`CREATE TABLE IF NOT EXISTS sessions (
    token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    household_id BIGINT UNSIGNED NULL,
    expires_at DATETIME NOT NULL,
    INDEX (expires_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  const [sessionColumns] = await pool.execute("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sessions'");
  if (!sessionColumns.some(column => column.COLUMN_NAME === 'household_id')) {
    await pool.query('ALTER TABLE sessions ADD COLUMN household_id BIGINT UNSIGNED NULL AFTER user_id');
  }
  const [columns] = await pool.execute("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'");
  const columnNames = new Set(columns.map(column => column.COLUMN_NAME));
  if (!columnNames.has('household_id')) await pool.query('ALTER TABLE users ADD COLUMN household_id BIGINT UNSIGNED NULL');
  if (!columnNames.has('household_role')) await pool.query('ALTER TABLE users ADD COLUMN household_role VARCHAR(16) NULL');
  const [indexes] = await pool.execute("SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'household_id'");
  if (!indexes.length) await pool.query('ALTER TABLE users ADD INDEX (household_id)');
  await pool.query(`CREATE TABLE IF NOT EXISTS households (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    owner_user_id BIGINT UNSIGNED NOT NULL UNIQUE,
    data LONGTEXT NOT NULL,
    revision INT UNSIGNED NOT NULL,
    notification_recipient_ids TEXT NULL,
    FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS household_memberships (
    user_id BIGINT UNSIGNED NOT NULL,
    household_id BIGINT UNSIGNED NOT NULL,
    role VARCHAR(16) NOT NULL,
    PRIMARY KEY (user_id, household_id),
    INDEX (household_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  await pool.execute(
    "INSERT IGNORE INTO household_memberships (user_id, household_id, role) SELECT id, household_id, COALESCE(household_role, 'owner') FROM users WHERE household_id IS NOT NULL"
  );
  const [householdColumns] = await pool.execute("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'households'");
  if (!householdColumns.some(column => column.COLUMN_NAME === 'notification_recipient_ids')) {
    await pool.query('ALTER TABLE households ADD COLUMN notification_recipient_ids TEXT NULL');
  }
  await pool.query(`CREATE TABLE IF NOT EXISTS invitations (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    household_id BIGINT UNSIGNED NOT NULL,
    email VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
    role VARCHAR(16) NOT NULL,
    invited_by_user_id BIGINT UNSIGNED NOT NULL,
    expires_at DATETIME NOT NULL,
    accepted_at DATETIME NULL,
    INDEX (household_id, email),
    FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
    FOREIGN KEY (invited_by_user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS password_resets (
    token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    household_id BIGINT UNSIGNED NOT NULL,
    requested_by_user_id BIGINT UNSIGNED NOT NULL,
    expires_at DATETIME NOT NULL,
    used_at DATETIME NULL,
    INDEX (user_id, used_at),
    INDEX (expires_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
    FOREIGN KEY (requested_by_user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS email_verifications (
    token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    expires_at DATETIME NOT NULL,
    used_at DATETIME NULL,
    INDEX (user_id, used_at),
    INDEX (expires_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS account_deletions (
    token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    household_id BIGINT UNSIGNED NOT NULL,
    requester_id BIGINT UNSIGNED NOT NULL,
    target_id BIGINT UNSIGNED NOT NULL,
    expires_at DATETIME NOT NULL,
    INDEX (household_id),
    FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
    FOREIGN KEY (requester_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (target_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  const [invitationColumns] = await pool.execute("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'invitations'");
  if (!invitationColumns.some(column => column.COLUMN_NAME === 'member_id')) {
    await pool.query('ALTER TABLE invitations ADD COLUMN member_id TEXT NULL AFTER role');
  }
  if (!invitationColumns.some(column => column.COLUMN_NAME === 'member_created')) {
    await pool.query('ALTER TABLE invitations ADD COLUMN member_created TINYINT(1) NOT NULL DEFAULT 0 AFTER member_id');
  }
  const [unassignedUsers] = await pool.execute('SELECT id, data, revision FROM users WHERE household_id IS NULL');
  for (const user of unassignedUsers) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [existing] = await connection.execute('SELECT household_id FROM users WHERE id = ? FOR UPDATE', [user.id]);
      if (existing[0]?.household_id == null) {
        await createHousehold(user.id, connection, JSON.parse(user.data), user.revision);
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
  await pool.execute(
    'UPDATE sessions JOIN users ON users.id = sessions.user_id SET sessions.household_id = users.household_id WHERE sessions.household_id IS NULL'
  );
  await pool.execute('DELETE FROM sessions WHERE expires_at <= UTC_TIMESTAMP()');
  const port = Number(process.env.PORT || 3000);
  app.listen(port, process.env.IP || process.env.HOST || '127.0.0.1', () => console.log(`Server luistert op poort ${port}`));
}

start().catch(error => {
  console.error('Server starten mislukt:', error);
  process.exitCode = 1;
});
