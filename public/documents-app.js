const DB_NAME = 'myplan-local-documents-v1';
const DB_VERSION = 1;
const PBKDF2_ITERATIONS = 600000;
const IS_LOCAL_BETA = ['localhost', '127.0.0.1'].includes(location.hostname);
const SIGNALING_SERVERS = IS_LOCAL_BETA
  ? ['ws://127.0.0.1:4444']
  : ['wss://signaling.yjs.dev', 'wss://y-webrtc-eu.fly.dev', 'wss://y-webrtc-us.fly.dev'];
const LATEX_MACROS = {
  '\\RR': '\\mathbb{R}', '\\NN': '\\mathbb{N}', '\\ZZ': '\\mathbb{Z}', '\\QQ': '\\mathbb{Q}', '\\CC': '\\mathbb{C}',
  '\\abs': '\\left|#1\\right|', '\\norm': '\\left\\|#1\\right\\|', '\\set': '\\left\\{#1\\right\\}',
  '\\dv': '\\frac{\\mathrm{d}#1}{\\mathrm{d}#2}', '\\pdv': '\\frac{\\partial #1}{\\partial #2}',
  '\\ket': '|#1\\rangle', '\\bra': '\\langle #1|', '\\braket': '\\langle #1 \\middle| #2 \\rangle'
};
let Y;
let WebrtcProvider;
let MarkdownIt;
let texmath;
let katex;
let ml_kem768;
let md;
let documentRuntimePromise;
let collaborationRuntimePromise;
let mathStylesheetPromise;

const el = id => document.getElementById(id);
let db;
let databaseReadyPromise;
let vaultKey;
let guestSession = false;
let hasLocalVault = false;
let activeDoc;
let cachedDocs = new Map();
let unreadableDocCount = 0;
let ydoc;
let ytext;
const providers = new Map();
const peerDiagnosticsByRoom = new Map();
const peerDiagnosticTimers = new Map();
let sharedVersions;
let sharedBranches;
let sharedMeta;
let offlineRequests;
const pendingHostHandshakes = new Map();
const hostApprovalPrivateKeys = new Map();
const expectedHostApprovalKeys = new Map();
let isSessionHost = false;
let isCollaboratorSession = false;
let offlineCopyApproved = false;
let offlineCopySaved = false;
let activeRoom = null;
let hostSeen = false;
let hostPeerId = null;
let hostLossTimer = null;
let collaboratorSessionEnded = false;
let pendingOfflineMerge = null;
let pendingPeerInvite;
let saveTimer;
let renderTimer;
let isApplyingRemoteText = false;
let isApplyingVisualText = false;
let editorMode = 'document';
let offlineStorageAction = null;
let roomSynced = false;
let selectedBackupFile = null;

document.addEventListener('DOMContentLoaded', initialize);

async function initialize() {
  const vaultForm = el('vaultForm');
  vaultForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!db) return showVaultError('VAULT_STORAGE_LOADING: Local storage is still starting. Wait a moment and try again. If this continues, close other MyPlan tabs and reload.');
    handleVaultSubmit(event).catch(error => showVaultError(describeVaultError(error, 'start')));
  });
  // Keep the vault gate usable while IndexedDB initializes. A slow or blocked
  // database open must not leave Restore looking like a dead button.
  el('restoreBackupGate').addEventListener('click', chooseVaultBackup);
  el('vaultBackupFile').addEventListener('change', selectVaultBackup);
  el('restoreBackupForm').addEventListener('submit', event => restoreVaultBackup(event).catch(error => showBackupRestoreError(error.message)));
  el('closeRestoreBackup').addEventListener('click', () => el('restoreBackupDialog').close());
  el('restoreBackupDialog').addEventListener('close', () => { el('backupRestorePassword').value = ''; selectedBackupFile = null; });
  el('documentStatus').textContent = 'Preparing local storage…';
  try {
    assertVaultPlatform();
    databaseReadyPromise = openDatabase();
    db = await databaseReadyPromise;
    el('joinInviteAsGuest').addEventListener('click', startGuestInviteSession);
    el('lockVault').addEventListener('click', lockVault);
    el('newDocument').addEventListener('click', () => createDocument().catch(error => showLibraryNotice(`Could not create a document: ${error.message}`)));
    el('emptyNewDocument').addEventListener('click', () => createDocument().catch(error => showLibraryNotice(`Could not create a document: ${error.message}`)));
    el('emptyToggleLibrary').addEventListener('click', toggleLibrary);
    el('documentTitle').addEventListener('input', () => { if (!activeDoc) return; activeDoc.title = el('documentTitle').value; scheduleSave(); renderLibrary(); });
    el('markdownSource').addEventListener('input', updateMarkdown);
    el('visualEditor').addEventListener('input', handleVisualInput);
    el('visualEditor').addEventListener('paste', pastePlainText);
    el('visualEditor').addEventListener('dblclick', editMathToken);
    el('documentList').addEventListener('click', openDocumentFromList);
    el('saveCheckpoint').addEventListener('click', createCheckpoint);
    el('resolveMergeMarkers').addEventListener('click', resolveExistingMergeMarkers);
    el('deleteDocument').addEventListener('click', deleteDocument);
    el('versionList').addEventListener('click', handleVersionAction);
    el('branchSelect').addEventListener('change', switchBranch);
    el('createBranch').addEventListener('click', createBranch);
    el('mergeBranch').addEventListener('click', mergeBranch);
    el('exportMarkdown').addEventListener('click', exportMarkdown);
    el('importMarkdown').addEventListener('change', importMarkdown);
    el('downloadVaultBackup').addEventListener('click', downloadVaultBackup);
    el('restoreBackupLibrary').addEventListener('click', chooseVaultBackup);
    el('createInvite').addEventListener('click', createPeerInvite);
    el('copyInvite').addEventListener('click', () => copyCode(el('inviteInput')));
    el('copyInviteLink').addEventListener('click', () => copyCode(el('inviteLinkOutput')));
    el('answerInvite').addEventListener('click', answerPeerInvite);
    el('acceptReply').addEventListener('click', acceptPeerReply);
    el('copyReply').addEventListener('click', copyReplyCode);
    el('documentFormattingToolbar').addEventListener('mousedown', event => { if (event.target.closest('button')) event.preventDefault(); });
    el('documentFormattingToolbar').addEventListener('click', applyDocumentToolbar);
    document.addEventListener('selectionchange', updateToolbarState);
    el('visualEditor').addEventListener('keyup', updateToolbarState);
    el('visualEditor').addEventListener('mouseup', updateToolbarState);
    el('showDocumentView').addEventListener('click', () => setEditorMode('document'));
    el('showMarkdownSource').addEventListener('click', () => setEditorMode('source'));
    el('openCollaboration').addEventListener('click', showCollaborationDialog);
    el('closeCollaboration').addEventListener('click', () => el('collaborationDialog').close());
    el('collaborationDialog').addEventListener('click', event => { if (event.target === el('collaborationDialog')) el('collaborationDialog').close(); });
    el('toggleLibrary').addEventListener('click', toggleLibrary);
    el('libraryBackdrop').addEventListener('click', closeMobileLibrary);
    el('makeOfflineCopy').addEventListener('click', requestOfflineSave);
    el('mergeOfflineCopy').addEventListener('click', requestOfflineMerge);
    el('offlineStorageForm').addEventListener('submit', event => handleOfflineStorageSubmit(event).catch(error => showOfflineStorageError(error.message)));
    el('closeOfflineStorage').addEventListener('click', () => el('offlineStorageDialog').close());
    el('closeMergeOffline').addEventListener('click', () => el('mergeOfflineDialog').close());
    el('confirmMergeOffline').addEventListener('click', mergeOfflineDocument);
    el('applyOfflineMerge').addEventListener('click', applyOfflineMergeReview);
    el('mergeConflictList').addEventListener('click', handleMergeConflictChoice);
    el('closeMergeReview').addEventListener('click', () => el('mergeReviewDialog').close());
    el('closeVersionDiff').addEventListener('click', () => el('versionDiffDialog').close());
    el('joinInviteLink').addEventListener('click', joinFromInviteLink);
    el('requestOfflineCopy').addEventListener('click', requestOfflineCopyApproval);
    el('offlineCopyRequestList').addEventListener('click', handleOfflineCopyApproval);
    document.addEventListener('click', event => {
      const menu = document.querySelector('.document-more-menu');
      if (menu?.open && !menu.contains(event.target)) menu.open = false;
    });
    const inviteFromUrl = new URLSearchParams(location.search).get('invite');
    if (inviteFromUrl) {
      try {
        pendingPeerInvite = decodeCode(inviteFromUrl);
        if (![1, 2].includes(pendingPeerInvite.v) || !isRoomId(pendingPeerInvite.room)) throw new Error('Invalid invite');
        el('inviteInput').value = inviteFromUrl;
        history.replaceState(null, '', `${location.pathname}${location.hash}`);
      } catch {
        pendingPeerInvite = null;
        showVaultError('This collaboration link is invalid or incomplete. Ask the sender for a new invite link.');
      }
    }
    const vaultMeta = await getMeta('vault');
    hasLocalVault = Boolean(vaultMeta);
    el('vaultConfirmWrap').hidden = Boolean(vaultMeta);
    el('vaultPassword').autocomplete = vaultMeta ? 'current-password' : 'new-password';
    el('vaultSubmit').textContent = vaultMeta ? 'Unlock documents' : 'Create encrypted vault';
    el('vaultHeading').textContent = vaultMeta ? 'Unlock local documents' : 'Create a local document vault';
    el('vaultDescription').textContent = pendingPeerInvite
      ? 'This invitation can be joined as a temporary guest. No long-term encrypted storage is needed; only the document owner keeps the saved copy.'
      : vaultMeta
      ? 'Enter your vault passphrase to unlock documents stored only in this browser.'
      : 'Create an encrypted vault. Document content and titles are encrypted before they are saved on this device.';
    el('vaultForm').hidden = Boolean(pendingPeerInvite);
    el('joinInviteAsGuest').hidden = !pendingPeerInvite;
    el('guestSessionHint').hidden = !pendingPeerInvite;
    el('vaultPassphraseHint').hidden = Boolean(pendingPeerInvite);
    el('restoreBackupGate').hidden = Boolean(pendingPeerInvite);
  } catch (error) {
    el('documentStatus').textContent = 'Local storage unavailable';
    showVaultError(describeVaultError(error, 'start'));
  }
}

function assertVaultPlatform() {
  if (!globalThis.isSecureContext) throw new Error('SECURE_CONTEXT_REQUIRED: Open MyPlan over HTTPS. Browser encryption is disabled on this address.');
  if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) throw new Error('WEBCRYPTO_UNAVAILABLE: This browser does not provide the encryption functions the document vault needs. Try a current version of Chrome, Edge, Firefox, or Safari.');
  if (!globalThis.indexedDB) throw new Error('INDEXEDDB_UNAVAILABLE: This browser or privacy setting is blocking local document storage. Allow site storage or use a normal browser profile.');
}

function describeVaultError(error, action = 'unlock') {
  const name = error?.name || 'Error';
  if (name === 'NotAllowedError' || name === 'SecurityError') return `${name}: The browser blocked local encryption or storage. Open the secure HTTPS site and allow storage for it.`;
  if (name === 'QuotaExceededError') return 'STORAGE_FULL: The browser is out of space for local documents. Free space, then reload this page.';
  if (name === 'AbortError' || name === 'InvalidStateError') return `${name}: Browser storage could not finish. Close other MyPlan tabs and reload.`;
  if (name === 'OperationError' && action === 'unlock') return 'VAULT_DECRYPT_FAILED: The passphrase did not unlock this vault, or its encrypted check is damaged. Your saved data has not been changed. Try the passphrase used on this browser or restore a backup.';
  return `${action === 'start' ? 'VAULT_START_FAILED' : action === 'create' ? 'VAULT_SETUP_FAILED' : 'VAULT_UNLOCK_FAILED'}: ${error?.message || 'The browser could not complete this vault operation.'}`;
}

