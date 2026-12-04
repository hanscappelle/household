const THEME_KEY = 'ons-huishouden-thema';
const SHARED_ACCOUNT_KEY = 'ons-huishouden-gedeelde-sessie';
const BACKUP_FORMAT = 'ons-huishouden-backup';
const DAYS = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
const FREQUENCIES = { daily: 'Dagelijks', weekly: 'Wekelijks', monthly: 'Maandelijks', yearly: 'Jaarlijks', once: 'Eenmalig' };
const COLOR_PALETTES = [
  { id: 'forest', label: 'Bosgroen', description: 'De oorspronkelijke groene tinten' },
  { id: 'ocean', label: 'Oceaanblauw', description: 'Frisse blauw- en zeetinten' },
  { id: 'lavender', label: 'Lavendel', description: 'Zachte paarse tinten' },
  { id: 'terracotta', label: 'Terracotta', description: 'Warme aardetinten' }
];
const CUSTOM_TEXT_DEFAULTS = {
  websiteTitle: 'Ons huishouden',
  brandSubtitle: 'SAMEN THUIS',
  welcomeTitle: 'Fijn dat je er bent',
  welcomeText: 'Samen maken we van ons huis een fijne plek.',
  sidebarTitle: 'Een fijn thuis, doen we samen.',
  sidebarText: 'Een beetje overzicht maakt ruimte voor de leuke dingen.'
};
const CUSTOM_TEXT_LIMITS = { websiteTitle: 60, brandSubtitle: 40, welcomeTitle: 80, welcomeText: 160, sidebarTitle: 100, sidebarText: 200 };

function validateMealIdeas(ideas, members) {
  if (!Array.isArray(ideas)) throw new Error('De lijst met kookinspiratie is ongeldig.');
  const memberIds = new Set(members.map(member => member.id));
  const ids = new Set();
  for (const idea of ideas) {
    if (!idea || typeof idea !== 'object' || Array.isArray(idea) ||
      typeof idea.id !== 'string' || !idea.id.trim() || idea.id.includes('|') || ids.has(idea.id) ||
      typeof idea.name !== 'string' || !idea.name.trim() || idea.name.length > 120 ||
      !Array.isArray(idea.wishedBy) || new Set(idea.wishedBy).size !== idea.wishedBy.length ||
      !idea.wishedBy.every(id => typeof id === 'string' && memberIds.has(id))) {
      throw new Error('Een gerecht bevat ongeldige gegevens of onbekende gezinsleden.');
    }
    ids.add(idea.id);
  }
}

let state = null;
let revision = null;
let savedState = null;
let householdInfo = { members: [], invitations: [], canInvite: false };
let createdInvitationUrl = '';
let createdInvitationEmail = '';
let createdInvitationEmailSent = false;
let passwordResetSentEmail = '';
let accountEmail = '';
let currentUserId = '';
let currentRole = '';
let sharedAccount = false;
const isChild = () => currentRole === 'child';
let demoMode = false;
let themeBeforeDemo = 'light';
let colorPalette = 'forest';
let textSize = 'normal';
let notificationImportant = true;
let notificationRegular = false;
let notificationLateTasks = false;
let notificationImportantNotes = true;
let notificationRecipients = [];
let lastNotificationWarning = false;
let saving = false;
let needsRecovery = false;
let selectedDate = dateKey(new Date());
let appointmentMonth = parseDate(selectedDate);
appointmentMonth.setDate(1);
let appointmentCalendarDate = '';
let taskSearch = '';
let frequencyFilter = 'all';
let memberFilter = 'all';
let statusFilter = 'all';
let statusSort = 'none';
let activeMemberTaskMetric = null;
let pendingTaskCompletion = null;
let pendingBackupRestore = null;
let toastTimer;

function applyTheme(theme) {
  const dark = theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const button = document.querySelector('#theme-toggle');
  button.setAttribute('aria-pressed', String(dark));
  button.querySelector('[aria-hidden]').textContent = dark ? '☀' : '☾';
  button.querySelector('.theme-text').textContent = dark ? 'Licht' : 'Donker';
  document.querySelector('meta[name="theme-color"]').content = dark ? '#17231c' : '#f6f7f2';
}

function applyColorPalette(palette) {
  colorPalette = palette;
  document.documentElement.dataset.palette = palette;
}

function applyTextSize(size) {
  textSize = size;
  document.documentElement.dataset.textSize = size;
}

function loadSharedAccountPreference() {
  try {
    return localStorage.getItem(SHARED_ACCOUNT_KEY) === 'true';
  } catch (error) {
    console.error('Instelling voor gedeelde sessie laden mislukt:', error);
    throw new Error('De instelling voor de gedeelde sessie kon niet van dit apparaat worden geladen.');
  }
}

function saveSharedAccountPreference(enabled) {
  try {
    localStorage.setItem(SHARED_ACCOUNT_KEY, String(enabled));
  } catch (error) {
    console.error('Instelling voor gedeelde sessie opslaan mislukt:', error);
    throw new Error('De instelling voor de gedeelde sessie kon niet op dit apparaat worden opgeslagen.');
  }
}

async function updateSessionSetting(input) {
  const panel = input.closest(
    ['notificationImportant', 'notificationRegular', 'notificationLateTasks', 'notificationImportantNotes'].includes(input.name)
      ? '#notification-settings'
      : '#session-settings'
  );
  const errorBox = panel.querySelector('[role="alert"]');
  errorBox.textContent = '';
  if (['notificationImportant', 'notificationRegular', 'notificationLateTasks', 'notificationImportantNotes'].includes(input.name)) {
    const importantPreference = input.name === 'notificationImportant';
    const regularPreference = input.name === 'notificationRegular';
    const importantNotesPreference = input.name === 'notificationImportantNotes';
    const previousValue = importantPreference
      ? notificationImportant
      : regularPreference ? notificationRegular
        : importantNotesPreference ? notificationImportantNotes : notificationLateTasks;
    if (importantPreference) notificationImportant = input.checked;
    else if (regularPreference) notificationRegular = input.checked;
    else if (importantNotesPreference) notificationImportantNotes = input.checked;
    else notificationLateTasks = input.checked;
    if (demoMode) {
      showToast('Meldingsvoorkeur alleen voor deze demo aangepast');
      return;
    }
    try {
      const result = await api('api/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          colorPalette,
          textSize,
          notificationImportant,
          notificationRegular,
          notificationLateTasks,
          notificationImportantNotes
        })
      });
      notificationImportant = result.notificationImportant;
      notificationRegular = result.notificationRegular;
      notificationLateTasks = result.notificationLateTasks;
      notificationImportantNotes = result.notificationImportantNotes;
      showToast('Meldingsvoorkeur opgeslagen');
    } catch (error) {
      console.error('Meldingsvoorkeur opslaan mislukt:', error);
      if (importantPreference) notificationImportant = previousValue;
      else if (regularPreference) notificationRegular = previousValue;
      else if (importantNotesPreference) notificationImportantNotes = previousValue;
      else notificationLateTasks = previousValue;
      input.checked = previousValue;
      errorBox.textContent = `Meldingsvoorkeur opslaan is niet gelukt: ${error.message}`;
    }
    return;
  }
  if (input.name === 'sharedAccount') {
    try {
      saveSharedAccountPreference(input.checked);
      sharedAccount = input.checked;
      document.querySelector('#shared-account-banner').hidden = !sharedAccount;
      showToast('Gedeelde sessie-instelling opgeslagen op dit apparaat');
    } catch (error) {
      errorBox.textContent = error.message;
      input.checked = sharedAccount;
    }
    return;
  }
  if (input.name !== 'speakButtonsForAdults' || isChild()) return;
  const customization = {
    ...state.customization,
    speakButtonsForAdults: input.checked
  };
  const nextState = { ...state, customization };
  if (await save(nextState)) {
    state = nextState;
    render();
    showToast('Spraakinstelling opgeslagen');
  } else {
    errorBox.textContent = 'De spraakinstelling kon niet worden opgeslagen.';
  }
}

function initializeTheme() {
  try {
    applyTheme(localStorage.getItem(THEME_KEY));
  } catch (error) {
    console.error('Thema laden mislukt:', error);
    alert('De opgeslagen weergavevoorkeur kon niet worden geladen.');
    applyTheme('light');
  }
}

async function api(url, options = {}) {
  if (demoMode) throw new Error('Deze accountfunctie is niet beschikbaar in de demomodus.');
  const response = await fetch(url, { credentials: 'same-origin', ...options });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || 'Het verzoek is mislukt.');
    error.status = response.status;
    throw error;
  }
  return result;
}

