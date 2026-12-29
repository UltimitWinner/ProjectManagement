import { deleteLocalProject, findLocalProjectByChild, getLocalProject, listLocalProjects, saveSignedLocalProject } from './local-project-store.js';

const copy = value => structuredClone(value);
const text = (value, max = 500) => String(value ?? '').trim().slice(0, max);
const now = () => new Date().toISOString();
const fail = message => { throw new Error(message); };
const readBody = options => {
  try { return options?.body ? JSON.parse(options.body) : {}; }
  catch { return fail('Invalid JSON payload'); }
};
const localId = prefix => `${prefix}-${crypto.randomUUID()}`;

async function recordById(user, id, collection) {
  return findLocalProjectByChild(user.id, id, [collection]);
}

async function commit(record, user, action) { await saveSignedLocalProject(record, user, action); }

function updateTaskMeta(task, user) {
  task.last_edited_by = user.id;
  task.last_edited_by_name = user.name || user.username || 'Local user';
  task.updated_at = now();
}

function projectTasks(record) {
  return copy(record.tasks).map(task => {
    const seconds = record.timeEntries.filter(entry => entry.task_id === task.id)
      .reduce((sum, entry) => sum + Math.max(0, (Date.parse(entry.ended_at || now()) - Date.parse(entry.started_at || now())) / 1000), 0);
    return { ...task, actual_seconds: Math.round(seconds), last_edited_by_name: task.last_edited_by_name || task.last_edited_by_username || '' };
  });
}

function folderTreeDelete(record, id, user) {
  const children = new Map();
  for (const folder of record.folders) {
    const key = folder.parent_id || '';
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(folder.id);
  }
  const pending = [id], remove = new Set();
  while (pending.length) { const next = pending.pop(); if (remove.has(next)) continue; remove.add(next); pending.push(...(children.get(next) || [])); }
  record.folders = record.folders.filter(folder => !remove.has(folder.id));
  record.tasks.forEach(task => { if (remove.has(task.folder_id)) { task.folder_id = ''; updateTaskMeta(task, user); } });
}

