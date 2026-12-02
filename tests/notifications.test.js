import test from 'node:test';
import assert from 'node:assert/strict';
import { isProjectNonWorkingDate, shouldDeliverProjectDigest, taskAlertIsEligible } from '../src/index.js';

test('weekend and holiday content mode requires an included task due on a project non-working day', () => {
  assert.equal(shouldDeliverProjectDigest({ nonWorkingDayCount: 1 }, ['if_content']), true);
  assert.equal(shouldDeliverProjectDigest({ nonWorkingDayCount: 0, items: [{ dueDate: '2026-12-03' }] }, ['if_content']), false);
  assert.equal(shouldDeliverProjectDigest({ nonWorkingDayCount: 0, dueTodayCount: 1 }, ['due_today']), true);
  assert.equal(shouldDeliverProjectDigest({ nonWorkingDayCount: 1, dueTodayCount: 0 }, ['never', 'if_content']), false);
  assert.equal(shouldDeliverProjectDigest({ nonWorkingDayCount: 0 }, []), true);
});

test('project non-working dates use that project calendar', () => {
  assert.equal(isProjectNonWorkingDate('2026-12-05', [0, 6], []), true);
  assert.equal(isProjectNonWorkingDate('2026-12-04', [], ['2026-12-04']), true);
  assert.equal(isProjectNonWorkingDate('2026-12-05', [], []), false);
  assert.equal(isProjectNonWorkingDate('', [0, 6], []), false);
});

test('deadline reminder honors the configured lead time and at-due setting', () => {
  const task = {
    status: 'todo', repeat_frequency: '', due_date: '2026-12-03', due_time: '10:00',
    timezone: 'UTC', alert_due_soon: 1, alert_due_soon_minutes: 15,
    occurrence_key: '2026-12-03T10:00'
  };
  assert.equal(taskAlertIsEligible(task, 'due_soon', task.occurrence_key, new Date('2026-12-03T09:50:00Z')), true);
  assert.equal(taskAlertIsEligible({ ...task, alert_due_soon_minutes: 5 }, 'due_soon', task.occurrence_key, new Date('2026-12-03T09:50:00Z')), false);
  assert.equal(taskAlertIsEligible({ ...task, due_time: '', alert_due_soon_minutes: 0, occurrence_key: '2026-12-03Tdate' }, 'due_soon', '2026-12-03Tdate', new Date('2026-12-04T00:04:00Z')), true);
});

test('deadline reminders skip completed and repeating tasks', () => {
  const task = {
    status: 'done', repeat_frequency: '', due_date: '2026-12-03', due_time: '10:00',
    timezone: 'UTC', alert_due_soon: 1, alert_due_soon_minutes: 60,
    occurrence_key: '2026-12-03T10:00'
  };
  assert.equal(taskAlertIsEligible(task, 'due_soon', task.occurrence_key, new Date('2026-12-03T09:30:00Z')), false);
  assert.equal(taskAlertIsEligible({ ...task, status: 'todo', repeat_frequency: 'daily' }, 'due_soon', task.occurrence_key, new Date('2026-12-03T09:30:00Z')), false);
});