async function save(nextState = state, { mergeOnConflict = true } = {}) {
  if (demoMode) return true;
  const attempted = structuredClone(nextState);
  lastNotificationWarning = false;
  saving = true;
  let writeConfirmed = false;
  document.querySelector('#app').inert = true;
  document.querySelector('#modal').inert = true;
  try {
    let candidate = attempted;
    let candidateRevision = revision;
    for (let attempt = 0; attempt < 4; attempt++) {
      let result;
      try {
        result = await api('api/state', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ data: candidate, revision: candidateRevision })
        });
      } catch (error) {
        if (error.status !== 409 || !mergeOnConflict || attempt === 3) throw error;
        const latest = await api('api/state');
        if (latest.email !== accountEmail || latest.role !== currentRole) {
          throw new Error('Het aangemelde account is gewijzigd. Herlaad voordat je verdergaat.');
        }
        const remote = validateBackup({ format: BACKUP_FORMAT, version: 1, data: latest.data });
        candidate = validateBackup({
          format: BACKUP_FORMAT,
          version: 1,
          data: mergeHouseholdState(savedState, attempted, remote)
        });
        candidateRevision = latest.revision;
        continue;
      }
      writeConfirmed = true;
      if (!Number.isSafeInteger(result.revision) || result.revision !== candidateRevision + 1) {
        throw new Error('De server gaf een ongeldige revisie terug.');
      }
      if (result.data === undefined) {
        const latest = await api('api/state');
        if (latest.email !== accountEmail || latest.role !== currentRole) {
          throw new Error('Het aangemelde account is gewijzigd. Herlaad voordat je verdergaat.');
        }
        if (!Number.isSafeInteger(latest.revision) || latest.revision < result.revision) {
          throw new Error('De server gaf een verouderde of ongeldige revisie terug.');
        }
        result = latest;
      }
      const confirmed = validateBackup({ format: BACKUP_FORMAT, version: 1, data: result.data });
      for (const key of Object.keys(nextState)) delete nextState[key];
      Object.assign(nextState, confirmed);
      state = nextState;
      savedState = structuredClone(confirmed);
      revision = result.revision;
      lastNotificationWarning = result.notificationWarning === true;
      return true;
    }
  } catch (error) {
    console.error('Gegevens opslaan mislukt:', error);
    state = attempted;
    needsRecovery = true;
    document.querySelector('#modal').close();
    document.querySelector('#recovery-title').textContent = writeConfirmed
      ? 'Opgeslagen gegevens niet geladen'
      : 'Opslaan niet bevestigd';
    document.querySelector('#recovery-message').textContent = writeConfirmed
      ? `De wijziging is opgeslagen, maar de opgeslagen gegevens konden niet worden geladen: ${error.message}`
      : `De wijziging is niet bevestigd: ${error.message}`;
    document.querySelector('#recovery-export').hidden = isChild();
    document.querySelector('#recovery-advice').textContent = writeConfirmed
      ? 'Herlaad om de meest recente gegevens op de server te bekijken.'
      : isChild()
        ? 'Herlaad om de gegevens op de server te bekijken. Je laatste wijziging is mogelijk niet opgeslagen.'
        : 'Download eventueel eerst een back-up van je laatste wijziging. Herlaad daarna om de gegevens op de server te bekijken. Een back-up terugzetten vervangt ook de nieuwere gegevens op de server.';
    document.querySelector('#recovery').hidden = false;
    return false;
  } finally {
    saving = false;
    if (!needsRecovery) {
      document.querySelector('#app').inert = false;
      document.querySelector('#modal').inert = false;
    }
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function linkifyNoteDescription(value) {
  const parts = String(value ?? '').split(/(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/gi);
  return parts.map((part, index) => {
    if (index % 2 === 0) return escapeHtml(part).replace(/\n/g, '<br>');

    let url = part;
    while (/[.,!?;:]$/.test(url)) url = url.slice(0, -1);
    while (/[)\]}]$/.test(url)) {
      const closing = url.at(-1);
      const opening = closing === ')' ? '(' : closing === ']' ? '[' : '{';
      if ([...url].filter(character => character === closing).length <= [...url].filter(character => character === opening).length) break;
      url = url.slice(0, -1);
    }

    if (!url) return escapeHtml(part);
    const href = /^www\./i.test(url) ? `https://${url}` : url;
    return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>${escapeHtml(part.slice(url.length))}`;
  }).join('');
}

function capitalizeFirst(value) {
  const characters = Array.from(value.trim());
  if (!characters.length) return '';
  characters[0] = characters[0].toLocaleUpperCase('nl-BE');
  return characters.join('');
}

function capitalizedField(input) {
  const value = capitalizeFirst(input.value);
  if (input.maxLength >= 0 && value.length > input.maxLength) {
    input.setCustomValidity('De tekst is na het toevoegen van een hoofdletter te lang.');
    input.reportValidity();
    return null;
  }
  return value;
}

function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function parseDate(key) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function addDays(date, amount) {
  const result = new Date(date);
  result.setDate(result.getDate() + amount);
  return result;
}

function monday(date) {
  return addDays(date, -((date.getDay() + 6) % 7));
}

function isoWeek(date) {
  const utc = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  utc.setUTCDate(utc.getUTCDate() + 4 - (utc.getUTCDay() || 7));
  const first = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  return Math.ceil(((utc - first) / 86400000 + 1) / 7);
}

function formatDate(date, options) {
  return new Intl.DateTimeFormat('nl-BE', options).format(date);
}

function membersForAssignment(ids) {
  return (Array.isArray(ids) ? ids : ids ? [ids] : [])
    .map(id => state.members.find(member => member.id === id))
    .filter(Boolean);
}

function schedulesFor(task) {
  return task.schedules || [task];
}

function frequencyLabel(task) {
  if (task.flexibleSchedule) {
    return `${FREQUENCIES[task.frequency]} · Vrij in te plannen${task.freeToTake ? ' · Voor iedereen' : ''}`;
  }
  return task.schedules ? 'Gecombineerd' : FREQUENCIES[task.frequency];
}

function assignedMemberIds(task) {
  if (task.freeToTake) return [];
  if (task.flexibleSchedule) return (task.memberIds || (task.memberId ? [task.memberId] : []))
    .filter(id => state.members.some(member => member.id === id));
  if (task.schedules) return [...new Set(task.schedules.flatMap(assignedMemberIds))];
  const assignments = task.frequency === 'daily' ? Object.values(task.dailyAssignments) :
    task.frequency === 'weekly' ? Object.values(task.weeklyAssignments) : [task.memberIds || (task.memberId ? [task.memberId] : [])];
  return [...new Set(assignments.flatMap(ids => Array.isArray(ids) ? ids : ids ? [ids] : [])
    .filter(id => state.members.some(member => member.id === id)))];
}

function scheduledMembersOn(task, date) {
  if (task.freeToTake) return [];
  if (task.flexibleSchedule) return membersForAssignment(task.memberIds || (task.memberId ? [task.memberId] : []));
  if (task.schedules) {
    const schedule = task.schedules.find(part => occursOn(part, date));
    return schedule ? scheduledMembersOn(schedule, date) : [];
  }
  let ids = task.memberIds || (task.memberId ? [task.memberId] : []);
  if (task.frequency === 'daily') ids = task.dailyAssignments[date.getDay() || 7];
  if (task.frequency === 'weekly') ids = task.weeklyAssignments[isoWeek(date) % 2 === 0 ? 'even' : 'odd'];
  return (Array.isArray(ids) ? ids : ids ? [ids] : [])
    .map(id => state.members.find(member => member.id === id))
    .filter(Boolean);
}

function completionMemberId(assignedMemberId, record) {
  const completedByMemberId = record && typeof record === 'object' ? record.completedByMemberId : '';
  return completedByMemberId && state.members.some(member => member.id === completedByMemberId)
    ? completedByMemberId
    : assignedMemberId;
}

function membersOn(task, date) {
  const assignedMembers = scheduledMembersOn(task, date);
  const completion = state.completed[completionKey(task, date)];
  if (task.freeToTake) {
    const completedBy = state.members.find(member => member.id === completion?.completedByMemberId);
    return completedBy ? [completedBy] : assignedMembers;
  }
  if (completion?.memberCompletions) {
    return assignedMembers.map(member => {
      const completedByMemberId = completionMemberId(member.id, completion.memberCompletions[member.id]);
      return state.members.find(item => item.id === completedByMemberId) || member;
    });
  }
  if (completion?.completedByMemberId && assignedMembers.length === 1) {
    const completedBy = state.members.find(member => member.id === completion.completedByMemberId);
    if (completedBy) return [completedBy];
  }
  return assignedMembers;
}

function occursOn(task, date) {
  if (task.flexibleSchedule) {
    return Boolean(globalThis.flexibleTaskOccurrenceDate(
      task, dateKey(date), task.flexibleSince || task.createdAt || dateKey(date), state.completed
    )) && (task.freeToTake || membersOn(task, date).length > 0);
  }
  if (task.freeToTake) {
    return schedulesFor(task).some(schedule => {
      if (schedule.frequency === 'daily') return true;
      if (schedule.frequency === 'weekly') return schedule.weekday === (date.getDay() || 7);
      if (schedule.frequency === 'monthly') return schedule.monthDay === date.getDate();
      if (schedule.frequency === 'once') return schedule.date === dateKey(date);
      return schedule.frequency === 'yearly' && schedule.date?.slice(5) === dateKey(date).slice(5);
    });
  }
  if (task.schedules) return task.schedules.some(part => occursOn(part, date));
  if (!membersOn(task, date).length) return false;
  const weekday = date.getDay() || 7;
  if (task.frequency === 'daily') return true;
  if (task.frequency === 'weekly') return task.weekday === weekday;
  if (task.frequency === 'monthly') return task.monthDay === date.getDate();
  if (task.frequency === 'once') return task.date === dateKey(date);
  return task.frequency === 'yearly' && task.date?.slice(5) === dateKey(date).slice(5);
}

function isScheduled(task) {
  if (task.flexibleSchedule) {
    return Object.hasOwn(FREQUENCIES, task.frequency) &&
      (task.frequency !== 'once' || validBackupDate(task.date)) &&
      (task.freeToTake || assignedMemberIds(task).length > 0);
  }
  if (task.freeToTake) {
    return schedulesFor(task).some(schedule => {
      if (schedule.frequency === 'daily') return true;
      if (schedule.frequency === 'weekly') return Number.isInteger(schedule.weekday) && schedule.weekday >= 1 && schedule.weekday <= 7;
      if (schedule.frequency === 'monthly') return Number.isInteger(schedule.monthDay) && schedule.monthDay >= 1 && schedule.monthDay <= 31;
      if (schedule.frequency === 'once') return validBackupDate(schedule.date);
      return schedule.frequency === 'yearly' && /^\d{4}-\d{2}-\d{2}$/.test(schedule.date || '') &&
        validBackupDate(schedule.date);
    });
  }
  return schedulesFor(task).some(schedule => {
    if (schedule.frequency === 'daily') {
      return DAYS.some((_, index) => membersForAssignment(schedule.dailyAssignments[index + 1]).length);
    }
    if (schedule.frequency === 'weekly') {
      return Number.isInteger(schedule.weekday) && schedule.weekday >= 1 && schedule.weekday <= 7 &&
        ['even', 'odd'].some(week => membersForAssignment(schedule.weeklyAssignments[week]).length);
    }
    if (!membersForAssignment(schedule.memberIds || (schedule.memberId ? [schedule.memberId] : [])).length) return false;
    if (schedule.frequency === 'monthly') return Number.isInteger(schedule.monthDay) && schedule.monthDay >= 1 && schedule.monthDay <= 31;
    if (schedule.frequency === 'once') return validBackupDate(schedule.date);
    if (schedule.frequency === 'yearly' && /^\d{4}-\d{2}-\d{2}$/.test(schedule.date)) {
      const date = parseDate(schedule.date);
      return !Number.isNaN(date.getTime()) && dateKey(date) === schedule.date;
    }
    return false;
  });
}

function tasksOn(date) {
  const selectedDateKey = dateKey(date);
  return state.tasks.filter(task => task.flexibleSchedule
    ? Boolean(globalThis.flexibleTaskOccurrenceDate(task, selectedDateKey, task.flexibleSince || task.createdAt || selectedDateKey, state.completed)) &&
      (task.freeToTake || membersOn(task, date).length > 0)
    : task.freeToTake
      ? Boolean(globalThis.freeTaskOccurrenceDate(task, selectedDateKey, task.freeSince || task.createdAt || selectedDateKey, state.completed))
      : occursOn(task, date));
}

function birthdaysOn(date) {
  return state.members.filter(member => {
    if (!member.birthDate || !validBackupDate(member.birthDate)) return false;
    const birthDate = parseDate(member.birthDate);
    if (date.getFullYear() <= birthDate.getFullYear()) return false;
    const leapBirthday = birthDate.getMonth() === 1 && birthDate.getDate() === 29;
    const leapYear = new Date(date.getFullYear(), 1, 29).getMonth() === 1;
    const month = leapBirthday && !leapYear ? 2 : birthDate.getMonth();
    const day = leapBirthday && !leapYear ? 1 : birthDate.getDate();
    return date.getMonth() === month && date.getDate() === day;
  });
}

function completionKey(task, date) {
  const occurrenceDate = task.flexibleSchedule
    ? globalThis.flexibleTaskOccurrenceDate(task, dateKey(date), task.flexibleSince || task.createdAt || dateKey(date), state.completed)
    : task.freeToTake
      ? globalThis.freeTaskOccurrenceDate(task, dateKey(date), task.freeSince || task.createdAt || dateKey(date), state.completed)
      : dateKey(date);
  return `${task.id}|${occurrenceDate || dateKey(date)}`;
}

function completionAssignmentsToRestore(task, date, completedByMemberId) {
  if (!completedByMemberId || !isDone(task, date, completedByMemberId)) return null;
  const completion = state.completed[completionKey(task, date)];
  if (task.freeToTake) {
    return completion && typeof completion === 'object' && !completion.memberCompletions &&
      completion.completedByMemberId === completedByMemberId
      ? { freeToTake: true, memberIds: [] }
      : null;
  }
  const assignedMembers = scheduledMembersOn(task, date);
  if (completion?.memberCompletions) {
    const memberIds = assignedMembers
      .filter(member => {
        const record = completion.memberCompletions[member.id];
        return record && completionMemberId(member.id, record) === completedByMemberId &&
          member.id !== completedByMemberId;
      })
      .map(member => member.id);
    return memberIds.length ? { freeToTake: false, memberIds } : null;
  }
  if (assignedMembers.length !== 1) return null;
  const [assignedMember] = assignedMembers;
  return completionMemberId(assignedMember.id, completion) === completedByMemberId &&
    assignedMember.id !== completedByMemberId
    ? { freeToTake: false, memberIds: [assignedMember.id] }
    : null;
}

function isDone(task, date, memberId) {
  const completion = state.completed[completionKey(task, date)];
  const completedOnDate = record => {
    if (!task.flexibleSchedule) return Boolean(record);
    const completedAt = completionDate(record);
    return completedAt ? completedAt <= dateKey(date) : Boolean(record);
  };
  if (!completion || typeof completion !== 'object' || !completion.memberCompletions) return completedOnDate(completion);
  if (memberId) {
    const record = Object.entries(completion.memberCompletions).find(([assignedMemberId, item]) =>
      completionMemberId(assignedMemberId, item) === memberId)?.[1];
    return completedOnDate(record);
  }
  const members = membersOn(task, date);
  return members.length > 0 && members.every(member => isDone(task, date, member.id));
}

function completionDate(value) {
  return value && typeof value === 'object' && validBackupDate(value.completedAt)
    ? value.completedAt
    : null;
}

function isLate(task, date, memberId) {
  if (task.flexibleSchedule) return false;
  const completion = state.completed[completionKey(task, date)];
  const record = completion?.memberCompletions
    ? Object.entries(completion.memberCompletions).find(([assignedMemberId, item]) =>
      completionMemberId(assignedMemberId, item) === memberId)?.[1]
    : completion;
  const completedAt = completionDate(record);
  return completedAt !== null && completedAt > dateKey(date);
}

function showToast(message) {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2500);
}

function avatar(member, index) {
  const initials = member.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  return `<span class="avatar c${index % 5}">${escapeHtml(initials)}</span>`;
}

function mealAvatar(idea) {
  const initials = idea.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  const color = [...idea.id].reduce((sum, character) => sum + character.charCodeAt(0), 0) % 5;
  return `<span class="avatar c${color} meal-avatar" aria-hidden="true">${escapeHtml(initials)}</span>`;
}

function memberDetails(member) {
  const today = new Date();
  if (member.birthDate) {
    const birthDate = parseDate(member.birthDate);
    const birthdayPending = today.getMonth() < birthDate.getMonth() ||
      (today.getMonth() === birthDate.getMonth() && today.getDate() < birthDate.getDate());
    return `${today.getFullYear() - birthDate.getFullYear() - Number(birthdayPending)} jaar`;
  }
  if (member.birthYear != null) return `${today.getFullYear() - member.birthYear} jaar (op basis van geboortejaar)`;
  if (member.age != null) return `Eerder opgegeven leeftijd: ${member.age} jaar`;
  return 'Geboortedatum nog niet ingevuld';
}

function currentMember() {
  return state.members.find(item => item.email?.toLowerCase() === accountEmail.toLowerCase());
}

function currentAuthorName() {
  return currentMember()?.name || accountEmail;
}

function taskMenu(task, date, memberId) {
  if (isChild()) return '';
  const id = escapeHtml(task.id);
  const title = escapeHtml(task.title);
  const memberData = memberId ? ` data-member-id="${escapeHtml(memberId)}"` : '';
  const lateAction = isLate(task, date, memberId)
    ? `<button type="button" data-action="mark-not-late" data-id="${id}" data-date="${dateKey(date)}"${memberData}>Niet te laat</button>`
    : '';
  const notPerformedByMeAction = completionAssignmentsToRestore(task, date, memberId)
    ? `<button type="button" data-action="mark-not-performed-by-me" data-id="${id}" data-date="${dateKey(date)}"${memberData}>Niet door mij uitgevoerd</button>`
    : '';
  return `<div class="note-menu-wrap task-menu-wrap"><button type="button" class="note-menu-trigger task-action" data-action="toggle-note-menu" aria-label="Acties voor ${title}" aria-expanded="false">···</button><div class="note-actions-menu" hidden><button type="button" data-action="edit-task" data-id="${id}">Taak bewerken</button>${notPerformedByMeAction}${lateAction}</div></div>`;
}

function taskSchedule(task) {
  if (task.frequency === 'once') {
    const date = task.date ? formatDate(parseDate(task.date), { day: 'numeric', month: 'long', year: 'numeric' }) : 'Nog geen datum gekozen';
    const flexible = task.flexibleSchedule ? 'Vrij in te plannen · ' : '';
    if (task.freeToTake) return `${flexible}Voor iedereen · ${date}`;
    const members = membersForAssignment(task.memberIds || (task.memberId ? [task.memberId] : []));
    return `${flexible}${members.map(member => member.name).join(', ') || 'Nog niet toegewezen'} · ${date}`;
  }
  if (task.flexibleSchedule) {
    if (task.freeToTake) return 'Vrij in te plannen · Voor iedereen';
    const members = membersForAssignment(task.memberIds || (task.memberId ? [task.memberId] : []));
    return `Vrij in te plannen${members.length ? ` · ${members.map(member => member.name).join(', ')}` : ''}`;
  }
  if (task.freeToTake) return 'Voor iedereen';
  if (task.schedules) return task.schedules.map(part => `${FREQUENCIES[part.frequency]}: ${part.frequency === 'monthly' || part.frequency === 'yearly' ? `${membersForAssignment(part.memberIds || (part.memberId ? [part.memberId] : [])).map(member => member.name).join(', ') || 'Niet toegewezen'} · ` : ''}${taskSchedule(part)}`).join(' | ');
  if (task.frequency === 'daily') {
    const days = DAYS.map((day, index) => {
      const members = membersForAssignment(task.dailyAssignments[index + 1]);
      return members.length ? `${day}: ${members.map(member => member.name).join(', ')}` : '';
    }).filter(Boolean);
    return days.length ? days.join(' · ') : 'Nog niet ingepland';
  }
  if (task.frequency === 'weekly') {
    const weeks = ['even', 'odd'].map(parity => {
      const members = membersForAssignment(task.weeklyAssignments[parity]);
      return members.length ? `${parity === 'even' ? 'even' : 'oneven'}: ${members.map(member => member.name).join(', ')}` : '';
    }).filter(Boolean);
    return weeks.length ? `${DAYS[task.weekday - 1]} · ${weeks.join(' · ')}` : 'Nog niet ingepland';
  }
  if (!membersForAssignment(task.memberIds || (task.memberId ? [task.memberId] : [])).length) return 'Nog niet toegewezen';
  if (task.frequency === 'monthly') return `Dag ${task.monthDay} van de maand`;
  return task.date ? formatDate(parseDate(task.date), { day: 'numeric', month: 'long' }) : 'Nog geen datum gekozen';
}

function renderLoadDistribution(title, loads) {
  const maxLoad = Math.max(0, ...loads.map(item => item.count));
  return `<section class="daily-load"><strong>${escapeHtml(title)}</strong><ul>${loads.map(({ member, count }) => `<li><span class="load-name">${escapeHtml(member.name)}</span><span class="load-track" aria-hidden="true"><span class="load-bar" style="width:${maxLoad ? count / maxLoad * 100 : 0}%"></span></span><span class="load-count">${count} ${count === 1 ? 'taak' : 'taken'}</span></li>`).join('')}</ul></section>`;
}

function speakButton(action, id, text, title, speechText, visibleLabel = '') {
  if (!isChild() && state.customization.speakButtonsForAdults !== true) return '';
  const speechData = speechText ? ` data-speech-text="${escapeHtml(speechText)}"` : '';
  return `<button type="button" class="task-speak" data-action="${escapeHtml(action)}" data-id="${escapeHtml(id)}"${speechData} aria-label="${escapeHtml(text)} voorlezen" title="${escapeHtml(title)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/></svg>${visibleLabel ? `<span>${escapeHtml(visibleLabel)}</span>` : ''}</button>`;
}

function taskSpeechTitle(title) {
  return String(title ?? '')
    .replace(/(?:[#*0-9]\uFE0F?\u20E3)|[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\uFE0E\uFE0F\u20E3\u200D\u{E0020}-\u{E007F}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function taskSpeechText(task, done, date) {
  let scheduledFor = '';
  if (date && task.freeToTake && task.flexibleSchedule) {
    scheduledFor = 'Deze taak is voor iedereen en blijft deze periode in de planning staan tot ze is afgerond.';
  } else if (date && task.freeToTake) scheduledFor = 'Deze taak is voor iedereen.';
  else if (date) {
    const members = membersOn(task, date).map(member => member.name);
    scheduledFor = members.length
      ? `Deze taak is ingepland voor ${members.join(', ')}.`
      : 'Deze taak is niet aan een gezinslid toegewezen.';
  }
  const title = taskSpeechTitle(task.title);
  return `${title || 'Taak'}.${task.important ? ' Belangrijke taak.' : ''} ${done ? 'Deze taak is al uitgevoerd.' : 'Deze taak is nog niet uitgevoerd.'} ${scheduledFor}`;
}

function memberSpeechText(member, tasks, date) {
  const completed = tasks.filter(task => isDone(task, date, member.id)).length;
  const dateLabel = formatDate(date, { weekday: 'long', day: 'numeric', month: 'long' });
  const completedText = `${completed} ${completed === 1 ? 'taak' : 'taken'}`;
  const totalText = `${tasks.length} ${tasks.length === 1 ? 'taak' : 'taken'}`;
  return `${member.name}. Op ${dateLabel}: ${completedText} van ${totalText} uitgevoerd.`;
}

function mealSpeechText(idea, rank = [...state.mealIdeas]
  .sort((a, b) => b.wishedBy.length - a.wishedBy.length)
  .findIndex(item => item.id === idea.id) + 1) {
  const members = state.members.filter(member => idea.wishedBy.includes(member.id)).map(member => member.name);
  const interest = members.length
    ? `${idea.name}. Zin in dit gerecht: ${members.join(', ')}.`
    : `${idea.name}. Nog niemand heeft aangegeven zin te hebben in dit gerecht.`;
  return `${interest} Dit gerecht staat op plek ${rank}.`;
}

function renderTaskRows(tasks, date, memberId) {
  return tasks.map(task => {
    const done = memberId ? isDone(task, date, memberId) : isDone(task, date);
    const memberData = memberId ? ` data-member-id="${escapeHtml(memberId)}"` : '';
    return `<div class="task-row planned-task-row ${done ? 'done' : ''}"><label class="task-completion"><input class="check" type="checkbox" data-action="complete" data-id="${escapeHtml(task.id)}"${memberData} aria-label="${escapeHtml(task.title)} afronden" ${done ? 'checked' : ''}><span class="task-info"><strong>${escapeHtml(task.title)}${task.important ? '<span class="important-icon" title="Belangrijke taak" aria-label="Belangrijke taak"><svg viewBox="0 0 16 16" focusable="false"><circle cx="8" cy="8" r="7"/><path class="important-icon-mark" d="M8 3.8v5.1M8 11.5v.1"/></svg></span>' : ''}</strong><small>${frequencyLabel(task)}</small>${isLate(task, date, memberId) ? '<small class="late-label">Te laat uitgevoerd</small>' : ''}</span></label>${speakButton('speak-task', task.id, task.title, 'Taak voorlezen', taskSpeechText(task, done))}${taskMenu(task, date, memberId)}</div>`;
  }).join('');
}

function appointmentLabel(appointment) {
  const start = formatDate(parseDate(appointment.startDate), { day: 'numeric', month: 'long', year: 'numeric' });
  const end = formatDate(parseDate(appointment.endDate), { day: 'numeric', month: 'long', year: 'numeric' });
  if (appointment.allDay) return `${start}${appointment.startDate === appointment.endDate ? '' : ` – ${end}`} · Hele dag`;
  return appointment.startDate === appointment.endDate
    ? `${start} · ${appointment.startTime} – ${appointment.endTime}`
    : `${start} ${appointment.startTime} – ${end} ${appointment.endTime}`;
}

function appointmentsOn(date) {
  const key = dateKey(date);
  return state.appointments.flatMap(item => appointmentOccurrences(item, key, key))
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) ||
      `${a.startDate}T${a.startTime}`.localeCompare(`${b.startDate}T${b.startTime}`) ||
      a.title.localeCompare(b.title, 'nl'));
}

function renderAppointmentRows(appointments) {
  return appointments.map(item => `<div class="task-row appointment-row"><span class="appointment-icon" role="img" aria-label="Afspraak"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18"/></svg></span><span class="task-info"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(appointmentLabel(item))}${item.occurrenceDate ? ' · Herhalende afspraak' : ''}</small></span>${speakButton('speak-appointment', item.id, item.title, 'Afspraak voorlezen', appointmentSpeechText(item))}${isChild() ? '' : `<button type="button" class="text-button" data-action="edit-appointment" data-id="${escapeHtml(item.id)}"${item.occurrenceDate ? ` data-occurrence-date="${escapeHtml(item.occurrenceDate)}"` : ''} aria-label="${escapeHtml(item.title)} bewerken">Bewerken</button>`}</div>`).join('');
}

function appointmentSpeechText(appointment) {
  const title = taskSpeechTitle(appointment.title);
  const recurrence = appointment.occurrenceDate ? ' Dit is een herhalende afspraak.' : '';
  return `${title || 'Afspraak'}. ${appointmentLabel(appointment)}.${recurrence}`;
}

function confirmTaskCompletion(task, date, memberId) {
  pendingTaskCompletion = { taskId: task.id, date: dateKey(date), memberId };
  const currentlyDone = memberId ? isDone(task, date, memberId) : isDone(task, date);
  const dialog = document.querySelector('#modal');
  const taskSpeech = `${taskSpeechText(task, currentlyDone, date)} Gebruik de groene knop als je deze taak al gedaan hebt, de rode knop wanneer je deze nog moet doen.`;
  document.querySelector('#modal-content').innerHTML = `<div class="modal-inner task-confirmation"><div class="modal-head"><div><h2 id="modal-title">Heb je deze taak al uitgevoerd?</h2></div><button type="button" class="close" data-action="close-modal" aria-label="Sluiten">×</button></div><div class="task-confirmation-title"><strong>${escapeHtml(task.title)}</strong>${speakButton('speak-task', task.id, task.title, 'Taak voorlezen', taskSpeech)}${task.important ? '<span>Belangrijke taak</span>' : ''}</div><div class="modal-actions task-confirm-actions"><button type="button" class="button" data-action="task-completion-answer" data-checked="true"><span aria-hidden="true">✓</span> Ja</button><button type="button" class="button secondary" data-action="task-completion-answer" data-checked="false"><span aria-hidden="true">✕</span> Nee</button></div></div>`;
  dialog.showModal();
  dialog.querySelector('.modal-actions [data-action="task-completion-answer"]').focus();
}

async function updateTaskCompletion({ taskId, date, memberId, checked }) {
  const task = state.tasks.find(item => item.id === taskId);
  if (!task) return;
  const selectedDate = parseDate(date);
  const completedAt = dateKey(task.flexibleSchedule ? selectedDate : new Date());
  const key = completionKey(task, selectedDate);
  const existing = state.completed[key];
  const assignedMemberIds = scheduledMembersOn(task, selectedDate).map(member => member.id);
  const assignedMemberId = existing?.memberCompletions
    ? Object.entries(existing.memberCompletions).find(([id, record]) =>
      completionMemberId(id, record) === memberId)?.[0] || memberId
    : assignedMemberIds.includes(memberId) ? memberId : assignedMemberIds[0] || memberId;
  const usesMemberCompletions = !task.freeToTake &&
    (Boolean(existing?.memberCompletions) || assignedMemberIds.length > 1);
  if (usesMemberCompletions) {
    if (!assignedMemberIds.includes(assignedMemberId)) {
      console.error('De afgevinkte gezinslid hoort niet bij deze taak.');
      render();
      return;
    }
    const memberCompletions = existing?.memberCompletions
      ? Object.entries(existing.memberCompletions).filter(([id]) => id !== assignedMemberId)
      : assignedMemberIds.filter(id => id !== assignedMemberId).map(id => [id, existing]);
    if (checked) {
      const completion = { completedAt };
      if (!sharedAccount) {
        const member = currentMember();
        if (member) completion.completedByMemberId = member.id;
      }
      if (!demoMode) completion.completedByUserId = currentUserId;
      memberCompletions.push([assignedMemberId, completion]);
    }
    const records = Object.fromEntries(memberCompletions);
    if (Object.keys(records).length) state.completed[key] = { memberCompletions: records };
    else delete state.completed[key];
  } else if (checked) {
    const completion = { completedAt };
    if (!sharedAccount) {
      const member = currentMember();
      if (member) completion.completedByMemberId = member.id;
    }
    if (!demoMode) completion.completedByUserId = currentUserId;
    state.completed[key] = completion;
  } else delete state.completed[key];
  if (await save()) {
    render();
    if (lastNotificationWarning) showToast('Taakstatus opgeslagen, maar e-mailmelding versturen is mislukt.');
  }
}

async function markCompletionNotLate({ taskId, date, memberId }) {
  if (isChild()) return;
  const task = state.tasks.find(item => item.id === taskId);
  if (!task) return;
  const selectedDate = parseDate(date);
  if (!isLate(task, selectedDate, memberId)) return;
  const key = completionKey(task, selectedDate);
  const completion = state.completed[key];
  if (completion?.memberCompletions && memberId) {
    const record = completion.memberCompletions[memberId];
    if (!record || typeof record !== 'object') return;
    state.completed[key] = {
      ...completion,
      memberCompletions: {
        ...completion.memberCompletions,
        [memberId]: { ...record, completedAt: dateKey(selectedDate) }
      }
    };
  } else if (completion && typeof completion === 'object') {
    state.completed[key] = { ...completion, completedAt: dateKey(selectedDate) };
  } else {
    return;
  }
  if (await save()) {
    render();
    showToast('Taak gemarkeerd als niet te laat');
  }
}

async function markCompletionNotPerformedByMe({ taskId, date, memberId }) {
  if (isChild()) return;
  const task = state.tasks.find(item => item.id === taskId);
  if (!task) return;
  const selectedDate = parseDate(date);
  const assignmentToRestore = completionAssignmentsToRestore(task, selectedDate, memberId);
  if (!assignmentToRestore) return;
  const key = completionKey(task, selectedDate);
  const completion = state.completed[key];
  if (assignmentToRestore.freeToTake) {
    const { completedByMemberId, ...record } = completion;
    state.completed[key] = record;
  } else if (completion.memberCompletions) {
    const memberCompletions = { ...completion.memberCompletions };
    for (const assignedMemberId of assignmentToRestore.memberIds) {
      const { completedByMemberId, ...record } = memberCompletions[assignedMemberId];
      memberCompletions[assignedMemberId] = record;
    }
    state.completed[key] = { ...completion, memberCompletions };
  } else {
    const { completedByMemberId, ...record } = completion;
    state.completed[key] = record;
  }
  if (await save()) {
    render();
    showToast('De oorspronkelijke taakverdeling is hersteld');
  }
}

function speakText(text) {
  if (typeof window.HouseholdAndroid?.speakTask === 'function') {
    try {
      window.HouseholdAndroid.speakTask(text);
    } catch (error) {
      console.error('Voorlezen mislukt:', error);
      showToast('Voorlezen is niet gelukt. Controleer de spraakinstellingen van je apparaat.');
    }
    return;
  }
  if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
    showToast('Voorlezen is niet beschikbaar op dit apparaat.');
    return;
  }
  try {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'nl-BE';
    utterance.onerror = event => {
      if (event.error === 'canceled' || event.error === 'interrupted') return;
      console.error('Voorlezen mislukt:', event.error);
      showToast('Voorlezen is niet gelukt. Controleer de spraakinstellingen van je apparaat.');
    };
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  } catch (error) {
    console.error('Voorlezen mislukt:', error);
    showToast('Voorlezen is niet gelukt. Controleer de spraakinstellingen van je apparaat.');
  }
}

function speakItem(action, id, speechText) {
  const item = (action === 'speak-task' ? state.tasks :
    action === 'speak-member' ? state.members :
      action === 'speak-meal' ? state.mealIdeas :
        action === 'speak-appointment' ? state.appointments : state.notes)
    .find(entry => entry.id === id);
  if (!item) {
    console.error('De tekst om voor te lezen is niet gevonden.');
    showToast('De tekst om voor te lezen kon niet worden gevonden.');
    return;
  }
  speakText(action === 'speak-task' ? speechText || taskSpeechText(item, false) :
    action === 'speak-meal' ? speechText || mealSpeechText(item) :
      action === 'speak-member' ? speechText || item.name :
        action === 'speak-appointment' ? speechText || appointmentSpeechText(item) : `${item.title}. ${item.description}`);
}

function memberStatistics(member) {
  if (!validBackupDate(member.createdAt)) return null;
  const start = parseDate(member.createdAt);
  const end = parseDate(dateKey(new Date()));
  let scheduled = 0;
  let completed = 0;
  let completedLate = 0;
  for (let date = start; date <= end; date = addDays(date, 1)) {
    for (const task of state.tasks) {
      if (occursOn(task, date) && membersOn(task, date).some(assigned => assigned.id === member.id)) {
        scheduled += 1;
        if (isDone(task, date, member.id)) completed += 1;
        if (isLate(task, date, member.id)) completedLate += 1;
      }
    }
  }
  const creator = demoMode ? member.id : householdInfo.members.find(item =>
    item.email.toLowerCase() === member.email?.toLowerCase())?.id;
  const collections = [
    { key: 'tasks', label: 'Aangemaakte taken' },
    { key: 'groceries', label: 'Aangemaakte boodschappen' },
    { key: 'mealIdeas', label: 'Aangemaakte gerechten' },
    { key: 'notes', label: 'Aangemaakte berichten' }
  ];
  const creations = collections.map(({ key, label }) => {
    const inRange = (state[key] || []).filter(item =>
      validBackupDate(item.createdAt) && item.createdAt >= member.createdAt && item.createdAt <= dateKey(end) &&
      (demoMode ? typeof item.createdByMemberId === 'string' : item.createdByUserId != null));
    const count = inRange.filter(item => creator != null && (demoMode
      ? item.createdByMemberId === creator
      : String(item.createdByUserId) === String(creator))).length;
    return { label, count, percentage: inRange.length ? Math.round(count / inRange.length * 100) : 0 };
  });
  return { scheduled, completed, completedLate, creations };
}

function localCreationMetadata() {
  const metadata = { createdAt: dateKey(new Date()) };
  if (demoMode) {
    const member = currentMember();
    if (member) metadata.createdByMemberId = member.id;
  } else {
    metadata.createdByUserId = currentUserId;
  }
  return metadata;
}

function createdDateLabel(member) {
  return validBackupDate(member.createdAt)
    ? formatDate(parseDate(member.createdAt), { day: 'numeric', month: 'long', year: 'numeric' })
    : 'datum niet bekend';
}

function renderMemberStatistics(member) {
  const statistics = memberStatistics(member);
  if (activeMemberTaskMetric?.memberId !== member.id) activeMemberTaskMetric = null;
  const taskMetrics = [
    { key: 'scheduled', label: 'Ingeplande taken', icon: '◷' },
    { key: 'completed', label: 'Uitgevoerde taken', icon: '✓' },
    { key: 'completedLate', label: 'Te laat uitgevoerde taken', icon: '!' }
  ];
  return `<div class="page-heading"><div><h1>Statistieken: ${escapeHtml(member.name)}</h1><p>${statistics ? `Vanaf ${createdDateLabel(member)} tot en met vandaag.` : 'De aanmaakdatum van dit gezinslid is nog niet bekend.'}</p></div><a class="button secondary" href="#gezin">← Terug naar ons gezin</a></div>
    ${statistics ? `<div class="stats member-statistics">
      ${taskMetrics.map(({ key, label, icon }) => `<button type="button" class="stat member-stat-trigger${activeMemberTaskMetric?.metric === key ? ' active' : ''}" data-action="toggle-member-task-list" data-member-id="${escapeHtml(member.id)}" data-metric="${key}" aria-expanded="${activeMemberTaskMetric?.metric === key}" aria-controls="member-task-list"><span class="stat-icon">${icon}</span><span class="member-stat-trigger-copy"><strong>${statistics[key]}</strong><small>${label}</small></span></button>`).join('')}
      ${statistics.creations.map(({ label, count, percentage }) => `<div class="stat"><span class="stat-icon">＋</span><div><strong>${count}</strong><small>${escapeHtml(label)} · ${percentage}% van gezin</small></div></div>`).join('')}
    </div>${activeMemberTaskMetric ? renderMemberTaskTable(member, activeMemberTaskMetric.metric) : '<div id="member-task-list" hidden></div>'}${renderMemberStatisticsChart(member, statistics)}<p class="member-statistics-note">Taken zijn geteld op basis van de huidige planning en opgeslagen afvinkjes. Te laat uitgevoerde taken worden toegerekend aan de gezinsleden voor wie ze op de geplande dag waren ingepland, ongeacht wie ze heeft afgevinkt. De percentages zijn het aandeel van alle geregistreerde aanmaakacties in die categorie sinds de aanmaakdatum. Oudere items zonder makerregistratie tellen niet mee. Voor makerstatistieken moet het account via het e-mailadres aan een gezinslid zijn gekoppeld.</p>` : '<div class="panel member-statistics-empty">Er zijn nog geen statistieken te berekenen. Vul de aanmaakdatum in via <a href="#gezin">Ons gezin</a> → <strong>Gegevens bewerken</strong>.</div>'}`;
}

function memberTaskOccurrences(member, metric) {
  if (!validBackupDate(member.createdAt)) return [];
  const occurrences = [];
  const start = parseDate(member.createdAt);
  const end = parseDate(dateKey(new Date()));
  for (let date = start; date <= end; date = addDays(date, 1)) {
    for (const task of state.tasks) {
      if (!occursOn(task, date) || !membersOn(task, date).some(assigned => assigned.id === member.id)) continue;
      const completed = isDone(task, date, member.id);
      const completedLate = isLate(task, date, member.id);
      if (metric === 'completed' && !completed) continue;
      if (metric === 'completedLate' && !completedLate) continue;
      occurrences.push({ task, date, completed, completedLate });
    }
  }
  return occurrences;
}

function renderMemberTaskTable(member, metric) {
  const labels = {
    scheduled: 'Ingeplande taken',
    completed: 'Uitgevoerde taken',
    completedLate: 'Te laat uitgevoerde taken'
  };
  const occurrences = memberTaskOccurrences(member, metric);
  occurrences.reverse();
  return `<section class="panel member-task-list" id="member-task-list" aria-labelledby="member-task-list-title">
    <h2 id="member-task-list-title">${labels[metric]} · ${escapeHtml(member.name)}</h2>
    ${occurrences.length ? `<div class="member-task-list-scroll"><table class="task-table"><thead><tr><th scope="col">Taak</th><th scope="col">Geplande datum</th><th scope="col">Status</th></tr></thead><tbody>${occurrences.map(({ task, date, completed, completedLate }) => {
      const status = completedLate ? 'Te laat uitgevoerd' : completed ? 'Op tijd uitgevoerd' : 'Openstaand';
      return `<tr><td>${escapeHtml(task.title)}</td><td>${escapeHtml(formatDate(date, { day: 'numeric', month: 'long', year: 'numeric' }))}</td><td>${status}</td></tr>`;
    }).join('')}</tbody></table></div>` : '<p class="member-task-list-empty">Geen taken gevonden.</p>'}
  </section>`;
}

function renderMemberStatisticsChart(selectedMember, selectedStatistics) {
  const comparison = state.members.map(member => ({
    member,
    statistics: member.id === selectedMember.id ? selectedStatistics : memberStatistics(member)
  }));
  const metrics = [
    { key: 'scheduled', label: 'Ingeplande taken' },
    { key: 'completed', label: 'Uitgevoerde taken' },
    { key: 'completedLate', label: 'Te laat uitgevoerde taken' }
  ];
  return `<section class="panel member-comparison" aria-labelledby="member-comparison-title">
    <h2 id="member-comparison-title">Vergelijking met gezin</h2>
    <p>Aantallen per gezinslid sinds diens aanmaakdatum. Gezinsleden zonder aanmaakdatum worden zonder waarde getoond.</p>
    <div class="member-comparison-metrics">${metrics.map(({ key, label }) => {
      const available = comparison.filter(item => item.statistics);
      const maximum = Math.max(0, ...available.map(item => item.statistics[key]));
      return `<section class="member-comparison-metric"><h3>${label}</h3><ul>${comparison.map(({ member, statistics }) => {
        const selected = member.id === selectedMember.id;
        const value = statistics?.[key];
        const width = value == null || maximum === 0 ? 0 : value / maximum * 100;
        return `<li class="member-comparison-row${selected ? ' selected' : ''}">
          <a class="member-comparison-name" href="#statistieken/${encodeURIComponent(member.id)}"${selected ? ' aria-current="page"' : ''}>${escapeHtml(member.name)}${selected ? '<span class="member-comparison-selected">dit gezinslid</span>' : ''}</a>
          <span class="member-comparison-bar" aria-hidden="true"><span style="width:${width}%"></span></span>
          <strong>${value == null ? '–' : value}</strong>
        </li>`;
      }).join('')}</ul></section>`;
    }).join('')}</div>
  </section>`;
}

function renderDashboard() {
  const date = parseDate(selectedDate);
  const today = parseDate(dateKey(new Date()));
  const start = monday(date);
  const weekDates = Array.from({ length: 7 }, (_, index) => addDays(start, index));
  const weekTasks = weekDates.flatMap(day => tasksOn(day).map(task => ({ task, day })));
  const importantTasks = weekTasks.filter(item => item.task.important).length;
  const todayTasks = tasksOn(date);
  const plannedTasksToday = tasksOn(today);
  const doneToday = plannedTasksToday.filter(task => isDone(task, today)).length;
  const birthdays = birthdaysOn(date);
  const dayAppointments = appointmentsOn(date);
  const memberLoads = state.members.map((member, index) => ({
    member,
    index,
    tasks: todayTasks.filter(task => membersOn(task, date).some(assigned => assigned.id === member.id))
  }));
  const freeTasks = todayTasks.filter(task => task.freeToTake && membersOn(task, date).length === 0);
  const dailyLoads = memberLoads.map(({ member, tasks }) => ({ member, count: tasks.length }));
  const weeklyLoads = state.members.map(member => ({
    member,
    count: weekTasks.filter(({ task, day }) => membersOn(task, day).some(assigned => assigned.id === member.id)).length
  }));
  const week = isoWeek(date);
  const range = `${formatDate(start, { day: 'numeric', month: 'short' })} – ${formatDate(weekDates[6], { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return `
    <div class="page-heading dashboard-heading"><div><h1>${escapeHtml(state.customization.welcomeTitle)} <span style="color:#9cbd9f">✳</span></h1><p>${escapeHtml(state.customization.welcomeText)}</p></div>${isChild() ? '' : '<div class="dashboard-heading-actions"><button type="button" class="button" data-action="new-task"><span class="plus">+</span> Taak toevoegen</button><button type="button" class="button" data-action="new-appointment"><span class="plus">+</span> Afspraak toevoegen</button></div>'}</div>
    <section class="hero">
      <button type="button" class="hero-copy hero-today" data-action="today" aria-label="Weekplanner op vandaag zetten"><div class="eyebrow">SAMEN VOOR EEN FIJN THUIS</div><h2>Een opgeruimd huis,<br><em>een beetje meer rust.</em></h2><p>Alle taken en plannen voor jullie gezin, overzichtelijk op één plek.</p></button>
      <span class="hero-badge">♡ &nbsp; SAMEN DOEN</span>
      <div class="hero-art" aria-hidden="true"><svg viewBox="0 0 260 210" fill="none" stroke="currentColor" stroke-width="2"><circle cx="142" cy="104" r="77"/><path d="M75 132l67-57 67 57M90 119v65h104v-65M129 184v-40h27v40M65 184h154"/><path d="M48 183c-3-25-10-37-23-44 20 2 29 14 29 35m-6 10c4-26 14-38 27-43-10 14-15 28-15 43M217 184c1-21 7-35 21-43-6 16-9 27-9 43"/><path d="M95 60l3-10 4 10 10 3-10 4-4 10-3-10-10-4zM200 71l2-7 3 7 7 3-7 3-3 7-2-7-7-3z"/></svg></div>
    </section>
    <div class="stats">
      <div class="stat"><span class="stat-icon">◷</span><div><strong>${plannedTasksToday.length}</strong><small>Geplande taken vandaag</small></div></div>
      <div class="stat"><span class="stat-icon">✓</span><div><strong>${doneToday}</strong><small>Afgerond vandaag</small></div></div>
      <div class="stat"><span class="stat-icon">!</span><div><strong>${importantTasks}</strong><small>Belangrijke taken deze week</small></div></div>
    </div>
    <div class="dashboard-grid">
      <section><div class="section-heading"><div><h2>De week in beeld</h2><p>Een klein beetje planning, een groot verschil.</p></div><button class="button" data-action="today">Vandaag</button></div>
        <div class="panel"><div class="calendar-head"><div><strong>Week ${week} <span style="color:#9eaca0;font-weight:400">· ${week % 2 ? 'oneven' : 'even'} week</span></strong><small>${escapeHtml(range)}</small></div><div class="calendar-controls"><button class="icon-button" data-action="previous-week" aria-label="Vorige week">‹</button><button class="icon-button" data-action="next-week" aria-label="Volgende week">›</button></div></div>
          <div class="weekdays">${weekDates.map(day => {
            const dayBirthdays = birthdaysOn(day);
            const count = tasksOn(day).length;
            const appointmentCount = appointmentsOn(day).length;
            const label = `${formatDate(day, { weekday: 'long', day: 'numeric', month: 'long' })} · ${count} ${count === 1 ? 'taak' : 'taken'}${appointmentCount ? ` · ${appointmentCount} ${appointmentCount === 1 ? 'afspraak' : 'afspraken'}` : ''}${dayBirthdays.length ? ` · ${dayBirthdays.length} ${dayBirthdays.length === 1 ? 'verjaardag' : 'verjaardagen'}` : ''}`;
            return `<button class="day ${dateKey(day) === selectedDate ? 'selected' : ''}" data-action="select-day" data-date="${dateKey(day)}" aria-label="${escapeHtml(label)}" aria-pressed="${dateKey(day) === selectedDate}"><span class="day-name">${DAYS[(day.getDay() + 6) % 7]}</span><span class="day-number">${day.getDate()}</span><span class="day-markers" aria-hidden="true">${count ? `<span class="day-dot"></span><span class="day-task-count">${count}</span>` : ''}${appointmentCount ? '<span class="day-appointment-marker">▦</span>' : ''}${dayBirthdays.length ? '<span class="birthday-marker">🎂</span>' : ''}</span></button>`;
          }).join('')}</div>
          <div class="day-detail"><div class="day-detail-head"><strong>${escapeHtml(formatDate(date, { weekday: 'long', day: 'numeric', month: 'long' }))}</strong><span>${todayTasks.length} ${todayTasks.length === 1 ? 'taak' : 'taken'}</span></div>
            ${birthdays.map(member => `<div class="birthday-row"><span class="birthday-icon" aria-hidden="true">🎂</span><div><strong>Verjaardag van ${escapeHtml(member.name)}</strong><small>${date.getFullYear() - parseDate(member.birthDate).getFullYear()} jaar</small></div></div>`).join('')}
            ${freeTasks.length || dayAppointments.some(item => !appointmentMemberIds(item).length) ? `<section class="day-task-group"><h3 class="free-task-heading"><span class="avatar free-task-avatar" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3"/><path d="M3.5 19v-1.5a5.5 5.5 0 0 1 11 0V19z"/><path d="M16 5.3a3 3 0 0 1 0 5.4M17 13a5 5 0 0 1 3.5 4.8V19h-4"/></svg></span><span>Voor iedereen</span></h3>${renderAppointmentRows(dayAppointments.filter(item => !appointmentMemberIds(item).length))}${renderTaskRows(freeTasks, date)}</section>` : ''}
            ${memberLoads.filter(group => group.tasks.length || dayAppointments.some(item => appointmentMemberIds(item).includes(group.member.id))).map(({ member, index, tasks }) => {
              const completed = tasks.filter(task => isDone(task, date, member.id)).length;
              const progressText = `${completed} ${completed === 1 ? 'taak' : 'taken'} van ${tasks.length} ${tasks.length === 1 ? 'taak' : 'taken'} uitgevoerd`;
              return `<section class="day-task-group"><div class="day-task-member"><h3 class="day-task-member-heading"><span aria-hidden="true">${avatar(member, index)}</span><span>${escapeHtml(member.name)}</span><span class="day-task-member-progress" aria-label="${escapeHtml(progressText)}">${completed}/${tasks.length}</span></h3>${speakButton('speak-member', member.id, member.name, 'Naam en taken voorlezen', memberSpeechText(member, tasks, date))}</div>${renderAppointmentRows(dayAppointments.filter(item => appointmentMemberIds(item).includes(member.id)))}${renderTaskRows(tasks, date, member.id)}</section>`;
            }).join('')}
            ${!todayTasks.length && !birthdays.length && !dayAppointments.length ? `<div class="empty"><span class="empty-icon">☼</span><strong>Een lekker lege planning</strong>Plan een taak of afspraak in en die verschijnt hier.</div>` : ''}
          </div>
        </div>
      </section>
      <section><div class="section-heading"><div><h2>Ons gezin</h2><p>Samen staan we sterker.</p></div><a class="text-button" href="#gezin">Bekijken →</a></div>
        <div class="panel family-panel">${state.members.length ? state.members.map((member, index) => `<div class="family-row">${avatar(member, index)}<div><strong>${escapeHtml(member.name)}</strong><small>${escapeHtml(memberDetails(member))}${member.email ? ` · ${escapeHtml(member.email)}` : ''}</small></div></div>`).join('') : '<div class="empty">Voeg een gezinslid toe om te beginnen.</div>'}</div>
        ${memberLoads.length ? `<div class="load-distributions">${renderLoadDistribution('Verdeling per gezinslid · dag', dailyLoads)}${renderLoadDistribution('Verdeling per gezinslid · week', weeklyLoads)}</div>` : ''}
        <div class="tip"><span class="tip-icon">✧</span><div><strong>Goed om te weten</strong><p>De taken uit jullie lijst staan al klaar. Wijs ze toe, plan ze vrij in of kies voor iedereen.</p><a class="text-button" href="#taken" style="padding-left:0">Bekijk alle taken →</a></div></div>
      </section>
      <section class="dashboard-notes"><div class="section-heading"><div><h2>Notities</h2><p>Deel een mededeling met het gezin.</p></div><div class="note-section-actions"><a class="text-button" href="#notitiearchief">Archief beheren →</a><button type="button" class="button" data-action="new-note"><span class="plus">+</span> Notitie toevoegen</button></div></div>
        <div class="panel notes-panel">
          <div class="note-list">${renderNoteCards(state.notes.filter(note => !note.archived), 'active')}</div>
        </div>
      </section>
    </div>`;
}

function renderNoteCards(notes, type) {
  if (!notes.length) {
    return type === 'active'
      ? '<div class="empty"><strong>Nog geen notities</strong>Plaats hieronder een notitie voor het gezin.</div>'
      : '<div class="empty"><strong>Het archief is leeg</strong>Gearchiveerde notities verschijnen hier.</div>';
  }
  const sortedNotes = [...notes].sort((a, b) => Number(b.important === true) - Number(a.important === true));
  return sortedNotes.map(note => {
    const noteId = escapeHtml(note.id);
    const actions = type === 'active'
      ? `<button type="button" data-action="edit-note" data-id="${noteId}">Bewerken</button><button type="button" data-action="archive-note" data-id="${noteId}">Archiveren</button>`
      : `<button type="button" data-action="restore-note" data-id="${noteId}">Herstellen</button><button type="button" data-action="delete-note" data-id="${noteId}">Definitief verwijderen</button>`;
    return `<article class="note-card ${note.important ? 'important-note' : ''}"><div class="note-card-heading"><h3>${note.important ? '<span class="note-important-mark" aria-label="Belangrijke notitie" title="Belangrijke notitie">!</span>' : ''}<span class="note-title">${escapeHtml(note.title)}</span></h3><div class="note-card-actions">${type === 'active' ? speakButton('speak-note', note.id, note.title, 'Notitie voorlezen') : ''}${isChild() ? '' : `<div class="note-menu-wrap"><button type="button" class="note-menu-trigger" data-action="toggle-note-menu" aria-label="Acties voor ${escapeHtml(note.title)}" aria-expanded="false">⋯</button><div class="note-actions-menu" hidden>${actions}</div></div>`}</div></div><p>${linkifyNoteDescription(note.description)}</p><button type="button" class="note-read-more" data-action="toggle-note-expanded" aria-expanded="false" hidden>Meer lezen</button><small>Door ${escapeHtml(note.author)}${note.editedBy ? ` · Bewerkt door ${escapeHtml(note.editedBy)}${note.editedAt ? ` op ${escapeHtml(new Date(note.editedAt).toLocaleString('nl-BE'))}` : ''}` : ''}</small></article>`;
  }).join('');
}

function renderNoteArchive() {
  const archived = state.notes.filter(note => note.archived);
  return `<div class="page-heading"><div><h1>Notitiearchief</h1><p>${isChild() ? 'Bekijk gearchiveerde notities.' : 'Herstel een gearchiveerde notitie of verwijder die definitief.'}</p></div><a class="button secondary" href="#overzicht">Terug naar overzicht</a></div>
    <div class="panel notes-panel"><div class="note-list">${renderNoteCards(archived, 'archived')}</div></div>`;
}

function updateNoteReadMoreVisibility() {
  document.querySelectorAll('.note-card').forEach(card => {
    if (card.classList.contains('expanded')) return;
    const description = card.querySelector('p');
    const button = card.querySelector('.note-read-more');
    if (description && button) button.hidden = description.scrollHeight <= description.clientHeight + 1;
  });
}

function closeNoteMenus() {
  document.querySelectorAll('.note-actions-menu:not([hidden])').forEach(menu => {
    menu.hidden = true;
    menu.parentElement.querySelector('.note-menu-trigger')?.setAttribute('aria-expanded', 'false');
  });
}

function openNewNote() {
  document.querySelector('#modal-content').innerHTML = `<form id="note-create-form" class="modal-inner"><div class="modal-head"><div><h2 id="modal-title">Nieuwe notitie</h2><p>Deel een bericht met het gezin.</p></div><button type="button" class="close" data-action="close-modal" aria-label="Sluiten">×</button></div><div class="form-grid"><div class="field full"><label for="note-title">Titel</label><input id="note-title" name="title" required maxlength="120" placeholder="Titel van de notitie"></div><div class="field full"><label for="note-description">Beschrijving</label><textarea id="note-description" name="description" required maxlength="2000" rows="5" placeholder="Schrijf een notitie voor het gezin"></textarea></div><div class="field full"><label class="note-important-option"><input type="checkbox" name="important"><span>Markeer als belangrijk</span></label></div></div><div id="note-error" role="alert"></div><div class="modal-actions"><button type="button" class="button secondary" data-action="close-modal">Annuleren</button><button type="submit" class="button">Notitie plaatsen</button></div></form>`;
  document.querySelector('#modal').showModal();
  document.querySelector('#note-title').focus();
}

function openNote(id) {
  const existing = state.notes.find(note => note.id === id);
  if (!existing) return;
  document.querySelector('#modal-content').innerHTML = `<form id="note-edit-form" class="modal-inner"><div class="modal-head"><div><h2 id="modal-title">Notitie bewerken</h2><p>Door ${escapeHtml(existing.author)}</p></div><button type="button" class="close" data-action="close-modal" aria-label="Sluiten">×</button></div><div class="form-grid"><div class="field full"><label for="edit-note-title">Titel</label><input id="edit-note-title" name="title" required maxlength="120" value="${escapeHtml(existing.title)}"></div><div class="field full"><label for="edit-note-description">Beschrijving</label><textarea id="edit-note-description" name="description" required maxlength="2000" rows="5">${escapeHtml(existing.description)}</textarea></div><div class="field full"><label class="note-important-option"><input type="checkbox" name="important" ${existing.important ? 'checked' : ''}><span>Markeer als belangrijk</span></label></div></div><div class="modal-actions"><button type="button" class="button secondary" data-action="close-modal">Annuleren</button><button type="submit" class="button">Opslaan</button></div></form>`;
  const form = document.querySelector('#note-edit-form');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const title = capitalizedField(form.elements.title);
    if (title === null) return;
    const description = form.elements.description.value.trim();
    if (!title || !description) {
      const field = title ? form.elements.description : form.elements.title;
      field.setCustomValidity('Vul een titel en beschrijving in.');
      field.reportValidity();
      return;
    }
    const editor = currentAuthorName();
    const editedByAuthor = existing.authorUserId != null
      ? String(existing.authorUserId) === currentUserId
      : editor === existing.author;
    const important = form.elements.important.checked;
    const changed = title !== existing.title || description !== existing.description || important !== (existing.important === true);
    const updated = {
      ...existing,
      title,
      description,
      important,
      editedBy: changed ? (editedByAuthor ? '' : editor) : existing.editedBy,
      editedByUserId: changed ? (editedByAuthor ? '' : currentUserId) : existing.editedByUserId,
      editedAt: changed ? (editedByAuthor ? '' : new Date().toISOString()) : existing.editedAt
    };
    const nextState = { ...state, notes: state.notes.map(note => note.id === existing.id ? updated : note) };
    if (await save(nextState)) {
      state = nextState;
      document.querySelector('#modal').close();
      render();
      showToast(lastNotificationWarning ? 'Notitie opgeslagen, maar e-mail versturen is mislukt.' : 'Notitie opgeslagen');
    }
  });
  document.querySelector('#modal').showModal();
}

function appointmentsForMonth(appointments, month, now, selectedDay = '') {
  if (selectedDay) return appointments.flatMap(item => appointmentOccurrences(item, selectedDay, selectedDay));
  const monthKey = dateKey(month).slice(0, 7);
  const today = dateKey(now);
  if (monthKey === today.slice(0, 7)) {
    const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const active = item => item.endDate > today || item.endDate === today && (item.allDay || item.endTime > time);
    return appointments.flatMap(item => {
      if (!item.recurrence) return active(item) ? [item] : [];
      const exceptions = Object.entries(item.recurrence.exceptions).flatMap(([key, value]) =>
        value && active(value) ? [{ ...value, occurrenceDate: key }] : []);
      exceptions.sort((a, b) => `${a.startDate}T${a.startTime}`.localeCompare(`${b.startDate}T${b.startTime}`));
      const todayOccurrences = appointmentOccurrences(item, today, today).filter(active)
        .sort((a, b) => `${a.startDate}T${a.startTime}`.localeCompare(`${b.startDate}T${b.startTime}`));
      if (todayOccurrences.length) return [todayOccurrences[0]];
      const lastRegularStart = item.recurrence.until || '9999-12-31';
      const stop = exceptions[0]?.startDate && exceptions[0].startDate < lastRegularStart
        ? exceptions[0].startDate : lastRegularStart;
      let from = today;
      while (from <= stop) {
        const year = Number(from.slice(0, 4));
        const to = `${year}-12-31` < stop ? `${year}-12-31` : stop;
        const found = appointmentOccurrences(item, from, to).filter(active)
          .sort((a, b) => `${a.startDate}T${a.startTime}`.localeCompare(`${b.startDate}T${b.startTime}`));
        if (found.length) return [found[0]];
        if (year >= 9999) break;
        from = `${String(year + 1).padStart(4, '0')}-01-01`;
      }
      return exceptions.length ? [exceptions[0]] : [];
    });
  }
  const firstDay = dateKey(month);
  const lastDay = dateKey(new Date(month.getFullYear(), month.getMonth() + 1, 0));
  return appointments.flatMap(item => appointmentOccurrences(item, firstDay, lastDay));
}

function renderAppointments() {
  const now = new Date();
  const isCurrentMonth = dateKey(appointmentMonth).slice(0, 7) === dateKey(now).slice(0, 7);
  const appointments = [...state.appointments].sort((a, b) =>
    `${a.startDate}T${a.startTime}`.localeCompare(`${b.startDate}T${b.startTime}`) || a.title.localeCompare(b.title, 'nl'));
  const visibleAppointments = appointmentsForMonth(appointments, appointmentMonth, now, appointmentCalendarDate)
    .sort((a, b) => `${a.startDate}T${a.startTime}`.localeCompare(`${b.startDate}T${b.startTime}`) || a.title.localeCompare(b.title, 'nl'));
  const visibleBirthdays = appointmentCalendarDate
    ? birthdaysOn(parseDate(appointmentCalendarDate)).map(member => ({ member, date: appointmentCalendarDate }))
    : Array.from({ length: new Date(appointmentMonth.getFullYear(), appointmentMonth.getMonth() + 1, 0).getDate() }, (_, index) =>
      new Date(appointmentMonth.getFullYear(), appointmentMonth.getMonth(), index + 1))
      .filter(date => !isCurrentMonth || dateKey(date) >= dateKey(now))
      .flatMap(date => birthdaysOn(date).map(member => ({ member, date: dateKey(date) })));
  const listTitle = appointmentCalendarDate
    ? `Afspraken en verjaardagen op ${formatDate(parseDate(appointmentCalendarDate), { day: 'numeric', month: 'long', year: 'numeric' })}`
    : isCurrentMonth ? 'Aankomende afspraken en verjaardagen' : `Afspraken en verjaardagen in ${formatDate(appointmentMonth, { month: 'long', year: 'numeric' })}`;
  return `<div class="page-heading"><div><h1>Afspraken <span class="nav-beta">BETA</span></h1><p>Alle afspraken van het gezin op één plek.</p></div>${isChild() ? '' : '<button type="button" class="button" data-action="new-appointment"><span class="plus">+</span> Afspraak toevoegen</button>'}</div>
    ${renderAppointmentCalendar()}
    <div class="section-heading"><h2>${escapeHtml(listTitle)}</h2>${appointmentCalendarDate ? '<button type="button" class="text-button" data-action="clear-appointment-day">Dagselectie wissen</button>' : ''}</div>
    <div class="panel appointments-panel">${visibleAppointments.length || visibleBirthdays.length ? `${visibleBirthdays.map(({ member, date }) => {
      const age = Number(date.slice(0, 4)) - parseDate(member.birthDate).getFullYear();
      return `<div class="birthday-row"><span class="birthday-icon" aria-hidden="true">🎂</span><div><strong>Verjaardag van ${escapeHtml(member.name)}</strong><small>${age} jaar · ${escapeHtml(formatDate(parseDate(date), { day: 'numeric', month: 'long', year: 'numeric' }))}</small></div></div>`;
    }).join('')}${visibleAppointments.map(item => {
      const names = state.members.filter(person => appointmentMemberIds(item).includes(person.id)).map(person => person.name);
      return `<div class="appointment-list-item">${renderAppointmentRows([item])}<small>${escapeHtml(names.join(', ') || 'Voor iedereen')}</small></div>`;
    }).join('')}` : `<div class="empty">${appointmentCalendarDate ? 'Geen afspraken of verjaardagen op deze dag.' : isCurrentMonth ? 'Geen aankomende afspraken of verjaardagen.' : 'Geen afspraken of verjaardagen in deze maand.'}</div>`}</div>`;
}

function renderAppointmentCalendar() {
  const year = appointmentMonth.getFullYear();
  const month = appointmentMonth.getMonth();
  const firstDay = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const offset = (firstDay.getDay() + 6) % 7;
  const cellCount = Math.ceil((offset + daysInMonth) / 7) * 7;
  const cells = Array.from({ length: cellCount }, (_, index) => {
    const day = index - offset + 1;
    if (day < 1 || day > daysInMonth) return '<td></td>';
    const date = new Date(year, month, day);
    const key = dateKey(date);
    const count = state.appointments.flatMap(item => appointmentOccurrences(item, key, key)).length;
    const birthdayMembers = birthdaysOn(date);
    const isToday = key === dateKey(new Date());
    const birthdayLabel = birthdayMembers.length
      ? ` · ${birthdayMembers.length} ${birthdayMembers.length === 1 ? 'verjaardag' : 'verjaardagen'}: ${birthdayMembers.map(member => member.name).join(', ')}`
      : '';
    const label = `${formatDate(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}${isToday ? ' (vandaag)' : ''}: ${count} ${count === 1 ? 'afspraak' : 'afspraken'}${birthdayLabel}`;
    return `<td><button type="button" class="month-day ${key === appointmentCalendarDate ? 'selected' : ''} ${isToday ? 'today' : ''}" data-action="select-appointment-day" data-date="${key}" aria-label="${escapeHtml(label)}"${isToday ? ' aria-current="date"' : ''} aria-pressed="${key === appointmentCalendarDate}"><span class="month-day-number">${day}</span>${count ? `<span class="month-appointment-count" aria-hidden="true">${count}</span>` : ''}${birthdayMembers.length ? '<span class="birthday-marker" aria-hidden="true">🎂</span>' : ''}</button></td>`;
  });
  const weeks = Array.from({ length: cellCount / 7 }, (_, index) => `<tr>${cells.slice(index * 7, index * 7 + 7).join('')}</tr>`).join('');
  const monthLabel = formatDate(firstDay, { month: 'long', year: 'numeric' });
  return `<section class="panel appointment-calendar" aria-labelledby="appointment-month-title">
    <div class="calendar-head"><div><strong id="appointment-month-title">${escapeHtml(monthLabel)}</strong><small>Afspraken en verjaardagen · Kies een dag voor de details</small></div>
      <div class="calendar-controls"><button type="button" class="icon-button" data-action="previous-appointment-month" aria-label="Vorige maand">‹</button><button type="button" class="icon-button" data-action="next-appointment-month" aria-label="Volgende maand">›</button></div>
    </div>
    <table class="appointment-month-table" aria-labelledby="appointment-month-title"><thead><tr>${DAYS.map(day => `<th scope="col">${day}</th>`).join('')}</tr></thead><tbody>${weeks}</tbody></table>
  </section>`;
}

function changeAppointmentMonth(amount) {
  appointmentMonth = new Date(appointmentMonth.getFullYear(), appointmentMonth.getMonth() + amount, 1);
  appointmentCalendarDate = '';
  render();
  document.querySelector(`[data-action="${amount < 0 ? 'previous' : 'next'}-appointment-month"]`).focus();
}

function openAppointment(id, occurrenceDate, scope) {
  const series = state.appointments.find(item => item.id === id);
  if (id && !series) { showToast('De afspraak bestaat niet meer.'); return; }
  if (series?.recurrence && occurrenceDate && !scope) {
    document.querySelector('#modal-content').innerHTML = `<div class="modal-inner"><div class="modal-head"><div><h2 id="modal-title">Herhalende afspraak</h2><p>Kies wat je wilt bewerken of verwijderen.</p></div><button type="button" class="close" data-action="close-modal" aria-label="Sluiten">×</button></div><div class="modal-actions"><button type="button" class="button secondary" data-action="edit-appointment-occurrence" data-id="${escapeHtml(id)}" data-occurrence-date="${escapeHtml(occurrenceDate)}">Deze afspraak</button><button type="button" class="button" data-action="edit-appointment-series" data-id="${escapeHtml(id)}" data-occurrence-date="${escapeHtml(occurrenceDate)}">Hele reeks</button></div></div>`;
    document.querySelector('#modal').showModal();
    return;
  }
  const single = scope === 'occurrence' && series?.recurrence;
  const existing = single
    ? series.recurrence.exceptions[occurrenceDate] || appointmentOccurrences(series, occurrenceDate, occurrenceDate).find(item => item.occurrenceDate === occurrenceDate)
    : series;
  if (single && !existing) { showToast('De afspraak bestaat niet meer.'); return; }
  const startDate = existing?.startDate || selectedDate;
  document.querySelector('#modal-content').innerHTML = `<form id="appointment-form" class="modal-inner">
    <div class="modal-head"><div><h2 id="modal-title">${existing ? 'Afspraak bewerken' : 'Afspraak toevoegen'}</h2><p>Plan een afspraak voor jezelf of het gezin.</p></div><button type="button" class="close" data-action="close-modal" aria-label="Sluiten">×</button></div>
    <div class="form-grid">
      <div class="field full"><label for="appointment-title">Titel</label><input id="appointment-title" name="title" required maxlength="120" value="${escapeHtml(existing?.title || '')}"></div>
      <fieldset class="field full appointment-members"><legend class="field-label">Gezinsleden</legend>${assignmentChoices('appointmentMemberIds', existing ? appointmentMemberIds(existing) : [], true)}<span class="field-help">Selecteer één of meer gezinsleden. Zonder selectie staat de afspraak bij Voor iedereen.</span></fieldset>
      <div class="field full"><label class="important-checkbox"><input type="checkbox" name="allDay" ${existing?.allDay ? 'checked' : ''}> Hele dag</label></div>
      <div class="field"><label for="appointment-start-date">Begindatum</label><input id="appointment-start-date" name="startDate" type="date" required value="${escapeHtml(startDate)}"></div>
      <div class="field"><label for="appointment-end-date">Einddatum</label><input id="appointment-end-date" name="endDate" type="date" required value="${escapeHtml(existing?.endDate || startDate)}"></div>
      <div class="field appointment-time"><label for="appointment-start-time">Begintijd</label><input id="appointment-start-time" name="startTime" type="time" value="${escapeHtml(existing?.startTime || '09:00')}"></div>
      <div class="field appointment-time"><label for="appointment-end-time">Eindtijd</label><input id="appointment-end-time" name="endTime" type="time" value="${escapeHtml(existing?.endTime || '10:00')}"></div>
      ${single ? '' : `<div class="field"><label for="appointment-repeat">Herhalen</label><select id="appointment-repeat" name="repeat"><option value="">Niet herhalen</option>${[['weekly', 'Wekelijks'], ['biweekly', 'Elke twee weken'], ['monthly', 'Maandelijks'], ['yearly', 'Jaarlijks']].map(([value, label]) => `<option value="${value}" ${existing?.recurrence?.frequency === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div><div class="field"><label for="appointment-repeat-until">Herhalen tot en met (optioneel)</label><input id="appointment-repeat-until" name="repeatUntil" type="date" value="${escapeHtml(existing?.recurrence?.until || '')}"><span class="field-help">Laat leeg voor een onbeperkte reeks.</span></div>`}
    </div><p class="field-help">Bij een hele dag telt de einddatum mee. Een afspraak met tijd eindigt op het opgegeven tijdstip.</p>
    <div class="modal-actions">${existing ? '<button type="button" class="button danger" data-action="delete-appointment">Verwijderen</button>' : ''}<button type="button" class="button secondary" data-action="close-modal">Annuleren</button><button type="submit" class="button">Opslaan</button></div></form>`;
  const form = document.querySelector('#appointment-form');
  const updateTimes = () => {
    form.querySelectorAll('.appointment-time').forEach(field => { field.hidden = form.elements.allDay.checked; });
    form.elements.startTime.required = form.elements.endTime.required = !form.elements.allDay.checked;
  };
  updateTimes();
  form.elements.allDay.addEventListener('change', updateTimes);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const title = form.elements.title.value.trim();
    if (!title) { form.elements.title.setCustomValidity('Vul een titel in.'); form.elements.title.reportValidity(); return; }
    const appointment = {
      ...existing, id: existing?.id || crypto.randomUUID(), title,
      memberIds: [...form.querySelectorAll('input[name="appointmentMemberIds"]:checked')].map(input => input.value), allDay: form.elements.allDay.checked,
      startDate: form.elements.startDate.value, endDate: form.elements.endDate.value,
      startTime: form.elements.allDay.checked ? '' : form.elements.startTime.value,
      endTime: form.elements.allDay.checked ? '' : form.elements.endTime.value
    };
    delete appointment.memberId;
    delete appointment.occurrenceDate;
    delete appointment.recurrence;
    if (!single && form.elements.repeat.value) {
      appointment.recurrence = { frequency: form.elements.repeat.value, until: form.elements.repeatUntil.value,
        exceptions: series?.recurrence?.exceptions || {} };
    } else if (!single && series?.recurrence && Object.keys(series.recurrence.exceptions).length) {
      form.elements.repeat.setCustomValidity('Herhalen kan niet worden uitgeschakeld zolang de reeks uitzonderingen bevat.');
      form.elements.repeat.reportValidity();
      return;
    }
    if (!validAppointments([appointment], state.members)) {
      const field = !single && appointment.recurrence && appointment.recurrence.until && appointment.recurrence.until < appointment.startDate
        ? form.elements.repeatUntil : form.elements.endDate;
      field.setCustomValidity(field === form.elements.endDate ? 'Controleer de datums en tijden: het einde moet na het begin liggen.' : 'De einddatum van de herhaling moet op of na de begindatum liggen.');
      field.reportValidity();
      return;
    }
    const updated = single ? { ...series, recurrence: { ...series.recurrence, exceptions: { ...series.recurrence.exceptions, [occurrenceDate]: appointment } } } : appointment;
    const nextState = { ...state, appointments: series
      ? state.appointments.map(item => item.id === series.id ? updated : item)
      : [...state.appointments, appointment] };
    if (await save(nextState)) { state = nextState; document.querySelector('#modal').close(); render(); showToast('Afspraak opgeslagen'); }
  });
  const updateEndDate = event => {
    if (event.target === form.elements.startDate && form.elements.startDate.value &&
        form.elements.endDate.value && form.elements.endDate.value < form.elements.startDate.value) {
      form.elements.endDate.value = form.elements.startDate.value;
    }
    form.elements.endDate.setCustomValidity('');
    if (!single) { form.elements.repeat.setCustomValidity(''); form.elements.repeatUntil.setCustomValidity(''); }
  };
  form.addEventListener('input', event => { form.elements.title.setCustomValidity(''); updateEndDate(event); });
  form.addEventListener('change', updateEndDate);
  form.querySelector('[data-action="delete-appointment"]')?.addEventListener('click', async () => {
    if (!confirm(single ? `Deze afspraak "${existing.title}" verwijderen?` : series?.recurrence ? `De hele reeks "${existing.title}" inclusief uitzonderingen verwijderen?` : `Afspraak "${existing.title}" verwijderen?`)) return;
    const nextState = { ...state, appointments: single
      ? state.appointments.map(item => item.id === series.id ? { ...series, recurrence: { ...series.recurrence, exceptions: { ...series.recurrence.exceptions, [occurrenceDate]: null } } } : item)
      : state.appointments.filter(item => item.id !== series.id) };
    if (await save(nextState)) { state = nextState; document.querySelector('#modal').close(); render(); showToast('Afspraak verwijderd'); }
  });
  if (!document.querySelector('#modal').open) document.querySelector('#modal').showModal();
}

function renderTasks() {
  const filtered = state.tasks.filter(task => task.title.toLocaleLowerCase('nl').includes(taskSearch.toLocaleLowerCase('nl')) &&
    (frequencyFilter === 'all' || schedulesFor(task).some(part => part.frequency === frequencyFilter)) &&
    (memberFilter === 'all' || (memberFilter === 'unassigned' ? assignedMemberIds(task).length === 0 : assignedMemberIds(task).includes(memberFilter))) &&
    (statusFilter === 'all' || isScheduled(task) === (statusFilter === 'scheduled')));
  if (statusSort !== 'none') {
    filtered.sort((a, b) => (Number(isScheduled(a)) - Number(isScheduled(b))) * (statusSort === 'unscheduled-first' ? 1 : -1));
  }
  const sortLabel = statusSort === 'none' ? 'niet gesorteerd' : statusSort === 'scheduled-first' ? 'ingepland eerst' : 'niet ingepland eerst';
  return `<div class="page-heading"><div><h1>Alle taken</h1><p>Alles wat er thuis gebeurt, op één plek.</p></div>${isChild() ? '' : '<button class="button" data-action="new-task"><span class="plus">+</span> Taak toevoegen</button>'}</div>
    <div class="list-toolbar"><div class="search"><input id="task-search" type="search" placeholder="Zoek een taak..." aria-label="Zoek een taak" value="${escapeHtml(taskSearch)}">${taskSearch ? '<button type="button" class="search-clear" data-action="clear-task-search" aria-label="Zoekveld leegmaken">×</button>' : ''}</div><select id="frequency-filter" aria-label="Filter op frequentie"><option value="all">Alle frequenties</option>${Object.entries(FREQUENCIES).map(([value, label]) => `<option value="${value}" ${frequencyFilter === value ? 'selected' : ''}>${label}</option>`).join('')}</select><select id="member-filter" aria-label="Filter op gezinslid"><option value="all">Iedereen</option><option value="unassigned" ${memberFilter === 'unassigned' ? 'selected' : ''}>Niet toegewezen</option>${state.members.map(member => `<option value="${escapeHtml(member.id)}" ${memberFilter === member.id ? 'selected' : ''}>${escapeHtml(member.name)}</option>`).join('')}</select><select id="status-filter" aria-label="Filter op planningsstatus"><option value="all">Alle statussen</option><option value="scheduled" ${statusFilter === 'scheduled' ? 'selected' : ''}>Ingepland</option><option value="unscheduled" ${statusFilter === 'unscheduled' ? 'selected' : ''}>Niet ingepland</option></select></div>
    <div class="list-summary">${filtered.length} ${filtered.length === 1 ? 'taak' : 'taken'}</div><div class="panel list-panel"><table class="task-table"><thead><tr><th scope="col">Taak</th><th scope="col" class="status-column" aria-sort="${statusSort === 'none' ? 'none' : statusSort === 'scheduled-first' ? 'ascending' : 'descending'}"><button type="button" class="status-sort" data-action="sort-status" aria-label="Sorteer op planningsstatus, ${sortLabel}">Status <span aria-hidden="true">${statusSort === 'none' ? '↕' : statusSort === 'scheduled-first' ? '↑' : '↓'}</span></button></th><th scope="col" class="frequency-column">Frequentie</th></tr></thead><tbody>${filtered.length ? filtered.map(task => {
      const scheduled = isScheduled(task);
      const status = scheduled ? 'Ingepland' : 'Niet ingepland';
      const taskTag = isChild() ? 'div' : 'button';
      return `<tr class="${isChild() ? '' : 'task-list-row'}" ${isChild() ? '' : `data-action="edit-task" data-id="${escapeHtml(task.id)}"`}><td><${taskTag} ${isChild() ? '' : `type="button" aria-label="${escapeHtml(task.title)}${task.important ? ' — belangrijk' : ''} — ${status} — bewerken"`} class="task-list-item"><span class="stat-icon" style="width:34px;height:34px;font-size:15px">✓</span><span class="task-info"><strong>${escapeHtml(task.title)}${task.important ? '<span class="important-icon" title="Belangrijke taak" aria-hidden="true"><svg viewBox="0 0 16 16" focusable="false"><circle cx="8" cy="8" r="7"/><path class="important-icon-mark" d="M8 3.8v5.1M8 11.5v.1"/></svg></span>' : ''}</strong><small>${!task.schedules && (task.frequency === 'monthly' || task.frequency === 'yearly') ? `${membersForAssignment(task.memberIds || (task.memberId ? [task.memberId] : [])).map(member => member.name).join(', ') || 'Niet toegewezen'} · ` : ''}${escapeHtml(taskSchedule(task))}${task.group ? ` · ${escapeHtml(task.group)}` : ''}</small></span></${taskTag}></td><td class="status-column"><span class="schedule-status ${scheduled ? 'scheduled' : 'unscheduled'}">${status}</span></td><td class="frequency-column"><span class="frequency-tag">${frequencyLabel(task)}</span></td></tr>`;
    }).join('') : '<tr><td colspan="3"><div class="empty" style="margin:20px 0">Geen taken gevonden.</div></td></tr>'}</tbody></table></div>`;
}

function renderFamily() {
  const roles = { owner: 'Ouder', parent: 'Ouder', partner: 'Ouder', child: 'Kind' };
  return `<div class="page-heading"><div><h1>Ons gezin</h1><p>Iedereen draagt op zijn eigen manier bij.</p></div>${isChild() ? '' : '<button class="button" data-action="new-member"><span class="plus">+</span> Gezinslid toevoegen</button>'}</div>
    <div class="members-grid">${state.members.map((member, index) => {
      const statistics = memberStatistics(member);
      return `<div class="panel member-card">${avatar(member, index)}<h3>${escapeHtml(member.name)}</h3><p>${escapeHtml(memberDetails(member))}${member.email ? `<br>${escapeHtml(member.email)}` : ''}<br>${state.tasks.filter(task => assignedMemberIds(task).includes(member.id)).length} toegewezen taken</p>
        <section class="member-task-statistics" aria-label="Taakstatistieken">
          <h4>Taken sinds aanmaak</h4>
          ${statistics ? `<div class="member-task-statistics-grid">
            <div class="member-task-statistic"><strong>${statistics.completed}</strong><span>Uitgevoerde taken</span></div>
            <div class="member-task-statistic"><strong>${statistics.scheduled}</strong><span>Ingeplande taken</span></div>
            <div class="member-task-statistic"><strong>${statistics.completedLate}</strong><span>Te laat uitgevoerd</span></div>
          </div>` : '<p class="member-statistics-unavailable">Niet beschikbaar zonder aanmaakdatum.</p>'}
        </section>
        <p class="member-created"><strong>Aangemaakt:</strong> ${escapeHtml(createdDateLabel(member))}</p><a class="text-button member-stats-link" href="#statistieken/${encodeURIComponent(member.id)}">Statistieken bekijken →</a>${isChild() ? '' : `<button class="text-button" data-action="edit-member" data-id="${escapeHtml(member.id)}">Gegevens bewerken →</button>`}</div>`;
    }).join('')}</div>
    ${demoMode ? '<div class="panel backup-panel"><h2>E-mailaccounts</h2><p>Uitnodigingen en wachtwoordreset zijn beschikbaar nadat je een account hebt aangemaakt.</p></div>' : `<section class="household-access">
      <div class="section-heading"><div><h2>Samen in hetzelfde dashboard</h2><p>Nodig je partner of kinderen uit met hun eigen e-mailadres en wachtwoord.</p></div></div>
      <div class="panel backup-panel">
        <h2>E-mailaccounts</h2>
        <div class="household-account-list">${householdInfo.members.map(member => {
          const isCurrentAccount = member.email.toLowerCase() === accountEmail.toLowerCase();
          const canRequestReset = member.canReset || (isCurrentAccount && !isChild());
          return `<div class="family-row"><span class="avatar">${escapeHtml(member.email.slice(0, 1).toUpperCase())}</span><div><strong>${escapeHtml(member.email)}</strong><small>${roles[member.role] || 'Gezinslid'} · eigen login</small></div>${canRequestReset ? `<button type="button" class="text-button" data-action="create-password-reset" data-email="${escapeHtml(member.email)}">${isCurrentAccount ? 'Wachtwoord resetten' : 'Resetmail versturen'}</button>` : ''}${member.canDeleteAccount ? `<button type="button" class="text-button" data-action="request-account-deletion" data-email="${escapeHtml(member.email)}">Account verwijderen</button>` : ''}</div>`;
        }).join('')}</div>
        ${householdInfo.invitations.length ? `<h3 class="invite-list-title">Openstaande uitnodigingen</h3>${householdInfo.invitations.map(invite => `<div class="family-row"><div><strong>${escapeHtml(invite.email)}</strong><small>${roles[invite.role]} · geldig tot ${escapeHtml(new Date(invite.expiresAt).toLocaleDateString('nl-BE'))}</small></div>${householdInfo.canInvite ? `<button type="button" class="text-button" data-action="revoke-invitation" data-id="${escapeHtml(invite.id)}">Intrekken</button>` : ''}</div>`).join('')}` : ''}
        ${householdInfo.canInvite ? `<form id="household-invite-form" class="invite-form">
          <label for="invite-member">Gezinslid</label><input id="invite-member" name="memberName" type="text" required maxlength="80" placeholder="Naam van het gezinslid">
          <label for="invite-role">Rol voor de login</label><select id="invite-role" name="role"><option value="parent">Ouder</option><option value="child">Kind</option></select>
          <label for="invite-new-email">E-mailadres voor de login</label><input id="invite-new-email" name="email" type="email" autocomplete="email" required maxlength="254" placeholder="naam@voorbeeld.nl">
          <span class="field-help invite-help">Er wordt meteen een nieuw gezinslid aangemaakt. Het loginaccount wordt actief na acceptatie van de uitnodiging.</span>
          <button class="button" type="submit">Uitnodiging versturen</button><div id="household-invite-error" role="alert"></div>
        </form>` : '<p class="field-help">Alleen ouders kunnen nieuwe gezinsleden uitnodigen.</p>'}
        <div id="created-invitation" class="created-invitation" ${createdInvitationUrl ? '' : 'hidden'}>
          <p role="status">${createdInvitationEmailSent ? `De uitnodigingsmail is aangeboden voor verzending naar ${escapeHtml(createdInvitationEmail)}. Controleer bij problemen ook de spammap.` : 'De uitnodiging is gemaakt, maar de e-mail kon niet worden verzonden. Deel de link hieronder rechtstreeks met de ontvanger.'}</p>
          <label for="created-invitation-url">Deel deze link binnen je gezin</label><input id="created-invitation-url" readonly value="${escapeHtml(createdInvitationUrl)}">
          <button type="button" class="button secondary" data-action="copy-invitation">Link kopiëren</button><p>De link is 7 dagen geldig. De ontvanger stelt zelf een wachtwoord in.</p>
        </div>
        <div id="password-reset-sent" class="created-invitation" ${passwordResetSentEmail ? '' : 'hidden'}>
          <p>De eenmalige wachtwoordresetlink is naar <strong>${escapeHtml(passwordResetSentEmail)}</strong> verstuurd. De link is 1 uur geldig; na de reset worden bestaande sessies beëindigd.</p>
        </div>
      </div>
    </section>`}`;
}

function renderGroceries() {
  const remaining = state.groceries.filter(item => !item.done).length;
  const sortedGroceries = [...state.groceries].sort((a, b) => Number(a.done) - Number(b.done) || Number(b.urgent === true) - Number(a.urgent === true));
  return `<div class="page-heading"><div><h1>Boodschappen</h1><p>Wat is op, of wat wil je graag in huis halen?</p></div></div>
    <div class="panel groceries-panel">
      <form id="groceries-form" class="groceries-form"><label class="sr-only" for="grocery-name">Boodschap</label><input id="grocery-name" name="name" required maxlength="120" placeholder="Voeg iets toe aan de lijst"><button class="button" type="submit"><span class="plus">+</span> Toevoegen</button></form>
      <p class="list-summary">${remaining} ${remaining === 1 ? 'boodschap' : 'boodschappen'} te halen</p>
      ${sortedGroceries.length ? sortedGroceries.map(item => `<div class="task-row ${item.done ? 'done' : ''}"><input type="checkbox" class="check" data-action="grocery-done" data-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.name)} gekocht" ${item.done ? 'checked' : ''}><div class="task-info"><strong>${escapeHtml(item.name)}</strong></div>${isChild() ? (item.urgent ? '<span class="grocery-urgent-label">Dringend</span>' : '') : `<button type="button" class="grocery-urgent" data-action="toggle-grocery-urgent" data-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.name)} dringend" aria-pressed="${item.urgent === true}" title="${item.urgent ? 'Dringend: klik om te wijzigen' : 'Markeer als dringend'}"><span aria-hidden="true">${item.urgent ? '⚑' : '⚐'}</span><span class="grocery-urgent-label">${item.urgent ? 'Dringend' : 'Niet dringend'}</span></button><button type="button" class="text-button grocery-delete" data-action="delete-grocery" data-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.name)} verwijderen">Verwijderen</button>`}</div>`).join('') : '<div class="empty"><strong>Je lijst is leeg</strong>Voeg toe wat jullie nodig hebben.</div>'}
    </div>`;
}

function renderMealIdeas() {
  const sortedIdeas = [...state.mealIdeas].sort((a, b) => b.wishedBy.length - a.wishedBy.length);
  return `<div class="page-heading"><div><h1>Kookinspiratie</h1><p>Bewaar gerechten en ontdek waar iedereen zin in heeft.</p></div></div>
    <div class="panel groceries-panel meal-ideas-panel">
      <form id="meal-ideas-form" class="groceries-form"><label class="sr-only" for="meal-idea-name">Gerecht of voeding</label><input id="meal-idea-name" name="name" required maxlength="120" placeholder="Voeg een gerecht of voeding toe"><button class="button" type="submit"><span class="plus">+</span> Toevoegen</button></form>
      ${sortedIdeas.length ? `<div class="meal-ideas-list">${sortedIdeas.map((idea, index) => `<div class="meal-idea"><div class="meal-title"><span class="meal-rank" aria-label="Rang ${index + 1}">${index + 1}.</span>${mealAvatar(idea)}<div class="meal-heading"><strong class="meal-name">${escapeHtml(idea.name)}</strong><a class="recipe-search" href="https://www.google.com/search?${new URLSearchParams({ q: `recept ${idea.name}` })}" target="_blank" rel="noopener noreferrer">Recept zoeken ↗</a></div>${speakButton('speak-meal', idea.id, idea.name, 'Gerecht voorlezen', mealSpeechText(idea, index + 1))}</div>
        ${state.members.length ? `<fieldset class="meal-wishes"><legend class="sr-only">Wie heeft er zin in ${escapeHtml(idea.name)}?</legend>${state.members.map(member => `<label><input type="checkbox" class="check" data-action="meal-wish" data-id="${escapeHtml(idea.id)}" data-member-id="${escapeHtml(member.id)}" ${idea.wishedBy.includes(member.id) ? 'checked' : ''}><span>${escapeHtml(member.name)}</span></label>`).join('')}</fieldset>` : '<p class="meal-empty-members">Voeg een gezinslid toe om wensen aan te duiden.</p>'}
        <span class="meal-count ${idea.wishedBy.length > state.members.length / 2 ? 'majority' : ''}">${idea.wishedBy.length} ${idea.wishedBy.length === 1 ? 'persoon' : 'personen'}${idea.wishedBy.length > state.members.length / 2 ? ' · Meerderheid' : ''}</span>
        ${isChild() ? '' : `<button type="button" class="text-button meal-delete" data-action="delete-meal-idea" data-id="${escapeHtml(idea.id)}" aria-label="${escapeHtml(idea.name)} verwijderen">Verwijderen</button>`}</div>`).join('')}</div>` : '<div class="empty"><strong>Nog geen kookinspiratie</strong>Voeg een gerecht of voeding toe.</div>'}
    </div>`;
}

function renderBackup() {
  return `<div class="page-heading"><div><h1>Instellingen</h1><p>${isChild() ? 'Kies jouw weergavevoorkeuren.' : 'Personaliseer de teksten en beheer de back-up van jullie gezinsgegevens.'}</p></div></div>
    <form id="palette-form" class="panel backup-panel palette-panel">
      <h2>Jouw weergave</h2>
      <p>${demoMode ? 'Probeer jouw weergavevoorkeuren uit voor deze tijdelijke demo.' : 'Deze keuzes gelden alleen voor jouw login en veranderen de weergave voor de rest van het gezin niet.'}</p>
      <h3 class="preference-heading">Tekstgrootte</h3>
      <div class="text-size-options" role="radiogroup" aria-label="Tekstgrootte">
        <label class="text-size-option ${textSize === 'normal' ? 'selected' : ''}"><input type="radio" name="textSize" value="normal" ${textSize === 'normal' ? 'checked' : ''}><span>Normaal</span></label>
        <label class="text-size-option ${textSize === 'large' ? 'selected' : ''}"><input type="radio" name="textSize" value="large" ${textSize === 'large' ? 'checked' : ''}><span class="large-text-preview">Groter</span></label>
        <label class="text-size-option ${textSize === 'larger' ? 'selected' : ''}"><input type="radio" name="textSize" value="larger" ${textSize === 'larger' ? 'checked' : ''}><span class="larger-text-preview">Nog groter</span></label>
      </div>
      <h3 class="preference-heading">Kleurenpalet</h3>
      <div class="palette-options" role="radiogroup" aria-label="Kleurenpalet">${COLOR_PALETTES.map(palette => `<label class="palette-option ${colorPalette === palette.id ? 'selected' : ''}"><input type="radio" name="colorPalette" value="${palette.id}" ${colorPalette === palette.id ? 'checked' : ''}><span class="palette-preview" data-palette="${palette.id}" aria-hidden="true"><i></i><i></i><i></i></span><span class="palette-option-copy"><strong>${palette.label}</strong><small>${palette.description}</small></span></label>`).join('')}</div>
      <div id="palette-error" role="alert"></div>
      <button class="button" type="submit">Weergavevoorkeuren opslaan</button>
    </form>
    <section id="notification-settings" class="panel backup-panel">
      <h2>Meldingen</h2>
      <p>E-mailmeldingen worden naar het e-mailadres van deze login gestuurd.</p>
      ${isChild() ? '' : `<fieldset class="notification-recipient-list">
        <legend>Wie mag e-mailmeldingen ontvangen?</legend>
        <p class="field-help">Deze keuze geldt voor alle soorten meldingen. Standaard zijn alleen ouderaccounts geselecteerd.</p>
        ${householdInfo.members.map(account => {
          const member = state.members.find(item => item.email?.toLowerCase() === account.email.toLowerCase());
          const label = member ? `${member.name} (${account.email})` : account.email;
          return `<label class="important-checkbox"><input type="checkbox" name="notificationRecipient" value="${escapeHtml(String(account.id))}" ${notificationRecipients.includes(String(account.id)) ? 'checked' : ''}> ${escapeHtml(label)}${account.role === 'child' ? ' · kindaccount' : ' · ouderaccount'}</label>`;
        }).join('')}
        <div id="notification-recipients-error" role="alert"></div>
      </fieldset>`}
      <label class="important-checkbox"><input type="checkbox" name="notificationImportant" ${notificationImportant ? 'checked' : ''}> E-mail bij toegevoegde belangrijke (dringende) boodschappen</label>
      <div class="field-help">Standaard ingeschakeld.</div>
      <label class="important-checkbox"><input type="checkbox" name="notificationRegular" ${notificationRegular ? 'checked' : ''}> E-mail bij toegevoegde niet-dringende boodschappen</label>
      <div class="field-help">Standaard uitgeschakeld. Wijzigingen worden direct opgeslagen.</div>
      <label class="important-checkbox"><input type="checkbox" name="notificationImportantNotes" ${notificationImportantNotes ? 'checked' : ''}> E-mail bij het aanmaken en wijzigen van belangrijke notities</label>
      <div class="field-help">Standaard ingeschakeld. Alleen belangrijke notities sturen een e-mail.</div>
      ${isChild() ? '' : `<label class="important-checkbox"><input type="checkbox" name="notificationLateTasks" ${notificationLateTasks ? 'checked' : ''}> E-mail wanneer een gezinslid een taak te laat afrondt</label>
      <div class="field-help">Alleen ouderaccounts ontvangen deze melding. Standaard uitgeschakeld.</div>`}
      <div id="notification-settings-error" role="alert"></div>
    </section>
    ${isChild() ? '' : `<form id="customization-form" class="panel backup-panel">
      <h2>Teksten personaliseren</h2>
      <p>Deze teksten zijn zichtbaar voor iedereen in jullie gezinsdashboard.</p>
      <div class="form-grid">
        <div class="field"><label for="custom-website-title">Titel van de website</label><input id="custom-website-title" name="websiteTitle" required maxlength="${CUSTOM_TEXT_LIMITS.websiteTitle}" value="${escapeHtml(state.customization.websiteTitle)}"></div>
        <div class="field"><label for="custom-brand-subtitle">Ondertekst van het logo</label><input id="custom-brand-subtitle" name="brandSubtitle" required maxlength="${CUSTOM_TEXT_LIMITS.brandSubtitle}" value="${escapeHtml(state.customization.brandSubtitle)}"></div>
        <div class="field"><label for="custom-welcome-title">Welkomsttitel</label><input id="custom-welcome-title" name="welcomeTitle" required maxlength="${CUSTOM_TEXT_LIMITS.welcomeTitle}" value="${escapeHtml(state.customization.welcomeTitle)}"></div>
        <div class="field"><label for="custom-welcome-text">Korte welkomsttekst</label><input id="custom-welcome-text" name="welcomeText" required maxlength="${CUSTOM_TEXT_LIMITS.welcomeText}" value="${escapeHtml(state.customization.welcomeText)}"></div>
        <div class="field"><label for="custom-sidebar-title">Kleine boodschap: titel</label><input id="custom-sidebar-title" name="sidebarTitle" required maxlength="${CUSTOM_TEXT_LIMITS.sidebarTitle}" value="${escapeHtml(state.customization.sidebarTitle)}"></div>
        <div class="field"><label for="custom-sidebar-text">Kleine boodschap: tekst</label><input id="custom-sidebar-text" name="sidebarText" required maxlength="${CUSTOM_TEXT_LIMITS.sidebarText}" value="${escapeHtml(state.customization.sidebarText)}"></div>
      </div>
      <div class="modal-actions"><button type="button" class="button secondary" data-action="reset-customization">Standaardteksten herstellen</button><button type="submit" class="button">Instellingen opslaan</button></div>
    </form>
    `}
    <section id="session-settings" class="panel backup-panel">
      <h2>Sessie en spraak</h2>
      <label class="important-checkbox"><input type="checkbox" name="sharedAccount" ${sharedAccount ? 'checked' : ''}> Deze sessie is voor iedereen in het gezin</label>
      <div class="field-help">Deze keuze wordt op dit apparaat bewaard totdat iemand haar hier wijzigt. Bij een gedeelde sessie blijven afgevinkte taken gekoppeld aan de ingeplande persoon. Anders wordt de huidige herhaling gekoppeld aan het gezinslid van deze login.</div>
      ${isChild() ? '' : `<label class="important-checkbox"><input type="checkbox" name="speakButtonsForAdults" ${state.customization.speakButtonsForAdults === true ? 'checked' : ''}> Spreekknoppen ook tonen voor volwassenen</label>
      <div class="field-help">Kindaccounts houden hun spreekknoppen. Deze instelling geldt voor ouders en andere volwassen accounts in het gezin.</div>`}
      <div id="session-settings-error" role="alert"></div>
    </section>
    ${isChild() ? '' : demoMode ? '<div class="panel backup-panel"><h2>Back-up</h2><p>Back-ups downloaden en terugzetten zijn beschikbaar met een account, niet in de demo.</p></div>' : `<div class="panel backup-panel"><h2>Back-up downloaden</h2><p>Download een JSON-bestand met gezinsleden, taken, afspraken, planningen, afvinkjes, boodschappen, kookinspiratie en notities. Bewaar dit bestand op een veilige plek: het bevat persoonlijke gegevens.</p><button class="button" data-action="export-backup">Back-up downloaden</button></div>
    <div class="panel backup-panel backup-restore-warning"><h2>Back-up terugzetten</h2><p class="backup-warning"><strong>Let op:</strong> het terugzetten van een back-up wist alle huidige gegevens en instellingen in deze sessie en vervangt deze volledig door alle gegevens uit het gekozen bestand. Download eerst een back-up als je de huidige situatie wilt bewaren.</p><label for="backup-file" class="field-label">JSON-bestand kiezen</label><input id="backup-file" type="file" accept=".json,application/json"><button class="button secondary" data-action="import-backup">Back-up terugzetten</button></div>
    ${householdInfo.canDelete ? `<section class="panel backup-panel backup-restore-warning"><h2>Huishouden verwijderen</h2><p>Alle gegevens van dit huishouden gaan definitief verloren en alle leden verliezen de toegang. Accounts van leden die daarna geen ander huishouden hebben, ook je eigen account, worden verwijderd. Accounts met een ander huishouden en bestaande back-ups blijven bestaan. Download eventueel eerst een back-up.</p><p>Bevestig met het e-mailadres en wachtwoord van de oorspronkelijke eigenaar. Een verwijderd account kan later opnieuw worden aangemaakt, met nieuwe gegevens.</p><button class="button danger" type="button" data-action="request-household-deletion">Huishouden verwijderen</button></section>` : ''}`}`;
}

function renderHelp() {
  return `<div class="page-heading"><div><h1>Help</h1><p>Praktische uitleg over het gebruik van jullie huishoudapp.</p></div></div>
    <div class="help-content">
      ${demoMode ? '<section class="panel help-panel"><h2>Demomodus</h2><p>Je gebruikt fictieve gegevens. Wijzigingen en je kleurenkeuze blijven alleen tijdens deze demo in dit tabblad. Bij afsluiten of herladen verdwijnen ze. Uitnodigingen, wachtwoordreset en back-ups zijn alleen beschikbaar met een account.</p></section>' : ''}
      <section class="panel help-panel"><h2>Aanmelden en samen gebruiken</h2>
        <p>Log in met je e-mailadres en wachtwoord. Een nieuw account kan pas inloggen nadat het e-mailadres via de verificatiemail is bevestigd. Een ouder kan via <a href="#gezin">Ons gezin</a> een partner of kind per e-mail uitnodigen. De genodigde kiest zelf een wachtwoord. Een geaccepteerde uitnodiging geeft toegang tot hetzelfde gezinsdashboard.</p>
        <p>Een nieuw huishouden begint met Ouder 1 met het e-mailadres van de aanmaker. Bij een uitnodiging wordt meteen een profiel met de ingevulde naam toegevoegd. Je kunt de naam later wijzigen. Het loginaccount krijgt de gekozen rol na acceptatie. Bij intrekken wordt het aangemaakte profiel na bevestiging met je wachtwoord verwijderd; oudere profielen waarvan de herkomst onbekend is blijven behouden. Als de uitnodiging vervalt, blijft het profiel bestaan; verwijder het voordat je opnieuw uitnodigt.</p>
        <p>Is een gezinslid het wachtwoord vergeten? Een ouder kan bij <a href="#gezin">E-mailaccounts</a> een resetmail naar dat account sturen. De eenmalige link verloopt na een uur; de gebruiker kiest zelf het nieuwe wachtwoord.</p>
        <p>De uitnodigingslink is zeven dagen geldig. Deel hem alleen met de bedoelde persoon. Kindaccounts kunnen geen bestaande gezinsleden bewerken of verwijderen, gezinsleden uitnodigen of uitnodigingen intrekken. Ze kunnen taken alleen afvinken, boodschappen en gerechten toevoegen en afvinken, en notities plaatsen. Bestaande boodschappen, gerechten en notities verwijderen of wijzigen is voorbehouden aan ouders.</p>
      </section>
      <section class="panel help-panel"><h2>Overzicht en taken</h2>
        <p>Op <a href="#overzicht">Overzicht</a> zie je de weekplanning, taken en verjaardagen. Kies een dag in de agenda of gebruik de pijlen om naar een andere week te gaan. De taken van de gekozen dag staan gegroepeerd per verantwoordelijke. Vink een taak af wanneer die klaar is. Is een taak door iemand anders afgevinkt dan voor wie ze was ingepland, dan kun je via de drie puntjes <strong>Niet door mij uitgevoerd</strong> kiezen. De taak blijft afgerond en wordt weer aan de oorspronkelijk ingeplande persoon gekoppeld. Is een taak voor iedereen door iemand opgenomen, dan zet deze optie de voltooide taak terug bij <strong>Voor iedereen</strong>. Kindaccounts hebben deze optie niet.</p>
        <p>Naast de weekplanning zie je de gezinsleden; daaronder staan gedeelde notities als post-its. Kies <strong>Notitie toevoegen</strong> om in een venster een titel en beschrijving in te vullen. De auteur wordt automatisch ingevuld. Zet eventueel <strong>Markeer als belangrijk</strong> aan; dit staat standaard uit. Belangrijke notities krijgen een uitroepteken en staan bovenaan. Belangrijke notities kunnen per e-mail worden gemeld; beheer deze voorkeur in <a href="#instellingen">Instellingen</a>.</p>
        <p>Open het driepuntjesmenu op een post-it om die te bewerken of te archiveren. Bij bewerken door een ander gezinslid worden diens naam en bewerktijd vermeld. Gearchiveerde notities verdwijnen van het overzicht. Via <a href="#notitiearchief">Notitiearchief</a> kun je ze herstellen of definitief verwijderen.</p>
        <p>Op <a href="#taken">Alle taken</a> kun je een taak openen om de planning te wijzigen. Kies per dag, week, maand of eenmalige datum wie de taak uitvoert. Een eenmalige taak verschijnt alleen op de gekozen datum en wordt niet herhaald. Standaard wijs je de taak aan één gezinslid toe; zet <strong>Gedeelde taak</strong> aan om meerdere personen te selecteren. Zet <strong>Vrij in te plannen</strong> aan om een taak zonder vaste dag te plannen; bij terugkerende taken blijft ze deze periode in de planning staan tot ze is afgerond en verschijnt ze daarna weer in de volgende periode. Bij een eenmalige taak blijft ze vanaf de gekozen datum staan tot ze is afgerond, zonder opnieuw te verschijnen. Je kunt dit combineren met <strong>Voor iedereen</strong>. De taak verschijnt dan bovenaan de planning, zonder verantwoordelijke. Zonder de combinatie met vrij inplannen verschijnt een taak voor iedereen op de reguliere frequentiedag en schuift ze dagelijks door zolang die openstaat. Markeer in het taakformulier belangrijke taken; die herken je aan het label <strong>Belangrijk</strong>. Gebruik de zoekbalk en filters om taken terug te vinden.</p>
        <p>Vink je een taak na de geplande dag af, dan krijgt die het label <strong>Te laat uitgevoerd</strong>. Bij elk gezinslid kun je via <strong>Statistieken bekijken</strong> zien hoeveel taken die persoon te laat ingepland had. Bij een eigen login telt de taak mee voor het gezinslid dat de herhaling heeft afgerond; bij een gezinsaccount blijft ze meetellen voor de oorspronkelijk ingeplande persoon.</p>
      </section>
      <section class="panel help-panel"><h2>Afspraken (beta)</h2>
        <p>Ouders kunnen via <a href="#afspraken">Afspraken</a> afspraken toevoegen, bewerken en verwijderen. Kies een begin- en einddatum en tijd, of selecteer <strong>Hele dag</strong>. Bij hele dagen telt de einddatum mee. Selecteer eventueel één of meer gezinsleden; anders staat de afspraak bovenaan de weekplanner onder <strong>Voor iedereen</strong>. Afspraken staan op elke betrokken dag boven de taken van elk geselecteerd gezinslid. Kindaccounts kunnen afspraken bekijken.</p>
        <p>De maandkalender toont het aantal afspraken per dag. Onder de huidige maand staan aankomende afspraken op datum; blader naar een andere maand of kies een dag om de afspraken daarvan te bekijken, ook als ze al voorbij zijn. Wis de dagselectie om weer de maandlijst te tonen.</p>
        <p>Afspraken kunnen wekelijks, elke twee weken, maandelijks of jaarlijks herhalen, met een optionele einddatum. Als een datum niet bestaat in een maand of jaar wordt die herhaling overgeslagen. De aankomende lijst toont de eerstvolgende afspraak per reeks. Bij bewerken kies je tussen één afspraak of de hele reeks; uitzonderingen blijven bij het aanpassen van de reeks bestaan. Een reeks met uitzonderingen kan niet worden omgezet naar een eenmalige afspraak.</p>
      </section>
      <section class="panel help-panel"><h2>Gezinsleden</h2>
        <p>Voeg op <a href="#gezin">Ons gezin</a> gezinsleden toe en bewerk hun naam en geboortedatum. Bij het toevoegen kun je optioneel een e-mailadres en rol voor de login invullen. De ontvanger krijgt een uitnodiging om het adres te bevestigen en een wachtwoord te kiezen of een bestaand account te koppelen. Zonder e-mailadres is er geen login en geldt de rol niet. Het e-mailadres kan niet worden gewijzigd bij het bewerken. Een e-mailadres kan maar bij één gezinslid horen. Een geboortedatum wordt gebruikt om de leeftijd te tonen en verjaardagen op het overzicht te markeren.</p>
        <p>Om iemand een eigen login te geven, vul je bij de uitnodiging de naam en het login-e-mailadres in. De app maakt een nieuw gezinslid en verstuurt de uitnodigingslink per e-mail. Als dat mislukt, kun je de link rechtstreeks delen. Na acceptatie heeft het gezinslid een eigen login.</p>
      </section>
      <section class="panel help-panel"><h2>Boodschappen en kookinspiratie</h2>
        <p>Op <a href="#boodschappen">Boodschappen</a> voeg je producten toe. Vink ze af na aankoop, markeer ze zo nodig als dringend of verwijder ze als ze niet meer nodig zijn.</p>
        <p>Op <a href="#kookinspiratie">Kookinspiratie</a> bewaar je gerechten en vink je per gezinslid aan wie er zin in heeft. De lijst sorteert gerechten met de meeste wensen bovenaan. Gebruik **Recept zoeken** bij een gerecht om online recepten ervoor te vinden.</p>
      </section>
      <section class="panel help-panel"><h2>Privacy en verwijderen</h2>
        <p>Je accountgegevens en de gegevens van je huishouden worden op de server opgeslagen. Andere accounts in hetzelfde huishouden kunnen de gezinsgegevens bekijken. De beheerder van de server en database kan de opgeslagen gegevens inzien. Wachtwoorden worden niet als leesbare tekst opgeslagen.</p>
        <p>De browser of Android-app bewaart onder meer de aanmeldsessie en enkele voorkeuren op het apparaat. E-mail wordt gebruikt voor verificatie, uitnodigingen, wachtwoordreset en de meldingen die je inschakelt. Als je <strong>Recept zoeken</strong> kiest, wordt de gerechtnaam naar Google gestuurd.</p>
        <p>Om de Android-app te verwijderen, kies je op je apparaat bij <strong>Instellingen → Apps → Ons huishouden</strong> voor <strong>Verwijderen</strong>. Gebruik je de website, dan kun je de sitegegevens in je browser wissen. Hiermee verwijder je de app of lokale gegevens, maar niet je account of huishoudgegevens op de server.</p>
        <p>Wil je huishoudgegevens op de server verwijderen, vraag dan de oorspronkelijke eigenaar om bij <a href="#instellingen">Instellingen → Huishouden verwijderen</a> de verwijdering te bevestigen met het eigen e-mailadres en wachtwoord en daarna de laatste bevestigingsvraag. Er is geen bevestigingsmail nodig. Het huishouden en zijn gegevens verdwijnen. Accounts van leden die daarna geen ander huishouden hebben worden eveneens verwijderd; accounts met een ander huishouden blijven bestaan. Eerder gemaakte back-ups blijven bestaan: verwijder eigen back-upbestanden apart.</p>
        <p>Bij het verwijderen van een gezinslid vervallen de toegang en toewijzingen in dit huishouden. Je bevestigt dit met je eigen wachtwoord. Een gekoppeld account blijft bestaan als het bij een ander huishouden hoort, anders wordt het verwijderd. Een volwassene kan onder <a href="#gezin">Ons gezin → E-mailaccounts</a> een ander account met het eigen wachtwoord definitief verwijderen. Dan verdwijnen die login en de gekoppelde gezinsprofielen uit alle huishoudens. De huishoudens blijven bestaan; toewijzingen aan die profielen vervallen. Een account dat zelf een huishouden heeft aangemaakt, kan niet op deze manier worden verwijderd. Verwijder je alleen de app, dan blijven de servergegevens bestaan.</p>
        <p>Na het verwijderen van een account kun je met hetzelfde e-mailadres opnieuw een account aanmaken en volledig met nieuwe gegevens beginnen.</p>
      </section>
      <section class="panel help-panel"><h2>Instellingen en gegevens bewaren</h2>
        <p>Bij <a href="#instellingen">Instellingen</a> kan ieder gezinslid het kleurenpalet en de tekstgrootte voor de eigen login kiezen. Ouders kunnen ook de websitetitel, de ondertekst van het logo en de welkomst- en zijpaneelteksten aanpassen, spreekknoppen voor volwassenen aanzetten en back-ups beheren. De teksten zijn zichtbaar voor het hele gezin.</p>
        <p>Kies bij Instellingen een van de kleurenpaletten <strong>Bosgroen</strong>, <strong>Oceaanblauw</strong>, <strong>Lavendel</strong> of <strong>Terracotta</strong>. Het kleurenpalet wordt per login bewaard, geldt ook in donkere modus en verandert niets voor andere gezinsleden. De keuze wordt niet opgenomen in een back-up.</p>
        <p>Kies bij <strong>Tekstgrootte</strong> voor <strong>Groter</strong> of <strong>Nog groter</strong> om de weergave te vergroten. Deze voorkeur wordt per login bewaard en is op elk apparaat beschikbaar.</p>
        <p>In het vak <strong>Sessie en spraak</strong> worden wijzigingen meteen opgeslagen zodra je een selectievakje aan- of uitvinkt. De optie <strong>Deze sessie is voor iedereen in het gezin</strong> is bedoeld als meerdere personen dezelfde login gebruiken. De keuze wordt in de browser op dit apparaat bewaard en geldt voor iedereen die daar de app gebruikt; ze wordt niet met het account gesynchroniseerd naar andere apparaten. Zolang de optie aanstaat, verschijnt bovenaan een melding en blijven afgevinkte taken bij de ingeplande persoon. Staat de optie uit, dan wordt een afgevinkte taak toegerekend aan het gezinslid dat bij de ingelogde account hoort, alleen voor die ene herhaling. Dit geldt ook voor taken die voor iedereen zijn ingepland: na het afvinken verschijnen ze bij dat gezinslid. De planning van volgende herhalingen verandert niet. Met <strong>Spreekknoppen ook tonen voor volwassenen</strong> kunnen ouders de spreekknoppen voor volwassen accounts aan- of uitzetten; kindaccounts houden hun spreekknoppen.</p>
        <p>Je kunt daar ook een JSON-back-up downloaden of terugzetten. Terugzetten vervangt de huidige gezinsgegevens; maak eventueel eerst een back-up. Bewaar het bestand veilig, want het bevat persoonlijke gegevens.</p>
      </section>
      <section class="panel help-panel"><h2>Wijzigingen op meerdere apparaten</h2>
        <p>Wijzigingen worden op de server opgeslagen en zijn beschikbaar voor alle gezinsaccounts. Een ander geopend tabblad wordt niet automatisch bijgewerkt. Bij het opslaan probeert de app afzonderlijke wijzigingen automatisch samen te voegen. Als dezelfde gegevens gewijzigd zijn of samenvoegen niet veilig is, meldt de app een conflict. Herlaad dan om de meest recente gegevens te bekijken.</p>
      </section>
      <section class="panel help-panel"><h2>Problemen melden en ideeën delen</h2>
        <p>Heb je een probleem gevonden of een idee voor een nieuwe functie? <a href="https://github.com/hanscappelle/household/issues/new" target="_blank" rel="noopener noreferrer">Maak een issue aan op GitHub</a>.</p>
      </section>
    </div>`;
}

function render() {
  if (!state) return;
  const accountName = document.querySelector('#account-name');
  const member = currentMember();
  accountName.textContent = demoMode ? '' : member?.name || 'Gezinslid';
  accountName.title = !demoMode && !member ? 'Vul je inlogadres in bij je gegevens onder Ons gezin.' : '';
  const [requestedView, encodedMemberId] = location.hash.slice(1).split('/');
  if (requestedView === 'backup') {
    location.hash = 'instellingen';
    return;
  }
  let statisticsMember;
  if (requestedView === 'statistieken' && encodedMemberId) {
    try {
      const memberId = decodeURIComponent(encodedMemberId);
      statisticsMember = state.members.find(item => item.id === memberId);
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
    }
  }
  const view = statisticsMember ? 'statistieken' : ['overzicht', 'taken', 'afspraken', 'gezin', 'instellingen', 'help', 'boodschappen', 'kookinspiratie', 'notitiearchief'].includes(requestedView) ? requestedView : 'overzicht';
  document.querySelector('#content').innerHTML = view === 'taken' ? renderTasks() : view === 'afspraken' ? renderAppointments() : view === 'gezin' ? renderFamily() : view === 'statistieken' ? renderMemberStatistics(statisticsMember) : view === 'instellingen' ? renderBackup() : view === 'help' ? renderHelp() : view === 'boodschappen' ? renderGroceries() : view === 'kookinspiratie' ? renderMealIdeas() : view === 'notitiearchief' ? renderNoteArchive() : renderDashboard();
  document.querySelector('#brand-title').textContent = state.customization.websiteTitle;
  document.querySelector('#brand-subtitle').textContent = state.customization.brandSubtitle;
  document.querySelector('.brand').setAttribute('aria-label', `${state.customization.websiteTitle}, naar overzicht`);
  document.querySelector('#auth-title').textContent = state.customization.websiteTitle;
  document.title = `${state.customization.websiteTitle} — samen voor een fijn thuis`;
  document.querySelector('#sidebar-custom-title').textContent = state.customization.sidebarTitle;
  document.querySelector('#sidebar-custom-text').textContent = state.customization.sidebarText;
  document.querySelectorAll('.navigation a').forEach(link => link.classList.toggle('active', link.dataset.view === (view === 'statistieken' ? 'gezin' : view)));
  document.querySelector('#breadcrumb-current').textContent = view === 'gezin' ? 'ONS GEZIN' : view === 'statistieken' ? 'ONS GEZIN / STATISTIEKEN' : view === 'taken' ? 'ALLE TAKEN' : view === 'afspraken' ? 'AFSPRAKEN' : view === 'instellingen' ? 'INSTELLINGEN' : view === 'help' ? 'HELP' : view === 'boodschappen' ? 'BOODSCHAPPEN' : view === 'kookinspiratie' ? 'KOOKINSPIRATIE' : view === 'notitiearchief' ? 'NOTITIEARCHIEF' : 'OVERZICHT';
  document.querySelector('#nav-count').textContent = state.tasks.length;
  document.querySelector('#today-label').textContent = formatDate(new Date(), { weekday: 'long', day: 'numeric', month: 'long' });
  updateNoteReadMoreVisibility();
}

function validBackupDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = parseDate(value);
  return !Number.isNaN(date.getTime()) && dateKey(date) === value;
}

function validateBackup(backup) {
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const optionalString = value => value == null || typeof value === 'string';
  const id = value => typeof value === 'string' && value.trim() !== '' && !value.includes('|');
  if (!object(backup) || backup.format !== BACKUP_FORMAT || backup.version !== 1 || !object(backup.data)) throw new Error('Onbekend back-upformaat of versie.');
  const data = backup.data;
  if (!Array.isArray(data.members) || !Array.isArray(data.tasks) || !object(data.completed)) throw new Error('Gezinsleden, taken of afvinkjes ontbreken.');
  if (data.customization != null && (!object(data.customization) ||
      Object.entries(CUSTOM_TEXT_LIMITS).some(([key, limit]) => data.customization[key] !== undefined &&
        (typeof data.customization[key] !== 'string' || !data.customization[key].trim() || data.customization[key].length > limit)))) {
    throw new Error('De persoonlijke teksten bevatten ongeldige gegevens.');
  }
  const memberIds = new Set();
  for (const member of data.members) {
    if (!object(member) || !id(member.id) || memberIds.has(member.id) || typeof member.name !== 'string' || !member.name.trim() ||
      (member.email != null && (typeof member.email !== 'string' || member.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(member.email))) ||
    (member.createdAt != null && (!validBackupDate(member.createdAt) || member.createdAt > dateKey(new Date()))) ||
    (member.birthDate != null && (!validBackupDate(member.birthDate) || member.birthDate > dateKey(new Date()))) ||
      (member.birthYear != null && (!Number.isInteger(member.birthYear) || member.birthYear < 1900 || member.birthYear > new Date().getFullYear())) ||
      (member.age != null && (!Number.isInteger(member.age) || member.age < 0 || member.age > 130))) throw new Error('Een gezinslid bevat ongeldige gegevens.');
    memberIds.add(member.id);
  }
  const validAssignment = value => value === '' || id(value);
  const validAssignments = validTaskAssignments;
  const validSchedule = schedule => {
    if (!object(schedule) || (!Object.hasOwn(FREQUENCIES, schedule.frequency) && schedule.frequency !== 'occasional') || !optionalString(schedule.memberId) ||
      (schedule.memberId && !validAssignment(schedule.memberId)) ||
      (schedule.freeToTake !== undefined && typeof schedule.freeToTake !== 'boolean') ||
      (schedule.freeSince != null && (!validBackupDate(schedule.freeSince) || schedule.freeSince > dateKey(new Date()))) ||
      (schedule.flexibleSince != null && (!validBackupDate(schedule.flexibleSince) || schedule.flexibleSince > dateKey(new Date()))) ||
      (schedule.allowMultipleMembers !== undefined && typeof schedule.allowMultipleMembers !== 'boolean') ||
      (schedule.memberIds != null && (!Array.isArray(schedule.memberIds) ||
        !validAssignments(schedule.memberIds))) ||
      (schedule.days != null && (!Array.isArray(schedule.days) || !schedule.days.every(day => Number.isInteger(day) && day >= 1 && day <= 7))) ||
      (schedule.week != null && !['all', 'even', 'odd'].includes(schedule.week)) ||
      (schedule.weekday != null && (!Number.isInteger(schedule.weekday) || schedule.weekday < 1 || schedule.weekday > 7)) ||
      (schedule.monthDay != null && (!Number.isInteger(schedule.monthDay) || schedule.monthDay < 1 || schedule.monthDay > 31)) ||
      (schedule.date != null && schedule.date !== '' && !validBackupDate(schedule.date))) return false;
    if (schedule.dailyAssignments != null && (!object(schedule.dailyAssignments) ||
      !Object.entries(schedule.dailyAssignments).every(([day, value]) => /^[1-7]$/.test(day) && validAssignments(value)))) return false;
    if (schedule.weeklyAssignments != null && (!object(schedule.weeklyAssignments) ||
      !['even', 'odd'].every(week => validAssignments(schedule.weeklyAssignments[week])))) return false;
    return true;
  };
  const taskIds = new Set();
  for (const task of data.tasks) {
    if (!object(task) || !id(task.id) || taskIds.has(task.id) || typeof task.title !== 'string' || !task.title.trim() ||
      !optionalString(task.group) || !validSchedule(task) ||
      (task.important !== undefined && typeof task.important !== 'boolean') ||
      (task.flexibleSchedule !== undefined && typeof task.flexibleSchedule !== 'boolean') ||
      (task.schedules != null && (!Array.isArray(task.schedules) || !task.schedules.length ||
        !task.schedules.every(part => validSchedule(part) && typeof part.title === 'string' && part.title.trim())))) {
      const taskLabel = typeof task?.title === 'string' && task.title.trim() ? ` "${task.title}"` : '';
      throw new Error(`Taak${taskLabel} bevat ongeldige gegevens of een ongeldig schema.`);
    }
    taskIds.add(task.id);
  }
  for (const [key, value] of Object.entries(data.completed)) {
    const parts = key.split('|');
    const completionKeys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : [];
    const validActor = actor => actor == null || typeof actor === 'string' && actor.trim() !== '' ||
      typeof actor === 'number' && Number.isSafeInteger(actor) && actor > 0;
    const validRecord = record => {
      if (!object(record)) return false;
      const fields = Object.keys(record);
      return fields.length >= 1 && fields.every(field =>
        ['completedAt', 'completedByUserId', 'completedByMemberId'].includes(field)) &&
        validBackupDate(record.completedAt) &&
        validActor(record.completedByUserId) && validActor(record.completedByMemberId);
    };
    const validMemberCompletions = value && object(value.memberCompletions) &&
      completionKeys.length === 1 && completionKeys[0] === 'memberCompletions' &&
      Object.keys(value.memberCompletions).length > 0 &&
      Object.entries(value.memberCompletions).every(([memberId, record]) =>
        id(memberId) && (record === true || validRecord(record)));
    if (parts.length !== 2 || !taskIds.has(parts[0]) || !validBackupDate(parts[1]) ||
        typeof value !== 'boolean' && !validMemberCompletions && !validRecord(value)) {
      throw new Error('Een afvinkje bevat ongeldige gegevens.');
    }
  }
  if (data.groceries !== undefined && !Array.isArray(data.groceries)) throw new Error('De boodschappenlijst is ongeldig.');
  const groceryIds = new Set();
  for (const item of data.groceries ?? []) {
    if (!object(item) || !id(item.id) || groceryIds.has(item.id) || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 120 || typeof item.done !== 'boolean' || (item.urgent !== undefined && typeof item.urgent !== 'boolean')) {
      throw new Error('Een boodschap bevat ongeldige gegevens.');
    }
    groceryIds.add(item.id);
  }
  if (data.notes !== undefined) {
    if (!Array.isArray(data.notes)) throw new Error('De notities zijn ongeldig.');
    const noteIds = new Set();
    for (const note of data.notes) {
      if (!object(note) || !id(note.id) || noteIds.has(note.id) ||
        typeof note.title !== 'string' || !note.title.trim() || note.title.length > 120 ||
        typeof note.description !== 'string' || !note.description.trim() || note.description.length > 2000 ||
        typeof note.author !== 'string' || !note.author.trim() || note.author.length > 254 ||
        typeof note.archived !== 'boolean' ||
        (note.important !== undefined && typeof note.important !== 'boolean') ||
        (note.authorUserId != null && !['string', 'number'].includes(typeof note.authorUserId)) ||
        (note.editedByUserId != null && !['string', 'number'].includes(typeof note.editedByUserId)) ||
        (note.editedBy != null && (typeof note.editedBy !== 'string' || note.editedBy.length > 254)) ||
        (note.editedAt != null && (typeof note.editedAt !== 'string' || (note.editedAt !== '' && !Number.isFinite(Date.parse(note.editedAt)))))) {
        throw new Error('Een notitie bevat ongeldige gegevens.');
      }
      noteIds.add(note.id);
    }
  }
  if (data.mealIdeas !== undefined) validateMealIdeas(data.mealIdeas, data.members);
  if (!validAppointments(data.appointments === undefined ? [] : data.appointments, data.members)) throw new Error('De afspraken bevatten ongeldige gegevens of onbekende gezinsleden.');
  if (data.customization?.speakButtonsForAdults !== undefined && typeof data.customization.speakButtonsForAdults !== 'boolean') {
    throw new Error('De instelling voor spreekknoppen bevat ongeldige gegevens.');
  }
  return { ...data, appointments: data.appointments ?? [], customization: { speakButtonsForAdults: false, ...CUSTOM_TEXT_DEFAULTS, ...data.customization }, groceries: data.groceries ?? [], notes: (data.notes ?? []).map(note => {
    const normalized = { ...note };
    delete normalized.emailNotifications;
    return { ...normalized, important: note.important === true };
  }), mealIdeas: data.mealIdeas === undefined ? [] : data.mealIdeas, tasks: data.tasks.map(task => {
    const normalized = normalizeTask(task);
    if (normalized.schedules) normalized.schedules = normalized.schedules.map(normalizeTask);
    return normalized;
  }) };
}

function exportBackup() {
  const backup = { format: BACKUP_FORMAT, version: 1, data: state };
  const contents = JSON.stringify(backup, null, 2);
  const now = new Date();
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(part => String(part).padStart(2, '0')).join('-');
  const filename = `huishouden-backup-${dateKey(now)}-${time}.json`;
  if (window.HouseholdAndroid?.saveBackup) {
    window.HouseholdAndroid.saveBackup(filename, contents);
    return;
  }
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function backupReplaceCounts(current, restored) {
  return {
    members: { current: current.members?.length || 0, restored: restored.members?.length || 0 },
    tasks: { current: current.tasks?.length || 0, restored: restored.tasks?.length || 0 },
    appointments: { current: current.appointments?.length || 0, restored: restored.appointments?.length || 0 }
  };
}

async function importBackup() {
  const file = document.querySelector('#backup-file').files[0];
  if (!file) { alert('Kies eerst een JSON-back-upbestand.'); return; }
  let restored;
  try {
    restored = validateBackup(JSON.parse(await file.text()));
  } catch (error) {
    console.error('Back-up lezen mislukt:', error);
    alert(`De back-up kon niet worden teruggezet: ${error.message}`);
    return;
  }
  const counts = backupReplaceCounts(state, restored);
  pendingBackupRestore = restored;
  document.querySelector('#modal-content').innerHTML = `<div class="modal-inner backup-confirmation"><div class="modal-head"><div><h2 id="modal-title">Back-up terugzetten?</h2><p>Alle huidige gegevens en instellingen worden gewist en vervangen.</p></div><button type="button" class="close" data-action="close-modal" aria-label="Sluiten">×</button></div><div class="backup-count-warning"><strong>Wat wordt vervangen</strong><table><thead><tr><th>Gegevens</th><th>Nu in deze sessie</th><th>Uit back-up</th></tr></thead><tbody><tr><th scope="row">Gezinsleden</th><td>${counts.members.current}</td><td>${counts.members.restored}</td></tr><tr><th scope="row">Taken</th><td>${counts.tasks.current}</td><td>${counts.tasks.restored}</td></tr><tr><th scope="row">Afspraken</th><td>${counts.appointments.current}</td><td>${counts.appointments.restored}</td></tr></tbody></table></div><div class="modal-actions"><button type="button" class="button secondary" data-action="close-modal">Annuleren</button><button type="button" class="button danger" data-action="confirm-import-backup">Back-up terugzetten</button></div></div>`;
  document.querySelector('#modal').showModal();
  document.querySelector('[data-action="confirm-import-backup"]').focus();
  showToast('Back-up teruggezet');
}

function assignmentChoices(name, selectedIds, allowMultipleMembers) {
  const selected = new Set(Array.isArray(selectedIds) ? selectedIds : selectedIds ? [selectedIds] : []);
  if (!allowMultipleMembers) {
    const selectedId = selected.values().next().value || '';
    return `<select name="${name}"><option value="">Niet ingepland</option>${state.members.map(member => `<option value="${escapeHtml(member.id)}" ${selectedId === member.id ? 'selected' : ''}>${escapeHtml(member.name)}</option>`).join('')}</select>`;
  }
  return `<div class="member-assignment-list">${state.members.length ? state.members.map(member => `<label><input type="checkbox" name="${name}" value="${escapeHtml(member.id)}" ${selected.has(member.id) ? 'checked' : ''}><span>${escapeHtml(member.name)}</span></label>`).join('') : '<span class="field-help">Voeg eerst een gezinslid toe.</span>'}</div>`;
}

function scheduleFields(task, allowMultipleMembers = false, freeToTake = false, flexibleSchedule = false) {
  const memberWord = allowMultipleMembers ? 'Gezinsleden' : 'Gezinslid';
  const selectionHelp = allowMultipleMembers
    ? 'Selecteer iedereen die de taak uitvoert; elk gezinslid vinkt de taak apart af'
    : 'Kies wie de taak uitvoert';
  if (task.frequency === 'once') {
    const memberField = freeToTake ? '' :
      `<div class="field full"><span class="field-label">${memberWord}</span>${assignmentChoices('memberIds', task.memberIds || (task.memberId ? [task.memberId] : []), allowMultipleMembers)}<span class="field-help">${selectionHelp}</span></div>`;
    const help = flexibleSchedule
      ? 'Deze taak heeft één geplande datum en wordt niet herhaald. Vanaf die datum blijft ze in de planning tot ze is afgerond.'
      : freeToTake
        ? 'Deze taak heeft één geplande datum en wordt niet herhaald. Als ze dan nog openstaat, blijft ze in de planning tot iemand haar afvinkt.'
        : 'Deze taak verschijnt alleen op de gekozen datum en wordt niet herhaald.';
    return `${memberField}<div class="field full"><label for="date">Datum</label><input id="date" name="date" type="date" value="${escapeHtml(task.date)}" required><span class="field-help">${help}</span></div>`;
  }
  if (freeToTake) {
    if (flexibleSchedule) {
      const period = task.frequency === 'daily' ? 'dag' : task.frequency === 'weekly' ? 'week' : task.frequency === 'monthly' ? 'maand' : 'jaar';
      return `<div class="field full"><span class="field-help">Deze taak is voor iedereen. Ze staat onderaan de planning en blijft deze ${period} staan tot ze is afgerond.</span></div>`;
    }
    if (task.frequency === 'daily') return '<div class="field full"><span class="field-help">Deze taak verschijnt dagelijks onderaan de planning en schuift door tot iemand hem afvinkt.</span></div>';
    if (task.frequency === 'weekly') return `<div class="field full"><label for="weekday">Dag van de week</label><select id="weekday" name="weekday">${DAYS.map((day, index) => `<option value="${index + 1}" ${task.weekday === index + 1 ? 'selected' : ''}>${day}</option>`).join('')}</select><span class="field-help">De taak verschijnt wekelijks op deze dag en schuift daarna dagelijks door tot iemand hem afvinkt.</span></div>`;
    if (task.frequency === 'monthly') return `<div class="field full"><label for="monthDay">Dag van de maand</label><input id="monthDay" name="monthDay" type="number" min="1" max="31" value="${task.monthDay}" required><span class="field-help">Bestaat deze dag niet in een maand, dan wordt de taak die maand overgeslagen. Een open taak schuift dagelijks door tot iemand hem afvinkt.</span></div>`;
    return `<div class="field full"><label for="date">Dag en maand</label><input id="date" name="date" type="date" value="${escapeHtml(task.date)}"><span class="field-help">De taak verschijnt jaarlijks op deze dag en maand; het gekozen jaar wordt genegeerd. Een open taak schuift dagelijks door tot iemand hem afvinkt.</span></div>`;
  }
  if (flexibleSchedule) {
    const period = task.frequency === 'daily' ? 'dag' : task.frequency === 'weekly' ? 'week' : task.frequency === 'monthly' ? 'maand' : 'jaar';
    const memberField = `<div class="field full"><span class="field-label">${memberWord}</span>${assignmentChoices('memberIds', task.memberIds || (task.memberId ? [task.memberId] : []), allowMultipleMembers)}<span class="field-help">${selectionHelp}. Er is geen vaste dag: de taak blijft deze ${period} in de planning staan tot ze is afgerond.</span></div>`;
    return memberField;
  }
  if (task.frequency === 'daily') return `<div class="field full"><span class="field-label">${memberWord} per dag</span><span class="field-help">${selectionHelp}. Laat een dag leeg om die over te slaan.</span><div class="assignment-grid">${DAYS.map((day, index) => `<div class="field"><span class="field-label">${day}</span>${assignmentChoices(`day-${index + 1}`, task.dailyAssignments[index + 1], allowMultipleMembers)}</div>`).join('')}</div></div>`;
  if (task.frequency === 'weekly') return `<div class="field full"><label for="weekday">Dag van de week</label><select id="weekday" name="weekday">${DAYS.map((day, index) => `<option value="${index + 1}" ${task.weekday === index + 1 ? 'selected' : ''}>${day}</option>`).join('')}</select><span class="field-help">${selectionHelp} per soort week. Laat een week leeg om die over te slaan.</span></div><div class="field"><span class="field-label">Even weken</span>${assignmentChoices('week-even', task.weeklyAssignments.even, allowMultipleMembers)}</div><div class="field"><span class="field-label">Oneven weken</span>${assignmentChoices('week-odd', task.weeklyAssignments.odd, allowMultipleMembers)}</div>`;
  const memberField = `<div class="field full"><span class="field-label">${memberWord}</span>${assignmentChoices('memberIds', task.memberIds || (task.memberId ? [task.memberId] : []), allowMultipleMembers)}<span class="field-help">${selectionHelp}</span></div>`;
  if (task.frequency === 'monthly') return `${memberField}<div class="field full"><label for="monthDay">Dag van de maand</label><input id="monthDay" name="monthDay" type="number" min="1" max="31" value="${task.monthDay}" required><span class="field-help">Bestaat deze dag niet in een maand, dan wordt de taak die maand overgeslagen.</span></div>`;
  return `${memberField}<div class="field full"><label for="date">Dag en maand (optioneel)</label><input id="date" name="date" type="date" value="${escapeHtml(task.date)}"><span class="field-help">De taak wordt jaarlijks op deze dag en maand ingepland; het gekozen jaar wordt genegeerd. Zonder datum blijft de taak in de takenlijst staan.</span></div>`;
}

function readSchedule(task, data, allowMultipleMembers, freeToTake = false, flexibleSchedule = false) {
  const assignmentIds = name => {
    const ids = [...new Set(data.getAll(name).map(String).filter(id => id !== ''))];
    return allowMultipleMembers ? ids : ids.slice(0, 1);
  };
  if (flexibleSchedule) {
    task.memberIds = assignmentIds('memberIds');
    task.memberId = task.memberIds[0] || '';
    if (task.frequency === 'once') task.date = String(data.get('date') || '');
    return;
  }
  if (task.frequency === 'daily') {
    if (!freeToTake) task.dailyAssignments = Object.fromEntries(DAYS.map((_, index) => [index + 1, assignmentIds(`day-${index + 1}`)]));
  } else if (task.frequency === 'weekly') {
    task.weekday = Number(data.get('weekday'));
    if (!freeToTake) task.weeklyAssignments = {
      even: assignmentIds('week-even'),
      odd: assignmentIds('week-odd')
    };
  } else {
    if (!freeToTake) {
      task.memberIds = assignmentIds('memberIds');
      task.memberId = task.memberIds[0] || '';
    }
    if (task.frequency === 'monthly') task.monthDay = Number(data.get('monthDay')) || 1;
    if (task.frequency === 'yearly') task.date = String(data.get('date') || '');
    if (task.frequency === 'once') task.date = String(data.get('date') || '');
  }
}

function clearTaskAssignments(task) {
  for (const schedule of task.schedules ? [task, ...task.schedules] : [task]) {
    schedule.memberIds = [];
    schedule.memberId = '';
    schedule.dailyAssignments = Object.fromEntries(DAYS.map((_, index) => [index + 1, []]));
    schedule.weeklyAssignments = { even: [], odd: [] };
  }
}

function openTask(id) {
  const existing = state.tasks.find(task => task.id === id);
  const task = existing ? normalizeTask(structuredClone(existing)) : normalizeTask({ title: '', frequency: 'daily', group: '', memberId: '', days: [], week: 'all', weekday: 1, monthDay: 1, date: '' });
  const initiallyFreeToTake = task.freeToTake;
  const initiallyFlexibleSchedule = task.flexibleSchedule;
  let scheduleIndex = 0;
  let activeSchedule = task.schedules ? task.schedules[0] : task;
  document.querySelector('#modal-content').innerHTML = `<form id="task-form" class="modal-inner"><div class="modal-head"><div><h2 id="modal-title">${existing ? 'Taak bewerken' : 'Nieuwe taak'}</h2><p>Maak het samen een beetje makkelijker.</p></div><button type="button" class="close" data-action="close-modal" aria-label="Sluiten">×</button></div>
    <div class="form-grid"><div class="field full"><label for="title">Naam van de taak</label><input id="title" name="title" value="${escapeHtml(task.title)}" required maxlength="200" placeholder="Bijvoorbeeld: tafel afruimen"></div>
    <div class="task-options-row"><div class="field"><label for="frequency">Frequentie</label><select id="frequency" name="frequency">${Object.entries(FREQUENCIES).map(([value, label]) => `<option value="${value}" ${activeSchedule.frequency === value ? 'selected' : ''}>${label}</option>`).join('')}</select></div><div class="task-flag-options"><label class="important-checkbox"><input type="checkbox" name="important" ${task.important ? 'checked' : ''}> Markeer als belangrijk</label><label class="important-checkbox"><input type="checkbox" name="freeToTake" ${task.freeToTake ? 'checked' : ''}> Voor iedereen</label><label class="important-checkbox"><input type="checkbox" name="flexibleSchedule" ${task.flexibleSchedule ? 'checked' : ''}> Vrij in te plannen</label><label id="multiple-members-option" class="important-checkbox" style="${task.freeToTake ? 'display:none' : ''}"><input type="checkbox" name="allowMultipleMembers" ${task.allowMultipleMembers ? 'checked' : ''}> Gedeelde taak</label></div></div>
    ${task.schedules ? `<div class="field full"><label for="schedule-index">Schema bewerken</label><select id="schedule-index">${task.schedules.map((part, index) => `<option value="${index}">${index + 1}. ${escapeHtml(part.title)} (${FREQUENCIES[part.frequency]})</option>`).join('')}</select><span class="field-help">Bij overlap heeft het eerste passende schema voorrang. Wijzigingen aan alle schema's worden samen opgeslagen.</span></div>` : ''}
      <div id="schedule-fields" class="field full" style="display:contents">${scheduleFields(activeSchedule, task.allowMultipleMembers, task.freeToTake, task.flexibleSchedule)}</div></div>
    <div class="modal-actions">${existing ? '<button type="button" class="button danger" data-action="delete-task">Verwijderen</button>' : ''}<button type="button" class="button secondary" data-action="close-modal">Annuleren</button><button type="submit" class="button">Opslaan</button></div></form>`;
  const form = document.querySelector('#task-form');
    const renderActiveSchedule = () => {
      document.querySelector('#schedule-fields').innerHTML = scheduleFields(activeSchedule, task.allowMultipleMembers, task.freeToTake, task.flexibleSchedule);
      document.querySelector('#multiple-members-option').style.display = task.freeToTake ? 'none' : '';
    };
    renderActiveSchedule();
    form.elements.frequency.addEventListener('change', () => {
      readSchedule(activeSchedule, new FormData(form), task.allowMultipleMembers, task.freeToTake, task.flexibleSchedule);
      activeSchedule.frequency = form.elements.frequency.value;
      renderActiveSchedule();
    });
    form.elements.freeToTake.addEventListener('change', () => {
      readSchedule(activeSchedule, new FormData(form), task.allowMultipleMembers, task.freeToTake, task.flexibleSchedule);
      task.freeToTake = form.elements.freeToTake.checked;
      if (task.freeToTake) clearTaskAssignments(task);
      renderActiveSchedule();
    });
    form.elements.flexibleSchedule.addEventListener('change', () => {
      readSchedule(activeSchedule, new FormData(form), task.allowMultipleMembers, task.freeToTake, task.flexibleSchedule);
      if (form.elements.flexibleSchedule.checked && !task.flexibleSchedule) {
        const assignedIds = activeSchedule.frequency === 'daily'
          ? Object.values(activeSchedule.dailyAssignments).flat()
          : activeSchedule.frequency === 'weekly'
            ? Object.values(activeSchedule.weeklyAssignments).flat()
            : activeSchedule.memberIds;
        const uniqueAssignedIds = [...new Set(assignedIds)];
        activeSchedule.memberIds = task.allowMultipleMembers ? uniqueAssignedIds : uniqueAssignedIds.slice(0, 1);
        activeSchedule.memberId = activeSchedule.memberIds[0] || '';
      }
      task.flexibleSchedule = form.elements.flexibleSchedule.checked;
      renderActiveSchedule();
    });
    form.elements.allowMultipleMembers.addEventListener('change', () => {
      readSchedule(activeSchedule, new FormData(form), task.allowMultipleMembers, task.freeToTake, task.flexibleSchedule);
      task.allowMultipleMembers = form.elements.allowMultipleMembers.checked;
      if (!task.allowMultipleMembers) {
        for (const schedule of schedulesFor(task)) {
          schedule.memberIds = (schedule.memberIds || (schedule.memberId ? [schedule.memberId] : [])).slice(0, 1);
          schedule.memberId = schedule.memberIds[0] || '';
          for (const assignments of [schedule.dailyAssignments, schedule.weeklyAssignments]) {
            Object.keys(assignments).forEach(key => {
              const ids = Array.isArray(assignments[key]) ? assignments[key] : assignments[key] ? [assignments[key]] : [];
              assignments[key] = ids.slice(0, 1);
            });
          }
        }
      }
      renderActiveSchedule();
    });
  form.querySelector('#schedule-index')?.addEventListener('change', event => {
    const monthDay = form.querySelector('#monthDay');
    if (monthDay && !monthDay.reportValidity()) { event.target.value = String(scheduleIndex); return; }
    readSchedule(activeSchedule, new FormData(form), task.allowMultipleMembers, task.freeToTake, task.flexibleSchedule);
    scheduleIndex = Number(event.target.value);
    activeSchedule = task.schedules[scheduleIndex];
    form.elements.frequency.value = activeSchedule.frequency;
    renderActiveSchedule();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const data = new FormData(form);
    const title = capitalizedField(form.elements.title);
    if (title === null) return;
    if (!title) { form.elements.title.setCustomValidity('Vul een naam in.'); form.elements.title.reportValidity(); return; }
    task.allowMultipleMembers = form.elements.allowMultipleMembers.checked;
    readSchedule(activeSchedule, data, task.allowMultipleMembers, task.freeToTake, task.flexibleSchedule);
    const updated = { ...task, id: existing?.id || crypto.randomUUID(), title, important: data.has('important'),
      ...(!existing ? localCreationMetadata() : {}) };
    updated.freeToTake = data.has('freeToTake');
    updated.flexibleSchedule = data.has('flexibleSchedule');
    if (updated.freeToTake) {
      clearTaskAssignments(updated);
      updated.freeSince = initiallyFreeToTake
        ? task.freeSince || task.createdAt || dateKey(new Date())
        : dateKey(new Date());
    } else {
      delete updated.freeSince;
    }
    if (updated.flexibleSchedule) {
      updated.flexibleSince = initiallyFlexibleSchedule
        ? task.flexibleSince || task.createdAt || dateKey(new Date())
        : dateKey(new Date());
    } else delete updated.flexibleSince;
    if (existing) state.tasks[state.tasks.indexOf(existing)] = updated;
    else state.tasks.push(updated);
    if (await save()) { document.querySelector('#modal').close(); render(); showToast('Taak opgeslagen'); }
  });
  form.elements.title.addEventListener('input', () => form.elements.title.setCustomValidity(''));
  form.querySelector('[data-action="delete-task"]')?.addEventListener('click', async () => {
    if (!confirm(`Weet je zeker dat je "${existing.title}" wilt verwijderen?`)) return;
    state.tasks = state.tasks.filter(item => item.id !== existing.id);
    Object.keys(state.completed).filter(key => key.startsWith(`${existing.id}|`)).forEach(key => delete state.completed[key]);
    if (await save()) { document.querySelector('#modal').close(); render(); showToast('Taak verwijderd'); }
  });
  document.querySelector('#modal').showModal();
}

function openInvitationRevocation(invitation) {
  const expectedRevision = revision;
  document.querySelector('#modal-content').innerHTML = `<form id="invitation-revoke-form" class="modal-inner">
    <div class="modal-head"><div><h2 id="modal-title">Uitnodiging intrekken</h2><p>Bevestig met je eigen wachtwoord.</p></div><button type="button" class="close" data-action="close-modal" aria-label="Sluiten">×</button></div>
    <p>De uitnodiging voor ${escapeHtml(invitation.email)} en het daarvoor aangemaakte gezinslid worden verwijderd. De toewijzingen aan dit gezinslid vervallen.</p>
    <div class="field"><label for="invitation-revoke-password">Je wachtwoord</label><input id="invitation-revoke-password" name="password" type="password" autocomplete="current-password" maxlength="1024" required><div id="invitation-revoke-error" role="alert"></div></div>
    <div class="modal-actions"><button type="button" class="button secondary" data-action="close-modal">Annuleren</button><button type="submit" class="button danger">Uitnodiging intrekken</button></div></form>`;
  const form = document.querySelector('#invitation-revoke-form');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const errorBox = document.querySelector('#invitation-revoke-error');
    errorBox.textContent = '';
    form.inert = true;
    let result;
    try {
      result = await api(`api/invitations/${encodeURIComponent(invitation.id)}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: form.elements.password.value, revision: expectedRevision })
      });
      if (result.ok !== true) throw new Error('De server heeft het intrekken niet bevestigd.');
    } catch (error) {
      console.error('Uitnodiging intrekken mislukt:', error);
      errorBox.textContent = error.message;
      form.inert = false;
      return;
    }
    if (createdInvitationEmail.toLowerCase() === invitation.email.toLowerCase()) {
      createdInvitationUrl = '';
      createdInvitationEmail = '';
      createdInvitationEmailSent = false;
    }
    document.querySelector('#modal').close();
    try {
      await openAccount();
      showToast(result.removedMember ? 'Uitnodiging ingetrokken en gezinslid verwijderd' : 'Uitnodiging ingetrokken');
    } catch (error) {
      console.error('Gegevens vernieuwen na intrekken mislukt:', error);
      document.querySelector('#app').inert = true;
      showToast(`Uitnodiging ingetrokken, maar vernieuwen is mislukt. Herlaad de pagina: ${error.message}`);
    }
  });
  document.querySelector('#modal').showModal();
  form.elements.password.focus();
}

