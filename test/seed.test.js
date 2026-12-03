'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validTaskAssignments, removeHouseholdMember } = require('../seed');

test('empty assignment placeholders are valid, but malformed member IDs are not', () => {
  assert.equal(validTaskAssignments(''), true);
  assert.equal(validTaskAssignments(['']), true);
  assert.equal(validTaskAssignments(['member-1', '']), true);
  assert.equal(validTaskAssignments(['', '']), false);
  assert.equal(validTaskAssignments(['member-1', 'member-1']), false);
  assert.equal(validTaskAssignments(['member|1']), false);
  assert.equal(validTaskAssignments(['  ']), false);
});

test('removing a member cleans legacy and combined task assignments, appointments and wishes', () => {
  const data = {
    members: [{ id: 'm1' }, { id: 'm2' }],
    tasks: [
      { id: 'legacy', frequency: 'daily', memberId: 'm1', days: [1, 2] },
      { id: 'combined', frequency: 'weekly', memberId: 'm1', schedules: [
        { frequency: 'weekly', weeklyAssignments: { even: ['m1', 'm2'], odd: ['m1'] } },
        { frequency: 'monthly', memberIds: ['m2', 'm1'] }
      ] }
    ],
    appointments: [{
      memberIds: ['m1', 'm2'],
      recurrence: { exceptions: { '2026-01-01': { memberId: 'm1' }, '2026-01-02': null } }
    }],
    mealIdeas: [{ id: 'meal', wishedBy: ['m1', 'm2'] }]
  };
  const result = removeHouseholdMember(data, 'm1');
  assert.deepEqual(result.members, [{ id: 'm2' }]);
  assert.deepEqual(result.tasks[0].dailyAssignments, { 1: [], 2: [] });
  assert.equal(result.tasks[1].memberId, '');
  assert.deepEqual(result.tasks[1].schedules[0].weeklyAssignments, { even: ['m2'], odd: [] });
  assert.deepEqual(result.tasks[1].schedules[1].memberIds, ['m2']);
  assert.deepEqual(result.appointments[0].memberIds, ['m2']);
  assert.equal(result.appointments[0].recurrence.exceptions['2026-01-01'].memberId, '');
  assert.equal(result.appointments[0].recurrence.exceptions['2026-01-02'], null);
  assert.deepEqual(result.mealIdeas[0].wishedBy, ['m2']);
  assert.equal(data.members.length, 2);
});