// Keep the vault gate lightweight; load the rich editor only when a document is opened.
async function ensureDocumentRuntime() {
  if (!documentRuntimePromise) {
    documentRuntimePromise = (async () => {
      const [yjs, markdown, mathPlugin, mathEngine] = await Promise.all([
        import('yjs'), import('markdown-it'), import('markdown-it-texmath'), import('katex')
      ]);
      Y = yjs;
      MarkdownIt = markdown.default;
      texmath = mathPlugin.default;
      katex = mathEngine.default;
      await import('katex/contrib/mhchem/mhchem.js');
      await ensureMathStylesheet();
      md = new MarkdownIt({ html: false, linkify: true, typographer: true }).use(texmath, {
        engine: katex,
        delimiters: ['dollars', 'brackets', 'beg_end'],
        katexOptions: { throwOnError: false, strict: 'ignore', trust: false, macros: LATEX_MACROS }
      });
      md.renderer.rules.image = (tokens, index) => {
        const token = tokens[index];
        const markdown = `![${token.content || ''}](${token.attrGet('src') || ''})`;
        return `<span class="local-image-notice" data-image-markdown="${escapeAttribute(markdown)}" contenteditable="false">Images are not fetched in the local preview.</span>`;
      };
      for (const rule of [...texmath.inlineRuleNames, ...texmath.blockRuleNames]) {
        md.renderer.rules[rule] = (tokens, index) => {
          const token = tokens[index];
          const block = texmath.blockRuleNames.includes(rule);
          const tag = block ? 'div' : 'span';
          const rendered = texmath.render(token.content, block, { throwOnError: false, strict: 'ignore', trust: false, macros: LATEX_MACROS });
          return `<${tag} class="math-token${block ? ' math-block' : ''}" data-math-tex="${escapeAttribute(token.content)}" data-math-display="${block ? 'block' : 'inline'}" contenteditable="false">${rendered}</${tag}>`;
        };
      }
    })().catch(error => { documentRuntimePromise = null; throw error; });
  }
  return documentRuntimePromise;
}

function ensureMathStylesheet() {
  if (!mathStylesheetPromise) {
    mathStylesheetPromise = new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = new URL('/documents-math.css', location.origin).toString();
      link.dataset.documentsMathStyles = 'true';
      link.onload = resolve;
      link.onerror = () => { link.remove(); mathStylesheetPromise = null; reject(new Error('Could not load math fonts and styles. Check the documents-math.css asset.')); };
      document.head.append(link);
    });
  }
  return mathStylesheetPromise;
}

// Peer-to-peer networking and post-quantum invite code are only needed when sharing.
async function ensureCollaborationRuntime() {
  await ensureDocumentRuntime();
  if (!collaborationRuntimePromise) {
    collaborationRuntimePromise = Promise.all([import('y-webrtc'), import('@noble/post-quantum/ml-kem.js')])
      .then(([webrtc, kem]) => { WebrtcProvider = webrtc.WebrtcProvider; ml_kem768 = kem.ml_kem768; })
      .catch(error => { collaborationRuntimePromise = null; throw error; });
  }
  return collaborationRuntimePromise;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains('documents')) database.createObjectStore('documents', { keyPath: 'id' });
      if (!database.objectStoreNames.contains('meta')) database.createObjectStore('meta', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onblocked = () => reject(new Error('INDEXEDDB_BLOCKED: Close other MyPlan tabs, then reload this page.'));
    request.onerror = () => reject(request.error || new Error('IndexedDB is unavailable.'));
  });
}

function storeRequest(storeName, mode, action) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const request = action(transaction.objectStore(storeName));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Local storage operation failed.'));
    transaction.onabort = () => reject(transaction.error || new Error('Local storage transaction failed.'));
  });
}
const getMeta = key => storeRequest('meta', 'readonly', store => store.get(key));
const putMeta = value => storeRequest('meta', 'readwrite', store => store.put(value));
const getStoredDocument = id => storeRequest('documents', 'readonly', store => store.get(id));
const putStoredDocument = value => storeRequest('documents', 'readwrite', store => store.put(value));
const getAllStoredDocuments = () => storeRequest('documents', 'readonly', store => store.getAll());

async function deriveVaultKey(passphrase, salt) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptPayload(value, id) {
  return encryptPayloadWithKey(value, id, vaultKey);
}

async function encryptPayloadWithKey(value, id, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(id) }, key, plaintext);
  return { iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(ciphertext)) };
}

async function decryptPayload(record) {
  return decryptPayloadWithKey(record, vaultKey);
}

async function decryptPayloadWithKey(record, key) {
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(record.iv), additionalData: new TextEncoder().encode(record.id) }, key, fromBase64(record.ciphertext));
  return JSON.parse(new TextDecoder().decode(plaintext));
}

async function handleVaultSubmit(event) {
  event.preventDefault();
  const submit = el('vaultSubmit');
  const originalLabel = submit.textContent;
  submit.disabled = true;
  submit.textContent = hasLocalVault ? 'Unlocking…' : 'Setting up encrypted vault…';
  const error = el('vaultError');
  error.hidden = true;
  try {
    assertVaultPlatform();
    const passphrase = el('vaultPassword').value;
    const existing = await getMeta('vault');
    if (!existing) {
      if (!passphrase) return showVaultError('Enter a passphrase to protect this vault.');
      if (passphrase !== el('vaultPasswordConfirm').value) return showVaultError('The passphrases do not match.');
      try {
        const salt = crypto.getRandomValues(new Uint8Array(16));
        vaultKey = await deriveVaultKey(passphrase, salt);
        const marker = await encryptPayload({ check: 'myplan-local-document-vault-v1' }, 'vault-check');
        await putMeta({ key: 'vault', salt: toBase64(salt), ...marker });
        hasLocalVault = true;
      } catch (error) {
        vaultKey = null;
        return showVaultError(describeVaultError(error, 'create'));
      }
    } else {
      try {
      vaultKey = await deriveVaultKey(passphrase, fromBase64(existing.salt));
      const check = await decryptPayload({ id: 'vault-check', iv: existing.iv, ciphertext: existing.ciphertext });
      if (check.check !== 'myplan-local-document-vault-v1') throw new Error('Incorrect passphrase.');
      } catch (error) {
        vaultKey = null;
        return showVaultError(describeVaultError(error, 'unlock'));
      }
    }
    el('vaultPassword').value = '';
    el('vaultPasswordConfirm').value = '';
    el('vaultGate').hidden = true;
    el('documentsApp').hidden = false;
    el('documentStatus').textContent = 'Encrypted local vault unlocked';
    el('storageBadge').textContent = 'Saved on this device';
    el('lockVault').hidden = false;
    el('vaultBackupActions').hidden = false;
    await refreshLibrary();
    if (pendingPeerInvite) {
      await answerPeerInvite();
      showCollaborationDialog();
    }
  } catch (error) {
    showVaultError(describeVaultError(error, hasLocalVault ? 'unlock' : 'create'));
  } finally {
    submit.disabled = false;
    submit.textContent = hasLocalVault ? 'Unlock documents' : originalLabel;
  }
}

async function startGuestInviteSession() {
  if (!pendingPeerInvite) return;
  guestSession = true;
  vaultKey = null;
  el('vaultGate').hidden = true;
  el('documentsApp').hidden = false;
  el('lockVault').hidden = false;
  el('lockVault').textContent = 'Leave session';
  el('vaultBackupActions').hidden = true;
  el('documentStatus').textContent = 'Temporary guest session · not saved on this device';
  el('storageBadge').textContent = 'Temporary guest session';
  await answerPeerInvite();
  showCollaborationDialog();
}

async function lockVault() {
  if (activeDoc) await saveDocument();
  await stopCollaboration();
  if (ydoc) ydoc.destroy();
  ydoc = null; ytext = null; sharedVersions = null; sharedBranches = null; sharedMeta = null;
  activeDoc = null; cachedDocs.clear(); vaultKey = null; guestSession = false;
  isSessionHost = false; isCollaboratorSession = false; offlineCopyApproved = false; offlineCopySaved = false; activeRoom = null; hostSeen = false; hostPeerId = null; collaboratorSessionEnded = false;
  el('documentsApp').hidden = true; el('vaultGate').hidden = false;
  el('lockVault').hidden = true; el('lockVault').textContent = 'Lock vault'; el('documentStatus').textContent = 'Locked';
  el('vaultBackupActions').hidden = true;
  el('vaultForm').hidden = false; el('joinInviteAsGuest').hidden = true; el('guestSessionHint').hidden = true; el('vaultPassphraseHint').hidden = false;
  el('restoreBackupGate').hidden = false;
  el('vaultHeading').textContent = hasLocalVault ? 'Unlock local documents' : 'Create a local document vault';
  el('vaultSubmit').textContent = hasLocalVault ? 'Unlock documents' : 'Create encrypted vault';
  el('vaultDescription').textContent = hasLocalVault
    ? 'Enter your vault passphrase to unlock documents stored only in this browser.'
    : 'Create an encrypted vault. Document content and titles are encrypted before they are saved on this device.';
  el('vaultConfirmWrap').hidden = hasLocalVault;
  el('vaultPassword').autocomplete = hasLocalVault ? 'current-password' : 'new-password';
  el('activeDocument').hidden = true; el('emptyDocumentState').hidden = false;
  el('sessionClosedState').hidden = true; el('sessionConnectionNotice').hidden = true;
  el('vaultPassword').value = ''; el('vaultPasswordConfirm').value = '';
}

function showVaultError(message) { const error = el('vaultError'); error.textContent = message; error.hidden = false; }

async function refreshLibrary() {
  cachedDocs.clear();
  unreadableDocCount = 0;
  const records = await getAllStoredDocuments();
  for (const record of records) {
    try { cachedDocs.set(record.id, await decryptPayload(record)); }
    catch { unreadableDocCount++; /* Keep unreadable ciphertext untouched so a later unlock can recover it. */ }
  }
  renderLibrary();
}

function renderLibrary() {
  const list = el('documentList');
  list.replaceChildren();
  el('libraryEmptyState').hidden = cachedDocs.size > 0 || unreadableDocCount > 0;
  el('libraryNotice').hidden = unreadableDocCount === 0;
  if (unreadableDocCount) {
    showLibraryNotice(`${unreadableDocCount} saved document${unreadableDocCount === 1 ? ' could' : 's could'} not be decrypted. They were left untouched. Confirm this is the browser profile and vault passphrase where they were created.`);
  }
  [...cachedDocs.entries()].sort(([, a], [, b]) => (b.updatedAt || 0) - (a.updatedAt || 0)).forEach(([id, doc]) => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = `document-list-item${activeDoc?.id === id ? ' active' : ''}`;
    button.dataset.documentId = id;
    const title = document.createElement('strong'); title.textContent = doc.title || 'Untitled document';
    const updated = document.createElement('small'); updated.textContent = new Date(doc.updatedAt || Date.now()).toLocaleString();
    button.append(title, updated); list.append(button);
  });
}

function showLibraryNotice(message) {
  const notice = el('libraryNotice');
  notice.textContent = message;
  notice.hidden = false;
}

function showCollaborationDialog() {
  const dialog = el('collaborationDialog');
  if (dialog && !dialog.open) dialog.showModal();
}

function toggleLibrary() {
  if (matchMedia('(max-width: 680px)').matches) {
    const open = !el('documentsApp').classList.contains('mobile-library-open');
    el('documentsApp').classList.toggle('mobile-library-open', open);
    el('libraryBackdrop').hidden = !open;
    el('toggleLibrary').setAttribute('aria-expanded', String(open));
    const icon = el('toggleLibrary').querySelector('span');
    if (icon) icon.textContent = open ? '×' : '☰';
    el('toggleLibrary').setAttribute('aria-label', open ? 'Close document list' : 'Open document list');
    el('toggleLibrary').title = open ? 'Close document list' : 'Open document list';
    return;
  }
  const expanded = !el('documentsApp').classList.contains('focus-mode');
  el('documentsApp').classList.toggle('focus-mode', expanded);
  const icon = el('toggleLibrary').querySelector('span');
  if (icon) icon.textContent = expanded ? '☷' : '⛶';
  el('toggleLibrary').setAttribute('aria-expanded', String(!expanded));
  el('toggleLibrary').setAttribute('aria-label', expanded ? 'Show document list' : 'Expand workspace');
  el('toggleLibrary').title = expanded ? 'Show document list' : 'Expand workspace';
}

function closeMobileLibrary() {
  if (!el('documentsApp')) return;
  if (!matchMedia('(max-width: 680px)').matches) return;
  el('documentsApp').classList.remove('mobile-library-open');
  el('libraryBackdrop').hidden = true;
  if (el('toggleLibrary')) {
    el('toggleLibrary').setAttribute('aria-expanded', 'false');
    const icon = el('toggleLibrary').querySelector('span');
    if (icon) icon.textContent = '☰';
    el('toggleLibrary').setAttribute('aria-label', 'Open document list');
    el('toggleLibrary').title = 'Open document list';
  }
}

async function requestOfflineSave() {
  if (!activeDoc || !isCollaboratorSession || !offlineCopyApproved) return;
  if (!roomSynced) return updatePeerStatus('SYNC-WAIT: Wait for the shared document to synchronize before saving an offline copy.');
  if (vaultKey) return persistOfflineCopy();
  offlineStorageAction = 'save';
  configureOfflineStorageDialog();
  el('offlineStorageDialog').showModal();
}

