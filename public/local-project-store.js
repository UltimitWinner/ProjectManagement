const DB_NAME = 'myplan-local-projects-v1';
const DB_VERSION = 1;
const STORE = 'projects';

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open local project storage.'));
  });
}

let databasePromise;
function database() { return databasePromise ||= openDatabase(); }

function storageKey(userId, projectId) { return `${userId}:${projectId}`; }

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
  return value;
}

function canonical(value) { return JSON.stringify(stableValue(value)); }
async function hash(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
function toBase64(value) { return btoa(String.fromCharCode(...new Uint8Array(value))); }
function fromBase64(value) { return Uint8Array.from(atob(value), char => char.charCodeAt(0)); }

function transact(mode, operation) {
  return database().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    let result;
    try { result = operation(store); } catch (error) { reject(error); return; }
    tx.oncomplete = () => resolve(result?.result);
    tx.onerror = () => reject(tx.error || new Error('Local project storage failed.'));
    tx.onabort = () => reject(tx.error || new Error('Local project storage was interrupted.'));
  }));
}

export async function getLocalProject(userId, projectId) {
  return transact('readonly', store => store.get(storageKey(userId, projectId)));
}

export async function listLocalProjects(userId) {
  const all = await transact('readonly', store => store.getAll());
  return (all || []).filter(record => record.userId === userId).map(record => record.project).sort((a, b) => Date.parse(a.created_at || 0) - Date.parse(b.created_at || 0));
}

export async function findLocalProjectByChild(userId, childId, collections = ['tasks', 'folders', 'customFields', 'timeEntries', 'schedule', 'timesheets']) {
  const all = await transact('readonly', store => store.getAll());
  return (all || []).find(record => record.userId === userId && collections.some(collection => (record[collection] || []).some(item => item.id === childId))) || null;
}

export async function putLocalProject(record) {
  await transact('readwrite', store => store.put(record));
  return record;
}

function snapshotOf(record) {
  return {
    project: record.project,
    folders: record.folders || [],
    customFields: record.customFields || [],
    tasks: record.tasks || [],
    timeEntries: record.timeEntries || [],
    billing: record.billing || { currency: 'USD', rates: [], expenses: [], billedTime: [] },
    budgets: record.budgets || { project_budget: 0, folders: [] },
    schedule: record.schedule || [],
    timesheets: record.timesheets || [],
    sourceProofs: record.sourceProofs || []
  };
}

async function appendSignedState(record, actor, action = 'save') {
  record.project.updated_at = new Date().toISOString();
  record.project.last_edited_by = actor.id;
  record.project.last_edited_by_name = actor.name || actor.username || 'Local user';
  const state = snapshotOf(record);
  const stateHash = await hash(state);
  const previous = record.ledger.at(-1);
  const payload = {
    version: 1,
    projectId: record.project.id,
    sequence: (previous?.sequence || 0) + 1,
    previousHash: previous?.hash || '',
    at: record.project.updated_at,
    actorUserId: actor.id,
    actorName: actor.name || actor.username || 'Local user',
    action,
    stateHash
  };
  const signature = toBase64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, record.privateKey, new TextEncoder().encode(canonical(payload))));
  const entry = { ...payload, signature, signerPublicKey: record.publicKey };
  entry.hash = await hash(entry);
  record.ledger.push(entry);
  return record;
}