function openAccountDeletion(email) {
  document.querySelector('#modal-content').innerHTML = `<form id="account-deletion-confirm-form" class="modal-inner">
    <div class="modal-head"><div><h2 id="modal-title">Account verwijderen</h2><p>Bevestig met je eigen wachtwoord.</p></div><button type="button" class="close" data-action="close-modal" aria-label="Sluiten">×</button></div>
    <p>Het account ${escapeHtml(email)}, alle sessies en gekoppelde gezinsprofielen in alle huishoudens worden definitief verwijderd. De huishoudens blijven bestaan; toewijzingen aan deze profielen vervallen.</p>
    <div class="field"><label for="account-deletion-confirm-password">Je wachtwoord</label><input id="account-deletion-confirm-password" name="password" type="password" autocomplete="current-password" maxlength="1024" required><div id="account-deletion-confirm-error" role="alert"></div></div>
    <div class="modal-actions"><button type="button" class="button secondary" data-action="close-modal">Annuleren</button><button type="submit" class="button danger">Account definitief verwijderen</button></div></form>`;
  const form = document.querySelector('#account-deletion-confirm-form');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const errorBox = document.querySelector('#account-deletion-confirm-error');
    errorBox.textContent = '';
    form.inert = true;
    try {
      const result = await api('api/account-deletions/direct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: form.elements.password.value })
      });
      if (result.ok !== true) throw new Error('De server heeft het verwijderen niet bevestigd.');
    } catch (error) {
      console.error('Account verwijderen mislukt:', error);
      errorBox.textContent = error.message;
      form.inert = false;
      return;
    }
    document.querySelector('#modal').close();
    try {
      await openAccount();
      showToast('Account verwijderd');
    } catch (error) {
      console.error('Gegevens vernieuwen na account verwijderen mislukt:', error);
      document.querySelector('#app').inert = true;
      showToast(`Account verwijderd, maar vernieuwen is mislukt. Herlaad de pagina: ${error.message}`);
    }
  });
  document.querySelector('#modal').showModal();
  form.elements.password.focus();
}