async function requestOfflineMerge() {
  if (!activeDoc) return;
  if (!vaultKey) {
    offlineStorageAction = 'merge';
    configureOfflineStorageDialog();
    el('offlineStorageDialog').showModal();
    return;
  }
  await showOfflineMergeChoices();
}

function configureOfflineStorageDialog() {
  const existing = hasLocalVault;
  el('offlineStorageTitle').textContent = offlineStorageAction === 'save' ? 'Save an offline copy' : 'Unlock your offline copy';
  el('offlineStorageDescription').textContent = existing
    ? 'Unlock the encrypted vault on this device to continue.'
    : 'Create a local encrypted vault for this browser. This is only needed to keep an offline copy.';
  el('offlineVaultConfirmWrap').hidden = existing;
  el('offlineVaultPassword').autocomplete = existing ? 'current-password' : 'new-password';
  el('offlineVaultPassword').value = '';
  el('offlineVaultPasswordConfirm').value = '';
  el('offlineVaultSubmit').textContent = existing ? 'Unlock local vault' : 'Create local vault';
  el('offlineStorageError').hidden = true;
}

async function handleOfflineStorageSubmit(event) {
  event.preventDefault();
  const passphrase = el('offlineVaultPassword').value;
  const existing = await getMeta('vault');
  if (existing) {
    try {
      vaultKey = await deriveVaultKey(passphrase, fromBase64(existing.salt));
      const check = await decryptPayload({ id: 'vault-check', iv: existing.iv, ciphertext: existing.ciphertext });
      if (check.check !== 'myplan-local-document-vault-v1') throw new Error('Incorrect passphrase');
    } catch { vaultKey = null; return showOfflineStorageError('Could not unlock the local vault. Check the passphrase and try again.'); }
    hasLocalVault = true;
  } else {
    if (!passphrase) return showOfflineStorageError('Enter a passphrase to protect this local copy.');
    if (passphrase !== el('offlineVaultPasswordConfirm').value) return showOfflineStorageError('The passphrases do not match.');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    vaultKey = await deriveVaultKey(passphrase, salt);
    const marker = await encryptPayload({ check: 'myplan-local-document-vault-v1' }, 'vault-check');
    await putMeta({ key: 'vault', salt: toBase64(salt), ...marker });
    hasLocalVault = true;
  }
  el('offlineStorageDialog').close();
  el('lockVault').hidden = false;
  el('lockVault').textContent = 'Lock vault';
  el('documentStatus').textContent = 'Encrypted local vault unlocked';
  el('storageBadge').textContent = 'Local vault unlocked';
  if (offlineStorageAction === 'save') await persistOfflineCopy();
  else await showOfflineMergeChoices();
  offlineStorageAction = null;
}

function showOfflineStorageError(message) {
  el('offlineStorageError').textContent = message;
  el('offlineStorageError').hidden = false;
}

async function persistOfflineCopy() {
  if (!activeDoc || !vaultKey || !offlineCopyApproved) return;
  if (!Object.hasOwn(activeDoc, 'forkBaseMarkdown')) activeDoc.forkBaseMarkdown = '';
  guestSession = false;
  offlineCopySaved = true;
  activeDoc.offlineCopyApproved = true;
  activeDoc.offlineCopySaved = true;
  try { await saveDocument(); }
  catch (error) {
    offlineCopySaved = false;
    activeDoc.offlineCopySaved = false;
    throw error;
  }
  el('makeOfflineCopy').hidden = true;
  el('saveState').textContent = 'Offline copy saved in your encrypted vault';
  el('offlineCopyApprovalStatus').textContent = 'Approved offline copy saved on this device.';
  el('documentStatus').textContent = 'Encrypted local vault unlocked';
  el('storageBadge').textContent = 'Encrypted offline copy';
}

function requestOfflineCopyApproval() {
  if (!isCollaboratorSession || !roomSynced || !offlineRequests || !activeRoom) return;
  const requestKey = `${activeRoom}:${ydoc.clientID}`;
  const previous = offlineRequests.get(requestKey);
  const request = { room: activeRoom, clientId: ydoc.clientID, requestId: crypto.randomUUID(), status: 'requested', requestedAt: Date.now() };
  if (previous?.status === 'requested') return;
  offlineRequests.set(requestKey, request);
  el('offlineCopyApprovalStatus').textContent = 'Request sent. The document owner must approve it while connected.';
  el('requestOfflineCopy').disabled = true;
}

function renderOfflineCopyRequests() {
  if (!offlineRequests || !ydoc) return;
  renderCollaborationRoleControls();
  el('guestOfflineControls').hidden = !isCollaboratorSession;
  el('hostOfflineControls').hidden = !isSessionHost;
  if (isCollaboratorSession && activeRoom) {
    const request = offlineRequests.get(`${activeRoom}:${ydoc.clientID}`);
    if (request?.status === 'approved') {
      offlineCopyApproved = false;
      el('offlineCopyApprovalStatus').textContent = 'Verifying the document owner’s approval…';
      verifyOfflineCopyApproval(request).then(verified => {
        if (!isCollaboratorSession || activeRoom !== request.room || !ydoc || !offlineRequests) return;
        const latestRequest = offlineRequests.get(`${activeRoom}:${ydoc.clientID}`);
        if (latestRequest?.requestId !== request.requestId || latestRequest?.status !== 'approved') return;
        if (!verified) {
          offlineCopyApproved = false;
          el('offlineCopyApprovalStatus').textContent = 'This approval could not be verified. Ask the owner to approve again using a new invite.';
          el('requestOfflineCopy').hidden = false;
          el('requestOfflineCopy').disabled = !roomSynced;
          return;
        }
        offlineCopyApproved = true;
        if (activeDoc) activeDoc.offlineCopyApproved = true;
        el('offlineCopyApprovalStatus').textContent = offlineCopySaved
          ? 'Owner approval verified. Offline copy saved on this device.'
          : 'Owner approval verified. Save the local copy below before the connection ends.';
        el('requestOfflineCopy').hidden = true;
        el('makeOfflineCopy').hidden = offlineCopySaved;
        el('makeOfflineCopy').disabled = !roomSynced;
        el('exportMarkdown').hidden = false;
        if (vaultKey && !offlineCopySaved) persistOfflineCopy().catch(error => { el('offlineCopyApprovalStatus').textContent = `Approved, but saving failed: ${error.message}`; });
      }).catch(() => {
        offlineCopyApproved = false;
        el('offlineCopyApprovalStatus').textContent = 'Could not verify the owner approval. Reconnect and request approval again.';
      });
    } else if (request?.status === 'denied') {
      offlineCopyApproved = false;
      el('offlineCopyApprovalStatus').textContent = 'The document owner declined this request. You can request again later.';
      el('requestOfflineCopy').hidden = false;
      el('requestOfflineCopy').disabled = !roomSynced;
    } else if (request?.status === 'requested') {
      el('offlineCopyApprovalStatus').textContent = 'Request sent. Waiting for the document owner to approve.';
      el('requestOfflineCopy').hidden = false;
      el('requestOfflineCopy').disabled = true;
    } else {
      el('offlineCopyApprovalStatus').textContent = 'The document owner must approve before you can save an offline copy.';
      el('requestOfflineCopy').hidden = false;
      el('requestOfflineCopy').disabled = !roomSynced;
    }
  }
  const list = el('offlineCopyRequestList');
  if (!list) return;
  const requests = [...offlineRequests.entries()].filter(([, request]) => request.status === 'requested');
  list.replaceChildren();
  if (!requests.length) { list.textContent = 'No pending requests.'; return; }
  for (const [key, request] of requests) {
    const row = document.createElement('div'); row.className = 'offline-copy-request';
    const label = document.createElement('span'); label.textContent = `Collaborator ${String(request.clientId).slice(-6)} requested an offline copy`;
    const actions = document.createElement('div'); actions.className = 'offline-copy-request-actions';
    const approve = document.createElement('button'); approve.type = 'button'; approve.className = 'btn-primary'; approve.textContent = 'Approve'; approve.dataset.offlineApproval = 'approve'; approve.dataset.requestKey = key;
    const deny = document.createElement('button'); deny.type = 'button'; deny.className = 'btn-secondary'; deny.textContent = 'Decline'; deny.dataset.offlineApproval = 'deny'; deny.dataset.requestKey = key;
    actions.append(approve, deny); row.append(label, actions); list.append(row);
  }
  if (isSessionHost && requests.length) showCollaborationDialog();
}

function renderCollaborationRoleControls() {
  const collaborator = isCollaboratorSession;
  const host = isSessionHost;
  el('vaultBackupActions').hidden = !vaultKey || guestSession || collaborator;
  el('createInvite').hidden = collaborator;
  el('inviteLinkOutput').closest('label').hidden = collaborator;
  el('copyInviteLink').hidden = collaborator;
  el('joinInviteLinkLabel').hidden = collaborator;
  el('joinInviteLink').hidden = collaborator;
  document.querySelector('.manual-invite').hidden = collaborator;
  el('replyInput').closest('label').hidden = collaborator;
  el('acceptReply').hidden = collaborator;
  el('replyOutput').closest('label').hidden = host;
  el('copyReply').hidden = host;
  el('exportMarkdown').hidden = collaborator && !offlineCopyApproved;
  el('deleteDocument').hidden = collaborator;
}

async function verifyOfflineCopyApproval(request) {
  const publicJwk = expectedHostApprovalKeys.get(request.room);
  if (!publicJwk || typeof request.signature !== 'string' || !request.requestId || !request.clientId) return false;
  const publicKey = await crypto.subtle.importKey('jwk', publicJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const signedMessage = new TextEncoder().encode(`myplan-offline-copy-approval-v1|${request.room}|${request.clientId}|${request.requestId}`);
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, fromBase64(request.signature), signedMessage);
}

async function handleOfflineCopyApproval(event) {
  const button = event.target.closest('[data-offline-approval]');
  if (!button || !isSessionHost || !offlineRequests) return;
  const request = offlineRequests.get(button.dataset.requestKey);
  if (!request || request.status !== 'requested') return;
  const approved = button.dataset.offlineApproval === 'approve';
  const decision = { ...request, status: approved ? 'approved' : 'denied', decidedAt: Date.now() };
  if (approved) {
    const approvalPrivateKey = hostApprovalPrivateKeys.get(request.room);
    if (!approvalPrivateKey) return updatePeerStatus('This invite cannot sign approval. Create a fresh invite for the collaborator.');
    const signedMessage = new TextEncoder().encode(`myplan-offline-copy-approval-v1|${request.room}|${request.clientId}|${request.requestId}`);
    try { decision.signature = toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, approvalPrivateKey, signedMessage))); }
    catch (error) { return updatePeerStatus(`Could not sign the approval: ${error.message}`); }
  }
  offlineRequests.set(button.dataset.requestKey, decision);
  if (approved) updatePeerStatus('Offline copy approved and signed for this collaborator.');
}

async function showOfflineMergeChoices() {
  await refreshLibrary();
  const choices = [...cachedDocs.entries()].filter(([id, doc]) => id !== activeDoc?.id && typeof doc.forkBaseMarkdown === 'string');
  const select = el('localMergeSelect');
  select.replaceChildren(...choices.map(([id, doc]) => new Option(doc.title || 'Offline copy', id)));
  el('mergeOfflineNotice').textContent = choices.length
    ? 'The selected copy is merged against the shared version it was originally copied from.'
    : 'No saved offline copies with a merge base were found in this vault.';
  el('confirmMergeOffline').disabled = !choices.length;
  el('mergeOfflineDialog').showModal();
}

async function mergeOfflineDocument() {
  const local = cachedDocs.get(el('localMergeSelect').value);
  if (!local || !activeDoc) return;
  const shared = el('markdownSource').value;
  const base = local.forkBaseMarkdown || '';
  const offline = local.markdown || '';
  const merged = mergeThreeWayText(base, shared, offline);
  el('mergeOfflineDialog').close();
  pendingOfflineMerge = {
    title: local.title || 'Offline copy',
    current: shared,
    base,
    offline,
    note: `Merge offline copy: ${local.title || 'Untitled document'}`,
    segments: splitMergeConflictMarkers(merged)
  };
  renderOfflineMergeReview();
  el('mergeReviewDialog').showModal();
}