export async function localProjectApi(path, options = {}, user) {
  const url = new URL(path, location.origin);
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const method = (options.method || 'GET').toUpperCase();
  const body = readBody(options);
  if (!parts[0] || parts[0] !== 'api') return undefined;

  if (parts[1] === 'projects' && parts[2]?.startsWith('local-')) {
    const projectId = parts[2];
    let record = await getLocalProject(user.id, projectId);
    if (!record) fail('Local project not found in this browser.');
    const route = parts.slice(3);
    const sub = route[0];
    if (!sub && method === 'GET') return { ...copy(record.project), user_access_level: 'creator', local_only: true };
    if (!sub && method === 'PUT') {
      record.project = { ...record.project, name: text(body.name, 100) || record.project.name, description: text(body.description, 500), color: body.color || record.project.color, default_view: body.default_view || record.project.default_view, graded: body.graded ? 1 : 0, billing_enabled: body.billing_enabled ? 1 : 0, start_date: body.start_date || null, end_date: body.end_date || null, non_working_days_json: JSON.stringify(body.non_working_days || [0, 6]), holidays_json: JSON.stringify(body.holidays || []), status_options_json: JSON.stringify(body.status_options || { todo: [], in_progress: [], done: [] }) };
      await commit(record, user, 'project-settings'); return { success: true };
    }
    if (!sub && method === 'DELETE') { await deleteLocalProject(user.id, projectId); return { success: true }; }
    if (sub === 'default-view' && method === 'PUT') { record.project.user_default_view = body.default_view || null; await commit(record, user, 'default-view'); return { success: true }; }
    if (sub === 'workspace' && method === 'GET') return { project: { ...copy(record.project), user_access_level: 'creator', local_only: true }, folders: copy(record.folders), customFields: copy(record.customFields), tasks: projectTasks(record) };
    if (sub === 'members' && method === 'GET') return [{ user_id: user.id, username: user.username, name: user.name, access_level: 'creator' }];
    if (sub === 'members' || sub === 'viewers') fail('Local-only projects do not support collaborators. Export the project to share it.');

    if (sub === 'folders' && route.length === 1) {
      if (method === 'GET') return copy(record.folders);
      if (method === 'POST') {
        const folder = { id: localId('folder'), project_id: projectId, name: text(body.name, 100) || 'New Folder', parent_id: body.parent_id || null, description: text(body.description, 1000), color: body.color || '', weight_percent: Number(body.weight_percent) || 0, grade_enabled: body.grade_enabled ? 1 : 0, drop_lowest_count: Number(body.drop_lowest_count) || 0, drop_highest_count: Number(body.drop_highest_count) || 0, target_grade: Number(body.target_grade) || 0, bonus_cap_enabled: body.bonus_cap_enabled ? 1 : 0, sort_order: record.folders.length, created_at: now() };
        if (folder.parent_id && !record.folders.some(item => item.id === folder.parent_id)) fail('Parent folder must belong to this project.');
        record.folders.push(folder); await commit(record, user, 'folder-create'); return folder;
      }
    }
    if (sub === 'folders' && route[1] === 'order' && method === 'PATCH') {
      const ids = body.folder_ids || [];
      ids.forEach((id, index) => { const folder = record.folders.find(item => item.id === id); if (folder && (folder.parent_id || null) === (body.parent_id || null)) folder.sort_order = index; });
      await commit(record, user, 'folder-order'); return { success: true };
    }
    if (sub === 'fields' && route.length === 1) {
      if (method === 'GET') return copy(record.customFields);
      if (method === 'POST') {
        const field = { id: localId('field'), project_id: projectId, name: text(body.name, 100), field_type: ['text', 'number', 'select', 'date', 'checkbox'].includes(body.field_type) ? body.field_type : 'text', options: Array.isArray(body.options) ? body.options.map(item => text(item, 100)).filter(Boolean) : [], created_at: now() };
        if (!field.name) fail('Field name is required.');
        record.customFields.push(field); await commit(record, user, 'field-create'); return field;
      }
    }
    if (sub === 'tasks' && route.length === 1) {
      if (method === 'GET') return projectTasks(record);
      if (method === 'POST') {
        const task = { ...copy(body), id: localId('task'), project_id: projectId, title: text(body.title, 200) || 'Untitled Task', description: text(body.description, 2000), status: ['todo', 'in_progress', 'done'].includes(body.status) ? body.status : 'todo', priority: body.priority || 'medium', progress: Math.max(0, Math.min(100, Number(body.progress) || 0)), folder_id: body.folder_id || '', dependencies: Array.isArray(body.dependencies) ? [...new Set(body.dependencies)] : [], custom_values: body.custom_values || {}, created_at: now() };
        if (task.folder_id && !record.folders.some(item => item.id === task.folder_id)) fail('The folder must belong to this project.');
        if (task.dependencies.some(id => !record.tasks.some(item => item.id === id))) fail('Every dependency must belong to this project.');
        updateTaskMeta(task, user); record.tasks.push(task); await commit(record, user, 'task-create'); return task;
      }
    }
    if (sub === 'tasks' && route[1] === 'bulk-create' && method === 'POST') {
      const input = Array.isArray(body.tasks) ? body.tasks : [];
      const existingIds = new Set(record.tasks.map(task => task.id));
      const newIds = input.map(() => localId('task'));
      const validFolders = new Set(record.folders.map(folder => folder.id));
      const validFields = new Set(record.customFields.map(field => field.id));
      input.forEach(item => {
        if (item.folder_id && !validFolders.has(item.folder_id)) fail('Every folder must belong to this project.');
        if ((item.dependencies || []).some(id => !existingIds.has(id))) fail('Every dependency must belong to this project.');
        if (Object.keys(item.custom_values || {}).some(id => !validFields.has(id))) fail('Every custom field must belong to this project.');
      });
      const made = [];
      for (const [index, item] of input.entries()) {
        const task = { ...copy(item), id: newIds[index], project_id: projectId, title: text(item.title, 200) || 'Untitled Task', dependencies: [], custom_values: item.custom_values || {}, folder_id: item.folder_id || '', created_at: now() };
        updateTaskMeta(task, user); record.tasks.push(task); made.push(task);
      }
      input.forEach((item, index) => { made[index].dependencies = (item.dependencies || []).filter(id => existingIds.has(id)); });
      await commit(record, user, 'tasks-bulk-create'); return { tasks: made };
    }
    if (sub === 'tasks' && route[1] === 'bulk-delete' && method === 'POST') {
      const ids = new Set(body.task_ids || []); record.tasks = record.tasks.filter(task => !ids.has(task.id));
      record.tasks.forEach(task => { task.dependencies = (task.dependencies || []).filter(id => !ids.has(id)); });
      await commit(record, user, 'tasks-bulk-delete'); return { success: true, deleted: ids.size };
    }
    if (sub === 'tasks' && route[1] === 'bulk-dependencies' && method === 'PATCH') {
      for (const update of body.tasks || []) { const task = record.tasks.find(item => item.id === update.task_id); if (!task) fail('Task not found.'); if ((update.dependencies || []).some(id => !record.tasks.some(item => item.id === id))) fail('Every dependency must belong to this project.'); task.dependencies = [...new Set(update.dependencies)].filter(id => id !== task.id); updateTaskMeta(task, user); }
      await commit(record, user, 'task-dependencies'); return { success: true };
    }
    if (sub === 'tasks' && route[1] === 'order' && method === 'PATCH') {
      (body.task_ids || []).forEach((id, index) => { const task = record.tasks.find(item => item.id === id); if (task) { task.sort_order = index; if (body.statuses?.[id]) task.status = body.statuses[id]; if (body.status_labels?.[id]) task.status_label = body.status_labels[id]; updateTaskMeta(task, user); } });
      await commit(record, user, 'task-order'); return { success: true };
    }
    if (sub === 'time-entries' && method === 'GET') {
      const entries = record.timeEntries.filter(item => item.project_id === projectId);
      if (route[1] === 'running') return entries.find(item => item.user_id === user.id && !item.ended_at) || null;
      if (route[1] === 'running-tasks') return entries.filter(item => item.user_id === user.id && !item.ended_at && item.task_id).map(item => ({ task_id: item.task_id, started_at: item.started_at }));
      return entries;
    }
    if (sub === 'time-entries' && route[1] === 'import' && method === 'POST') {
      const items = (body.entries || []).map(entry => ({ ...copy(entry), id: localId('time'), project_id: projectId, user_id: user.id, created_by: user.id, edited_by: user.id }));
      record.timeEntries.push(...items); await commit(record, user, 'time-import'); return { imported: items.length };
    }
    if (sub === 'time-entries' && method === 'POST') {
      const entry = { ...copy(body), id: localId('time'), project_id: projectId, user_id: user.id, started_at: body.started_at || now(), created_by: user.id, edited_by: user.id };
      record.timeEntries.push(entry); await commit(record, user, 'time-entry-create'); return entry;
    }
    if (sub === 'billing' && method === 'GET') return copy(record.billing);
    if (sub === 'billing' && method === 'PUT') { record.billing = { ...record.billing, currency: body.currency || record.billing.currency, rates: copy(body.rates || []) }; await commit(record, user, 'billing-settings'); return { success: true }; }
    if (sub === 'budgets' && method === 'GET') return copy(record.budgets);
    if (sub === 'budgets' && method === 'PUT') { record.budgets = copy(body); await commit(record, user, 'budgets'); return { success: true }; }
    if (sub === 'expenses' && method === 'POST') { const expense = { ...copy(body), id: localId('expense'), project_id: projectId, created_at: now() }; record.billing.expenses.push(expense); await commit(record, user, 'expense-create'); return expense; }
    if (sub === 'timesheets' && method === 'GET') return record.timesheets.filter(item => !url.searchParams.get('week') || item.week_start === url.searchParams.get('week'));
    if (sub === 'timesheets' && route[2] === 'submit' && method === 'POST') { const week = route[1]; let sheet = record.timesheets.find(item => item.user_id === user.id && item.week_start === week); if (!sheet) { sheet = { id: localId('sheet'), project_id: projectId, user_id: user.id, week_start: week }; record.timesheets.push(sheet); } sheet.status = 'submitted'; sheet.submitted_at = now(); await commit(record, user, 'timesheet-submit'); return { success: true }; }
    if (sub === 'schedule' && method === 'GET') return copy(record.schedule);
    if (sub === 'schedule' && method === 'POST') { const item = { ...copy(body), id: localId('schedule'), project_id: projectId, user_id: user.id }; record.schedule.push(item); await commit(record, user, 'schedule-create'); return item; }
    fail('This server-dependent or unsupported operation is unavailable in a local-only project.');
  }

  if (parts[1] === 'tasks' && parts[2]) {
    const id = parts[2], record = await recordById(user, id, 'tasks');
    if (!record) return undefined;
    const task = record.tasks.find(item => item.id === id), route = parts.slice(3);
    if (!route.length && method === 'DELETE') { record.tasks = record.tasks.filter(item => item.id !== id); record.tasks.forEach(item => { item.dependencies = (item.dependencies || []).filter(dep => dep !== id); }); await commit(record, user, 'task-delete'); return { success: true }; }
    if (!route.length && method === 'PUT') {
      if (body.folder_id && !record.folders.some(item => item.id === body.folder_id)) fail('The folder must belong to this project.');
      if (Array.isArray(body.dependencies) && body.dependencies.some(dep => !record.tasks.some(item => item.id === dep))) fail('Every dependency must belong to this project.');
      const { id: ignoredId, project_id: ignoredProjectId, ...safeBody } = copy(body);
      Object.assign(task, safeBody, { title: text(body.title, 200) || task.title, description: text(body.description, 2000) });
      updateTaskMeta(task, user); await commit(record, user, 'task-update'); return { success: true };
    }
    if (route[0] === 'status' && method === 'PATCH') { task.status = body.status; updateTaskMeta(task, user); await commit(record, user, 'task-status'); return { success: true, status: task.status }; }
    if (route[0] === 'field' && method === 'PATCH') {
      if (body.field === 'custom_value') {
        if (!record.customFields.some(field => field.id === body.custom_field_id)) fail('Custom field must belong to this project.');
        task.custom_values[body.custom_field_id] = body.value;
      }
      else if (body.field === 'dependencies') {
        if ((body.value || []).some(dep => !record.tasks.some(item => item.id === dep))) fail('Every dependency must belong to this project.');
        task.dependencies = [...new Set(body.value || [])].filter(dep => dep !== id);
      }
      else task[body.field] = body.value;
      updateTaskMeta(task, user); await commit(record, user, `task-field:${body.field}`); return { success: true, field: body.field, value: body.value };
    }
    if (route[0] === 'folder' && method === 'PATCH') { task.folder_id = body.folder_id || ''; updateTaskMeta(task, user); await commit(record, user, 'task-folder'); return { success: true, folder_id: task.folder_id }; }
    fail('Unsupported local task operation.');
  }
  if (parts[1] === 'folders' && parts[2]) {
    const id = parts[2], record = await recordById(user, id, 'folders'), route = parts.slice(3);
    if (!record) return undefined;
    if (!route.length && method === 'PUT') {
      const folder = record.folders.find(item => item.id === id);
      const { id: ignoredId, project_id: ignoredProjectId, ...safeBody } = copy(body);
      if (safeBody.parent_id && (safeBody.parent_id === id || !record.folders.some(item => item.id === safeBody.parent_id))) fail('Parent folder must belong to this project and cannot be itself.');
      Object.assign(folder, safeBody); await commit(record, user, 'folder-update'); return { success: true };
    }
    if (!route.length && method === 'DELETE') { folderTreeDelete(record, id, user); await commit(record, user, 'folder-delete'); return { success: true }; }
    fail('Unsupported local folder operation.');
  }
  if (parts[1] === 'fields' && parts[2]) {
    const id = parts[2], record = await recordById(user, id, 'customFields');
    if (!record) return undefined;
    const field = record.customFields.find(item => item.id === id);
    if (method === 'PUT') { Object.assign(field, copy(body)); await commit(record, user, 'field-update'); return { success: true }; }
    if (method === 'DELETE') { record.customFields = record.customFields.filter(item => item.id !== id); record.tasks.forEach(task => { delete task.custom_values?.[id]; }); await commit(record, user, 'field-delete'); return { success: true }; }
    fail('Unsupported local field operation.');
  }
  if (parts[1] === 'time-entries' && parts[2]) {
    const id = parts[2], record = await recordById(user, id, 'timeEntries');
    if (!record) return undefined;
    const entry = record.timeEntries.find(item => item.id === id);
    if (method === 'PUT') { Object.assign(entry, copy(body), { edited_by: user.id }); await commit(record, user, 'time-entry-update'); return { success: true }; }
    if (method === 'DELETE') { record.timeEntries = record.timeEntries.filter(item => item.id !== id); await commit(record, user, 'time-entry-delete'); return { success: true }; }
    fail('Unsupported local time-entry operation.');
  }
  if (parts[1] === 'expenses' && parts[2] && method === 'DELETE') {
    const id = parts[2], all = await listLocalProjects(user.id), project = all.find(item => (item.billing?.expenses || []).some(expense => expense.id === id));
    if (!project) return undefined; const record = await getLocalProject(user.id, project.id); record.billing.expenses = record.billing.expenses.filter(item => item.id !== id); await commit(record, user, 'expense-delete'); return { success: true };
  }
  if (parts[1] === 'schedule' && parts[2]) {
    const id = parts[2], record = await recordById(user, id, 'schedule');
    if (!record) return undefined;
    const item = record.schedule.find(entry => entry.id === id), action = parts[3];
    if (action === 'complete' && method === 'POST') { item.completed_at = now(); await commit(record, user, 'schedule-complete'); return { success: true }; }
    if (!action && method === 'PUT') { Object.assign(item, copy(body)); await commit(record, user, 'schedule-update'); return { success: true }; }
    if (!action && method === 'DELETE') { record.schedule = record.schedule.filter(entry => entry.id !== id); await commit(record, user, 'schedule-delete'); return { success: true }; }
    fail('Unsupported local schedule operation.');
  }
  if (parts[1] === 'timesheets' && parts[2]) {
    const id = parts[2], record = await recordById(user, id, 'timesheets');
    if (!record) return undefined;
    const sheet = record.timesheets.find(item => item.id === id);
    if (parts[3] === 'review' && method === 'PUT') { sheet.status = body.status; sheet.reviewer_note = text(body.note, 1000); sheet.reviewed_by = user.id; sheet.reviewed_at = now(); await commit(record, user, 'timesheet-review'); return { success: true }; }
    if (!parts[3] && method === 'DELETE') { record.timesheets = record.timesheets.filter(item => item.id !== id); await commit(record, user, 'timesheet-delete'); return { success: true }; }
    fail('Unsupported local timesheet operation.');
  }
  return undefined;
}