function openMember(id) {
  const existing = state.members.find(member => member.id === id);
  const ownerAccount = householdInfo.members.find(member => member.role === 'owner');
  const protectedOwnerMember = !demoMode && existing && ownerAccount?.email && typeof existing.email === 'string' &&
    existing.email.toLowerCase() === ownerAccount.email.toLowerCase();
  const protectedSelfMember = !demoMode && existing && typeof existing.email === 'string' &&
    existing.email.trim().toLowerCase() === accountEmail.toLowerCase();
  document.querySelector('#modal-content').innerHTML = `<form id="member-form" class="modal-inner"><div class="modal-head"><div><h2 id="modal-title">${existing ? 'Gezinslid bewerken' : 'Gezinslid toevoegen'}</h2><p>Iedereen hoort erbij.</p></div><button type="button" class="close" data-action="close-modal" aria-label="Sluiten">×</button></div>
    <div class="form-grid"><div class="field"><label for="member-name">Naam</label><input id="member-name" name="name" required maxlength="80" value="${escapeHtml(existing?.name || '')}"></div><div class="field"><label for="birth-date">Geboortedatum</label><input id="birth-date" name="birthDate" type="date" min="1900-01-01" max="${dateKey(new Date())}" value="${escapeHtml(existing?.birthDate || '')}">${!existing?.birthDate && existing?.birthYear != null ? `<span class="field-help">Eerder opgegeven geboortejaar: ${escapeHtml(existing.birthYear)}. Vul de volledige geboortedatum in voor de juiste leeftijd.</span>` : !existing?.birthDate && existing?.age != null ? `<span class="field-help">Eerder opgegeven leeftijd: ${escapeHtml(existing.age)} jaar. Vul de geboortedatum in om dit te vervangen.</span>` : ''}</div>${existing ? `<div class="field"><label for="member-created-at">Aangemaakt op</label><input id="member-created-at" name="createdAt" type="date" max="${dateKey(new Date())}" value="${escapeHtml(existing.createdAt || '')}"><span class="field-help">Bij oudere gezinsleden kan de datum ontbreken. Vul hier de juiste datum in als je die weet.</span></div><div class="field full"><span class="field-label">E-mailaccount</span><p>${escapeHtml(existing.email || 'Geen account')}</p><div id="member-account-error" role="alert"></div></div>` : `<section class="field full" aria-labelledby="member-account-heading"><h3 id="member-account-heading">E-mailaccount (optioneel)</h3><div class="form-grid"><div class="field full"><label for="member-email">E-mailadres</label><input id="member-email" name="email" type="email" autocomplete="email" maxlength="254" ${demoMode ? 'disabled' : ''}><span class="field-help">${demoMode ? 'Een account uitnodigen is niet beschikbaar in de demomodus.' : 'Bij een e-mailadres wordt een uitnodiging verstuurd. De ontvanger bevestigt het adres en kiest een wachtwoord.'}</span><div id="member-account-error" role="alert"></div></div><div class="field"><label for="member-role">Rol voor de login</label><select id="member-role" name="role" ${demoMode ? 'disabled' : ''}><option value="parent">Ouder</option><option value="child">Kind</option></select><span class="field-help">De rol geldt alleen als een e-mailadres is ingevuld. Kinderen hebben beperkte rechten.</span></div></div></section>`}</div>
    <div class="modal-actions">${existing && !protectedOwnerMember && !protectedSelfMember ? '<button type="button" class="button danger" data-action="delete-member">Verwijderen</button>' : ''}${protectedOwnerMember ? '<span class="field-help">Dit is de gebruiker die het dashboard heeft aangemaakt en kan niet worden verwijderd.</span>' : protectedSelfMember ? '<span class="field-help">Je kunt je eigen gezinsprofiel niet verwijderen. Vraag dit aan wie het huishouden heeft aangemaakt.</span>' : ''}<button type="button" class="button secondary" data-action="close-modal">Annuleren</button><button type="submit" class="button">Opslaan</button></div></form>`;
  const form = document.querySelector('#member-form');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const name = capitalizedField(form.elements.name);
    if (name === null) return;
    if (!name) { form.elements.name.setCustomValidity('Vul een naam in.'); form.elements.name.reportValidity(); return; }
    const birthDate = form.elements.birthDate.value || null;
    const email = existing ? existing.email : form.elements.email.value.trim().toLowerCase() || null;
    const errorBox = document.querySelector('#member-account-error');
    errorBox.textContent = '';
    if (!existing && email && state.members.some(member =>
      typeof member.email === 'string' && member.email.trim().toLowerCase() === email)) {
      errorBox.textContent = 'Dit e-mailadres is al gekoppeld aan een ander gezinslid.';
      return;
    }
    if (!existing && email) {
      form.inert = true;
      try {
        const result = await api('api/invitations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ memberName: name, birthDate, email, role: form.elements.role.value })
        });
        const url = new URL(location.href);
        url.search = '';
        url.searchParams.set('uitnodiging', result.token);
        createdInvitationUrl = url.toString();
        createdInvitationEmail = email;
        createdInvitationEmailSent = result.emailSent === true;
        try {
          await openAccount();
          document.querySelector('#modal').close();
          showToast(createdInvitationEmailSent ? 'Gezinslid toegevoegd en uitnodiging verstuurd' : 'Gezinslid toegevoegd, maar de e-mail is niet verstuurd. Deel de link rechtstreeks.');
        } catch (error) {
          console.error('Gegevens vernieuwen na uitnodiging mislukt:', error);
          document.querySelector('#app').inert = true;
          errorBox.innerHTML = `<p>De uitnodiging is gemaakt, maar vernieuwen is mislukt. Bewaar deze link en herlaad de pagina: ${escapeHtml(error.message)}</p><label for="member-invitation-url">Uitnodigingslink</label><input id="member-invitation-url" readonly value="${escapeHtml(createdInvitationUrl)}">`;
          form.querySelector('button[type="submit"]').disabled = true;
          form.inert = false;
        }
      } catch (error) {
        console.error('Gezinslid uitnodigen mislukt:', error);
        errorBox.textContent = `Uitnodiging niet bevestigd: ${error.message} Controleer bij een verbindingsfout de gezinslijst voordat je opnieuw probeert.`;
        form.inert = false;
      }
      return;
    }
    const member = { ...existing, id: existing?.id || crypto.randomUUID(), name, birthDate, email, createdAt: existing ? form.elements.createdAt.value : dateKey(new Date()) };
    if (!member.createdAt) delete member.createdAt;
    if (birthDate !== null) { delete member.birthYear; delete member.age; }
    const members = existing ? state.members.map(item => item.id === existing.id ? member : item) : [...state.members, member];
    const nextState = { ...state, members };
    if (await save(nextState)) { state = nextState; document.querySelector('#modal').close(); render(); showToast('Gezinslid opgeslagen'); }
  });
  form.elements.name.addEventListener('input', () => form.elements.name.setCustomValidity(''));
  form.elements.email?.addEventListener('input', () => {
    document.querySelector('#member-account-error').textContent = '';
  });
  async function removeMember(removalForm, errorBox, password, expectedRevision) {
    removalForm.inert = true;
    let confirmed = false;
    try {
      const result = await api('api/household/members/remove', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId: existing.id, revision: expectedRevision, password })
      });
      confirmed = true;
      if (!Number.isSafeInteger(result.revision) || result.revision !== expectedRevision + 1) throw new Error('De server gaf een ongeldige revisie terug. Herlaad de pagina.');
      state = validateBackup({ format: BACKUP_FORMAT, version: 1, data: result.data });
      savedState = structuredClone(state);
      revision = result.revision;
    } catch (error) {
      console.error('Gezinslid verwijderen mislukt:', error);
      errorBox.textContent = confirmed
        ? `Gezinslid verwijderd, maar de gegevens konden niet worden bijgewerkt. Herlaad de pagina: ${error.message}`
        : error.message;
      if (confirmed) document.querySelector('#app').inert = true;
      else removalForm.inert = false;
      return;
    }
    document.querySelector('#modal').close();
    try {
      await openAccount();
      showToast('Gezinslid verwijderd');
    } catch (error) {
      console.error('Gegevens vernieuwen na gezinslid verwijderen mislukt:', error);
      render();
      document.querySelector('#app').inert = true;
      showToast(`Gezinslid verwijderd, maar vernieuwen is mislukt. Herlaad de pagina: ${error.message}`);
    }
  }
  form.querySelector('[data-action="delete-member"]')?.addEventListener('click', async () => {
    if (!demoMode) {
      const expectedRevision = revision;
      document.querySelector('#modal-content').innerHTML = `<form id="member-deletion-confirm-form" class="modal-inner">
        <div class="modal-head"><div><h2 id="modal-title">Gezinslid verwijderen</h2><p>Bevestig met je eigen wachtwoord.</p></div><button type="button" class="close" data-action="close-modal" aria-label="Sluiten">×</button></div>
        <p>Het gezinslid ${escapeHtml(existing.name)} en de toewijzingen en toegang tot dit huishouden worden verwijderd. Een gekoppeld account zonder andere huishoudens wordt ook verwijderd.</p>
        <div class="field"><label for="member-deletion-password">Je wachtwoord</label><input id="member-deletion-password" name="password" type="password" autocomplete="current-password" maxlength="1024" required><div id="member-deletion-error" role="alert"></div></div>
        <div class="modal-actions"><button type="button" class="button secondary" data-action="close-modal">Annuleren</button><button type="submit" class="button danger">Gezinslid verwijderen</button></div></form>`;
      const confirmationForm = document.querySelector('#member-deletion-confirm-form');
      confirmationForm.addEventListener('submit', event => {
        event.preventDefault();
        return removeMember(confirmationForm, document.querySelector('#member-deletion-error'), confirmationForm.elements.password.value, expectedRevision);
      });
      confirmationForm.elements.password.focus();
      return;
    }
    if (!confirm(`${existing.name} verwijderen? De toewijzingen en toegang tot dit huishouden worden verwijderd. Een gekoppeld account zonder andere huishoudens wordt ook verwijderd.`)) return;
    const nextState = removeHouseholdMember(state, existing.id);
    if (await save(nextState)) { state = nextState; document.querySelector('#modal').close(); render(); showToast('Gezinslid verwijderd'); }
  });
  document.querySelector('#modal').showModal();
}