function splitMergeConflictMarkers(markdown) {
  const marker = /(^|\n)<<<<<<< [^\n]*\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>> [^\n]*(?=\n|$)/g;
  const segments = [];
  let cursor = 0, match;
  while ((match = marker.exec(markdown))) {
    const contentStart = match.index + match[1].length;
    if (contentStart > cursor) segments.push({ type: 'text', value: markdown.slice(cursor, contentStart) });
    segments.push({ type: 'conflict', current: match[2], offline: match[3], resolution: null });
    cursor = marker.lastIndex;
  }
  if (cursor < markdown.length || !segments.length) segments.push({ type: 'text', value: markdown.slice(cursor) });
  return segments;
}

function renderOfflineMergeReview() {
  if (!pendingOfflineMerge) return;
  const conflicts = pendingOfflineMerge.segments.filter(segment => segment.type === 'conflict');
  el('mergeReviewSummary').textContent = conflicts.length
    ? `${conflicts.length} overlapping edit${conflicts.length === 1 ? '' : 's'} in “${pendingOfflineMerge.title}”. Choose a version, keep both, or edit the combined text for each one.`
    : `No overlapping edits in “${pendingOfflineMerge.title}”. Review the diff, then apply the merge.`;
  const list = el('mergeConflictList');
  list.replaceChildren();
  conflicts.forEach((conflict, index) => {
    const card = document.createElement('section'); card.className = 'merge-conflict';
    const heading = document.createElement('h3'); heading.textContent = `Conflict ${index + 1}`;
    const versions = document.createElement('div'); versions.className = 'merge-conflict-versions';
    for (const [label, value] of [['Current shared document', conflict.current], ['Offline copy', conflict.offline]]) {
      const panel = document.createElement('div'); panel.className = 'merge-conflict-version';
      const title = document.createElement('h4'); title.textContent = label;
      const text = document.createElement('pre'); text.textContent = value || '(empty)';
      panel.append(title, text); versions.append(panel);
    }
    const actions = document.createElement('div'); actions.className = 'merge-conflict-actions';
    for (const [choice, label] of [['current', 'Keep current'], ['offline', 'Keep offline'], ['both', 'Keep both']]) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'btn-secondary'; button.dataset.conflictChoice = choice; button.dataset.conflictIndex = String(index); button.textContent = label;
      actions.append(button);
    }
    const edit = document.createElement('details'); edit.className = 'merge-conflict-edit';
    const editTitle = document.createElement('summary'); editTitle.textContent = 'Edit combined text';
    const textarea = document.createElement('textarea'); textarea.className = 'merge-conflict-resolution'; textarea.dataset.conflictText = String(index); textarea.value = [conflict.current, conflict.offline].filter(Boolean).join('\n\n');
    const useEdit = document.createElement('button'); useEdit.type = 'button'; useEdit.className = 'btn-secondary'; useEdit.dataset.conflictChoice = 'edited'; useEdit.dataset.conflictIndex = String(index); useEdit.textContent = 'Use edited text';
    edit.append(editTitle, textarea, useEdit);
    const state = document.createElement('p'); state.className = 'merge-conflict-state'; state.dataset.conflictState = String(index); state.textContent = 'Choose how to resolve this overlap.';
    card.append(heading, versions, actions, edit, state); list.append(card);
  });
  refreshOfflineMergePreview();
}

function handleMergeConflictChoice(event) {
  const button = event.target.closest('[data-conflict-choice]');
  if (!button || !pendingOfflineMerge) return;
  const conflicts = pendingOfflineMerge.segments.filter(segment => segment.type === 'conflict');
  const conflict = conflicts[Number(button.dataset.conflictIndex)];
  if (!conflict) return;
  const choice = button.dataset.conflictChoice;
  if (choice === 'current') conflict.resolution = conflict.current;
  else if (choice === 'offline') conflict.resolution = conflict.offline;
  else if (choice === 'both') conflict.resolution = [conflict.current, conflict.offline].filter(Boolean).join('\n\n');
  else conflict.resolution = el('mergeConflictList').querySelector(`[data-conflict-text="${button.dataset.conflictIndex}"]`).value;
  for (const option of el('mergeConflictList').querySelectorAll(`[data-conflict-index="${button.dataset.conflictIndex}"]`)) {
    option.setAttribute('aria-pressed', String(option === button));
  }
  const state = el('mergeConflictList').querySelector(`[data-conflict-state="${button.dataset.conflictIndex}"]`);
  state.textContent = choice === 'edited' ? 'Custom combined text selected.' : `${button.textContent} selected.`;
  refreshOfflineMergePreview();
}

function composeOfflineMerge() {
  return pendingOfflineMerge?.segments.map(segment => segment.type === 'text' ? segment.value : segment.resolution ?? segment.current).join('') || '';
}

function refreshOfflineMergePreview() {
  const conflicts = pendingOfflineMerge?.segments.filter(segment => segment.type === 'conflict') || [];
  const unresolved = conflicts.filter(conflict => conflict.resolution === null).length;
  el('applyOfflineMerge').disabled = unresolved > 0;
  if (unresolved) {
    el('mergeReviewDiff').textContent = `${unresolved} conflict${unresolved === 1 ? '' : 's'} still need a choice.`;
    return;
  }
  renderDiffView(el('mergeReviewDiff'), pendingOfflineMerge.current, composeOfflineMerge());
}

async function applyOfflineMergeReview() {
  if (!pendingOfflineMerge || el('applyOfflineMerge').disabled) return;
  const liveCurrent = el('markdownSource').value;
  if (liveCurrent !== pendingOfflineMerge.current) {
    pendingOfflineMerge.current = liveCurrent;
    pendingOfflineMerge.segments = splitMergeConflictMarkers(mergeThreeWayText(pendingOfflineMerge.base, liveCurrent, pendingOfflineMerge.offline));
    renderOfflineMergeReview();
    el('mergeReviewSummary').textContent = 'The shared document changed while you were reviewing. The merge was refreshed; check the conflicts again.';
    return;
  }
  const merged = composeOfflineMerge();
  el('markdownSource').value = merged;
  updateMarkdown();
  el('versionNote').value = pendingOfflineMerge.note || `Merge offline copy: ${pendingOfflineMerge.title}`;
  await createCheckpoint();
  el('mergeReviewDialog').close();
  el('saveState').textContent = 'Offline copy merged';
  pendingOfflineMerge = null;
}

function resolveExistingMergeMarkers() {
  if (!activeDoc) return;
  const current = el('markdownSource').value;
  const segments = splitMergeConflictMarkers(current);
  if (!segments.some(segment => segment.type === 'conflict')) return;
  pendingOfflineMerge = { title: activeDoc.title || 'Current document', current, base: current, offline: current, note: 'Resolve existing merge conflicts', segments };
  renderOfflineMergeReview();
  el('mergeReviewDialog').showModal();
}

async function createDocument() {
  if (activeDoc) await saveDocument();
  await stopCollaboration();
  isSessionHost = false; isCollaboratorSession = false; offlineCopyApproved = false; offlineCopySaved = false; activeRoom = null; collaboratorSessionEnded = false;
  const id = crypto.randomUUID();
  activeDoc = { id, title: 'Untitled document', markdown: '', updatedAt: Date.now(), versions: [] };
  normalizeBranches(activeDoc);
  cachedDocs.set(id, activeDoc);
  await attachEditor();
  closeMobileLibrary();
  if (guestSession) el('saveState').textContent = 'Temporary session · not saved on this device';
  await saveDocument();
}

async function openDocumentFromList(event) {
  const button = event.target.closest('[data-document-id]');
  if (!button) return;
  try {
    await stopCollaboration();
    isSessionHost = false; isCollaboratorSession = false; offlineCopyApproved = false; offlineCopySaved = false; activeRoom = null; collaboratorSessionEnded = false;
    const record = await getStoredDocument(button.dataset.documentId);
    if (!record) return;
    activeDoc = await decryptPayload(record);
    activeDoc.id = record.id; activeDoc.updatedAt = record.updatedAt;
    normalizeBranches(activeDoc);
    cachedDocs.set(record.id, activeDoc);
    await attachEditor();
    closeMobileLibrary();
    renderLibrary();
  } catch (error) { alert(`Could not open this document: ${error.message}`); }
}

async function attachEditor() {
  await ensureDocumentRuntime();
  el('emptyDocumentState').hidden = true;
  el('activeDocument').hidden = false;
  el('documentTitle').value = activeDoc.title || '';
  el('guestOfflineControls').hidden = !isCollaboratorSession;
  el('hostOfflineControls').hidden = !isSessionHost;
  el('makeOfflineCopy').hidden = !isCollaboratorSession || !offlineCopyApproved || offlineCopySaved;
  el('makeOfflineCopy').disabled = !roomSynced;
  el('requestOfflineCopy').disabled = isCollaboratorSession && !roomSynced;
  el('exportMarkdown').hidden = isCollaboratorSession && !offlineCopyApproved;
  el('deleteDocument').hidden = isCollaboratorSession;
  renderCollaborationRoleControls();
  el('sessionClosedState').hidden = true;
  el('sessionConnectionNotice').hidden = true;
  const source = el('markdownSource');
  source.value = activeDoc.markdown || '';
  renderVisualEditor();
  setEditorMode('document');
  if (ydoc) ydoc.destroy();
  ydoc = new Y.Doc();
  ytext = ydoc.getText('markdown');
  sharedVersions = ydoc.getArray('document-versions');
  sharedBranches = ydoc.getMap('document-branches');
  sharedMeta = ydoc.getMap('document-meta');
  offlineRequests = ydoc.getMap('offline-copy-requests');
  normalizeBranches(activeDoc);
  if (!sharedVersions.length && activeDoc.versions.length) sharedVersions.insert(0, activeDoc.versions);
  if (!sharedBranches.size) Object.entries(activeDoc.branches).forEach(([name, commitId]) => sharedBranches.set(name, commitId));
  if (!sharedMeta.has('title')) sharedMeta.set('title', activeDoc.title || 'Untitled document');
  if (source.value) ytext.insert(0, source.value);
  ytext.observe(() => {
    const next = ytext.toString();
    if (el('markdownSource').value !== next) {
      isApplyingRemoteText = true;
      el('markdownSource').value = next;
      isApplyingRemoteText = false;
      activeDoc.markdown = next;
      if (!isApplyingVisualText) {
        const caret = document.activeElement === el('visualEditor') ? getVisualCaretOffset() : null;
        renderVisualEditor();
        if (caret !== null) restoreVisualCaret(caret);
      }
      scheduleSave();
    }
  });
  const syncHistory = () => {
    activeDoc.versions = sharedVersions.toArray().sort((a, b) => a.at - b.at);
    activeDoc.branches = Object.fromEntries(sharedBranches.entries());
    if (!activeDoc.branches.main) activeDoc.branches.main = null;
    const sharedTitle = sharedMeta.get('title');
    if (sharedTitle && sharedTitle !== activeDoc.title) {
      activeDoc.title = sharedTitle;
      el('documentTitle').value = sharedTitle;
    }
    renderVersions(); scheduleSave();
  };
  sharedVersions.observe(syncHistory); sharedBranches.observe(syncHistory); sharedMeta.observe(syncHistory);
  offlineRequests.observe(renderOfflineCopyRequests);
  renderOfflineCopyRequests();
  renderVisualEditor(); renderVersions(); renderLibrary();
}

function updateMarkdown() {
  if (!activeDoc) return;
  const next = el('markdownSource').value;
  if (ytext && !isApplyingRemoteText) applyTextDifference(ytext, next);
  activeDoc.markdown = next;
  renderVisualEditor(); scheduleSave();
}

function applyTextDifference(sharedText, next) {
  const current = sharedText.toString();
  if (current === next) return;
  let prefix = 0;
  while (prefix < current.length && prefix < next.length && current[prefix] === next[prefix]) prefix++;
  let suffix = 0;
  while (suffix < current.length - prefix && suffix < next.length - prefix
    && current[current.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;
  ydoc.transact(() => {
    const removeLength = current.length - prefix - suffix;
    if (removeLength) sharedText.delete(prefix, removeLength);
    const insertText = next.slice(prefix, next.length - suffix);
    if (insertText) sharedText.insert(prefix, insertText);
  });
}

function renderVisualEditor() {
  const editor = el('visualEditor');
  if (editor) editor.innerHTML = md.render(el('markdownSource')?.value || '');
  refreshMergeMarkerButton();
}

function refreshMergeMarkerButton() {
  const button = el('resolveMergeMarkers');
  if (!button) return;
  button.hidden = !splitMergeConflictMarkers(el('markdownSource')?.value || '').some(segment => segment.type === 'conflict');
}

function getVisualCaretOffset() {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !el('visualEditor').contains(selection.anchorNode)) return null;
  const range = document.createRange();
  range.selectNodeContents(el('visualEditor'));
  range.setEnd(selection.anchorNode, selection.anchorOffset);
  return range.toString().length;
}

function restoreVisualCaret(offset) {
  const editor = el('visualEditor');
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let remaining = offset, last = null;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    last = node;
    if (remaining <= node.length) {
      const range = document.createRange();
      range.setStart(node, remaining); range.collapse(true);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      return;
    }
    remaining -= node.length;
  }
  if (last) {
    const range = document.createRange(); range.setStart(last, last.length); range.collapse(true);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  }
}

