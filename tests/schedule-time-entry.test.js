import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import worker from '../src/index.js';

let DatabaseSync;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { }

class SqliteD1Statement {
  constructor(database, sql, params = []) { this.database = database; this.sql = sql; this.params = params; }
  bind(...params) { return new SqliteD1Statement(this.database, this.sql, params); }
  first() { return this.database.prepare(this.sql).get(...this.params) || null; }
  all() { return { results: this.database.prepare(this.sql).all(...this.params) }; }
  run() {
    const result = this.database.prepare(this.sql).run(...this.params);
    return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
  }
}

class SqliteD1 {
  constructor(database) { this.database = database; }
  prepare(sql) { return new SqliteD1Statement(this.database, sql); }
  batch(statements) {
    this.database.exec('BEGIN');
    try {
      const results = statements.map(statement => statement.run());
      this.database.exec('COMMIT');
      return results;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }
}

async function migratedDatabase() {
  const database = new DatabaseSync(':memory:');
  const migrationsDirectory = resolve('migrations');
  const migrations = (await readdir(migrationsDirectory)).filter(name => name.endsWith('.sql')).sort();
  for (const name of migrations) {
    // The Worker initializer adds this column in legacy databases before creating the 0014 index.
    if (name === '0014_performance_indexes.sql') database.exec('ALTER TABLE folders ADD COLUMN sort_order INTEGER DEFAULT NULL');
    database.exec(await readFile(join(migrationsDirectory, name), 'utf8'));
  }
  return database;
}

test('schedule time entries can be assigned to a folder or left unassigned', { skip: !DatabaseSync }, async () => {
  const rawDatabase = await migratedDatabase();
  const DB = new SqliteD1(rawDatabase);
  const env = { DB };
  const userId = 'schedule-test-user';
  const projectId = 'schedule-test-project';
  const sessionId = 'schedule-test-session';
  const firstFolderId = 'schedule-test-folder-one';
  const secondFolderId = 'schedule-test-folder-two';
  rawDatabase.prepare(`INSERT INTO users (id, username, password_hash, name) VALUES (?, ?, ?, ?)`)
    .run(userId, 'schedule-test', 'unused', 'Schedule Test');
  rawDatabase.prepare(`INSERT INTO projects (id, name) VALUES (?, ?)`)
    .run(projectId, 'Schedule Test Project');
  rawDatabase.prepare(`INSERT INTO project_members (project_id, user_id, access_level) VALUES (?, ?, 'creator')`)
    .run(projectId, userId);
  rawDatabase.prepare(`INSERT INTO folders (id, project_id, name) VALUES (?, ?, ?), (?, ?, ?)`)
    .run(firstFolderId, projectId, 'First folder', secondFolderId, projectId, 'Second folder');
  rawDatabase.prepare(`INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`)
    .run(sessionId, userId, new Date(Date.now() + 60 * 60 * 1000).toISOString());
  const headers = { Cookie: `myplan_session=${sessionId}`, 'Content-Type': 'application/json' };
  const baseSchedule = {
    user_id: userId,
    starts_at: '2026-12-10T09:00:00.000Z',
    ends_at: '2026-12-10T10:00:00.000Z',
    title: 'Scheduled work'
  };

  try {
    const folderCreate = await worker.fetch(new Request(`http://localhost/api/projects/${projectId}/schedule`, {
      method: 'POST', headers, body: JSON.stringify({ ...baseSchedule, folder_id: firstFolderId })
    }), env);
    assert.equal(folderCreate.status, 201, await folderCreate.clone().text());

    const unassignedCreate = await worker.fetch(new Request(`http://localhost/api/projects/${projectId}/schedule`, {
      method: 'POST', headers, body: JSON.stringify({ ...baseSchedule, task_id: '', folder_id: '' })
    }), env);
    assert.equal(unassignedCreate.status, 201, await unassignedCreate.clone().text());

    const scheduleResponse = await worker.fetch(new Request(`http://localhost/api/projects/${projectId}/schedule`, { headers }), env);
    assert.equal(scheduleResponse.status, 200);
    const assignments = await scheduleResponse.json();
    const folderAssignment = assignments.find(item => item.folder_id === firstFolderId);
    const unassignedAssignment = assignments.find(item => !item.folder_id && !item.task_id);
    assert.ok(folderAssignment, 'folder-only schedule assignment should be returned');
    assert.equal(folderAssignment.folder_name, 'First folder');
    assert.ok(unassignedAssignment, 'schedule without a task or folder should be returned');

    const completeResponse = await worker.fetch(new Request(`http://localhost/api/schedule/${folderAssignment.id}/complete`, {
      method: 'POST', headers
    }), env);
    assert.equal(completeResponse.status, 201, await completeResponse.clone().text());
    const { time_entry_id: timeEntryId } = await completeResponse.json();

    const editTimeResponse = await worker.fetch(new Request(`http://localhost/api/time-entries/${timeEntryId}`, {
      method: 'PUT', headers,
      body: JSON.stringify({
        user_id: userId,
        task_id: '',
        folder_id: secondFolderId,
        started_at: baseSchedule.starts_at,
        ended_at: baseSchedule.ends_at,
        title: 'Tracked work in second folder'
      })
    }), env);
    assert.equal(editTimeResponse.status, 200, await editTimeResponse.clone().text());

    const timeResponse = await worker.fetch(new Request(`http://localhost/api/projects/${projectId}/time-entries`, { headers }), env);
    assert.equal(timeResponse.status, 200);
    const entries = await timeResponse.json();
    assert.ok(entries.some(entry => entry.id === timeEntryId && entry.folder_id === secondFolderId && entry.folder_name === 'Second folder'));

    const unassignedComplete = await worker.fetch(new Request(`http://localhost/api/schedule/${unassignedAssignment.id}/complete`, {
      method: 'POST', headers
    }), env);
    assert.equal(unassignedComplete.status, 201, await unassignedComplete.clone().text());
    const { time_entry_id: unassignedEntryId } = await unassignedComplete.json();
    const savedUnassignedEntry = rawDatabase.prepare('SELECT task_id, folder_id FROM time_entries WHERE id = ?').get(unassignedEntryId);
    assert.equal(savedUnassignedEntry.task_id, null);
    assert.equal(savedUnassignedEntry.folder_id, null);
  } finally {
    rawDatabase.close();
  }
});