document.addEventListener('focusin', event => {
  if (!event.target.closest('.note-menu-wrap')) closeNoteMenus();
});

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const trigger = document.querySelector('.note-menu-trigger[aria-expanded="true"]');
  if (trigger) {
    closeNoteMenus();
    trigger.focus();
  }
});

const modalDialog = document.querySelector('#modal');
modalDialog.addEventListener('close', () => {
  pendingTaskCompletion = null;
  pendingBackupRestore = null;
});
modalDialog.addEventListener('click', event => {
  if (event.target === modalDialog) modalDialog.close();
});

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button) {
    if (!event.target.closest('.note-menu-wrap')) closeNoteMenus();
    return;
  }
  const action = button.dataset.action;
  if (isChild() && ['new-task', 'edit-task', 'new-appointment', 'edit-appointment', 'edit-appointment-occurrence', 'edit-appointment-series', 'new-member', 'edit-member', 'export-backup', 'import-backup', 'reset-customization', 'toggle-grocery-urgent', 'delete-grocery', 'delete-meal-idea', 'edit-note', 'archive-note', 'restore-note', 'delete-note'].includes(action)) return;
  if (action === 'toggle-note-expanded') {
    const card = button.closest('.note-card');
    const expanded = card.classList.toggle('expanded');
    button.textContent = expanded ? 'Minder lezen' : 'Meer lezen';
    button.setAttribute('aria-expanded', String(expanded));
    if (!expanded) updateNoteReadMoreVisibility();
    return;
  }
  if (action === 'toggle-note-menu') {
    const shouldOpen = button.getAttribute('aria-expanded') !== 'true';
    closeNoteMenus();
    if (shouldOpen) {
      button.parentElement.querySelector('.note-actions-menu').hidden = false;
      button.setAttribute('aria-expanded', 'true');
    }
    return;
  }
  closeNoteMenus();
  if (action === 'toggle-member-task-list') {
    const sameMetric = activeMemberTaskMetric?.memberId === button.dataset.memberId &&
      activeMemberTaskMetric?.metric === button.dataset.metric;
    activeMemberTaskMetric = sameMetric ? null : {
      memberId: button.dataset.memberId,
      metric: button.dataset.metric
    };
    render();
    document.querySelector(`[data-action="toggle-member-task-list"][data-metric="${button.dataset.metric}"]`)?.focus();
    return;
  }
  if (action === 'speak-task' || action === 'speak-member' || action === 'speak-meal' || action === 'speak-appointment' || action === 'speak-note') speakItem(action, button.dataset.id, button.dataset.speechText);
  if (action === 'new-note') openNewNote();
  if (action === 'new-task') openTask();
  if (action === 'edit-task') openTask(button.dataset.id);
  if (action === 'new-appointment') openAppointment();
  if (action === 'edit-appointment') openAppointment(button.dataset.id, button.dataset.occurrenceDate);
  if (action === 'edit-appointment-occurrence' || action === 'edit-appointment-series') openAppointment(button.dataset.id, button.dataset.occurrenceDate, action === 'edit-appointment-occurrence' ? 'occurrence' : 'series');
  if (action === 'previous-appointment-month' || action === 'next-appointment-month') {
    changeAppointmentMonth(action === 'previous-appointment-month' ? -1 : 1);
  }
  if (action === 'select-appointment-day') {
    appointmentCalendarDate = button.dataset.date;
    render();
    document.querySelector(`[data-action="select-appointment-day"][data-date="${appointmentCalendarDate}"]`).focus();
  }
  if (action === 'clear-appointment-day') {
    const date = appointmentCalendarDate;
    appointmentCalendarDate = '';
    render();
    document.querySelector(`[data-action="select-appointment-day"][data-date="${date}"]`).focus();
  }
  if (action === 'mark-not-late') {
    await markCompletionNotLate({
      taskId: button.dataset.id,
      date: button.dataset.date,
      memberId: button.dataset.memberId
    });
  }
  if (action === 'mark-not-performed-by-me') {
    await markCompletionNotPerformedByMe({
      taskId: button.dataset.id,
      date: button.dataset.date,
      memberId: button.dataset.memberId
    });
  }
  if (action === 'sort-status') {
    statusSort = statusSort === 'scheduled-first' ? 'unscheduled-first' : 'scheduled-first';
    render();
    document.querySelector('[data-action="sort-status"]').focus();
  }
  if (action === 'clear-task-search') {
    taskSearch = '';
    render();
    document.querySelector('#task-search').focus();
  }
  if (action === 'export-backup') exportBackup();
  if (action === 'request-household-deletion' && !demoMode && householdInfo.canDelete) {
    document.querySelector('#household-deletion-description').textContent =
      `Je verwijdert ${state.customization.websiteTitle || 'Ons huishouden'} (huishouden ${householdInfo.householdId}). Bevestig met het e-mailadres en wachtwoord van de oorspronkelijke eigenaar.`;
    document.querySelector('#app').hidden = true;
    document.querySelector('#household-deletion-screen').hidden = false;
    householdDeletionForm.elements.email.focus();
  }
  if (action === 'import-backup') await importBackup();
  if (action === 'confirm-import-backup') {
    const restored = pendingBackupRestore;
    pendingBackupRestore = null;
    document.querySelector('#modal').close();
    if (!restored || !await save(restored, { mergeOnConflict: false })) return;
    state = restored;
    taskSearch = '';
    frequencyFilter = 'all';
    memberFilter = 'all';
    statusFilter = 'all';
    statusSort = 'none';
    render();
    showToast('Back-up teruggezet');
  }
  if (action === 'reset-customization') {
    const nextState = { ...state, customization: { ...state.customization, ...CUSTOM_TEXT_DEFAULTS } };
    if (await save(nextState)) {
      state = nextState;
      render();
      showToast('Standaardteksten hersteld');
    }
  }
  if (action === 'toggle-grocery-urgent') {
    const nextState = { ...state, groceries: state.groceries.map(item => item.id === button.dataset.id ? { ...item, urgent: !item.urgent } : item) };
    if (await save(nextState)) {
      state = nextState;
      render();
      [...document.querySelectorAll('[data-action="toggle-grocery-urgent"]')].find(item => item.dataset.id === button.dataset.id)?.focus();
      if (lastNotificationWarning) showToast('Boodschap bijgewerkt, maar e-mailmelding versturen is mislukt.');
    }
  }
  if (action === 'delete-grocery') {
    const nextState = { ...state, groceries: state.groceries.filter(item => item.id !== button.dataset.id) };
    if (await save(nextState)) { state = nextState; render(); showToast('Boodschap verwijderd'); }
  }
  if (action === 'delete-meal-idea') {
    const nextState = { ...state, mealIdeas: state.mealIdeas.filter(idea => idea.id !== button.dataset.id) };
    if (await save(nextState)) { state = nextState; render(); showToast('Gerecht verwijderd'); }
  }
  if (action === 'new-member') openMember();
  if (action === 'edit-member') openMember(button.dataset.id);
  if (action === 'copy-invitation') {
    try {
      await navigator.clipboard.writeText(createdInvitationUrl);
      showToast('Uitnodigingslink gekopieerd');
    } catch (error) {
      console.error('Uitnodigingslink kopiëren mislukt:', error);
      showToast('Kopiëren is niet gelukt. Selecteer de link om deze te kopiëren.');
      document.querySelector('#created-invitation-url')?.select();
    }
  }
  if (action === 'create-password-reset') {
    button.disabled = true;
    try {
      const result = await api('api/password-resets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: button.dataset.email })
      });
      if (result.sent !== true) throw new Error('De server heeft het versturen van de resetmail niet bevestigd.');
      passwordResetSentEmail = button.dataset.email;
      render();
      showToast('Resetlink per e-mail verstuurd');
    } catch (error) {
      console.error('Resetmail versturen mislukt:', error);
      showToast(`Resetmail versturen is niet gelukt: ${error.message}`);
      button.disabled = false;
    }
  }
  if (action === 'request-account-deletion') openAccountDeletion(button.dataset.email);
  if (action === 'edit-note') openNote(button.dataset.id);
  if (action === 'archive-note' || action === 'restore-note') {
    const archived = action === 'archive-note';
    const nextState = {
      ...state,
      notes: state.notes.map(note => note.id === button.dataset.id ? { ...note, archived } : note)
    };
    if (await save(nextState)) {
      state = nextState;
      render();
      showToast(archived ? 'Notitie gearchiveerd' : 'Notitie hersteld');
    }
  }
  if (action === 'delete-note') {
    const note = state.notes.find(item => item.id === button.dataset.id);
    if (!note || !confirm(`Notitie "${note.title}" definitief verwijderen?`)) return;
    const nextState = { ...state, notes: state.notes.filter(item => item.id !== note.id) };
    if (await save(nextState)) {
      state = nextState;
      render();
      showToast('Notitie definitief verwijderd');
    }
  }
  if (action === 'revoke-invitation') {
    const invitation = householdInfo.invitations.find(item => String(item.id) === button.dataset.id);
    if (!invitation) { showToast('Deze uitnodiging is niet meer beschikbaar. Herlaad de pagina.'); return; }
    if (invitation.memberCreated) {
      openInvitationRevocation(invitation);
      return;
    }
    button.disabled = true;
    try {
      await api(`api/invitations/${encodeURIComponent(button.dataset.id)}`, { method: 'DELETE' });
      householdInfo.invitations = householdInfo.invitations.filter(invite => String(invite.id) !== button.dataset.id);
      if (createdInvitationEmail.toLowerCase() === invitation.email.toLowerCase()) {
        createdInvitationUrl = '';
        createdInvitationEmail = '';
        createdInvitationEmailSent = false;
      }
      render();
      showToast('Uitnodiging ingetrokken');
    } catch (error) {
      console.error('Uitnodiging intrekken mislukt:', error);
      button.disabled = false;
      showToast(`Uitnodiging intrekken is niet gelukt: ${error.message}`);
    }
  }
  if (action === 'close-modal') {
    pendingTaskCompletion = null;
    pendingBackupRestore = null;
    document.querySelector('#modal').close();
  }
  if (action === 'task-completion-answer') {
    const pending = pendingTaskCompletion;
    pendingTaskCompletion = null;
    document.querySelector('#modal').close();
    if (pending) await updateTaskCompletion({ ...pending, checked: button.dataset.checked === 'true' });
  }
  if (action === 'select-day') { selectedDate = button.dataset.date; render(); }
  if (action === 'today') { selectedDate = dateKey(new Date()); render(); }
  if (action === 'previous-week' || action === 'next-week') { selectedDate = dateKey(addDays(parseDate(selectedDate), action === 'previous-week' ? -7 : 7)); render(); }
});