function handleVisualInput() {
  if (!activeDoc || isApplyingRemoteText) return;
  const markdown = serializeEditorNode(el('visualEditor'));
  isApplyingVisualText = true;
  el('markdownSource').value = markdown;
  if (ytext) applyTextDifference(ytext, markdown);
  activeDoc.markdown = markdown;
  isApplyingVisualText = false;
  refreshMergeMarkerButton();
  scheduleSave();
}

function pastePlainText(event) {
  event.preventDefault();
  const text = event.clipboardData?.getData('text/plain') || '';
  document.execCommand('insertText', false, text);
}

function setEditorMode(mode) {
  editorMode = mode;
  el('visualEditorPane').hidden = mode !== 'document';
  el('markdownSourcePane').hidden = mode !== 'source';
  el('documentFormattingToolbar').hidden = mode !== 'document';
  el('showDocumentView').classList.toggle('active', mode === 'document');
  el('showMarkdownSource').classList.toggle('active', mode === 'source');
  el('showDocumentView').setAttribute('aria-pressed', String(mode === 'document'));
  el('showMarkdownSource').setAttribute('aria-pressed', String(mode === 'source'));
  if (mode === 'document') el('visualEditor').focus(); else el('markdownSource').focus();
}

function serializeEditorNode(node) {
  const serialize = current => {
    if (current.nodeType === Node.TEXT_NODE) return current.nodeValue.replace(/\\/g, '\\\\').replace(/([*_`])/g, '\\$1');
    if (current.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = current.tagName.toLowerCase();
    if (current.dataset.mathTex !== undefined) return current.dataset.mathDisplay === 'block' ? `\n\n$$\n${current.dataset.mathTex}\n$$\n\n` : `\\(${current.dataset.mathTex}\\)`;
    if (current.dataset.imageMarkdown !== undefined) return current.dataset.imageMarkdown;
    if (tag === 'br') return '  \n';
    if (tag === 'hr') return '\n\n---\n\n';
    const children = [...current.childNodes].map(serialize).join('');
    if (tag === 'strong' || tag === 'b') return `**${children}**`;
    if (tag === 'em' || tag === 'i') return `*${children}*`;
    if (tag === 's' || tag === 'del' || tag === 'strike') return `~~${children}~~`;
    if (tag === 'code' && current.parentElement?.tagName !== 'PRE') return `\`${current.textContent}\``;
    if (tag === 'pre') {
      const language = current.querySelector('code')?.className.match(/language-([\w+-]+)/)?.[1] || '';
      return `\n\n\`\`\`${language}\n${current.innerText.replace(/\n+$/, '')}\n\`\`\`\n\n`;
    }
    if (/^h[1-6]$/.test(tag)) return `\n\n${'#'.repeat(Number(tag[1]))} ${children.trim()}\n\n`;
    if (tag === 'blockquote') return `\n\n${children.trim().split('\n').map(line => `> ${line}`).join('\n')}\n\n`;
    if (tag === 'li') {
      const task = current.querySelector(':scope > input[type="checkbox"]');
      const body = task ? [...current.childNodes].filter(child => child !== task).map(serialize).join('').trim() : children.trim();
      const prefix = task ? `- [${task.checked ? 'x' : ' '}] ` : current.parentElement?.tagName === 'OL' ? '1. ' : '- ';
      return `${prefix}${body}\n`;
    }
    if (tag === 'ul' || tag === 'ol') return `\n${children}\n`;
    if (tag === 'a') return `[${children}](${current.getAttribute('href') || ''})`;
    if (tag === 'table') {
      const rows = [...current.querySelectorAll('tr')].map(row => [...row.children].map(cell => cell.textContent.replace(/\|/g, '\\|').trim()));
      if (!rows.length) return '';
      const separator = rows[0].map(() => '---');
      return `\n\n| ${rows[0].join(' | ')} |\n| ${separator.join(' | ')} |\n${rows.slice(1).map(row => `| ${row.join(' | ')} |`).join('\n')}\n\n`;
    }
    if (tag === 'p' || tag === 'div' || tag === 'section') return `\n\n${children.trim()}\n\n`;
    return children;
  };
  return [...node.childNodes].map(serialize).join('').replace(/\n{3,}/g, '\n\n').trim();
}

function escapeAttribute(value) { return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

function scheduleSave() {
  if (!activeDoc) return;
  if (isCollaboratorSession && !offlineCopyApproved) {
    el('saveState').textContent = 'Shared session · not saved locally until the owner approves an offline copy';
    return;
  }
  if (guestSession) {
    el('saveState').textContent = 'Temporary session · not saved on this device';
    return;
  }
  if (!vaultKey) return;
  el('saveState').textContent = 'Saving locally…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveDocument().catch(error => { el('saveState').textContent = `Save failed: ${error.message}`; }), 350);
}

async function saveDocument() {
  if (!activeDoc || !vaultKey) return;
  if (isCollaboratorSession && !offlineCopyApproved) return;
  activeDoc.title = el('documentTitle').value.trim() || 'Untitled document';
  activeDoc.markdown = el('markdownSource').value;
  if (sharedMeta && sharedMeta.get('title') !== activeDoc.title) sharedMeta.set('title', activeDoc.title);
  activeDoc.updatedAt = Date.now();
  const encrypted = await encryptPayload(activeDoc, activeDoc.id);
  await putStoredDocument({ id: activeDoc.id, updatedAt: activeDoc.updatedAt, ...encrypted });
  cachedDocs.set(activeDoc.id, activeDoc);
  el('saveState').textContent = 'Saved locally';
  renderLibrary();
}

async function createCheckpoint() {
  if (!activeDoc) return;
  const current = el('markdownSource').value;
  const title = el('documentTitle').value.trim() || 'Untitled document';
  normalizeBranches(activeDoc);
  const latest = activeDoc.versions.find(version => version.id === activeDoc.branches[activeDoc.currentBranch]);
  if (latest?.markdown === current && latest.title === title) return;
  activeDoc.title = title; activeDoc.markdown = current;
  const version = { id: crypto.randomUUID(), parentId: activeDoc.branches[activeDoc.currentBranch] || null, branch: activeDoc.currentBranch, at: Date.now(), title, markdown: current, note: el('versionNote').value.trim() };
  if (sharedVersions) sharedVersions.push([version]); else activeDoc.versions.push(version);
  if (sharedBranches) sharedBranches.set(activeDoc.currentBranch, version.id); else activeDoc.branches[activeDoc.currentBranch] = version.id;
  if (sharedVersions) activeDoc.versions = sharedVersions.toArray();
  activeDoc.branches[activeDoc.currentBranch] = version.id;
  activeDoc.versions = activeDoc.versions.slice(-40);
  el('versionNote').value = '';
  await saveDocument(); renderVersions();
}

function renderVersions() {
  const list = el('versionList');
  if (!list || !activeDoc) return;
  list.replaceChildren();
  renderBranchControls();
  if (!activeDoc.versions.length) { list.textContent = 'No committed versions yet.'; return; }
  [...activeDoc.versions].reverse().forEach(version => {
    const row = document.createElement('div'); row.className = 'version-row';
    const label = document.createElement('span');
    label.textContent = `[${version.branch || 'main'}] ${new Date(version.at).toLocaleString()}${version.note ? ` · ${version.note}` : ''}`;
    const restore = document.createElement('button'); restore.type = 'button'; restore.className = 'btn-secondary'; restore.dataset.restoreVersion = version.id; restore.textContent = 'Restore';
    const compare = document.createElement('button'); compare.type = 'button'; compare.className = 'btn-secondary'; compare.dataset.compareVersion = version.id; compare.textContent = 'Compare';
    row.append(label, compare, restore); list.append(row);
  });
}

function normalizeBranches(doc) {
  doc.versions ||= [];
  doc.branches ||= { main: doc.versions.at(-1)?.id || null };
  doc.currentBranch ||= 'main';
  if (!Object.hasOwn(doc.branches, doc.currentBranch)) doc.branches[doc.currentBranch] = doc.versions.at(-1)?.id || null;
}

function renderBranchControls() {
  if (!activeDoc) return;
  normalizeBranches(activeDoc);
  const branches = Object.keys(activeDoc.branches).sort((a, b) => a === activeDoc.currentBranch ? -1 : b === activeDoc.currentBranch ? 1 : a.localeCompare(b));
  el('branchSelect').replaceChildren(...branches.map(name => new Option(name, name, false, name === activeDoc.currentBranch)));
  const mergeSelect = el('mergeBranchSelect');
  mergeSelect.replaceChildren(...branches.filter(name => name !== activeDoc.currentBranch).map(name => new Option(name, name)));
  el('mergeBranch').disabled = !mergeSelect.options.length;
}

async function createBranch() {
  if (!activeDoc) return;
  const rawName = prompt('Name this branch:');
  if (!rawName) return;
  const name = rawName.trim().replace(/[^\p{L}\p{N}._ -]/gu, '').slice(0, 40);
  if (!name || activeDoc.branches[name]) return alert('Enter a new branch name.');
  await createCheckpoint();
  if (sharedBranches) sharedBranches.set(name, activeDoc.branches[activeDoc.currentBranch] || null);
  activeDoc.branches[name] = activeDoc.branches[activeDoc.currentBranch] || null;
  activeDoc.currentBranch = name;
  await saveDocument(); renderVersions();
}

async function switchBranch() {
  if (!activeDoc) return;
  const target = el('branchSelect').value;
  if (target === activeDoc.currentBranch) return;
  const currentHead = activeDoc.versions.find(version => version.id === activeDoc.branches[activeDoc.currentBranch]);
  const hasUncommittedChanges = el('markdownSource').value !== (currentHead?.markdown ?? '');
  if (hasUncommittedChanges && !confirm('Discard uncommitted edits when switching branches?')) {
    el('branchSelect').value = activeDoc.currentBranch; return;
  }
  const commit = activeDoc.versions.find(version => version.id === activeDoc.branches[target]);
  activeDoc.currentBranch = target;
  if (commit) {
    el('documentTitle').value = commit.title; el('markdownSource').value = commit.markdown;
    applyTextDifference(ytext, commit.markdown);
    activeDoc.title = commit.title; activeDoc.markdown = commit.markdown;
    renderVisualEditor();
  }
  await saveDocument(); renderVersions();
}

async function mergeBranch() {
  if (!activeDoc) return;
  const sourceBranch = el('mergeBranchSelect').value;
  const source = activeDoc.versions.find(version => version.id === activeDoc.branches[sourceBranch]);
  const target = activeDoc.versions.find(version => version.id === activeDoc.branches[activeDoc.currentBranch]);
  if (!source || !target) return alert('Commit both branches before merging.');
  const merged = mergeCommittedText(target.markdown, source.markdown);
  el('markdownSource').value = merged; updateMarkdown();
  el('versionNote').value = `Merge ${sourceBranch} into ${activeDoc.currentBranch}`;
  await createCheckpoint();
}

function mergeCommittedText(target, source) {
  const base = findCommonAncestor(activeDoc, activeDoc.branches[activeDoc.currentBranch], activeDoc.branches[el('mergeBranchSelect').value]);
  return mergeThreeWayText(base?.markdown || '', target, source, 'current branch', 'merged branch');
}

function findCommonAncestor(doc, leftId, rightId) {
  const byId = new Map(doc.versions.map(version => [version.id, version]));
  const ancestors = new Set();
  for (let id = leftId; id; id = byId.get(id)?.parentId) ancestors.add(id);
  for (let id = rightId; id; id = byId.get(id)?.parentId) if (ancestors.has(id)) return byId.get(id);
  return null;
}

function diffHunks(base, changed) {
  const n = base.length, m = changed.length;
  if (n * m > 1_500_000) return [{ start: 0, end: n, lines: changed }];
  const rows = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    rows[i][j] = base[i] === changed[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
  }
  const hunks = [];
  let i = 0, j = 0, start = null, removed = 0, inserted = [];
  const flush = () => { if (start !== null) hunks.push({ start, end: start + removed, lines: inserted }); start = null; removed = 0; inserted = []; };
  while (i < n || j < m) {
    if (i < n && j < m && base[i] === changed[j]) { flush(); i++; j++; }
    else {
      if (start === null) start = i;
      if (j < m && (i === n || rows[i][j + 1] >= rows[i + 1][j])) inserted.push(changed[j++]);
      else if (i < n) { i++; removed++; }
    }
  }
  flush();
  return hunks;
}

function applyHunksToRange(base, start, end, hunks) {
  const output = [];
  let cursor = start;
  for (const hunk of hunks) {
    output.push(...base.slice(cursor, hunk.start), ...hunk.lines);
    cursor = hunk.end;
  }
  output.push(...base.slice(cursor, end));
  return output;
}

function tryMergeTextTokens(baseText, currentText, incomingText) {
  if (currentText === incomingText) return currentText;
  if (currentText.startsWith(incomingText)) return currentText;
  if (incomingText.startsWith(currentText)) return incomingText;
  const tokenize = text => text.match(/[\p{L}\p{N}_]+|\s+|[^\s\p{L}\p{N}_]/gu) || [];
  const base = tokenize(baseText), current = tokenize(currentText), incoming = tokenize(incomingText);
  if (base.length * current.length > 1_500_000 || base.length * incoming.length > 1_500_000) return null;
  const left = diffHunks(base, current).map(hunk => ({ ...hunk, side: 'left' }));
  const right = diffHunks(base, incoming).map(hunk => ({ ...hunk, side: 'right' }));
  const all = [...left, ...right].sort((a, b) => a.start - b.start || a.end - b.end || a.side.localeCompare(b.side));
  const groups = [];
  for (const hunk of all) {
    const group = groups.at(-1);
    const overlaps = group && (hunk.start < group.end || (hunk.start === group.start && (hunk.start === hunk.end || group.start === group.end)));
    if (overlaps) { group.hunks.push(hunk); group.end = Math.max(group.end, hunk.end); }
    else groups.push({ start: hunk.start, end: hunk.end, hunks: [hunk] });
  }
  const output = [];
  let cursor = 0;
  for (const group of groups) {
    output.push(...base.slice(cursor, group.start));
    const leftHunks = group.hunks.filter(hunk => hunk.side === 'left');
    const rightHunks = group.hunks.filter(hunk => hunk.side === 'right');
    const leftText = applyHunksToRange(base, group.start, group.end, leftHunks).join('');
    const rightText = applyHunksToRange(base, group.start, group.end, rightHunks).join('');
    if (!leftHunks.length) output.push(...tokenize(rightText));
    else if (!rightHunks.length || leftText === rightText) output.push(...tokenize(leftText));
    else if (leftText.startsWith(rightText)) output.push(...tokenize(leftText));
    else if (rightText.startsWith(leftText)) output.push(...tokenize(rightText));
    else return null;
    cursor = group.end;
  }
  output.push(...base.slice(cursor));
  return output.join('');
}

function mergeThreeWayText(baseText, currentText, incomingText, currentLabel = 'current document', incomingLabel = 'offline copy') {
  if (currentText === incomingText) return currentText;
  if (currentText === baseText) return incomingText;
  if (incomingText === baseText) return currentText;
  const base = baseText.split('\n');
  const currentHunks = diffHunks(base, currentText.split('\n')).map(hunk => ({ ...hunk, side: 'current' }));
  const incomingHunks = diffHunks(base, incomingText.split('\n')).map(hunk => ({ ...hunk, side: 'incoming' }));
  const all = [...currentHunks, ...incomingHunks].sort((a, b) => a.start - b.start || a.end - b.end || a.side.localeCompare(b.side));
  const groups = [];
  for (const hunk of all) {
    const group = groups.at(-1);
    const overlaps = group && (hunk.start < group.end || (hunk.start === group.start && (hunk.start === hunk.end || group.start === group.end)));
    if (overlaps) { group.hunks.push(hunk); group.end = Math.max(group.end, hunk.end); }
    else groups.push({ start: hunk.start, end: hunk.end, hunks: [hunk] });
  }
  const output = [];
  let cursor = 0;
  for (const group of groups) {
    output.push(...base.slice(cursor, group.start));
    const current = group.hunks.filter(item => item.side === 'current');
    const incoming = group.hunks.filter(item => item.side === 'incoming');
    const currentLines = applyHunksToRange(base, group.start, group.end, current);
    const incomingLines = applyHunksToRange(base, group.start, group.end, incoming);
    if (!current.length) output.push(...incomingLines);
    else if (!incoming.length || currentLines.join('\n') === incomingLines.join('\n')) output.push(...currentLines);
    else {
      const combined = tryMergeTextTokens(base.slice(group.start, group.end).join('\n'), currentLines.join('\n'), incomingLines.join('\n'));
      if (combined !== null) output.push(...combined.split('\n'));
      else output.push(`<<<<<<< ${currentLabel}`, ...currentLines, '=======', ...incomingLines, `>>>>>>> ${incomingLabel}`);
    }
    cursor = group.end;
  }
  output.push(...base.slice(cursor));
  return output.join('\n');
}

async function handleVersionAction(event) {
  const restore = event.target.closest('[data-restore-version]');
  const compare = event.target.closest('[data-compare-version]');
  const version = activeDoc?.versions.find(item => item.id === (restore?.dataset.restoreVersion || compare?.dataset.compareVersion));
  if (!version) return;
  if (compare) {
    const previous = activeDoc.versions.find(item => item.id === version.parentId);
    showVersionDiff(previous?.markdown || '', version.markdown, previous ? `${previous.title} → ${version.title}` : `First version: ${version.title}`);
    return;
  }
  if (!confirm(`Restore “${version.title}” from ${new Date(version.at).toLocaleString()}? Current text will be saved as a new version first.`)) return;
  await createCheckpoint();
  el('documentTitle').value = version.title; el('markdownSource').value = version.markdown; updateMarkdown();
  await saveDocument();
}

function lineDiff(beforeText, afterText) {
  const before = beforeText ? beforeText.split('\n') : [], after = afterText ? afterText.split('\n') : [];
  if (before.length * after.length > 1_500_000) return { tooLarge: true, rows: [] };
  const lcs = Array.from({ length: before.length + 1 }, () => new Uint32Array(after.length + 1));
  for (let i = before.length - 1; i >= 0; i--) for (let j = after.length - 1; j >= 0; j--) {
    lcs[i][j] = before[i] === after[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  }
  const rows = [];
  let i = 0, j = 0, oldLine = 1, newLine = 1;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      rows.push({ type: 'context', oldLine: oldLine++, newLine: newLine++, text: before[i++] }); j++;
    } else if (i < before.length && (j === after.length || lcs[i + 1][j] >= lcs[i][j + 1])) {
      rows.push({ type: 'removed', oldLine: oldLine++, newLine: '', text: before[i++] });
    } else {
      rows.push({ type: 'added', oldLine: '', newLine: newLine++, text: after[j++] });
    }
  }
  return { tooLarge: false, rows };
}

function renderDiffView(container, before, after) {
  const diff = lineDiff(before, after);
  container.replaceChildren();
  if (diff.tooLarge) { container.textContent = 'This document is too large for an inline comparison.'; return { added: 0, removed: 0, tooLarge: true }; }
  const counts = { added: 0, removed: 0 };
  const table = document.createElement('table'); table.className = 'diff-table';
  const body = document.createElement('tbody');
  for (const item of diff.rows) {
    if (item.type === 'added') counts.added++;
    if (item.type === 'removed') counts.removed++;
    const row = document.createElement('tr'); row.className = `diff-${item.type}`;
    for (const [className, text] of [['diff-old-number', item.oldLine], ['diff-new-number', item.newLine], ['diff-marker', item.type === 'added' ? '+' : item.type === 'removed' ? '−' : ''], ['diff-content', item.text]]) {
      const cell = document.createElement('td'); cell.className = className; cell.textContent = String(text); row.append(cell);
    }
    body.append(row);
  }
  table.append(body); container.append(table);
  if (!diff.rows.some(row => row.type !== 'context')) container.textContent = 'No differences.';
  return counts;
}

function showVersionDiff(before, after, title) {
  el('versionDiffTitle').textContent = title;
  const counts = renderDiffView(el('versionDiffView'), before, after);
  el('versionDiffSummary').textContent = counts.added || counts.removed
    ? `${counts.added} addition${counts.added === 1 ? '' : 's'} and ${counts.removed} removal${counts.removed === 1 ? '' : 's'}`
    : counts.tooLarge ? 'Comparison is too large to display inline' : 'No content changes';
  el('versionDiffDialog').showModal();
}

function applyDocumentToolbar(event) {
  const button = event.target.closest('button');
  if (!button) return;
  el('visualEditor').focus();
  if (button.dataset.command) {
    let value = button.dataset.value || null;
    if (button.dataset.command === 'formatBlock') {
      const selection = window.getSelection();
      const node = selection?.anchorNode?.nodeType === Node.ELEMENT_NODE ? selection.anchorNode : selection?.anchorNode?.parentElement;
      const current = node?.closest('h1,h2,h3,h4,h5,h6,p,blockquote')?.tagName.toLowerCase() || '';
      value = current === value ? 'p' : value;
      value = `<${value}>`;
    }
    document.execCommand(button.dataset.command, false, value);
    handleVisualInput();
    updateToolbarState();
    return;
  }
  if (button.hasAttribute('data-insert-rule')) {
    const rule = document.createElement('hr');
    insertNodeAtSelection(rule); handleVisualInput(); updateToolbarState(); return;
  }
  if (button.hasAttribute('data-inline-code')) {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !el('visualEditor').contains(selection.anchorNode)) return;
    const anchor = selection.anchorNode.nodeType === Node.ELEMENT_NODE ? selection.anchorNode : selection.anchorNode.parentElement;
    const existingCode = anchor?.closest('code');
    if (existingCode && el('visualEditor').contains(existingCode)) {
      const text = document.createTextNode(existingCode.textContent);
      existingCode.replaceWith(text);
      const range = document.createRange(); range.selectNodeContents(text); range.collapse(false);
      selection.removeAllRanges(); selection.addRange(range);
      handleVisualInput(); updateToolbarState(); return;
    }
    const range = selection.getRangeAt(0);
    const code = document.createElement('code');
    code.textContent = range.toString() || 'code';
    range.deleteContents(); range.insertNode(code);
    selection.selectAllChildren(code); handleVisualInput(); updateToolbarState(); return;
  }
  if (button.hasAttribute('data-create-link')) {
    const selection = window.getSelection();
    const node = selection?.anchorNode?.nodeType === Node.ELEMENT_NODE ? selection.anchorNode : selection?.anchorNode?.parentElement;
    const existingLink = node?.closest('a');
    if (existingLink && el('visualEditor').contains(existingLink)) {
      document.execCommand('unlink'); handleVisualInput(); updateToolbarState(); return;
    }
    const url = prompt('Link URL:');
    if (url) { document.execCommand('createLink', false, url); handleVisualInput(); updateToolbarState(); }
    return;
  }
  if (button.dataset.insertMath) insertMathToken(button.dataset.insertMath);
}

function updateToolbarState() {
  const selection = window.getSelection();
  const insideEditor = selection?.anchorNode && el('visualEditor').contains(selection.anchorNode);
  const node = insideEditor
    ? selection.anchorNode.nodeType === Node.ELEMENT_NODE ? selection.anchorNode : selection.anchorNode.parentElement
    : null;
  const block = node?.closest('h1,h2,h3,h4,h5,h6,p,blockquote')?.tagName.toLowerCase() || '';
  for (const button of el('documentFormattingToolbar').querySelectorAll('button')) {
    let pressed = false;
    if (button.dataset.command === 'formatBlock') pressed = block === button.dataset.value;
    else if (button.dataset.command && insideEditor) {
      try { pressed = document.queryCommandState(button.dataset.command); } catch { pressed = false; }
    } else if (button.hasAttribute('data-inline-code')) pressed = Boolean(node?.closest('code'));
    else if (button.hasAttribute('data-create-link')) pressed = Boolean(node?.closest('a'));
    button.classList.toggle('is-active', pressed);
    button.setAttribute('aria-pressed', String(pressed));
  }
}

function insertMathToken(kind) {
  const defaults = {
    inline: 'x^2', display: '\\begin{aligned}a &= b + c\\\\d &= e + f\\end{aligned}',
    align: '\\begin{aligned}a &= b + c\\\\d &= e + f\\end{aligned}',
    matrix: '\\begin{bmatrix}a & b\\\\c & d\\end{bmatrix}'
  };
  const tex = prompt('LaTeX expression:', defaults[kind] || '');
  if (tex === null) return;
  const block = kind !== 'inline';
  const token = document.createElement(block ? 'div' : 'span');
  token.className = `math-token${block ? ' math-block' : ''}`;
  token.dataset.mathTex = tex;
  token.dataset.mathDisplay = block ? 'block' : 'inline';
  token.contentEditable = 'false';
  token.innerHTML = katex.renderToString(tex, { displayMode: block, throwOnError: false, strict: 'ignore', trust: false, macros: LATEX_MACROS });
  insertNodeAtSelection(token);
  handleVisualInput();
}

function editMathToken(event) {
  const token = event.target.closest('[data-math-tex]');
  if (!token) return;
  const tex = prompt('Edit LaTeX expression:', token.dataset.mathTex);
  if (tex === null) return;
  token.dataset.mathTex = tex;
  token.innerHTML = katex.renderToString(tex, { displayMode: token.dataset.mathDisplay === 'block', throwOnError: false, strict: 'ignore', trust: false, macros: LATEX_MACROS });
  handleVisualInput();
}

function insertNodeAtSelection(node) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !el('visualEditor').contains(selection.anchorNode)) {
    el('visualEditor').append(node); return;
  }
  const range = selection.getRangeAt(0);
  range.deleteContents(); range.insertNode(node);
  range.setStartAfter(node); range.collapse(true); selection.removeAllRanges(); selection.addRange(range);
}