async function newSigningIdentity() {
  const generated = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicKey = await crypto.subtle.exportKey('jwk', generated.publicKey);
  const privateJwk = await crypto.subtle.exportKey('jwk', generated.privateKey);
  const privateKey = await crypto.subtle.importKey('jwk', privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return { publicKey, privateKey };
}

export async function createLocalProject(user, values) {
  const identity = await newSigningIdentity();
  const id = `local-${crypto.randomUUID()}`;
  const project = {
    id, name: String(values.name || 'Local project').trim().slice(0, 100), description: String(values.description || '').trim().slice(0, 500),
    color: values.color || '#38d8aa', default_view: values.default_view || 'folder',
    non_working_days_json: JSON.stringify(values.non_working_days || [0, 6]), holidays_json: JSON.stringify(values.holidays || []),
    status_options_json: JSON.stringify(values.status_options || { todo: ['To do'], in_progress: ['Doing'], done: ['Finished'] }),
    graded: values.graded ? 1 : 0, billing_enabled: values.billing_enabled ? 1 : 0,
    start_date: values.start_date || null, end_date: values.end_date || null,
    user_access_level: 'creator', user_default_view: null, local_only: true,
    created_at: new Date().toISOString()
  };
  const record = { key: storageKey(user.id, id), userId: user.id, project, folders: [], customFields: [], tasks: [], billing: { currency: 'USD', rates: [], expenses: [], billedTime: [] }, budgets: { project_budget: 0, folders: [] }, schedule: [], timesheets: [], ledger: [], sourceProofs: [], ...identity };
  await appendSignedState(record, user, 'create');
  await putLocalProject(record);
  return project;
}

export async function saveSignedLocalProject(record, actor, action = 'save') {
  await appendSignedState(record, actor, action);
  return putLocalProject(record);
}

export async function deleteLocalProject(userId, projectId) {
  await transact('readwrite', store => store.delete(storageKey(userId, projectId)));
}

export async function exportLocalProject(record) {
  const snapshot = snapshotOf(record);
  return {
    format: 'myplan-local-project-v1',
    exportedAt: new Date().toISOString(),
    projectId: record.project.id,
    publicKey: record.publicKey,
    snapshot,
    ledger: record.ledger,
    sourceProofs: record.sourceProofs || [],
    snapshotHash: await hash(snapshot)
  };
}

export async function verifyLocalProjectExport(bundle) {
  if (!bundle || bundle.format !== 'myplan-local-project-v1' || !bundle.snapshot?.project || !Array.isArray(bundle.ledger) || !bundle.ledger.length || bundle.ledger.length > 50000 || typeof bundle.snapshotHash !== 'string') throw new Error('Unsupported or invalid local project export.');
  async function verifyLedger(ledger, projectId, expectedStateHash, expectedPublicKey) {
  if (!Array.isArray(ledger) || !ledger.length || ledger.length > 50000 || typeof expectedStateHash !== 'string' || !expectedPublicKey) throw new Error('The signed project history is incomplete or too large.');
  let previousHash = '';
  let previousSequence = 0;
  let latest;
  for (const entry of ledger) {
    const { hash: storedHash, signature, signerPublicKey, ...payload } = entry || {};
    if (payload.version !== 1 || payload.sequence !== previousSequence + 1 || payload.previousHash !== previousHash
      || payload.projectId !== projectId || typeof payload.stateHash !== 'string' || typeof signature !== 'string' || !signerPublicKey
      || (expectedPublicKey && canonical(signerPublicKey) !== canonical(expectedPublicKey))) throw new Error('The signed project history has a missing, reordered, or mismatched signer record.');
    const entryHash = await hash({ ...payload, signature, signerPublicKey });
    if (entryHash !== storedHash) throw new Error('The signed project history was changed.');
    const key = await crypto.subtle.importKey('jwk', signerPublicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64(signature), new TextEncoder().encode(canonical(payload)));
    if (!valid) throw new Error('A project edit signature could not be verified.');
    previousHash = storedHash;
    previousSequence = payload.sequence;
    latest = payload;
  }
    if (expectedStateHash && latest.stateHash !== expectedStateHash) throw new Error('An imported signed history does not match its claimed state.');
    return latest;
  }
  if (bundle.snapshot.project.id !== bundle.projectId || !bundle.publicKey) throw new Error('The exported project identity is inconsistent.');
  const latest = await verifyLedger(bundle.ledger, bundle.projectId, bundle.snapshotHash, bundle.publicKey);
  if (await hash(bundle.snapshot) !== bundle.snapshotHash || latest.stateHash !== bundle.snapshotHash) throw new Error('The project data does not match the latest signed state.');
  if (!Array.isArray(bundle.snapshot.sourceProofs || []) || (bundle.snapshot.sourceProofs || []).length > 1000) throw new Error('The project export contains invalid source proof data.');
  for (const proof of bundle.snapshot.sourceProofs || []) {
    if (!proof?.projectId || !proof?.publicKey || !Array.isArray(proof.ledger)) throw new Error('The project export contains an incomplete source proof.');
    await verifyLedger(proof.ledger, proof.projectId, proof.snapshotHash, proof.publicKey);
  }
  return true;
}

export async function importLocalProjectCopy(user, bundle, projectId) {
  await verifyLocalProjectExport(bundle);
  const identity = await newSigningIdentity();
  const state = structuredClone(bundle.snapshot);
  state.project.id = projectId;
  state.project.local_only = true;
  state.project.user_access_level = 'creator';
  state.project.last_edited_by = user.id;
  state.project.last_edited_by_name = user.name || user.username;
  for (const collection of ['folders', 'customFields', 'tasks', 'timeEntries', 'schedule', 'timesheets']) {
    for (const item of state[collection] || []) item.project_id = projectId;
  }
  const record = { key: storageKey(user.id, projectId), userId: user.id, ...state, ledger: [], sourceProofs: [...(bundle.snapshot.sourceProofs || []), { projectId: bundle.projectId, publicKey: bundle.publicKey, ledger: bundle.ledger, snapshotHash: bundle.snapshotHash }], ...identity };
  await appendSignedState(record, user, 'import-copy');
  await putLocalProject(record);
  return record.project;
}

export async function mergeLocalProjectExport(record, user, bundle, decisions) {
  await verifyLocalProjectExport(bundle);
  const incoming = bundle.snapshot;
  // Imported rows keep their stable IDs so task/folder links survive, but their
  // project ownership must point at the local project receiving this merge.
  const importedRows = collection => (incoming[collection] || []).map(item => ({ ...structuredClone(item), project_id: record.project.id }));
  for (const kind of ['folders', 'tasks']) {
    const existing = new Map((record[kind] || []).map(item => [item.id, item]));
    for (const item of importedRows(kind)) {
      if (!existing.has(item.id)) { existing.set(item.id, item); continue; }
      if (decisions[`${kind}:${item.id}`] === 'import') existing.set(item.id, item);
    }
    record[kind] = [...existing.values()];
  }
  for (const field of importedRows('customFields')) if (!(record.customFields || []).some(item => item.id === field.id)) record.customFields.push(field);
  for (const entry of importedRows('timeEntries')) if (!(record.timeEntries || []).some(item => item.id === entry.id)) record.timeEntries.push(entry);
  for (const entry of importedRows('schedule')) if (!(record.schedule || []).some(item => item.id === entry.id)) record.schedule.push(entry);
  for (const entry of importedRows('timesheets')) if (!(record.timesheets || []).some(item => item.id === entry.id)) record.timesheets.push(entry);
  record.billing ||= { currency: 'USD', rates: [], expenses: [], billedTime: [] };
  record.billing.expenses ||= []; record.billing.rates ||= [];
  for (const collection of ['expenses', 'billedTime']) {
    record.billing[collection] ||= [];
    for (const item of incoming.billing?.[collection] || []) {
      if (!record.billing[collection].some(existing => existing.id === item.id)) record.billing[collection].push({ ...structuredClone(item), project_id: record.project.id });
    }
  }
  for (const rate of incoming.billing?.rates || []) if (!record.billing.rates.some(item => item.user_id === rate.user_id)) record.billing.rates.push(structuredClone(rate));
  record.budgets ||= structuredClone(incoming.budgets || { project_budget: 0, folders: [] });
  record.budgets.folders ||= [];
  for (const item of incoming.budgets?.folders || []) {
    if (!record.budgets.folders.some(existing => existing.folder_id === item.folder_id)) record.budgets.folders.push({ ...structuredClone(item), project_id: record.project.id });
  }
  record.sourceProofs ||= [];
  const sourceProofs = [...(incoming.sourceProofs || []), { projectId: bundle.projectId, publicKey: bundle.publicKey, ledger: bundle.ledger, snapshotHash: bundle.snapshotHash }];
  for (const proof of sourceProofs) {
    if (!record.sourceProofs.some(existing => existing.projectId === proof.projectId && existing.snapshotHash === proof.snapshotHash)) {
      record.sourceProofs.push(structuredClone(proof));
    }
  }
  await appendSignedState(record, user, `import-merge:${bundle.projectId}`);
  await putLocalProject(record);
  return record.project;
}