document.addEventListener('change', async event => {
  const target = event.target;
  if (
    target.name === 'notificationRecipient' &&
    target.closest('#notification-settings')
  ) {
    const errorBox = document.querySelector('#notification-recipients-error');
    errorBox.textContent = '';
    const previousRecipients = notificationRecipients;
    const nextRecipients = target.checked
      ? [...notificationRecipients, target.value]
      : notificationRecipients.filter(id => id !== target.value);
    target.disabled = true;
    try {
      const result = await api('api/household/notification-recipients', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userIds: nextRecipients })
      });
      notificationRecipients = result.notificationRecipients;
      showToast('E-mailontvangers opgeslagen');
    } catch (error) {
      console.error('E-mailontvangers opslaan mislukt:', error);
      notificationRecipients = previousRecipients;
      target.checked = previousRecipients.includes(target.value);
      errorBox.textContent = `E-mailontvangers opslaan is niet gelukt: ${error.message}`;
    } finally {
      target.disabled = false;
    }
    return;
  }
  if (
    target.closest(
      ['notificationImportant', 'notificationRegular', 'notificationLateTasks', 'notificationImportantNotes'].includes(target.name)
        ? '#notification-settings'
        : '#session-settings'
    ) && target.matches('input[type="checkbox"]')
  ) {
    await updateSessionSetting(target);
    return;
  }
  if (target.dataset.action === 'meal-wish') {
    const nextState = { ...state, mealIdeas: state.mealIdeas.map(idea => idea.id === target.dataset.id ? {
      ...idea, wishedBy: target.checked ? [...idea.wishedBy, target.dataset.memberId] : idea.wishedBy.filter(id => id !== target.dataset.memberId)
    } : idea) };
    if (await save(nextState)) {
      state = nextState;
      render();
      [...document.querySelectorAll('[data-action="meal-wish"]')].find(input => input.dataset.id === target.dataset.id && input.dataset.memberId === target.dataset.memberId)?.focus();
    } else target.checked = !target.checked;
  }
  if (target.dataset.action === 'grocery-done') {
    const nextState = { ...state, groceries: state.groceries.map(item => item.id === target.dataset.id ? { ...item, done: target.checked } : item) };
    if (await save(nextState)) { state = nextState; render(); }
    else target.checked = !target.checked;
  }
  if (target.dataset.action === 'complete') {
    const task = state.tasks.find(item => item.id === target.dataset.id);
    if (!task) return;
    const date = parseDate(selectedDate);
    const memberId = target.dataset.memberId;
    const checked = target.checked;
    if (isChild()) {
      target.checked = memberId ? isDone(task, date, memberId) : isDone(task, date);
      confirmTaskCompletion(task, date, memberId);
      return;
    }
    await updateTaskCompletion({ taskId: task.id, date: dateKey(date), memberId, checked });
  }
  if (target.id === 'frequency-filter') { frequencyFilter = target.value; render(); }
  if (target.id === 'member-filter') { memberFilter = target.value; render(); }
  if (target.id === 'status-filter') { statusFilter = target.value; render(); }
});