async function exportMarkdown() {
  if (!activeDoc) return;
  if (isCollaboratorSession && !offlineCopyApproved) return alert('The document owner must approve an offline copy before you can export this shared document.');
  const blob = new Blob([el('markdownSource').value], { type: 'text/markdown;charset=utf-8' });
  downloadBlob(blob, `${safeFilename(el('documentTitle').value || 'document')}.md`);
}

async function downloadVaultBackup() {
  if (!vaultKey || guestSession || isCollaboratorSession) {
    return showLibraryNotice('Unlock your local vault to download its encrypted backup.');
  }
  try {
    if (activeDoc) await saveDocument();
    const [vault, documents] = await Promise.all([getMeta('vault'), getAllStoredDocuments()]);
    if (!vault || !documents.length) return showLibraryNotice('There are no saved documents to back up yet.');
    const backup = {
      format: 'myplan-encrypted-documents-backup',
      version: 1,
      createdAt: new Date().toISOString(),
      vault,
      documents
    };
    const blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
    const date = new Date().toISOString().slice(0, 10);
    downloadBlob(blob, `myplan-documents-backup-${date}.json`);
    showLibraryNotice(`Downloaded an encrypted backup with ${documents.length} document${documents.length === 1 ? '' : 's'}. Keep the vault passphrase with it; MyPlan cannot recover it.`);
  } catch (error) {
    showLibraryNotice(`Could not create the backup: ${error.message}`);
  }
}

