'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const app = readFileSync(require.resolve('../app'), 'utf8');
const server = readFileSync(require.resolve('../server'), 'utf8');
const styles = readFileSync(require.resolve('../style.css'), 'utf8');

test('note email notifications use household recipients and escape note content', async () => {
  const sent = [];
  const context = vm.createContext({
    pool: {
      async execute() {
        return [[
          { id: '1', email: 'owner@example.test', household_role: 'owner', notification_important_notes: false, notification_recipient_ids: '["1","2"]' },
          { id: '2', email: 'parent@example.test', household_role: 'parent', notification_important_notes: true, notification_recipient_ids: '["1","2"]' }
        ]];
      }
    },
    getMailTransport: () => ({ sendMail: async message => sent.push(message) }),
    escapeEmailHtml: value => String(value).replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]),
    process: { env: { SMTP_FROM: 'household@example.test' } },
    console
  });
  vm.runInContext(
    server.slice(server.indexOf('async function sendNoteNotifications('), server.indexOf('const passwordValid')),
    context
  );

  const failed = await context.sendNoteNotifications(10, [
    { created: true, title: 'Normaal', description: 'Geen mail', important: false },
    { created: true, title: 'Gearchiveerd', description: 'Geen mail', important: true, archived: true },
    { created: true, title: '<Nieuwe>', description: 'Regel 1\n& regel 2', important: true }
  ]);

  assert.equal(failed, false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'parent@example.test');
  assert.equal(sent[0].subject, 'Nieuwe notitie: <Nieuwe>');
  assert.match(sent[0].html, /&lt;Nieuwe&gt;/);
  assert.match(sent[0].html, /Regel 1<br>&amp; regel 2/);
  assert.equal(await context.sendNoteNotifications(10, []), false);
});

test('active note actions no longer show an individual email setting', () => {
  const context = vm.createContext({
    escapeHtml: value => String(value),
    isChild: () => false,
    speakButton: () => '',
    linkifyNoteDescription: value => value,
    state: {
      notes: [
        { id: 'active', title: 'Actief', description: 'Tekst', author: 'Ouder', archived: false, important: true },
        { id: 'archived', title: 'Archief', description: 'Tekst', author: 'Ouder', archived: true }
      ]
    }
  });
  vm.runInContext(
    app.slice(app.indexOf('function renderNoteCards('), app.indexOf('function renderNoteArchive()')),
    context
  );

  const active = context.renderNoteCards([context.state.notes[0]], 'active');
  const archived = context.renderNoteCards([context.state.notes[1]], 'archived');

  assert.doesNotMatch(active, /toggle-note-email|E-mailupdates/);
  assert.doesNotMatch(archived, /toggle-note-email|E-mailupdates/);
  assert.match(active, /data-action="toggle-note-expanded" aria-expanded="false" hidden>Meer lezen/);
  assert.match(active, /class="note-important-mark"[^>]*>!<\/span><span class="note-title">Actief<\/span>/);
});

test('note cards are square and only show more when the description is clipped', () => {
  const card = (scrollHeight, clientHeight, expanded = false) => {
    const button = { hidden: true };
    return {
      button,
      classList: { contains: () => expanded },
      querySelector: selector => selector === 'p'
        ? { scrollHeight, clientHeight }
        : button
    };
  };
  const cards = [
    card(140, 100),
    card(100, 100),
    card(180, 90, true)
  ];
  const context = vm.createContext({
    document: { querySelectorAll: () => cards }
  });
  vm.runInContext(
    app.slice(app.indexOf('function updateNoteReadMoreVisibility('), app.indexOf('function closeNoteMenus(')),
    context
  );
  context.updateNoteReadMoreVisibility();

  assert.equal(cards[0].button.hidden, false);
  assert.equal(cards[1].button.hidden, true);
  assert.match(styles, /\.note-card\{[^}]*aspect-ratio:1\/1/);
  assert.match(styles, /\.note-card\.expanded\{[^}]*aspect-ratio:auto/);
  assert.match(styles, /\.note-card>small\{margin-top:auto;line-height:1\.4\}/);
  assert.match(styles, /\.note-card-heading h3\{display:flex;[^}]*gap:7px/);
  assert.match(styles, /\.note-card-heading \.note-title\{display:-webkit-box;[^}]*-webkit-line-clamp:2/);
});

test('new note form has no individual email setting', () => {
  const content = { innerHTML: '' };
  const modal = { showModal() {} };
  const title = { focus() {} };
  const context = vm.createContext({
    document: {
      querySelector(selector) {
        return selector === '#modal-content' ? content : selector === '#modal' ? modal : title;
      }
    }
  });
  vm.runInContext(
    app.slice(app.indexOf('function openNewNote('), app.indexOf('function openNote(')),
    context
  );

  context.openNewNote();

  assert.match(content.innerHTML, /name="important"/);
  assert.doesNotMatch(content.innerHTML, /emailNotifications|E-mail bij aanmaken/);
});

test('important-note email preference is saved immediately', async () => {
  let request;
  const errorBox = { textContent: '' };
  const panel = { querySelector: () => errorBox };
  const input = {
    name: 'notificationImportantNotes',
    checked: false,
    closest: selector => {
      assert.equal(selector, '#notification-settings');
      return panel;
    }
  };
  const toasts = [];
  const context = vm.createContext({
    notificationImportant: true,
    notificationRegular: false,
    notificationLateTasks: false,
    notificationImportantNotes: true,
    colorPalette: 'forest',
    textSize: 'normal',
    demoMode: false,
    api: async (url, options) => {
      request = { url, body: JSON.parse(options.body) };
      return {
        notificationImportant: true,
        notificationRegular: false,
        notificationLateTasks: false,
        notificationImportantNotes: false
      };
    },
    showToast: message => toasts.push(message),
    console
  });
  vm.runInContext(
    app.slice(app.indexOf('function saveSharedAccountPreference('), app.indexOf('function initializeTheme(')),
    context
  );

  await context.updateSessionSetting(input);

  assert.equal(request.url, 'api/preferences');
  assert.equal(request.body.notificationImportantNotes, false);
  assert.equal(context.notificationImportantNotes, false);
  assert.equal(toasts.at(-1), 'Meldingsvoorkeur opgeslagen');
  assert.equal(errorBox.textContent, '');
});