document.addEventListener('submit', async event => {
  if (event.target.id === 'note-create-form') {
    event.preventDefault();
    const form = event.target;
    const errorBox = form.querySelector('#note-error');
    errorBox.textContent = '';
    const title = capitalizedField(form.elements.title);
    if (title === null) return;
    const description = form.elements.description.value.trim();
    if (!title || !description) {
      const field = title ? form.elements.description : form.elements.title;
      field.setCustomValidity('Vul een titel en beschrijving in.');
      field.reportValidity();
      return;
    }
    form.inert = true;
    const note = {
      id: crypto.randomUUID(),
      title,
      description,
      ...localCreationMetadata(),
      important: form.elements.important.checked,
      author: currentAuthorName(),
      authorUserId: currentUserId,
      archived: false,
      editedBy: '',
      editedByUserId: '',
      editedAt: ''
    };
    const nextState = { ...state, notes: [...state.notes, note] };
    if (await save(nextState)) {
      state = nextState;
      document.querySelector('#modal').close();
      render();
      showToast(lastNotificationWarning ? 'Notitie geplaatst, maar e-mail versturen is mislukt.' : 'Notitie geplaatst');
    }
    return;
  }
  if (event.target.id === 'palette-form') {
    event.preventDefault();
    const form = event.target;
    const paletteError = form.querySelector('#palette-error');
    paletteError.textContent = '';
    const selectedPalette = form.elements.colorPalette.value;
    if (demoMode) {
      if (!COLOR_PALETTES.some(palette => palette.id === selectedPalette)) {
        paletteError.textContent = 'Kies een geldig kleurenpalet.';
        return;
      }
      const selectedTextSize = form.elements.textSize.value;
      applyColorPalette(selectedPalette);
      applyTextSize(selectedTextSize);
      render();
      showToast('Weergavevoorkeuren toegepast voor deze demo');
      return;
    }
    form.inert = true;
    try {
      const selectedTextSize = form.elements.textSize.value;
      const result = await api('api/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          colorPalette: selectedPalette,
          textSize: selectedTextSize
        })
      });
      applyColorPalette(result.colorPalette);
      applyTextSize(result.textSize);
      render();
      showToast('Weergavevoorkeuren opgeslagen voor jouw login');
    } catch (error) {
      console.error('Weergavevoorkeuren opslaan mislukt:', error);
      paletteError.textContent = `Weergavevoorkeuren opslaan is niet gelukt: ${error.message}`;
      form.inert = false;
    }
    return;
  }
  if (event.target.id === 'customization-form') {
    event.preventDefault();
    if (isChild()) return;
    const form = event.target;
    const customization = {};
    for (const key of Object.keys(CUSTOM_TEXT_LIMITS)) {
      const value = capitalizedField(form.elements[key]);
      if (value === null) return;
      customization[key] = value;
    }
    customization.speakButtonsForAdults = state.customization.speakButtonsForAdults === true;
    const invalidKey = Object.keys(CUSTOM_TEXT_LIMITS).find(key =>
      !customization[key] || customization[key].length > CUSTOM_TEXT_LIMITS[key]);
    if (invalidKey) {
      const input = form.elements[invalidKey];
      input.setCustomValidity('Vul een tekst in die binnen de aangegeven lengte past.');
      input.reportValidity();
      return;
    }
    const nextState = { ...state, customization };
    if (await save(nextState)) {
      state = nextState;
      render();
      showToast('Instellingen opgeslagen');
    }
    return;
  }
  if (event.target.id === 'household-invite-form') {
    event.preventDefault();
    const form = event.target;
    const errorBox = form.querySelector('#household-invite-error');
    errorBox.textContent = '';
    const memberName = capitalizedField(form.elements.memberName);
    if (memberName === null) return;
    if (!memberName) {
      form.elements.memberName.setCustomValidity('Vul een naam in.');
      form.elements.memberName.reportValidity();
      return;
    }
    form.inert = true;
    const email = form.elements.email.value.trim();
    try {
      const result = await api('api/invitations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          role: form.elements.role.value,
          memberName
        })
      });
      const url = new URL(location.href);
      url.search = '';
      url.searchParams.set('uitnodiging', result.token);
      createdInvitationUrl = url.toString();
      createdInvitationEmail = email;
      createdInvitationEmailSent = result.emailSent === true;
      let refreshError;
      try {
        await openAccount();
      } catch (error) {
        refreshError = error;
        console.error('Gezinsaccounts vernieuwen mislukt:', refreshError);
      }
      render();
      showToast(refreshError
        ? `Uitnodiging is gemaakt, maar de lijst kon niet worden vernieuwd: ${refreshError.message}`
        : createdInvitationEmailSent ? 'Uitnodigingsmail verstuurd' : 'Uitnodigingsmail mislukt; deel de link rechtstreeks');
    } catch (error) {
      console.error('Uitnodiging maken mislukt:', error);
      errorBox.textContent = error.message;
      form.inert = false;
    }
    return;
  }
  if (!['groceries-form', 'meal-ideas-form'].includes(event.target.id)) return;
  event.preventDefault();
  const input = event.target.elements.name;
  const name = capitalizedField(input);
  if (name === null) return;
  const meal = event.target.id === 'meal-ideas-form';
  if (!name) { input.setCustomValidity(meal ? 'Vul een gerecht of voeding in.' : 'Vul een boodschap in.'); input.reportValidity(); return; }
  const nextState = meal
    ? { ...state, mealIdeas: [...state.mealIdeas, { id: crypto.randomUUID(), name, wishedBy: [], ...localCreationMetadata() }] }
    : { ...state, groceries: [...state.groceries, { id: crypto.randomUUID(), name, done: false, urgent: false, ...localCreationMetadata() }] };
  if (await save(nextState)) {
    state = nextState;
    render();
    document.querySelector(meal ? '#meal-idea-name' : '#grocery-name').focus();
    if (!meal && lastNotificationWarning) showToast('Boodschap opgeslagen, maar e-mailmelding versturen is mislukt.');
  }
});