function chooseVaultBackup() {
  if (isCollaboratorSession || guestSession) return showLibraryNotice('Leave the shared session before restoring a local vault backup.');
  el('vaultBackupFile').click();
}

function selectVaultBackup(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  if (file.size > 100 * 1024 * 1024) return showBackupRestoreError('This backup is larger than the 100 MB restore limit.');
  selectedBackupFile = file;
  el('backupRestorePassword').value = '';
  el('restoreBackupError').hidden = true;
  el('restoreBackupDialog').showModal();
  el('backupRestorePassword').focus();
}

function showBackupRestoreError(message) {
  el('restoreBackupError').textContent = message;
  el('restoreBackupError').hidden = false;
}

async function restoreVaultBackup(event) {
  event.preventDefault();
  if (!selectedBackupFile) return showBackupRestoreError('Choose a MyPlan backup file first.');
  const password = el('backupRestorePassword').value;
  const submit = el('restoreBackupSubmit');
  submit.disabled = true;
  el('restoreBackupError').hidden = true;
  try {
    if (!db) db = await databaseReadyPromise;
    const backup = JSON.parse(await selectedBackupFile.text());
    if (backup?.format !== 'myplan-encrypted-documents-backup' || backup.version !== 1 || !backup.vault || !Array.isArray(backup.documents)) {
      throw new Error('This is not a supported MyPlan encrypted document backup.');
    }
    if (backup.documents.length > 10000 || !backup.vault.salt || !backup.vault.iv || !backup.vault.ciphertext) {
      throw new Error('The backup is incomplete or contains too many documents.');
    }
    const backupKey = await deriveVaultKey(password, fromBase64(backup.vault.salt));
    let check;
    try { check = await decryptPayloadWithKey({ id: 'vault-check', iv: backup.vault.iv, ciphertext: backup.vault.ciphertext }, backupKey); }
    catch { throw new Error('The backup passphrase is incorrect, or the backup file is damaged.'); }
    if (check.check !== 'myplan-local-document-vault-v1') throw new Error('The backup passphrase is incorrect.');

    const decoded = [];
    for (const record of backup.documents) {
      if (!record || typeof record.id !== 'string' || !record.iv || !record.ciphertext) throw new Error('The backup contains an invalid document record.');
      const doc = await decryptPayloadWithKey(record, backupKey);
      if (!doc || doc.id !== record.id || typeof doc.markdown !== 'string' || typeof doc.title !== 'string') {
        throw new Error('The backup contains a document that could not be validated.');
      }
      decoded.push({ record, doc });
    }

    const existingVault = await getMeta('vault');
    const existingRecords = await getAllStoredDocuments();
    if (existingVault && !vaultKey) throw new Error('Unlock the existing local vault first, then choose Restore backup from the document list.');
    if (!existingVault && existingRecords.length) throw new Error('This browser has document data without a vault marker. Export or recover it before restoring a backup.');

    if (!existingVault) {
      await putMeta(backup.vault);
      for (const { record } of decoded) await putStoredDocument(record);
      vaultKey = backupKey;
      hasLocalVault = true;
      el('restoreBackupDialog').close();
      el('vaultGate').hidden = true;
      el('documentsApp').hidden = false;
      el('lockVault').hidden = false;
      el('documentStatus').textContent = 'Encrypted local vault unlocked';
      await refreshLibrary();
      el('emptyDocumentState').hidden = false;
      showLibraryNotice(`Restored ${decoded.length} encrypted document${decoded.length === 1 ? '' : 's'} from backup.`);
    } else {
      const ids = new Set(existingRecords.map(record => record.id));
      let copied = 0;
      for (const { doc } of decoded) {
        const copy = structuredClone(doc);
        if (ids.has(copy.id)) copy.id = crypto.randomUUID();
        ids.add(copy.id);
        const encrypted = await encryptPayloadWithKey(copy, copy.id, vaultKey);
        await putStoredDocument({ id: copy.id, updatedAt: copy.updatedAt || Date.now(), ...encrypted });
        copied++;
      }
      el('restoreBackupDialog').close();
      await refreshLibrary();
      showLibraryNotice(`Restored ${copied} document${copied === 1 ? '' : 's'}. Any ID that already existed was restored as a separate copy.`);
    }
    el('backupRestorePassword').value = '';
    selectedBackupFile = null;
  } catch (error) {
    showBackupRestoreError(error instanceof SyntaxError ? 'The selected file is not valid JSON.' : error.message || 'Could not restore this backup.');
  } finally {
    submit.disabled = false;
  }
}

async function importMarkdown(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const markdown = await file.text();
    await createDocument();
    activeDoc.title = file.name.replace(/\.(md|markdown|txt)$/i, '') || 'Imported document';
    el('documentTitle').value = activeDoc.title;
    el('markdownSource').value = markdown; updateMarkdown(); await saveDocument();
  } catch (error) { alert(`Could not import Markdown: ${error.message}`); }
  finally { event.target.value = ''; }
}

async function createPeerInvite() {
  if (!activeDoc || isCollaboratorSession) return updatePeerStatus('Only the document owner can invite collaborators.');
  await ensureCollaborationRuntime();
  isSessionHost = true;
  renderCollaborationRoleControls();
  renderOfflineCopyRequests();
  const [handshake, approvalKeys] = await Promise.all([
    ml_kem768.keygen(),
    crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  ]);
  const approvalPublicKey = await crypto.subtle.exportKey('jwk', approvalKeys.publicKey);
  const invite = { v: 2, room: crypto.randomUUID(), publicKey: toBase64(handshake.publicKey), approvalPublicKey };
  handshake.room = invite.room;
  handshake.approvalPrivateKey = approvalKeys.privateKey;
  hostApprovalPrivateKeys.set(invite.room, approvalKeys.privateKey);
  pendingHostHandshakes.set(invite.room, handshake);
  const code = encodeCode(invite);
  el('inviteInput').value = code;
  const shareUrl = new URL('/documents.html', location.origin);
  shareUrl.searchParams.set('invite', code);
  el('inviteLinkOutput').value = shareUrl.toString();
  showCollaborationDialog();
  await copyCode(el('inviteLinkOutput'));
  updatePeerStatus('Invite link created and copied. Send it to one person; approve their reply code to connect.');
}