document.addEventListener('input', event => {
  if (event.target.id === 'invite-member') event.target.setCustomValidity('');
  if (event.target.id === 'grocery-name' || event.target.id === 'meal-idea-name') event.target.setCustomValidity('');
  if (event.target.form?.id === 'note-create-form' || event.target.form?.id === 'note-edit-form') event.target.setCustomValidity('');
  if (event.target.form?.id === 'customization-form') event.target.setCustomValidity('');
  if (event.target.id !== 'task-search') return;
  taskSearch = event.target.value;
  const position = event.target.selectionStart;
  render();
  const search = document.querySelector('#task-search');
  search.focus();
  search.setSelectionRange(position, position);
});

document.addEventListener('change', event => {
  if (event.target.name !== 'colorPalette') return;
  document.querySelectorAll('.palette-option').forEach(option => {
    option.classList.toggle('selected', option.querySelector('input').checked);
  });
});
document.addEventListener('change', event => {
  if (event.target.name !== 'textSize') return;
  document.querySelectorAll('.text-size-option').forEach(option => {
    option.classList.toggle('selected', option.querySelector('input').checked);
  });
});

window.addEventListener('hashchange', render);
document.querySelector('#theme-toggle').addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  if (demoMode) {
    applyTheme(theme);
    return;
  }
  try {
    localStorage.setItem(THEME_KEY, theme);
    applyTheme(theme);
  } catch (error) {
    console.error('Thema opslaan mislukt:', error);
    alert('De weergavevoorkeur kon niet worden opgeslagen. Controleer de browseropslag.');
  }
});
window.addEventListener('storage', event => {
  if (!demoMode && (event.key === THEME_KEY || event.key === null)) applyTheme(event.newValue);
  if (event.key === SHARED_ACCOUNT_KEY || event.key === null) {
    sharedAccount = event.newValue === 'true';
    const banner = document.querySelector('#shared-account-banner');
    banner.hidden = !sharedAccount;
    const checkbox = document.querySelector('#session-settings [name="sharedAccount"]');
    if (checkbox) checkbox.checked = sharedAccount;
  }
});
initializeTheme();

function startDemo() {
  const sessionIsShared = loadSharedAccountPreference();
  const demoData = {
    members: SEED_MEMBERS.map(member => ({ ...member, createdAt: dateKey(new Date()) })),
    tasks: SEED_TASKS.map((task, index) => ({ ...task, important: index === 0 })),
    completed: {},
    groceries: [
      { id: 'demo-milk', name: 'Melk', done: false, urgent: true },
      { id: 'demo-bread', name: 'Brood', done: false, urgent: false }
    ],
    mealIdeas: SEED_MEAL_IDEAS,
    notes: [{ id: 'demo-note', title: 'Welkom bij de demo', description: 'Probeer gerust taken, boodschappen en notities uit.', author: 'Demogebruiker', authorUserId: 'demo', important: true, archived: false }]
  };
  state = validateBackup({ format: BACKUP_FORMAT, version: 1, data: structuredClone(demoData) });
  demoMode = true;
  themeBeforeDemo = document.documentElement.dataset.theme;
  revision = null;
  accountEmail = 'Demogebruiker';
  currentUserId = 'demo';
  currentRole = 'owner';
  sharedAccount = sessionIsShared;
  householdInfo = { members: [], invitations: [], canInvite: false };
  notificationRecipients = [];
  applyColorPalette('forest');
  document.querySelector('#auth-screen').hidden = true;
  document.querySelector('#app').hidden = false;
  document.querySelector('#demo-banner').hidden = false;
  document.querySelector('#shared-account-banner').hidden = !sharedAccount;
  document.querySelector('#logout').textContent = 'Demo afsluiten';
  document.querySelector('#account-name').textContent = '';
  history.replaceState(null, '', `${location.pathname}#overzicht`);
  applyTextSize('normal');
  render();
}

async function openAccount() {
  const result = await api('api/state');
  householdInfo = await api('api/household');
  notificationRecipients = householdInfo.notificationRecipients;
  const preferences = await api('api/preferences');
  state = validateBackup({ format: BACKUP_FORMAT, version: 1, data: result.data });
  savedState = structuredClone(state);
  revision = result.revision;
  accountEmail = result.email;
  currentRole = result.role;
  currentUserId = String(householdInfo.members.find(member => member.email.toLowerCase() === result.email.toLowerCase())?.id || '');
  sharedAccount = loadSharedAccountPreference();
  applyColorPalette(preferences.colorPalette);
  applyTextSize(preferences.textSize);
  notificationImportant = preferences.notificationImportant;
  notificationRegular = preferences.notificationRegular;
  notificationLateTasks = preferences.notificationLateTasks;
  notificationImportantNotes = preferences.notificationImportantNotes;
  document.querySelector('#auth-screen').hidden = true;
  document.querySelector('#invite-screen').hidden = true;
  document.querySelector('#app').hidden = false;
  document.querySelector('#shared-account-banner').hidden = !sharedAccount;
  if (new URLSearchParams(location.search).has('uitnodiging')) {
    history.replaceState(null, '', `${location.pathname}${location.hash}`);
  }
  render();
}

const authForm = document.querySelector('#auth-form');
const inviteToken = new URLSearchParams(location.search).get('uitnodiging');
const inviteForm = document.querySelector('#invite-form');
const passwordResetToken = new URLSearchParams(location.search).get('wachtwoord-reset');
const passwordResetForm = document.querySelector('#password-reset-form');
const emailVerificationToken = new URLSearchParams(location.search).get('email-verification');
const householdDeletionToken = new URLSearchParams(location.search).get('huishouden-verwijderen');
const householdDeletionForm = document.querySelector('#household-deletion-form');
const accountDeletionToken = new URLSearchParams(location.search).get('account-verwijderen');
const accountDeletionForm = document.querySelector('#account-deletion-form');
const emailVerificationButton = document.querySelector('#confirm-email-verification');
const resendVerificationButton = document.querySelector('#resend-verification');
const authEmail = authForm.elements.email;
const authPassword = authForm.elements.password;
const loginHouseholdChoice = document.querySelector('#login-household-choice');
const loginHouseholdSelect = document.querySelector('#login-household');
let loginHouseholdEmail = '';
const authPasswordToggle = document.querySelector('#auth-password-toggle');
function setAuthPasswordVisible(visible) {
  authPassword.type = visible ? 'text' : 'password';
  const label = visible ? 'Wachtwoord verbergen' : 'Wachtwoord weergeven';
  authPasswordToggle.setAttribute('aria-label', label);
  authPasswordToggle.setAttribute('aria-pressed', String(visible));
  authPasswordToggle.title = label;
}
authPasswordToggle.addEventListener('click', () => setAuthPasswordVisible(authPassword.type === 'password'));
authForm.addEventListener('reset', () => setAuthPasswordVisible(false));
const authError = document.querySelector('#auth-error');
document.querySelector('#start-demo').addEventListener('click', () => {
  try {
    startDemo();
  } catch (error) {
    console.error('Demomodus starten mislukt:', error);
    authError.textContent = error.message;
  }
});
authEmail.addEventListener('invalid', () => {
  authError.textContent = 'Vul een geldig e-mailadres in.';
});
authEmail.addEventListener('input', () => {
  authError.textContent = '';
  if (authEmail.value.trim() !== loginHouseholdEmail) {
    loginHouseholdChoice.hidden = true;
    loginHouseholdSelect.disabled = true;
    loginHouseholdSelect.required = false;
    loginHouseholdSelect.replaceChildren(new Option('Kies een huishouden', ''));
    loginHouseholdEmail = '';
  }
});
if (accountDeletionToken) {
  document.querySelector('#auth-screen').hidden = true;
  document.querySelector('#account-deletion-screen').hidden = false;
  accountDeletionForm.inert = true;
  api(`api/account-deletions/${encodeURIComponent(accountDeletionToken)}`).then(result => {
    document.querySelector('#account-deletion-description').textContent =
      `Je verwijdert het account ${result.targetEmail}. Bevestig met het wachtwoord van ${result.requesterEmail}.`;
  }).catch(error => {
    console.error('Bevestigingslink laden mislukt:', error);
    document.querySelector('#account-deletion-error').textContent = error.message;
    accountDeletionForm.querySelector('button[type="submit"]').disabled = true;
    document.querySelector('#account-deletion-return').hidden = false;
  }).finally(() => { accountDeletionForm.inert = false; });
} else if (householdDeletionToken) {
  document.querySelector('#auth-screen').hidden = true;
  document.querySelector('#household-deletion-screen').hidden = false;
  document.querySelector('#household-deletion-description').textContent =
    'Deze oude bevestigingslink is niet meer geldig. Meld je aan en verwijder het huishouden via Instellingen.';
  document.querySelector('#household-deletion-warning').hidden = true;
  householdDeletionForm.hidden = true;
  document.querySelector('#household-deletion-return').hidden = false;
  history.replaceState(null, '', location.pathname);
} else if (passwordResetToken) {
  document.querySelector('#auth-screen').hidden = true;
  document.querySelector('#password-reset-screen').hidden = false;
  passwordResetForm.inert = true;
  api(`api/password-resets/${encodeURIComponent(passwordResetToken)}`).then(result => {
    document.querySelector('#password-reset-description').textContent = `Kies een nieuw wachtwoord voor ${result.email}.`;
  }).catch(error => {
    console.error('Resetlink laden mislukt:', error);
    document.querySelector('#password-reset-error').textContent = error.message;
    passwordResetForm.querySelector('button[type="submit"]').disabled = true;
  }).finally(() => { passwordResetForm.inert = false; });
} else if (emailVerificationToken) {
  document.querySelector('#auth-screen').hidden = true;
  document.querySelector('#email-verification-screen').hidden = false;
} else if (inviteToken) {
  document.querySelector('#auth-screen').hidden = true;
  document.querySelector('#invite-screen').hidden = false;
  inviteForm.inert = true;
  api(`api/invitations/${encodeURIComponent(inviteToken)}`).then(invitation => {
    inviteForm.elements.email.value = invitation.email;
    if (invitation.existingAccount) {
      const passwordField = document.querySelector('#invite-password-field');
      passwordField.hidden = true;
      inviteForm.elements.password.disabled = true;
      inviteForm.elements.password.required = false;
      if (invitation.emailVerified) {
        document.querySelector('#invite-description').textContent =
          'Je hebt al een account. Accepteer de uitnodiging om dit huishouden aan je account toe te voegen.';
        inviteForm.querySelector('button[type="submit"]').textContent = 'Uitnodiging accepteren en account koppelen';
      } else {
        document.querySelector('#invite-description').textContent =
          'Je account bestaat al, maar het e-mailadres is nog niet bevestigd. Bevestig het eerst via de verificatiemail en open daarna deze uitnodiging opnieuw.';
        inviteForm.querySelector('button[type="submit"]').disabled = true;
      }
    }
  }).catch(error => {
    console.error('Uitnodiging laden mislukt:', error);
    document.querySelector('#invite-error').textContent = error.message;
    inviteForm.querySelector('button[type="submit"]').disabled = true;
  }).finally(() => { inviteForm.inert = false; });
} else {
  authForm.inert = true;
  openAccount().catch(error => {
    if (error.status !== 401) {
      console.error('Account laden mislukt:', error);
      document.querySelector('#auth-error').textContent = `Gegevens laden mislukt: ${error.message}`;
    }
  }).finally(() => { authForm.inert = false; });
}

authForm.addEventListener('submit', async event => {
  event.preventDefault();
  const action = event.submitter?.value || 'login';
  const data = new FormData(authForm);
  const errorBox = document.querySelector('#auth-error');
  errorBox.textContent = '';
  const email = String(data.get('email') || '').trim();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errorBox.textContent = 'Vul een geldig e-mailadres in.';
    authEmail.focus();
    return;
  }
  if (action !== 'login') {
    loginHouseholdChoice.hidden = true;
    loginHouseholdSelect.disabled = true;
    loginHouseholdSelect.required = false;
    loginHouseholdEmail = '';
  }
  authForm.inert = true;
  try {
    const body = { email, password: data.get('password') };
    if (action === 'login' && loginHouseholdEmail === email) {
      body.householdId = loginHouseholdSelect.value;
    }
    const result = await api(`api/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (action === 'register') {
      if (result.verificationRequired !== true) throw new Error('De server heeft de verificatiemail niet bevestigd.');
      authForm.reset();
      authEmail.value = email;
      errorBox.textContent = 'Je account is aangemaakt. Bevestig je e-mailadres via de link in je inbox voordat je inlogt.';
      resendVerificationButton.hidden = false;
    } else if (Array.isArray(result.households)) {
      loginHouseholdSelect.replaceChildren(
        new Option('Kies een huishouden', ''),
        ...result.households.map(household => new Option(household.label, household.id))
      );
      loginHouseholdChoice.hidden = false;
      loginHouseholdSelect.disabled = false;
      loginHouseholdSelect.required = true;
      loginHouseholdEmail = email;
      authEmail.value = email;
      errorBox.textContent = 'Kies bij welk huishouden je wilt aanmelden.';
    } else {
      loginHouseholdChoice.hidden = true;
      loginHouseholdSelect.disabled = true;
      loginHouseholdSelect.required = false;
      loginHouseholdEmail = '';
      authForm.reset();
      resendVerificationButton.hidden = true;
      await openAccount();
    }
  } catch (error) {
    console.error('Aanmelden mislukt:', error);
    errorBox.textContent = error.message;
    if ((action === 'register' && [502, 503].includes(error.status)) ||
        (action === 'login' && error.status === 403)) {
      authEmail.value = email;
      resendVerificationButton.hidden = false;
    }
  } finally {
    authForm.inert = false;
  }
});

resendVerificationButton.addEventListener('click', async () => {
  const email = authEmail.value.trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    authError.textContent = 'Vul eerst het e-mailadres van je account in.';
    authEmail.focus();
    return;
  }
  resendVerificationButton.disabled = true;
  try {
    await api('api/email-verifications/resend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    });
    authError.textContent = 'Als er een niet-bevestigd account met dit e-mailadres bestaat, is een nieuwe verificatiemail verstuurd.';
  } catch (error) {
    console.error('Verificatiemail opnieuw versturen mislukt:', error);
    authError.textContent = error.message;
  } finally {
    resendVerificationButton.disabled = false;
  }
});

emailVerificationButton.addEventListener('click', async () => {
  const errorBox = document.querySelector('#email-verification-error');
  errorBox.textContent = '';
  emailVerificationButton.disabled = true;
  try {
    await api('api/email-verifications/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: emailVerificationToken })
    });
    history.replaceState(null, '', `${location.pathname}${location.hash}`);
    document.querySelector('#email-verification-message').textContent = 'Je e-mailadres is bevestigd. Je kunt nu inloggen.';
    emailVerificationButton.hidden = true;
    document.querySelector('#return-to-login').hidden = false;
  } catch (error) {
    console.error('E-mailadres bevestigen mislukt:', error);
    errorBox.textContent = error.message;
    emailVerificationButton.disabled = false;
  }
});
document.querySelector('#return-to-login').addEventListener('click', () => {
  document.querySelector('#email-verification-screen').hidden = true;
  document.querySelector('#auth-screen').hidden = false;
});

inviteForm.addEventListener('submit', async event => {
  event.preventDefault();
  document.querySelector('#invite-error').textContent = '';
  inviteForm.inert = true;
  try {
    const body = { token: inviteToken };
    if (!inviteForm.elements.password.disabled) body.password = inviteForm.elements.password.value;
    await api('api/invitations/accept', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    inviteForm.reset();
    await openAccount();
  } catch (error) {
    console.error('Uitnodiging accepteren mislukt:', error);
    document.querySelector('#invite-error').textContent = error.message;
  } finally {
    inviteForm.inert = false;
  }
});

document.querySelector('#household-deletion-cancel').addEventListener('click', () => {
  householdDeletionForm.reset();
  document.querySelector('#household-deletion-error').textContent = '';
  document.querySelector('#household-deletion-screen').hidden = true;
  document.querySelector('#app').hidden = false;
});

householdDeletionForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!confirm('Bent u zeker dat u dit huishouden definitief wilt verwijderen? Deze actie kan niet ongedaan worden gemaakt.')) return;
  const errorBox = document.querySelector('#household-deletion-error');
  errorBox.textContent = '';
  householdDeletionForm.inert = true;
  try {
    const result = await api('api/household-deletions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ householdId: householdInfo.householdId, email: householdDeletionForm.elements.email.value, password: householdDeletionForm.elements.password.value })
    });
    if (result.ok !== true) throw new Error('De server heeft de verwijdering niet bevestigd.');
    householdDeletionForm.reset();
    householdDeletionForm.hidden = true;
    document.querySelector('#household-deletion-warning').hidden = true;
    history.replaceState(null, '', location.pathname);
    document.querySelector('#household-deletion-description').textContent = result.ownerAccountDeleted
      ? 'Het huishouden en je account zijn verwijderd. Je kunt later met hetzelfde e-mailadres opnieuw beginnen.'
      : 'Het huishouden is verwijderd. Je account en andere huishoudens blijven bestaan.';
    document.querySelector('#household-deletion-return').hidden = false;
  } catch (error) {
    console.error('Huishouden verwijderen mislukt:', error);
    errorBox.textContent = error.message;
  } finally {
    householdDeletionForm.inert = false;
  }
});

accountDeletionForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!confirm('Bent u zeker dat u dit account definitief wilt verwijderen? Deze actie kan niet ongedaan worden gemaakt.')) return;
  const errorBox = document.querySelector('#account-deletion-error');
  errorBox.textContent = '';
  accountDeletionForm.inert = true;
  try {
    const result = await api('api/account-deletions/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: accountDeletionToken, password: accountDeletionForm.elements.password.value })
    });
    if (result.ok !== true) throw new Error('De server heeft de verwijdering niet bevestigd.');
    accountDeletionForm.reset();
    accountDeletionForm.hidden = true;
    document.querySelector('#account-deletion-warning').hidden = true;
    document.querySelector('#account-deletion-description').textContent = 'Het account is verwijderd; de huishoudens blijven bestaan.';
    document.querySelector('#account-deletion-return').hidden = false;
    history.replaceState(null, '', location.pathname);
  } catch (error) {
    console.error('Account verwijderen mislukt:', error);
    errorBox.textContent = error.message;
  } finally {
    accountDeletionForm.inert = false;
  }
});

passwordResetForm.addEventListener('submit', async event => {
  event.preventDefault();
  document.querySelector('#password-reset-error').textContent = '';
  passwordResetForm.inert = true;
  try {
    await api('api/password-resets/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: passwordResetToken, password: passwordResetForm.elements.password.value })
    });
    passwordResetForm.reset();
    history.replaceState(null, '', `${location.pathname}${location.hash}`);
    document.querySelector('#password-reset-screen').hidden = true;
    document.querySelector('#auth-screen').hidden = false;
    document.querySelector('#auth-error').textContent = 'Je wachtwoord is gewijzigd. Log in met je nieuwe wachtwoord.';
  } catch (error) {
    console.error('Wachtwoord resetten mislukt:', error);
    document.querySelector('#password-reset-error').textContent = error.message;
  } finally {
    passwordResetForm.inert = false;
  }
});

document.querySelector('#logout').addEventListener('click', async () => {
  document.querySelector('#app').inert = true;
  try {
    if (!demoMode) await api('api/logout', { method: 'POST' });
    else {
      demoMode = false;
      applyTheme(themeBeforeDemo);
      document.querySelector('#demo-banner').hidden = true;
      document.querySelector('#logout').textContent = 'Uitloggen';
      selectedDate = dateKey(new Date());
      taskSearch = '';
      frequencyFilter = 'all';
      memberFilter = 'all';
      statusFilter = 'all';
      statusSort = 'none';
      history.replaceState(null, '', location.pathname);
    }
    state = null;
    revision = null;
    savedState = null;
    householdInfo = { members: [], invitations: [], canInvite: false };
    createdInvitationUrl = '';
    createdInvitationEmail = '';
    createdInvitationEmailSent = false;
    passwordResetSentEmail = '';
    document.querySelector('#app').hidden = true;
    document.querySelector('#auth-screen').hidden = false;
    setAuthPasswordVisible(false);
    document.querySelector('#content').replaceChildren();
    document.querySelector('#account-name').textContent = '';
    document.querySelector('#account-name').title = '';
    document.querySelector('#auth-title').textContent = CUSTOM_TEXT_DEFAULTS.websiteTitle;
    document.title = `${CUSTOM_TEXT_DEFAULTS.websiteTitle} — samen voor een fijn thuis`;
    accountEmail = '';
    currentUserId = '';
    currentRole = '';
    sharedAccount = false;
    notificationRecipients = [];
    document.querySelector('#shared-account-banner').hidden = true;
    colorPalette = 'forest';
    document.documentElement.dataset.palette = colorPalette;
    notificationImportant = true;
    notificationRegular = false;
    notificationLateTasks = false;
    notificationImportantNotes = true;
    document.querySelector('#auth-error').textContent = '';
  } catch (error) {
    console.error('Uitloggen mislukt:', error);
    alert(`Uitloggen is niet gelukt: ${error.message}`);
  } finally {
    document.querySelector('#app').inert = false;
  }
});
document.querySelector('#recovery-export').addEventListener('click', exportBackup);
document.querySelector('#recovery-reload').addEventListener('click', () => {
  needsRecovery = false;
  location.reload();
});
window.addEventListener('beforeunload', event => {
  if (saving || needsRecovery) event.preventDefault();
});