async function joinFromInviteLink() {
  const pasted = el('joinInviteLinkInput').value.trim();
  if (!pasted) return alert('Paste an invite link or code first.');
  let code = pasted;
  try {
    if (/^https?:\/\//i.test(pasted)) {
      const url = new URL(pasted);
      code = url.searchParams.get('invite') || new URLSearchParams(url.hash.replace(/^#/, '')).get('invite') || '';
    }
    if (!code) throw new Error('That link does not contain an invite. Ask the document owner for a fresh link.');
    el('inviteInput').value = code;
    await answerPeerInvite();
  } catch (error) { alert(`Could not join from that link: ${error.message}`); }
}

async function answerPeerInvite() {
  try {
    await ensureCollaborationRuntime();
    const invite = decodeCode(el('inviteInput').value);
    if (![1, 2].includes(invite.v) || !isRoomId(invite.room) || !invite.publicKey) throw new Error('That invite code is not valid.');
    if (invite.v === 2 && (!invite.approvalPublicKey || invite.approvalPublicKey.kty !== 'EC' || invite.approvalPublicKey.crv !== 'P-256')) throw new Error('This invite is missing its host approval key. Ask the owner for a new invite.');
    const publicKey = fromBase64(invite.publicKey);
    if (publicKey.length !== 1184) throw new Error('Invite has an invalid ML-KEM-768 public key.');
    // Keep the collaborator's existing documents untouched: each invite gets a fresh local replica.
    if (activeDoc) await saveDocument();
    await stopCollaboration();
    isSessionHost = false;
    isCollaboratorSession = true;
    collaboratorSessionEnded = false;
    offlineCopyApproved = false;
    offlineCopySaved = false;
    hostSeen = false;
    hostPeerId = null;
    expectedHostApprovalKeys.clear();
    activeRoom = invite.room;
    if (invite.v === 2) expectedHostApprovalKeys.set(invite.room, invite.approvalPublicKey);
    activeDoc = { id: crypto.randomUUID(), title: 'Shared document', markdown: '', updatedAt: Date.now(), versions: [] };
    normalizeBranches(activeDoc);
    await attachEditor();
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(publicKey);
    el('replyOutput').value = encodeCode({ v: 1, room: invite.room, cipherText: toBase64(cipherText) });
    el('sessionConnectionNotice').textContent = 'Connecting to the document owner… Your edits are temporary until the owner connection is confirmed.';
    el('sessionConnectionNotice').hidden = false;
    await connectToRoom(invite.room, sharedSecret);
    pendingPeerInvite = null;
    el('peerStatus').textContent = 'Joined the invite. Copy the reply code and send it to the invite creator to complete the encrypted connection.';
  } catch (error) { alert(`Could not accept invite: ${error.message}`); }
}

async function acceptPeerReply() {
  try {
    await ensureCollaborationRuntime();
    const reply = decodeCode(el('replyInput').value);
    const handshake = pendingHostHandshakes.get(reply.room);
    if (reply.v !== 1 || !handshake || !reply.cipherText) throw new Error('Create an invite for this collaborator first, then paste the reply code from that invite.');
    const cipherText = fromBase64(reply.cipherText);
    if (cipherText.length !== 1088) throw new Error('Reply has an invalid ML-KEM-768 ciphertext.');
    const sharedSecret = ml_kem768.decapsulate(cipherText, handshake.secretKey);
    await connectToRoom(reply.room, sharedSecret);
    pendingHostHandshakes.delete(reply.room);
    el('replyInput').value = '';
    updatePeerStatus('Approval sent. Waiting for this collaborator to connect.');
  } catch (error) { alert(`Could not accept reply: ${error.message}`); }
}

async function connectToRoom(room, sharedSecret) {
  await ensureCollaborationRuntime();
  roomSynced = false;
  activeRoom = room;
  if (ytext.length === 0 && el('markdownSource').value) ytext.insert(0, el('markdownSource').value);
  const password = toBase64(sharedSecret);
  providers.get(room)?.destroy();
  const provider = new WebrtcProvider(room, ydoc, { password, signaling: SIGNALING_SERVERS });
  providers.set(room, provider);
  provider.awareness.setLocalState({ ...(provider.awareness.getLocalState() || {}), myplanRole: isSessionHost ? 'host' : isCollaboratorSession ? 'collaborator' : 'editor' });
  const advertiseSessionRole = () => {
    if (!provider.room) return;
    const state = provider.awareness.getLocalState() || {};
    provider.awareness.setLocalState({ ...state, myplanRole: isSessionHost ? 'host' : isCollaboratorSession ? 'collaborator' : 'editor', myplanPeerIds: { ...(state.myplanPeerIds || {}), [room]: provider.room.peerId } });
  };
  const diagnostics = {
    startedAt: Date.now(),
    signalingOpen: provider.signalingConns.filter(connection => connection.connected).length,
    signalingTotal: provider.signalingConns.length,
    announcedPeers: 0,
    connectedPeerIds: new Set(),
    boundPeers: new WeakSet(),
    errors: [],
    synced: false,
    timedOut: false
  };
  peerDiagnosticsByRoom.set(room, diagnostics);
  provider.on('status', () => { advertiseSessionRole(); renderPeerStatus(); });
  provider.on('peers', event => {
    const peerEvent = Array.isArray(event) ? event[0] : event;
    diagnostics.announcedPeers = peerEvent.webrtcPeers.length;
    attachPeerDiagnostics(provider, diagnostics);
    const expectedHostPeerId = hostPeerId || findHostPeerId(provider, room);
    const removedHost = expectedHostPeerId && peerEvent.removed?.includes(expectedHostPeerId);
    const lastPeerLeft = !hostSeen && peerEvent.removed?.length && peerEvent.webrtcPeers.length === 0;
    if (!isSessionHost && isCollaboratorSession && (removedHost || lastPeerLeft)) scheduleHostConnectionLoss();
    renderPeerStatus();
  });
  provider.on('synced', event => {
    diagnostics.synced = event.synced;
    if (event.synced) {
      roomSynced = true;
      el('makeOfflineCopy').disabled = false;
      el('requestOfflineCopy').disabled = false;
      renderOfflineCopyRequests();
      if (isCollaboratorSession && activeDoc && !Object.hasOwn(activeDoc, 'forkBaseMarkdown')) {
        activeDoc.forkBaseMarkdown = ytext.toString();
        scheduleSave();
      }
    }
    renderPeerStatus();
  });
  for (const connection of provider.signalingConns) {
    connection.on('connect', () => {
      diagnostics.signalingOpen = provider.signalingConns.filter(item => item.connected).length;
      renderPeerStatus();
    });
    connection.on('disconnect', event => {
      diagnostics.signalingOpen = provider.signalingConns.filter(item => item.connected).length;
      if (event?.error) diagnostics.lastSignalingError = event.error.message || 'A signaling socket closed.';
      renderPeerStatus();
    });
  }
  provider.awareness.on('change', () => {
    updateHostPresence(provider, room);
    renderOfflineCopyRequests();
    renderPeerStatus();
  });
  const diagnosticTimer = setTimeout(() => {
    diagnostics.timedOut = true;
    if (isCollaboratorSession && !hostSeen) {
      handleCollaboratorConnectionEnd('CONNECTION-FAILED-001', 'The owner could not be reached. The shared editor has been closed because changes cannot be delivered.');
      return;
    }
    renderPeerStatus();
  }, 20000);
  peerDiagnosticTimers.set(room, diagnosticTimer);
  renderPeerStatus();
}

function attachPeerDiagnostics(provider, diagnostics) {
  for (const connection of provider.room?.webrtcConns.values() || []) {
    const peer = connection.peer;
    if (diagnostics.boundPeers.has(peer)) continue;
    diagnostics.boundPeers.add(peer);
    peer.on('connect', () => {
      diagnostics.connectedPeerIds.add(connection.remotePeerId);
      renderPeerStatus();
    });
    peer.on('close', () => {
      diagnostics.connectedPeerIds.delete(connection.remotePeerId);
      if (!isSessionHost && hostSeen && hostPeerId === connection.remotePeerId) scheduleHostConnectionLoss();
      renderPeerStatus();
    });
    peer.on('error', error => {
      diagnostics.errors.push({ code: error.code || 'WEBRTC-PEER-ERROR', message: error.message || 'The peer connection failed.' });
      diagnostics.errors = diagnostics.errors.slice(-3);
      if (!isSessionHost && isCollaboratorSession && hostSeen && hostPeerId === connection.remotePeerId) scheduleHostConnectionLoss();
      renderPeerStatus();
    });
  }
}

function findHostPeerId(provider, room) {
  for (const [clientId, state] of provider.awareness.getStates()) {
    if (clientId === provider.awareness.clientID || state.myplanRole !== 'host') continue;
    const peerId = state.myplanPeerIds?.[room];
    if (peerId) return peerId;
  }
  return null;
}

function updateHostPresence(provider, room) {
  if (isSessionHost || !isCollaboratorSession) return;
  const peerId = findHostPeerId(provider, room);
  if (peerId) {
    hostSeen = true;
    hostPeerId = peerId;
    if (hostLossTimer) clearTimeout(hostLossTimer);
    hostLossTimer = null;
    el('sessionConnectionNotice').hidden = true;
  } else if (hostSeen) {
    scheduleHostConnectionLoss();
  }
}

function scheduleHostConnectionLoss() {
  if (hostLossTimer || !isCollaboratorSession) return;
  el('peerDiagnostics').textContent = 'HOST-CONNECTION-LOST: The owner connection ended. Waiting briefly for a reconnect…';
  el('sessionConnectionNotice').textContent = 'The connection to the document owner was interrupted. Reconnecting briefly; edits may not reach the owner.';
  el('sessionConnectionNotice').hidden = false;
  hostLossTimer = setTimeout(() => {
    hostLossTimer = null;
    if (hostPeerId && [...providers.values()].some(provider => provider.room?.webrtcConns.has(hostPeerId))) return;
    handleCollaboratorConnectionEnd('HOST-CONNECTION-LOST', 'The document owner closed or reloaded their tab, or the connection failed. The shared editor has been closed because changes can no longer be saved.');
  }, 2500);
}

async function handleCollaboratorConnectionEnd(code, message) {
  if (!isCollaboratorSession || collaboratorSessionEnded) return;
  collaboratorSessionEnded = true;
  if (hostLossTimer) clearTimeout(hostLossTimer);
  hostLossTimer = null;
  const canContinueOffline = offlineCopyApproved && offlineCopySaved && Boolean(vaultKey) && Boolean(activeDoc);
  await stopCollaboration();
  if (canContinueOffline) {
    isCollaboratorSession = false;
    guestSession = false;
    let localSaveError = '';
    try { await saveDocument(); }
    catch (error) { localSaveError = ` Local save failed: ${error.message}`; }
    el('activeDocument').hidden = false;
    el('emptyDocumentState').hidden = true;
    el('sessionClosedState').hidden = true;
    el('sessionConnectionNotice').textContent = `${code}: The owner connection ended. You are editing your approved encrypted offline copy; new changes will save on this device and will not reach the owner until you reconnect.${localSaveError}`;
    el('sessionConnectionNotice').hidden = false;
    el('saveState').textContent = localSaveError ? 'Offline copy save failed' : 'Editing offline copy';
    el('documentStatus').textContent = 'Owner disconnected · offline copy active';
    el('storageBadge').textContent = 'Encrypted offline copy';
    el('guestOfflineControls').hidden = true;
    renderCollaborationRoleControls();
    return;
  }
  el('activeDocument').hidden = true;
  el('emptyDocumentState').hidden = true;
  el('sessionClosedTitle').textContent = 'Shared connection ended';
  el('sessionClosedMessage').textContent = `${code}: ${message}`;
  el('sessionClosedState').hidden = false;
  el('documentStatus').textContent = 'Collaboration ended · edits stopped';
  el('peerStatus').textContent = 'Connection closed';
  el('peerDiagnostics').textContent = `${code}: ${message}`;
  el('collaborationDialog').open && el('collaborationDialog').close();
}

async function deleteDocument() {
  if (!activeDoc || !confirm(`Permanently delete “${activeDoc.title}” from this browser?`)) return;
  await stopCollaboration();
  await storeRequest('documents', 'readwrite', store => store.delete(activeDoc.id));
  cachedDocs.delete(activeDoc.id);
  activeDoc = null;
  if (ydoc) ydoc.destroy();
  ydoc = null; ytext = null; sharedVersions = null; sharedBranches = null; sharedMeta = null;
  el('activeDocument').hidden = true; el('emptyDocumentState').hidden = false;
  renderLibrary();
}

async function stopCollaboration() {
  for (const provider of providers.values()) provider.destroy();
  providers.clear();
  for (const timer of peerDiagnosticTimers.values()) clearTimeout(timer);
  peerDiagnosticTimers.clear();
  peerDiagnosticsByRoom.clear();
  if (hostLossTimer) clearTimeout(hostLossTimer);
  hostLossTimer = null;
  roomSynced = false;
  pendingHostHandshakes.clear();
  hostApprovalPrivateKeys.clear();
  expectedHostApprovalKeys.clear();
  renderPeerStatus();
}

function updatePeerStatus(message) {
  const status = el('peerStatus');
  if (!status) return;
  if (message) {
    status.textContent = message;
    return;
  }
  renderPeerStatus();
}

function renderPeerStatus() {
  const status = el('peerStatus');
  const detail = el('peerDiagnostics');
  if (!status || !detail) return;
  const diagnostics = [...peerDiagnosticsByRoom.values()];
  const connected = diagnostics.filter(item => item.connectedPeerIds.size > 0).length;
  const connecting = providers.size - connected;
  const waitingApprovals = pendingHostHandshakes.size;
  const summary = [];
  if (connected) summary.push(`${connected} collaborator${connected === 1 ? '' : 's'} connected`);
  if (connecting) summary.push(`${connecting} connection${connecting === 1 ? '' : 's'} starting`);
  if (waitingApprovals) summary.push(`${waitingApprovals} invite${waitingApprovals === 1 ? '' : 's'} awaiting approval`);
  status.textContent = summary.join(' · ') || 'No collaborators connected';

  const details = diagnostics.map(item => {
    if (item.synced && item.connectedPeerIds.size > 0) return 'P2P-SYNC-OK: Direct peer channel established and document synchronized.';
    const latestError = item.errors.at(-1);
    if (latestError) return `${latestError.code}: ${latestError.message}`;
    if (item.synced) return 'SYNC-OK: Document updates are syncing, but no direct WebRTC peer is confirmed in this browser context.';
    if (!item.timedOut) return `CONNECTING: Signaling ${item.signalingOpen}/${item.signalingTotal} online; ${item.announcedPeers} peer(s) discovered.`;
    if (item.signalingOpen === 0) return 'SIGNAL-001: Could not reach any signaling service. Check internet access, VPN, firewall, or browser extensions.';
    if (item.announcedPeers === 0) return 'SIGNAL-002: Signaling is reachable, but no peer was discovered. Confirm the guest is still connected and the reply matches this invite; otherwise create a fresh invite and reply.';
    return 'WEBRTC-ICE-001: A peer was discovered, but the direct channel did not open. The network may block WebRTC/UDP; this beta has no TURN relay.';
  });
  const pending = waitingApprovals ? [`INVITE-WAITING: ${waitingApprovals} invite reply/replies still need approval.`] : [];
  detail.textContent = [...details, ...pending].join(' ');
}

async function copyReplyCode() {
  await copyCode(el('replyOutput'));
}
async function copyCode(field) {
  try {
    await navigator.clipboard.writeText(field.value);
    el('peerStatus').textContent = 'Copied to clipboard.';
  } catch {
    field.focus(); field.select();
    const copied = document.execCommand('copy');
    el('peerStatus').textContent = copied ? 'Copied to clipboard.' : 'Select and copy the text above.';
  }
}

function encodeCode(value) { return toBase64(new TextEncoder().encode(JSON.stringify(value))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, ''); }
function decodeCode(value) {
  const normalized = value.trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!normalized || normalized.length > 10000) throw new Error('Code is empty or too large.');
  const bytes = fromBase64(normalized + '='.repeat((4 - normalized.length % 4) % 4));
  return JSON.parse(new TextDecoder().decode(bytes));
}
function isRoomId(value) { return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function toBase64(bytes) { let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary); }
function fromBase64(value) { return Uint8Array.from(atob(value), char => char.charCodeAt(0)); }
function safeFilename(value) { return value.trim().replace(/[^\p{L}\p{N}._ -]+/gu, '').replace(/\s+/g, '-').slice(0, 80) || 'document'; }
function downloadBlob(blob, filename) { const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
