const DB_NAME = 'myplan-local-documents-v1';
const DB_VERSION = 2;
import { DocumentPeerMesh } from './document-mesh.js';
import { columnName, evaluateSpreadsheet, spreadsheetSuggestions } from './spreadsheet-utils.js';
import QRCode from 'qrcode';
const PBKDF2_ITERATIONS = 600000;
const FILE_PIECE_SIZE = 1024 * 1024;
const FILE_FRAME_SIZE = 64 * 1024;
const IS_LOCAL_BETA = ['localhost', '127.0.0.1'].includes(location.hostname);
const signalingServersForRoom = room => IS_LOCAL_BETA
  ? ['ws://127.0.0.1:4444']
  : [`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/signal?room=${encodeURIComponent(room)}`];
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
let contentDoc;
let contentMeta;
let ytext;
const providers = new Map();
const directPeerMeshes = new Map();
const directPeerConnections = new Map();
const pendingFilePieces = new WeakMap();
const remoteMediaStreams = new Map();
let localVideoStream = null;
const peerDiagnosticsByRoom = new Map();
const peerDiagnosticTimers = new Map();
let sharedVersions;
let sharedBranches;
let sharedMeta;
let sharedChapters;
let sharedChapterTexts;
let sharedChat;
let sharedComments;
let sharedSuggestions;
let sharedEvidence;
let sharedParticipants;
let sharedFiles;
let sharedCallStates;
const autoAcceptingSuggestionIds = new Set();
let sharedVersionSyncRun = 0;
let ownerStateBroadcastTimer;
const ownerStateRevisions = new Map();
const ownerStateHeads = new Map();
const ownerStateTransfers = new Map();
let offlineRequests;
const pendingHostHandshakes = new Map();
const hostApprovalPrivateKeys = new Map();
const expectedHostApprovalKeys = new Map();
const roomPeerIdentity = new Map();
let activeSessionName = '';
let activeConnectionReceipt = null;
let pendingProofReviewHash = null;
let isSessionHost = false;
let isCollaboratorSession = false;
let collaboratorRole = 'edit';
let selectedDocumentQuote = '';
let selectedDocumentChapterId = '';
let collaborationParentBranch = null;
let collaborationBranch = null;
let offlineCopyApproved = false;
let offlineCopySaved = false;
let activeRoom = null;
let hostSeen = false;
let hostPeerId = null;
let hostLossTimer = null;
let collaboratorSessionEnded = false;
let pendingOfflineMerge = null;
let inviteMergePromptActive = false;
let continueInviteAfterMergeReview = false;
let pendingPeerInvite;
let saveTimer;
let renderTimer;
let pagePaginationTimer;
let isApplyingRemoteText = false;
let isApplyingVisualText = false;
let editorMode = 'document';
let offlineStorageAction = null;
let roomSynced = false;
let selectedBackupFile = null;
let selectedEncryptedDocumentFile = null;
let currentInviteQrSvg = '';
const decryptedChatMessages = new Map();
let sessionSigningIdentity = null;
let selectedSheetCell = 'A1';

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
  el('startNewVault').addEventListener('click', startNewLocalVault);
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
    el('newSpreadsheet').addEventListener('click', () => createDocument('spreadsheet').catch(error => showLibraryNotice(`Could not create a spreadsheet: ${error.message}`)));
    el('emptyNewSpreadsheet').addEventListener('click', () => createDocument('spreadsheet').catch(error => showLibraryNotice(`Could not create a spreadsheet: ${error.message}`)));
    el('spreadsheetGrid').addEventListener('click', event => { const cell = event.target.closest('[data-sheet-cell]'); if (cell) selectSpreadsheetCell(cell.dataset.sheetCell); });
    el('spreadsheetGrid').addEventListener('change', event => { const cell = event.target.closest('[data-sheet-cell]'); if (cell) commitSpreadsheetCell(cell.dataset.sheetCell, cell.value); });
    el('spreadsheetFormula').addEventListener('change', event => commitSpreadsheetCell(selectedSheetCell, event.target.value));
    el('spreadsheetAddRow').addEventListener('click', addSpreadsheetRow);
    el('spreadsheetChartForm').addEventListener('submit', addSpreadsheetChart);
    el('spreadsheetCharts').addEventListener('click', event => {
      const button = event.target.closest('[data-remove-chart]');
      if (!button || !canEditDraft()) return;
      const sheet = spreadsheetSheet();
      sheet.charts = (sheet.charts || []).filter(chart => chart.id !== button.dataset.removeChart);
      persistSpreadsheetSheet(sheet);
    });
    el('emptyToggleLibrary').addEventListener('click', toggleLibrary);
    el('documentTitle').addEventListener('input', () => { if (!activeDoc || !canEditDocument()) return; activeDoc.title = el('documentTitle').value; scheduleSave(); renderLibrary(); });
    el('markdownSource').addEventListener('input', updateMarkdown);
    el('chapterTabs').addEventListener('click', handleChapterTabClick);
    el('visualEditor').addEventListener('input', handleVisualInput);
    el('visualEditor').addEventListener('paste', pastePlainText);
    el('visualEditor').addEventListener('dblclick', editMathToken);
    el('documentList').addEventListener('click', openDocumentFromList);
    el('saveCheckpoint').addEventListener('click', createCheckpoint);
    el('verifyCommitChain').addEventListener('click', () => verifyCommitChain().catch(error => alert(`Could not verify commit history: ${error.message}`)));
    el('signDocumentState').addEventListener('click', () => signCurrentDocumentState().catch(error => alert(`Could not sign this state: ${error.message}`)));
    el('verifyDocumentProof').addEventListener('click', () => el('documentProofFile').click());
    el('documentProofFile').addEventListener('change', verifyDocumentProofFile);
    el('importDocumentProof').addEventListener('click', () => el('importDocumentProofFile').click());
    el('importDocumentProofFile').addEventListener('change', importDocumentProofFile);
    el('exportNonEndorsement').addEventListener('click', exportNonEndorsement);
    el('finishCollaboration').addEventListener('click', finishCollaboration);
    el('documentChatForm').addEventListener('submit', sendDocumentChatMessage);
    el('generateChatPassphrase').addEventListener('click', () => { el('documentChatPassphrase').value = generateMemorablePassphrase(); el('documentChatPassphrase').focus(); });
    el('documentChatMessages').addEventListener('click', handleEncryptedChatAction);
    el('suggestedChangesList').addEventListener('click', handleSuggestionAction);
    el('documentCommentForm').addEventListener('submit', addDocumentComment);
    el('suggestEditForm').addEventListener('submit', event => addEditSuggestion(event).catch(error => alert(`Could not submit edit proposal: ${error.message}`)));
    el('submitDocumentProposal').addEventListener('click', () => submitDocumentProposal().catch(error => alert(`Could not submit chapter proposal: ${error.message}`)));
    el('shareDocumentFile').addEventListener('change', event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) shareDocumentFile(file).catch(error => setFileShareStatus(error.message)); });
    el('joinVideoCall').addEventListener('click', joinVideoCall);
    el('leaveVideoCall').addEventListener('click', leaveVideoCall);
    el('resolveMergeMarkers').addEventListener('click', resolveExistingMergeMarkers);
    el('deleteDocument').addEventListener('click', deleteDocument);
    el('versionList').addEventListener('click', handleVersionAction);
    el('branchSelect').addEventListener('change', switchBranch);
    el('createBranch').addEventListener('click', createBranch);
    el('mergeBranch').addEventListener('click', mergeBranch);
    el('exportMarkdown').addEventListener('click', exportMarkdown);
    el('exportEncryptedDocument').addEventListener('click', openEncryptedDocumentExport);
    el('openPageSetup').addEventListener('click', openPageSetup);
    el('closePageSetup').addEventListener('click', () => el('pageSetupDialog').close());
    el('savePageSetup').addEventListener('click', () => savePageSettings());
    el('printSelectedChapters').addEventListener('click', printSelectedChapters);
    el('encryptedDocumentForm').addEventListener('submit', exportEncryptedDocument);
    el('generateDocumentPassphrase').addEventListener('click', () => {
      const passphrase = generateMemorablePassphrase();
      el('encryptedDocumentPassphrase').value = passphrase;
      el('encryptedDocumentPassphraseConfirm').value = passphrase;
      el('encryptedDocumentPassphrase').type = 'text';
      el('toggleDocumentPassphrase').textContent = 'Hide passphrase';
      el('toggleDocumentPassphrase').setAttribute('aria-pressed', 'true');
      el('documentPassphraseStatus').textContent = 'Generated passphrase is visible. Copy and save it before downloading.';
    });
    el('toggleDocumentPassphrase').addEventListener('click', toggleDocumentPassphraseVisibility);
    el('copyDocumentPassphrase').addEventListener('click', () => copyDocumentPassphrase().catch(() => {
      el('documentPassphraseStatus').textContent = 'Could not copy automatically. Select the visible passphrase and copy it manually.';
    }));
    el('closeEncryptedDocument').addEventListener('click', () => el('encryptedDocumentDialog').close());
    el('encryptedDocumentDialog').addEventListener('close', () => {
      el('encryptedDocumentForm').reset();
      el('encryptedDocumentPassphrase').type = 'password';
      el('toggleDocumentPassphrase').textContent = 'Show passphrase';
      el('toggleDocumentPassphrase').setAttribute('aria-pressed', 'false');
      el('documentPassphraseStatus').textContent = '';
      el('encryptedDocumentError').hidden = true;
    });
    el('importEncryptedDocument').addEventListener('change', chooseEncryptedDocumentImport);
    el('importEncryptedDocumentForm').addEventListener('submit', importEncryptedDocument);
    el('closeImportEncryptedDocument').addEventListener('click', () => el('importEncryptedDocumentDialog').close());
    el('importEncryptedDocumentDialog').addEventListener('close', () => { el('importEncryptedDocumentPassphrase').value = ''; selectedEncryptedDocumentFile = null; });
    el('importMarkdown').addEventListener('change', importMarkdown);
    el('importSpreadsheet').addEventListener('change', importSpreadsheetFile);
    el('downloadVaultBackup').addEventListener('click', downloadVaultBackup);
    el('restoreBackupLibrary').addEventListener('click', chooseVaultBackup);
    el('createInvite').addEventListener('click', createPeerInvite);
    el('copyInvite').addEventListener('click', () => copyCode(el('inviteInput')));
    el('copyInviteLink').addEventListener('click', () => copyCode(el('inviteLinkOutput')));
    el('downloadInviteQr').addEventListener('click', downloadInviteQr);
    el('shareInviteLink').addEventListener('click', shareInviteLink);
    el('answerInvite').addEventListener('click', answerPeerInvite);
    el('acceptReply').addEventListener('click', acceptPeerReply);
    el('retryCollaboration').addEventListener('click', retryCollaborationConnection);
    el('copyReply').addEventListener('click', copyReplyCode);
    el('shareReplyCode').addEventListener('click', shareReplyCode);
    el('shareReplyCode').hidden = typeof navigator.share !== 'function';
    el('documentFormattingToolbar').addEventListener('mousedown', event => { if (event.target.closest('button')) event.preventDefault(); });
    el('documentFormattingToolbar').addEventListener('click', applyDocumentToolbar);
    document.addEventListener('selectionchange', updateToolbarState);
    document.addEventListener('selectionchange', () => {
      const selection = window.getSelection();
      if (selection?.rangeCount && el('visualEditor').contains(selection.anchorNode)) {
        const quote = selection.toString().trim();
        if (quote) { selectedDocumentQuote = quote; selectedDocumentChapterId = activeDoc?.activeChapterId || ''; }
      }
    });
    el('visualEditor').addEventListener('keyup', updateToolbarState);
    el('visualEditor').addEventListener('mouseup', updateToolbarState);
    el('showDocumentView').addEventListener('click', () => setEditorMode('document'));
    el('showMarkdownSource').addEventListener('click', () => setEditorMode('source'));
    el('togglePageLayout').addEventListener('click', togglePageLayout);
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
    el('mergeOfflineDialog').addEventListener('close', () => {
      if (!inviteMergePromptActive) return;
      inviteMergePromptActive = false;
      createPeerInvite({ skipMergeCheck: true }).catch(error => updatePeerStatus(`Could not create the invite: ${error.message}`));
    });
    el('confirmMergeOffline').addEventListener('click', mergeOfflineDocument);
    el('applyOfflineMerge').addEventListener('click', applyOfflineMergeReview);
    el('mergeConflictList').addEventListener('click', handleMergeConflictChoice);
    el('closeMergeReview').addEventListener('click', () => el('mergeReviewDialog').close());
    el('mergeReviewDialog').addEventListener('close', () => {
      if (!continueInviteAfterMergeReview) return;
      continueInviteAfterMergeReview = false;
      pendingOfflineMerge = null;
      createPeerInvite({ skipMergeCheck: true }).catch(error => updatePeerStatus(`Could not create the invite: ${error.message}`));
    });
    el('closeVersionDiff').addEventListener('click', () => el('versionDiffDialog').close());
    el('joinInviteLink').addEventListener('click', joinFromInviteLink);
    el('requestOfflineCopy').addEventListener('click', requestOfflineCopyApproval);
    el('offlineCopyRequestList').addEventListener('click', handleOfflineCopyApproval);
    el('hostCollaboratorList').addEventListener('change', handleCollaboratorRoleChange);
    el('hostCollaboratorList').addEventListener('click', handleCollaboratorAccessAction);
    el('recentContactsList').addEventListener('click', handleRecentContactAction);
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
    const storedDocumentCount = (await getAllStoredDocuments()).length;
    const vaultMarkerMissing = !vaultMeta && storedDocumentCount > 0;
    hasLocalVault = Boolean(vaultMeta);
    el('vaultConfirmWrap').hidden = Boolean(vaultMeta);
    el('vaultPassword').autocomplete = vaultMeta ? 'current-password' : 'new-password';
    el('vaultUsername').value = vaultMeta?.username || '';
    el('vaultSubmit').textContent = vaultMeta ? 'Unlock documents' : 'Create encrypted vault';
    el('startNewVault').hidden = !vaultMeta || Boolean(pendingPeerInvite);
    el('startNewVaultHint').hidden = !vaultMeta || Boolean(pendingPeerInvite);
    el('vaultHeading').textContent = vaultMeta
      ? 'Unlock local documents'
      : vaultMarkerMissing ? 'Encrypted documents found' : 'Create a local document vault';
    el('vaultDescription').textContent = pendingPeerInvite
      ? 'This invitation can be joined as a temporary guest. No long-term encrypted storage is needed; only the document owner keeps the saved copy.'
      : vaultMeta
      ? `${storedDocumentCount ? `This browser has ${storedDocumentCount} encrypted document record${storedDocumentCount === 1 ? '' : 's'}. ` : ''}Enter the vault username and password created for this browser. These credentials are separate from your MyPlan account.`
      : vaultMarkerMissing
      ? `This browser contains ${storedDocumentCount} encrypted document record${storedDocumentCount === 1 ? '' : 's'}, but its vault unlock record is missing. Restore an encrypted backup to recover documents. Existing records will be preserved.`
      : 'Create a local username and password for an encrypted vault. These credentials are separate from your MyPlan account.';
    el('vaultForm').hidden = Boolean(pendingPeerInvite) || vaultMarkerMissing;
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
      const filePieces = database.objectStoreNames.contains('document-file-pieces')
        ? request.transaction.objectStore('document-file-pieces')
        : database.createObjectStore('document-file-pieces', { keyPath: 'id' });
      if (!filePieces.indexNames.contains('fileId')) filePieces.createIndex('fileId', 'fileId', { unique: false });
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

async function startNewLocalVault() {
  if (!hasLocalVault) return;
  const confirmed = confirm('This permanently deletes every encrypted document, saved file piece, and vault credential in this browser. There is no password recovery. Download an encrypted backup first if you may want these files later. Start a new empty vault?');
  if (!confirmed) return;
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(['documents', 'meta', 'document-file-pieces'], 'readwrite');
      transaction.objectStore('documents').clear();
      transaction.objectStore('meta').clear();
      transaction.objectStore('document-file-pieces').clear();
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error('Could not clear local vault data.'));
      transaction.onabort = () => reject(transaction.error || new Error('Could not clear local vault data.'));
    });
    hasLocalVault = false; vaultKey = null; cachedDocs.clear(); unreadableDocCount = 0;
    el('vaultForm').reset(); el('vaultUsername').value = ''; el('vaultPassword').autocomplete = 'new-password';
    el('vaultHeading').textContent = 'Create a local document vault';
    el('vaultDescription').textContent = 'Create an encrypted vault. Document content and titles are encrypted before they are saved on this device.';
    el('vaultSubmit').textContent = 'Create encrypted vault';
    el('vaultConfirmWrap').hidden = false;
    el('startNewVault').hidden = true; el('startNewVaultHint').hidden = true;
    el('vaultError').hidden = true;
  } catch (error) { showVaultError(`Could not create a new local vault: ${error.message}`); }
}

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

async function getDocumentSigningIdentity() {
  if (isSessionHost && activeRoom && activeConnectionReceipt) {
    const privateKey = hostApprovalPrivateKeys.get(activeRoom);
    if (privateKey) return { privateKey, publicKey: activeConnectionReceipt.invite.approvalPublicKey };
  }
  if (isCollaboratorSession) {
    if (!sessionSigningIdentity) {
      if (activeDoc.localSessionIdentity?.privateKey) {
        sessionSigningIdentity = {
          privateKey: await crypto.subtle.importKey('jwk', activeDoc.localSessionIdentity.privateKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']),
          publicKey: activeDoc.localSessionIdentity.publicKey
        };
      } else {
        const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
        sessionSigningIdentity = { privateKey: pair.privateKey, publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey) };
        activeDoc.localSessionIdentity = { privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey), publicKey: sessionSigningIdentity.publicKey, name: activeSessionName, role: collaboratorRole };
      }
    }
    if (!activeDoc.localSessionIdentity && sessionSigningIdentity.privateKey.extractable) {
      activeDoc.localSessionIdentity = { privateKey: await crypto.subtle.exportKey('jwk', sessionSigningIdentity.privateKey), publicKey: sessionSigningIdentity.publicKey, name: activeSessionName, role: collaboratorRole };
    }
    return sessionSigningIdentity;
  }
  if (activeDoc.localSessionIdentity?.privateKey) {
    return {
      privateKey: await crypto.subtle.importKey('jwk', activeDoc.localSessionIdentity.privateKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']),
      publicKey: activeDoc.localSessionIdentity.publicKey
    };
  }
  if (activeDoc.signingIdentity?.privateKey && activeDoc.signingIdentity?.publicKey) {
    const privateKey = await crypto.subtle.importKey('jwk', activeDoc.signingIdentity.privateKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    return { privateKey, publicKey: activeDoc.signingIdentity.publicKey };
  }
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  activeDoc.signingIdentity = { privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey), publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey) };
  return { privateKey: pair.privateKey, publicKey: activeDoc.signingIdentity.publicKey };
}

const canonicalJson = value => JSON.stringify(value);
async function sha256Hex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function signCurrentDocumentState() {
  if (!activeDoc) return;
  if (!canUseDocumentExport()) return alert('The document owner must approve an offline copy before you can sign document evidence.');
  if (isCollaboratorSession && !roomSynced) return alert('Wait until the shared document has synchronized before signing its state.');
  if (sharedEvidence) await syncAgreementEvidenceFromShare();
  storeCurrentChapterText();
  const state = { title: el('documentTitle').value.trim() || 'Untitled document', markdown: composeDocumentMarkdown(activeDoc) };
  const documentId = activeDoc.sharedDocumentId || sharedMeta?.get('document-id') || activeDoc.id;
  const stateHash = await sha256Hex(canonicalJson({ documentId, ...state }));
  const previousProof = [...(activeDoc.evidence || [])].reverse().find(item => item.format === 'myplan-document-state-proof');
  if (previousProof && previousProof.stateHash !== stateHash && pendingProofReviewHash !== stateHash) {
    pendingProofReviewHash = stateHash;
    showVersionDiff(previousProof.markdown, state.markdown, 'Review changes since the last imported signed state');
    alert('Review the diff, close it, then select Sign current state again to sign this exact version.');
    return;
  }
  pendingProofReviewHash = null;
  const signer = await getDocumentSigningIdentity();
  const receipt = activeConnectionReceipt || activeDoc.connectionReceipts?.at(-1) || null;
  const proofRole = isSessionHost ? 'host' : isCollaboratorSession ? collaboratorRole : activeDoc.localSessionIdentity?.role || 'owner';
  const signerName = isSessionHost ? receipt?.invite.hostName : isCollaboratorSession ? activeSessionName : activeDoc.localSessionIdentity?.name || 'Owner';
  const priorProof = [...(activeDoc.evidence || [])].reverse().find(item => item.format === 'myplan-document-state-proof') || null;
  const roleApproval = isCollaboratorSession && activeRoom ? sharedParticipants?.get(`guest:${activeRoom}`) || null : null;
  const statement = { format: 'myplan-document-state-proof', version: 1, documentId, sessionRoom: activeRoom || receipt?.invite.room || null, role: proofRole, signerName, connectionReceipt: receipt, roleApproval, priorProof, stateHash, title: state.title, markdown: state.markdown, signedAt: new Date().toISOString(), publicKey: signer.publicKey };
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer.privateKey, new TextEncoder().encode(canonicalJson(statement))));
  const proof = { ...statement, signature: toBase64(signature) };
  if (isSessionHost || isCollaboratorSession) {
    if (!sharedEvidence) throw new Error('The collaboration evidence stream is unavailable. Reconnect and try again.');
    if (!sharedEvidence.toArray().some(item => item.signature === proof.signature)) sharedEvidence.push([proof]);
    await syncAgreementEvidenceFromShare();
    updatePeerStatus('Signed state added to the shared agreement evidence.');
    return;
  }
  downloadBlob(new Blob([JSON.stringify(proof, null, 2)], { type: 'application/json' }), `myplan-state-proof-${stateHash.slice(0, 12)}.json`);
}

async function validateDocumentProof(proof, depth = 0) {
  if (depth > 50) throw new Error('Proof chain is too deep to verify.');
  if (proof.format !== 'myplan-document-state-proof' || proof.version !== 1 || !proof.publicKey || !proof.signature) throw new Error('Unsupported or incomplete proof file.');
  const statement = { format: proof.format, version: proof.version, documentId: proof.documentId, sessionRoom: proof.sessionRoom || null, role: proof.role || 'owner', signerName: proof.signerName, connectionReceipt: proof.connectionReceipt || null, ...(Object.hasOwn(proof, 'priorProof') ? { priorProof: proof.priorProof || null } : {}), stateHash: proof.stateHash, title: proof.title, markdown: proof.markdown, signedAt: proof.signedAt, publicKey: proof.publicKey };
  if (await sha256Hex(canonicalJson({ documentId: proof.documentId, title: proof.title, markdown: proof.markdown })) !== proof.stateHash) throw new Error('The document content does not match the signed digest.');
  const key = await crypto.subtle.importKey('jwk', proof.publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64(proof.signature), new TextEncoder().encode(canonicalJson(statement)))) throw new Error('The proof signature is invalid.');
  if (proof.connectionReceipt) {
    if (proof.roleApproval) {
      await verifyParticipantRecord(proof.roleApproval, proof.sessionRoom, proof.connectionReceipt.invite.approvalPublicKey);
      if (proof.roleApproval.role !== proof.role || proof.roleApproval.name !== proof.signerName || canonicalJson(proof.roleApproval.publicKey) !== canonicalJson(proof.publicKey)) throw new Error('The signed role approval does not match this proof signer.');
      await verifyConnectionReceipt(proof.connectionReceipt, proof.publicKey, proof.signerName, proof.roleApproval.receipt.invite.role);
    } else await verifyConnectionReceipt(proof.connectionReceipt, proof.publicKey, proof.signerName, proof.role);
  }
  if (statement.priorProof) {
    await validateDocumentProof(statement.priorProof, depth + 1);
    if (statement.priorProof.documentId !== proof.documentId) throw new Error('Prior proof belongs to a different document.');
  }
  return true;
}

async function syncAgreementEvidenceFromShare() {
  if (!sharedEvidence || !activeDoc) return;
  const documentId = activeDoc.sharedDocumentId || sharedMeta?.get('document-id') || (isSessionHost ? activeDoc.id : null);
  if (!documentId) return;
  activeDoc.evidence ||= [];
  for (const proof of sharedEvidence.toArray()) {
    if (!proof?.signature || proof.documentId !== documentId || activeDoc.evidence.some(item => item.signature === proof.signature)) continue;
    try {
      if (proof.format === 'myplan-non-endorsement') await validateNonEndorsement(proof);
      else await validateDocumentProof(proof);
      if (!activeDoc.evidence.some(item => item.signature === proof.signature)) activeDoc.evidence.push(proof);
    } catch { /* Invalid shared evidence is not shown as an agreement record. */ }
  }
  renderDocumentEvidence();
  if (isSessionHost || offlineCopyApproved || offlineCopySaved) scheduleSave();
}

async function importDocumentProofFile(event) {
  const file = event.target.files?.[0]; event.target.value = '';
  if (!canUseDocumentExport()) return alert('The document owner must approve an offline copy before importing agreement evidence.');
  if (!file || !activeDoc) return;
  if (file.size > 25 * 1024 * 1024) return alert('Proof file is larger than the 25 MB limit.');
  try {
    const proof = JSON.parse(await file.text());
    if (proof.format === 'myplan-non-endorsement') await validateNonEndorsement(proof);
    else await validateDocumentProof(proof);
    const documentId = activeDoc.sharedDocumentId || sharedMeta?.get('document-id') || activeDoc.id;
    if (proof.documentId !== documentId) throw new Error('This proof belongs to a different document.');
    activeDoc.evidence ||= [];
    if (activeDoc.evidence.some(item => item.signature === proof.signature)) return alert('This proof is already in the document evidence.');
    if ((isSessionHost || isCollaboratorSession) && sharedEvidence) {
      if (!sharedEvidence.toArray().some(item => item.signature === proof.signature)) sharedEvidence.push([proof]);
      await syncAgreementEvidenceFromShare();
    } else activeDoc.evidence.push(proof);
    await saveDocument(); renderDocumentEvidence();
    if (proof.format === 'myplan-non-endorsement') alert(`Imported ${proof.signerName || 'participant'}’s signed non-endorsement statement. This verifies the statement and key, not the truth of the claim that no signature exists.`);
    else {
      const prior = activeDoc.evidence.filter(item => item.format === 'myplan-document-state-proof' && item.signature !== proof.signature).at(-1);
      storeCurrentChapterText();
      const current = composeDocumentMarkdown(activeDoc);
      if (current !== proof.markdown && canEditDocument() && confirm(`Verified proof from ${proof.signerName || 'participant'}. Replace this document's current text with the signed state?`)) {
        showVersionDiff(current, proof.markdown, 'Imported signed state changes');
        activeDoc.title = proof.title; el('documentTitle').value = proof.title;
        applyChapterSnapshot([{ id: crypto.randomUUID(), title: 'Imported signed state', markdown: proof.markdown }]);
        await saveDocument();
      } else if (current !== proof.markdown) showVersionDiff(current, proof.markdown, canEditDocument() ? 'Imported signed state changes' : 'Verified signed state (view only)');
      else if (prior) showVersionDiff(prior.markdown, proof.markdown, 'Imported signed state changes');
      else alert(`Imported and verified ${proof.signerName || 'participant'}’s signed state.`);
    }
  } catch (error) { alert(`Could not import proof: ${error.message}`); }
}

function renderDocumentEvidence() {
  const list = el('documentEvidenceList');
  if (!list) return;
  list.replaceChildren();
  (activeDoc?.evidence || []).forEach(proof => {
    const row = document.createElement('article'); row.className = 'collaboration-message';
    const label = document.createElement('small'); label.textContent = `${proof.signerName || 'Unknown signer'} · ${proof.signedAt} · ${proof.format === 'myplan-non-endorsement' ? 'non-endorsement statement' : proof.role || 'owner'}`;
    const digest = document.createElement('p'); digest.textContent = proof.stateHash;
    row.append(label, digest); list.append(row);
  });
}

async function exportNonEndorsement() {
  if (!activeDoc || !canUseDocumentExport()) return alert('The document owner must approve an offline copy before you can sign evidence.');
  if (isCollaboratorSession && !roomSynced) return alert('Wait until the shared document has synchronized before signing evidence.');
  if (sharedEvidence) await syncAgreementEvidenceFromShare();
  const evidence = sharedEvidence?.toArray() || activeDoc?.evidence || [];
  const proof = [...evidence].reverse().find(item => item.format === 'myplan-document-state-proof');
  if (!proof) return alert('Import the completed signed document proof first.');
  await validateDocumentProof(proof);
  const signer = await getDocumentSigningIdentity();
  const statement = { format: 'myplan-non-endorsement', version: 1, documentId: proof.documentId, stateHash: proof.stateHash, reviewedSignature: proof.signature, claim: 'This key does not endorse the referenced state and did not sign the included proof.', signerName: isCollaboratorSession ? activeSessionName : activeDoc.localSessionIdentity?.name || 'Owner', connectionReceipt: activeConnectionReceipt || activeDoc.connectionReceipts?.at(-1) || null, signedAt: new Date().toISOString(), publicKey: signer.publicKey };
  const signature = toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer.privateKey, new TextEncoder().encode(canonicalJson(statement)))));
  const signedEvidence = { ...statement, signature };
  if (isSessionHost || isCollaboratorSession) {
    if (!sharedEvidence) throw new Error('The collaboration evidence stream is unavailable. Reconnect and try again.');
    sharedEvidence.push([signedEvidence]);
    await syncAgreementEvidenceFromShare();
    updatePeerStatus('Signed non-endorsement statement added to the shared agreement evidence.');
    return;
  }
  downloadBlob(new Blob([JSON.stringify(signedEvidence, null, 2)], { type: 'application/json' }), `myplan-non-endorsement-${proof.stateHash.slice(0, 12)}.json`);
}

async function validateNonEndorsement(item) {
  const { signature, ...statement } = item;
  if (item.version !== 1 || !item.documentId || !item.stateHash || !item.reviewedSignature || !item.publicKey || !signature) throw new Error('Incomplete non-endorsement statement.');
  const hasReferencedProof = activeDoc?.evidence?.some(proof => proof.format === 'myplan-document-state-proof' && proof.signature === item.reviewedSignature && proof.stateHash === item.stateHash);
  if (!hasReferencedProof) throw new Error('Import the referenced signed document proof before its non-endorsement statement.');
  const key = await crypto.subtle.importKey('jwk', item.publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64(signature), new TextEncoder().encode(canonicalJson(statement)))) throw new Error('Non-endorsement signature is invalid.');
  if (item.connectionReceipt) await verifyConnectionReceipt(item.connectionReceipt, item.publicKey, item.signerName, item.connectionReceipt.reply?.signerPublicKey === item.publicKey ? item.connectionReceipt.reply.signerName === item.signerName ? item.connectionReceipt.invite.role : '' : 'host');
}

async function verifyDocumentProofFile(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!canUseDocumentExport()) return alert('The document owner must approve an offline copy before reviewing document proofs.');
  if (!file) return;
  try {
    const proof = JSON.parse(await file.text());
    if (proof.format === 'myplan-non-endorsement') {
      await validateNonEndorsement(proof);
      alert(`Valid signed non-endorsement statement from ${proof.signerName || 'participant'}. It verifies the claim and key, not whether an undisclosed signature exists.`);
      return;
    }
    await validateDocumentProof(proof);
    alert(`Valid signed document state from ${proof.signedAt}. Digest: ${proof.stateHash}`);
  } catch (error) { alert(`Proof verification failed: ${error.message}`); }
}

async function verifyCommitChain() {
  const versions = activeDoc?.versions || [];
  const indexed = new Map(versions.map(version => [version.id, version]));
  let checked = 0;
  for (const version of versions) {
    if (!version.commitHash || !version.signature || !version.signerPublicKey) continue;
    const parent = version.parentId ? indexed.get(version.parentId) : null;
    if (version.parentId && !parent) throw new Error(`Commit ${version.id} refers to a missing parent.`);
    if (parent?.commitHash && version.parentHash !== parent.commitHash) throw new Error(`Commit ${version.id} has a broken parent link.`);
    const body = { id: version.id, parentId: version.parentId, parentHash: version.parentHash || null, branch: version.branch, at: version.at, title: version.title, markdown: version.markdown, chapters: version.chapters || [], activeChapterId: version.activeChapterId || '', note: version.note || '' };
    if (await sha256Hex(canonicalJson(body)) !== version.commitHash) throw new Error(`Commit ${version.id} content or hash was changed.`);
    const key = await crypto.subtle.importKey('jwk', version.signerPublicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64(version.signature), new TextEncoder().encode(version.commitHash))) throw new Error(`Commit ${version.id} signature is invalid.`);
    if (version.ownerApproval && !await verifyOwnerRevisionSignature(version)) throw new Error(`Owner signature for revision ${version.id} is invalid.`);
    if (isCollaboratorSession && version.sessionRoom && !version.ownerApproval) throw new Error(`Revision ${version.id} has no owner approval signature.`);
    checked += 1;
  }
  if (!checked) return alert('No signed commits were found. Existing older commits are not retroactively signed.');
  alert(`Verified ${checked} signed commit${checked === 1 ? '' : 's'}. Older unsigned history, if any, is outside this cryptographic chain.`);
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
    const username = el('vaultUsername').value.trim();
    const passphrase = el('vaultPassword').value;
    const existing = await getMeta('vault');
    if (!username || username.length > 80) return showVaultError('Enter a vault username of 1 to 80 characters.');
    if (!existing) {
      if (!passphrase) return showVaultError('Enter a passphrase to protect this vault.');
      if (passphrase !== el('vaultPasswordConfirm').value) return showVaultError('The passphrases do not match.');
      try {
        const salt = crypto.getRandomValues(new Uint8Array(16));
        vaultKey = await deriveVaultKey(passphrase, salt);
        const marker = await encryptPayload({ check: 'myplan-local-document-vault-v1' }, 'vault-check');
        await putMeta({ key: 'vault', username, salt: toBase64(salt), ...marker });
        hasLocalVault = true;
      } catch (error) {
        vaultKey = null;
        return showVaultError(describeVaultError(error, 'create'));
      }
    } else {
      try {
      if (existing.username && existing.username.toLocaleLowerCase() !== username.toLocaleLowerCase()) {
        return showVaultError('That username does not match the local vault on this device.');
      }
      vaultKey = await deriveVaultKey(passphrase, fromBase64(existing.salt));
      const check = await decryptPayload({ id: 'vault-check', iv: existing.iv, ciphertext: existing.ciphertext });
      if (check.check !== 'myplan-local-document-vault-v1') throw new Error('Incorrect passphrase.');
      if (!existing.username) await putMeta({ ...existing, username });
      } catch (error) {
        vaultKey = null;
        return showVaultError(describeVaultError(error, 'unlock'));
      }
    }
    el('vaultPassword').value = '';
    el('vaultPasswordConfirm').value = '';
    el('vaultUsername').value = '';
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
  if (contentDoc) contentDoc.destroy();
  ydoc = null; contentDoc = null; contentMeta = null; ytext = null; sharedVersions = null; sharedBranches = null; sharedMeta = null; sharedChapterTexts = null; sharedParticipants = null; sharedFiles = null; sharedCallStates = null; sharedSuggestions = null; sharedEvidence = null;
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
  el('startNewVault').hidden = !hasLocalVault;
  el('startNewVaultHint').hidden = !hasLocalVault;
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
    const title = document.createElement('strong'); title.textContent = `${doc.type === 'spreadsheet' ? '▦ ' : ''}${doc.title || 'Untitled document'}`;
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
  renderRecentContacts();
  if (dialog && !dialog.open) dialog.showModal();
}

function renderRecentContacts() {
  const list = el('recentContactsList');
  if (!list) return;
  list.replaceChildren();
  const contacts = [...(activeDoc?.recentContacts || [])].sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  if (!contacts.length) { list.textContent = 'No saved collaborator codes for this document yet.'; return; }
  for (const contact of contacts) {
    const row = document.createElement('div'); row.className = 'recent-contact-row';
    const name = document.createElement('strong'); name.className = 'recent-contact-name'; name.textContent = `${contact.name || 'Collaborator'} · ${contact.role || 'edit'}`;
    const actions = document.createElement('div'); actions.className = 'recent-contact-actions';
    for (const [action, label] of [['invite', 'Copy invite'], ['reply', 'Copy reply'], ['fresh-invite', 'New invite'], ['remove', 'Remove']]) {
      if (action === 'fresh-invite' && !isSessionHost) continue;
      const button = document.createElement('button'); button.type = 'button'; button.className = action === 'remove' ? 'btn-danger' : 'btn-secondary'; button.dataset.contactRoom = contact.room; button.dataset.contactAction = action; button.textContent = label;
      actions.append(button);
    }
    row.append(name, actions); list.append(row);
  }
}

async function rememberRecentContact(receipt) {
  if (!activeDoc || !vaultKey || (isCollaboratorSession && !offlineCopyApproved) || !receipt?.invite?.room || !receipt.reply) return;
  activeDoc.recentContacts ||= [];
  const name = isSessionHost ? receipt.reply.signerName : receipt.invite.hostName;
  const role = isSessionHost ? receipt.invite.role : 'host';
  activeDoc.recentContacts = [
    ...activeDoc.recentContacts.filter(contact => contact.room !== receipt.invite.room),
    { room: receipt.invite.room, name: String(name || 'Collaborator').slice(0, 80), role, invite: receipt.invite, reply: receipt.reply, updatedAt: Date.now() }
  ].slice(-50);
  await saveDocument(); renderRecentContacts();
}

async function handleRecentContactAction(event) {
  const button = event.target.closest('[data-contact-action]');
  if (!button || !activeDoc) return;
  const contact = (activeDoc.recentContacts || []).find(item => item.room === button.dataset.contactRoom);
  if (!contact) return;
  if (button.dataset.contactAction === 'remove') {
    activeDoc.recentContacts = activeDoc.recentContacts.filter(item => item.room !== contact.room);
    await saveDocument(); renderRecentContacts(); return;
  }
  if (button.dataset.contactAction === 'fresh-invite') {
    if (!isSessionHost) return;
    el('inviteRole').value = ['view', 'comment', 'edit'].includes(contact.role) ? contact.role : 'view';
    el('collaborationHostName').value ||= activeDoc.title || 'Document host';
    await createPeerInvite(); return;
  }
  const code = button.dataset.contactAction === 'invite' ? encodeCode(contact.invite) : encodeCode(contact.reply);
  const text = button.dataset.contactAction === 'invite'
    ? `${location.origin}/documents.html?invite=${encodeURIComponent(code)}`
    : code;
  const label = button.dataset.contactAction === 'invite' ? 'Invite link' : 'Reply code';
  try { await navigator.clipboard.writeText(text); el('peerStatus').textContent = `${label} copied. If the room ended, ask the collaborator to use a fresh invite.`; }
  catch { prompt(`Copy ${label.toLowerCase()}:`, text); }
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
  if (!activeDoc.ownerStateRevision) return updatePeerStatus('Wait for the owner-signed document snapshot before saving an offline copy.');
  if (vaultKey) return persistOfflineCopy();
  offlineStorageAction = 'save';
  configureOfflineStorageDialog();
  el('offlineStorageDialog').showModal();
}

async function requestOfflineMerge() {
  if (!canEditDocument() || !activeDoc || !canUseDocumentExport()) return;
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
  if (!activeDoc.ownerStateRevision) throw new Error('Wait for the owner-signed document snapshot before saving an offline copy.');
  if (!Object.hasOwn(activeDoc, 'forkBaseMarkdown')) activeDoc.forkBaseMarkdown = '';
  guestSession = false;
  offlineCopySaved = true;
  activeDoc.offlineCopyApproved = true;
  activeDoc.offlineCopySaved = true;
  try { await rememberRecentContact(activeConnectionReceipt); await saveDocument(); }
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
  const activeRequest = isCollaboratorSession && activeRoom ? offlineRequests.get(`${activeRoom}:${ydoc.clientID}`) : null;
  if (isCollaboratorSession && activeRequest?.status !== 'approved') offlineCopyApproved = false;
  renderCollaborationRoleControls();
  el('guestOfflineControls').hidden = !isCollaboratorSession;
  el('hostOfflineControls').hidden = !isSessionHost;
  if (isCollaboratorSession && activeRoom) {
    const request = offlineRequests.get(`${activeRoom}:${ydoc.clientID}`);
    if (request?.status === 'approved') {
      offlineCopyApproved = false;
      renderCollaborationRoleControls();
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
        renderCollaborationRoleControls();
        el('offlineCopyApprovalStatus').textContent = offlineCopySaved
          ? 'Owner approval verified. Offline copy saved on this device.'
          : 'Owner approval verified. Save the local copy below before the connection ends.';
        el('requestOfflineCopy').hidden = true;
        el('makeOfflineCopy').hidden = offlineCopySaved;
        el('makeOfflineCopy').disabled = !roomSynced || !activeDoc?.ownerStateRevision;
        renderCollaborationRoleControls();
        if (vaultKey && !offlineCopySaved && activeDoc?.ownerStateRevision) persistOfflineCopy().catch(error => { el('offlineCopyApprovalStatus').textContent = `Approved, but saving failed: ${error.message}`; });
        else if (!activeDoc?.ownerStateRevision) el('offlineCopyApprovalStatus').textContent = 'Approval verified. Waiting for the owner-signed document snapshot before saving.';
      }).catch(() => {
        offlineCopyApproved = false;
        renderCollaborationRoleControls();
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
  const offlineAccess = canUseDocumentExport();
  el('vaultBackupActions').hidden = !vaultKey || guestSession || collaborator;
  el('createInvite').hidden = collaborator;
  el('inviteShareExtras').hidden = collaborator || !el('inviteLinkOutput').value;
  el('inviteLinkOutput').closest('label').hidden = collaborator;
  el('copyInviteLink').hidden = collaborator;
  el('joinInviteLinkLabel').hidden = collaborator;
  el('joinInviteLink').hidden = collaborator;
  document.querySelector('.manual-invite').hidden = collaborator;
  el('replyInput').closest('label').hidden = collaborator;
  el('acceptReply').hidden = collaborator;
  el('replyOutput').closest('label').hidden = host;
  el('copyReply').hidden = host;
  el('shareReplyCode').hidden = host || typeof navigator.share !== 'function';
  el('exportMarkdown').hidden = !offlineAccess;
  el('exportEncryptedDocument').hidden = !offlineAccess;
  el('signDocumentState').hidden = !offlineAccess;
  el('signDocumentState').textContent = collaborator || host ? 'Sign and add to agreement' : 'Sign current state';
  el('verifyDocumentProof').hidden = !offlineAccess;
  el('importDocumentProof').hidden = !offlineAccess;
  el('exportNonEndorsement').hidden = !offlineAccess;
  el('openPageSetup').hidden = !offlineAccess;
  el('documentProofFile').disabled = !offlineAccess;
  el('importDocumentProofFile').disabled = !offlineAccess;
  el('deleteDocument').hidden = collaborator;
  el('finishCollaboration').hidden = !host;
  el('saveCheckpoint').hidden = collaborator;
  el('createBranch').hidden = collaborator;
  el('mergeBranch').hidden = collaborator;
  el('documentCommentForm').hidden = !canCommentOnDocument();
  el('suggestEditForm').hidden = !canSuggestDocumentEdits();
  renderDocumentProposalSubmitButton();
  el('mergeOfflineCopy').hidden = collaborator;
  el('documentFilePanel').hidden = collaborator && (collaboratorRole !== 'edit' || !offlineAccess);
  el('shareDocumentFile').closest('label').hidden = collaborator && (collaboratorRole !== 'edit' || !offlineAccess);
  el('shareDocumentFile').disabled = collaborator && (collaboratorRole !== 'edit' || !offlineAccess);
  renderSharedFiles();
}

function canEditDocument() {
  return !isCollaboratorSession;
}

function canEditDraft() {
  return canEditDocument() || (isCollaboratorSession && collaboratorRole === 'edit');
}

function canCommentOnDocument() {
  return !isCollaboratorSession || collaboratorRole === 'comment' || collaboratorRole === 'edit';
}

function canSuggestDocumentEdits() {
  return isCollaboratorSession && (collaboratorRole === 'comment' || collaboratorRole === 'edit');
}

function canUseDocumentExport() {
  return !isCollaboratorSession || offlineCopyApproved;
}

function renderDocumentProposalSubmitButton() {
  const draftCount = Object.keys(activeDoc?.pendingProposalDrafts || {}).length;
  const button = el('submitDocumentProposal');
  button.hidden = !isCollaboratorSession || collaboratorRole !== 'edit' || !draftCount;
  button.textContent = `Submit ${draftCount || 1} chapter proposal${draftCount === 1 ? '' : 's'} for owner review`;
}

function applyCollaboratorRole() {
  const readOnly = isCollaboratorSession && collaboratorRole === 'view';
  const commenter = isCollaboratorSession && collaboratorRole === 'comment';
  const collaborator = isCollaboratorSession;
  const draftEditor = collaborator && collaboratorRole === 'edit';
  el('documentTitle').readOnly = collaborator;
  el('visualEditor').contentEditable = String(!collaborator || draftEditor);
  el('markdownSource').readOnly = collaborator && !draftEditor;
  el('documentFormattingToolbar').hidden = (collaborator && !draftEditor) || editorMode !== 'document';
  el('showMarkdownSource').hidden = collaborator && !draftEditor;
  if (activeDoc) el('markdownSource').value = draftEditor
    ? activeDoc.pendingProposalDrafts?.[activeDoc.activeChapterId]?.proposed ?? currentChapter()?.markdown ?? ''
    : collaborator ? currentChapter()?.markdown ?? '' : el('markdownSource').value;
  el('documentCommentForm').hidden = !canCommentOnDocument();
  el('suggestEditForm').hidden = !canSuggestDocumentEdits();
  el('sharedRoleNotice').hidden = !collaborator;
  el('sharedRoleNotice').textContent = readOnly
    ? 'View access: read the owner-approved document, chat, and join the call. Comments and edit proposals are disabled.'
    : commenter
      ? 'Your commenter access lets you chat, comment, and suggest replacements. Only the document owner can accept changes into the shared document.'
      : 'Your editor access lets you edit a local chapter draft and submit it as a proposal. The owner can require review or choose to auto-accept your proposals.';
  if (activeDoc?.type === 'spreadsheet') renderSpreadsheet();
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

function findCollaboratorClientId(record) {
  const provider = providers.get(record.room);
  if (!provider) return null;
  for (const [clientId, state] of provider.awareness.getStates()) {
    if (state?.myplanParticipantId === record.id) return clientId;
  }
  return null;
}

function renderHostCollaboratorControls() {
  const list = el('hostCollaboratorList');
  if (!list) return;
  list.replaceChildren();
  if (!isSessionHost || !sharedParticipants) return;
  const collaborators = [...sharedParticipants.values()].filter(record => record?.role !== 'host');
  if (!collaborators.length) { list.textContent = 'No collaborators in this session.'; return; }
  for (const record of collaborators) {
    const connection = directPeerConnections.get(record.id);
    if (!connection?.peer?.connected) continue;
    const row = document.createElement('div'); row.className = 'host-collaborator-row';
    const name = document.createElement('span'); name.className = 'host-collaborator-name'; name.textContent = record.name || 'Collaborator';
    const role = document.createElement('label'); role.className = 'host-collaborator-role'; role.textContent = 'Role ';
    const select = document.createElement('select'); select.dataset.collaboratorId = record.id; select.dataset.collaboratorRoom = record.room;
    for (const [value, label] of [['view', 'Viewer'], ['comment', 'Commenter'], ['edit', 'Editor']]) {
      const option = new Option(label, value); option.selected = record.role === value; select.add(option);
    }
    role.append(select);
    const policyLabel = document.createElement('label'); policyLabel.className = 'host-collaborator-role'; policyLabel.textContent = 'Edits ';
    const policy = document.createElement('select'); policy.dataset.editPolicyId = record.id;
    for (const [value, label] of [['review', 'Require review'], ['auto', 'Auto-accept']]) {
      const option = new Option(label, value); option.selected = (record.editPolicy || 'review') === value; policy.add(option);
    }
    policy.disabled = record.role !== 'edit';
    policyLabel.append(policy);
    const clientId = findCollaboratorClientId(record);
    const access = clientId === null ? null : offlineRequests?.get(`${record.room}:${clientId}`);
    const grant = document.createElement('button'); grant.type = 'button'; grant.className = access?.status === 'approved' ? 'btn-secondary' : 'btn-primary';
    grant.dataset.copyAccess = 'true'; grant.dataset.collaboratorId = record.id; grant.dataset.collaboratorRoom = record.room;
    grant.disabled = clientId === null;
    grant.textContent = access?.status === 'approved' ? 'Remove offline-copy access' : 'Grant offline-copy access';
    row.append(name, role, policyLabel, grant); list.append(row);
  }
  if (!list.children.length) list.textContent = 'Waiting for a collaborator to finish connecting.';
}

async function handleCollaboratorRoleChange(event) {
  const policySelect = event.target.closest('select[data-edit-policy-id]');
  const select = event.target.closest('select[data-collaborator-id]');
  if ((!select && !policySelect) || !isSessionHost || !sharedParticipants) return;
  const recordId = select?.dataset.collaboratorId || policySelect?.dataset.editPolicyId;
  const record = sharedParticipants.get(recordId);
  if (!record) return renderHostCollaboratorControls();
  const nextRole = select?.value || record.role;
  const nextPolicy = policySelect?.value || record.editPolicy || 'review';
  if (!['view', 'comment', 'edit'].includes(nextRole) || !['review', 'auto'].includes(nextPolicy)) return renderHostCollaboratorControls();
  if (policySelect && record.role !== 'edit') return renderHostCollaboratorControls();
  try { await verifyParticipantRecord(record, record.room, expectedHostApprovalKeys.get(record.room)); }
  catch { updatePeerStatus('Could not verify this collaborator’s owner-approved roster entry.'); return renderHostCollaboratorControls(); }
  const connection = directPeerConnections.get(record.id);
  if (!connection?.peer?.connected) { updatePeerStatus('Permission changes require the collaborator to be connected.'); return renderHostCollaboratorControls(); }
  try {
    const updated = await addOwnerApprovals({ ...record, role: nextRole, editPolicy: nextPolicy });
    sharedParticipants.set(record.id, updated);
    updatePeerStatus(`${record.name || 'Collaborator'} permissions updated.`);
  } catch (error) {
    updatePeerStatus(`Could not sign the permission change: ${error.message}`);
    renderHostCollaboratorControls();
  }
}

async function handleCollaboratorAccessAction(event) {
  const button = event.target.closest('button[data-copy-access]');
  if (!button || !isSessionHost || !offlineRequests) return;
  const record = sharedParticipants?.get(button.dataset.collaboratorId);
  if (!record || !directPeerConnections.get(record.id)?.peer?.connected) return updatePeerStatus('Offline-copy access can only be changed while the collaborator is connected.');
  try { await verifyParticipantRecord(record, record.room, expectedHostApprovalKeys.get(record.room)); }
  catch { return updatePeerStatus('Could not verify this collaborator’s owner-approved roster entry.'); }
  const clientId = findCollaboratorClientId(record);
  if (clientId === null) return updatePeerStatus('The collaborator is still synchronizing; try again shortly.');
  const key = `${record.room}:${clientId}`;
  const previous = offlineRequests.get(key);
  const approved = previous?.status !== 'approved';
  const decision = { room: record.room, clientId, requestId: previous?.requestId || crypto.randomUUID(), status: approved ? 'approved' : 'denied', requestedAt: previous?.requestedAt || Date.now(), decidedAt: Date.now() };
  if (approved) {
    const privateKey = hostApprovalPrivateKeys.get(record.room);
    if (!privateKey) return updatePeerStatus('This session cannot sign offline-copy approvals.');
    const message = new TextEncoder().encode(`myplan-offline-copy-approval-v1|${record.room}|${clientId}|${decision.requestId}`);
    try { decision.signature = toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, message))); }
    catch (error) { return updatePeerStatus(`Could not sign offline-copy access: ${error.message}`); }
  }
  offlineRequests.set(key, decision);
  updatePeerStatus(approved ? `Offline-copy access granted to ${record.name || 'collaborator'}.` : `Future offline-copy access removed for ${record.name || 'collaborator'}. Any copy already saved remains on their device.`);
}

async function showOfflineMergeChoices(choices = null) {
  await refreshLibrary();
  choices ||= [...cachedDocs.entries()].filter(([id, doc]) => id !== activeDoc?.id && doc.sharedDocumentId === activeDoc?.id && typeof doc.forkBaseMarkdown === 'string');
  const select = el('localMergeSelect');
  select.replaceChildren(...choices.map(([id, doc]) => new Option(doc.title || 'Offline copy', id)));
  el('mergeOfflineNotice').textContent = choices.length
    ? 'The selected copy is merged against the shared version it was originally copied from.'
    : 'No saved offline copies with a merge base were found in this vault.';
  el('confirmMergeOffline').disabled = !choices.length;
  el('closeMergeOffline').textContent = inviteMergePromptActive ? 'Skip merge and continue' : 'Cancel';
  el('mergeOfflineDialog').showModal();
}

async function mergeOfflineDocument() {
  if (!canEditDocument()) return;
  const local = cachedDocs.get(el('localMergeSelect').value);
  if (!local || !activeDoc) return;
  storeCurrentChapterText();
  const baseChapters = Array.isArray(local.forkBaseChapters) && local.forkBaseChapters.length
    ? local.forkBaseChapters
    : [{ id: local.chapters?.[0]?.id || activeDoc.chapters[0].id, title: activeDoc.chapters[0].title, markdown: local.forkBaseMarkdown || '' }];
  const base = serializeChaptersForMerge(baseChapters);
  const shared = serializeChaptersForMerge(activeDoc.chapters);
  const offline = serializeChaptersForMerge(local.chapters?.length ? local.chapters : [{ id: baseChapters[0].id, title: local.title || 'Chapter 1', markdown: local.markdown || '' }]);
  const merged = mergeThreeWayText(base, shared, offline);
  continueInviteAfterMergeReview = inviteMergePromptActive;
  inviteMergePromptActive = false;
  el('mergeOfflineDialog').close();
  pendingOfflineMerge = {
    title: local.title || 'Offline copy',
    current: shared,
    base,
    offline,
    chapterMerge: true,
    note: `Merge offline copy: ${local.title || 'Untitled document'}`,
    segments: splitMergeConflictMarkers(merged)
  };
  renderOfflineMergeReview();
  el('mergeReviewDialog').showModal();
}

function serializeChaptersForMerge(chapters) {
  return chapters.map(chapter => `<!-- MYPLAN_CHAPTER:${chapter.id} -->\n${String(chapter.title || 'Untitled chapter').replace(/[\r\n]/g, ' ')}\n\n${chapter.markdown || ''}`).join('\n\n');
}

function parseChaptersFromMerge(text, previousChapters = []) {
  const marker = /<!-- MYPLAN_CHAPTER:([A-Za-z0-9-]{1,100}) -->\n/g;
  const matches = [...text.matchAll(marker)];
  if (!matches.length || matches.length > 200) return [];
  const previous = new Map(previousChapters.map(chapter => [chapter.id, chapter]));
  return matches.map((match, index) => {
    const start = match.index + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index : text.length;
    const chunk = text.slice(start, end).replace(/^\s*\n/, '').replace(/\n+$/, '');
    const lineBreak = chunk.indexOf('\n');
    const title = (lineBreak < 0 ? chunk : chunk.slice(0, lineBreak)).trim() || previous.get(match[1])?.title || 'Untitled chapter';
    const markdown = lineBreak < 0 ? '' : chunk.slice(lineBreak + 1).replace(/^\n/, '');
    return { id: match[1], title: title.slice(0, 160), markdown };
  });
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
  if (pendingOfflineMerge.chapterMerge) storeCurrentChapterText();
  const liveCurrent = pendingOfflineMerge.chapterMerge ? serializeChaptersForMerge(activeDoc.chapters) : el('markdownSource').value;
  if (liveCurrent !== pendingOfflineMerge.current) {
    pendingOfflineMerge.current = liveCurrent;
    pendingOfflineMerge.segments = splitMergeConflictMarkers(mergeThreeWayText(pendingOfflineMerge.base, liveCurrent, pendingOfflineMerge.offline));
    renderOfflineMergeReview();
    el('mergeReviewSummary').textContent = 'The shared document changed while you were reviewing. The merge was refreshed; check the conflicts again.';
    return;
  }
  const merged = composeOfflineMerge();
  if (pendingOfflineMerge.chapterMerge) {
    const chapters = parseChaptersFromMerge(merged, activeDoc.chapters);
    if (!chapters.length) { el('mergeReviewSummary').textContent = 'Could not read the merged chapter layout. The document was not changed.'; return; }
    applyChapterSnapshot(chapters, activeDoc.activeChapterId);
  } else { el('markdownSource').value = merged; updateMarkdown(); }
  el('versionNote').value = pendingOfflineMerge.note || `Merge offline copy: ${pendingOfflineMerge.title}`;
  await createCheckpoint();
  const createInviteAfterMerge = continueInviteAfterMergeReview;
  continueInviteAfterMergeReview = false;
  el('mergeReviewDialog').close();
  el('saveState').textContent = 'Offline copy merged';
  pendingOfflineMerge = null;
  if (createInviteAfterMerge) createPeerInvite({ skipMergeCheck: true }).catch(error => updatePeerStatus(`Could not create the invite: ${error.message}`));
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

async function createDocument(type = 'text') {
  if (activeDoc) await saveDocument();
  await stopCollaboration();
  isSessionHost = false; isCollaboratorSession = false; offlineCopyApproved = false; offlineCopySaved = false; activeRoom = null; collaboratorSessionEnded = false;
  const id = crypto.randomUUID();
  const chapterId = crypto.randomUUID();
  const sheet = { rows: 30, columns: 12, cells: {} };
  activeDoc = { id, type: type === 'spreadsheet' ? 'spreadsheet' : 'text', title: type === 'spreadsheet' ? 'Untitled spreadsheet' : 'Untitled document', markdown: '', chapters: [{ id: chapterId, title: type === 'spreadsheet' ? 'Sheet 1' : 'Chapter 1', markdown: type === 'spreadsheet' ? JSON.stringify(sheet) : '' }], spreadsheetSheets: type === 'spreadsheet' ? { [chapterId]: sheet } : {}, pageSettings: defaultPageSettings(), updatedAt: Date.now(), versions: [] };
  normalizeBranches(activeDoc);
  cachedDocs.set(id, activeDoc);
  await attachEditor();
  closeMobileLibrary();
  if (guestSession) el('saveState').textContent = 'Temporary session · not saved on this device';
  await saveDocument();
}

function defaultPageSettings() {
  return { paper: 'letter', orientation: 'portrait', margins: { top: 1, right: 1, bottom: 1, left: 1 }, fontSize: 11, lineSpacing: '1.15', pageNumbers: 'bottom-center', header: '', footer: '' };
}

function normalizeDocumentStructure(doc) {
  if (!['text', 'spreadsheet'].includes(doc.type)) doc.type = 'text';
  if (!Array.isArray(doc.chapters) || !doc.chapters.length) {
    doc.chapters = [{ id: crypto.randomUUID(), title: 'Chapter 1', markdown: typeof doc.markdown === 'string' ? doc.markdown : '' }];
  }
  doc.chapters = doc.chapters.filter(chapter => chapter && typeof chapter === 'object').slice(0, 200).map((chapter, index) => ({
    id: typeof chapter.id === 'string' && chapter.id ? chapter.id : crypto.randomUUID(),
    title: String(chapter.title || `Chapter ${index + 1}`).slice(0, 160),
    markdown: typeof chapter.markdown === 'string' ? chapter.markdown : ''
  }));
  if (!doc.chapters.length) doc.chapters = [{ id: crypto.randomUUID(), title: 'Chapter 1', markdown: '' }];
  if (!doc.chapters.some(chapter => chapter.id === doc.activeChapterId)) doc.activeChapterId = doc.chapters[0].id;
  const defaults = defaultPageSettings();
  const current = doc.pageSettings && typeof doc.pageSettings === 'object' ? doc.pageSettings : {};
  doc.pageSettings = { ...defaults, ...current, margins: { ...defaults.margins, ...(current.margins || {}) } };
  if (!['letter', 'a4', 'legal', 'a5'].includes(doc.pageSettings.paper)) doc.pageSettings.paper = 'letter';
  if (!['portrait', 'landscape'].includes(doc.pageSettings.orientation)) doc.pageSettings.orientation = 'portrait';
  for (const edge of ['top', 'right', 'bottom', 'left']) doc.pageSettings.margins[edge] = Math.min(3, Math.max(0, Number(doc.pageSettings.margins[edge]) || 0));
  doc.pageSettings.fontSize = Math.min(24, Math.max(8, Number(doc.pageSettings.fontSize) || defaults.fontSize));
  if (!['1', '1.15', '1.5', '2'].includes(String(doc.pageSettings.lineSpacing))) doc.pageSettings.lineSpacing = defaults.lineSpacing;
  if (!['none', 'bottom-center', 'bottom-right'].includes(doc.pageSettings.pageNumbers)) doc.pageSettings.pageNumbers = defaults.pageNumbers;
  doc.markdown = composeDocumentMarkdown(doc);
}

function composeDocumentMarkdown(doc = activeDoc) {
  if (!doc?.chapters?.length) return doc?.markdown || '';
  if (doc.chapters.length === 1) return doc.chapters[0].markdown || '';
  return doc.chapters.map(chapter => `# ${chapter.title}\n\n${chapter.markdown || ''}`).join('\n\n---\n\n');
}

function currentChapter() {
  return activeDoc?.chapters?.find(chapter => chapter.id === activeDoc.activeChapterId) || activeDoc?.chapters?.[0];
}

function storeCurrentChapterText() {
  if (!activeDoc) return;
  const chapter = currentChapter();
  if (activeDoc.type === 'spreadsheet' && chapter) {
    const sheet = parseSpreadsheetText(el('markdownSource').value);
    activeDoc.spreadsheetSheets ||= {};
    activeDoc.spreadsheetSheets[chapter.id] = sheet;
  }
  if (isCollaboratorSession && collaboratorRole === 'edit') return updateCollaboratorDraft(el('markdownSource').value);
  if (chapter) chapter.markdown = el('markdownSource').value;
  activeDoc.markdown = composeDocumentMarkdown(activeDoc);
}

function parseSpreadsheetText(value) {
  try {
    const sheet = JSON.parse(value || '{}');
    if (!sheet || typeof sheet !== 'object' || Array.isArray(sheet) || !sheet.cells || typeof sheet.cells !== 'object' || Array.isArray(sheet.cells)) throw new Error('invalid');
    return { rows: Math.max(1, Math.min(1000, Number(sheet.rows) || 30)), columns: Math.max(1, Math.min(52, Number(sheet.columns) || 12)), cells: Object.fromEntries(Object.entries(sheet.cells).filter(([ref, cell]) => /^[A-Z]{1,3}[1-9]\d{0,4}$/.test(ref) && typeof cell === 'string').slice(0, 20000)), charts: Array.isArray(sheet.charts) ? sheet.charts.filter(chart => chart && ['bar', 'line', 'pie'].includes(chart.type) && /^[A-Z]{1,3}[1-9]\d{0,4}:[A-Z]{1,3}[1-9]\d{0,4}$/i.test(chart.range || '')).slice(0, 100) : [] };
  } catch { return { rows: 30, columns: 12, cells: {}, charts: [] }; }
}

function spreadsheetSheet(chapter = currentChapter()) {
  if (!activeDoc || activeDoc.type !== 'spreadsheet' || !chapter) return { rows: 30, columns: 12, cells: {} };
  activeDoc.spreadsheetSheets ||= {};
  const source = chapter.id === activeDoc.activeChapterId ? el('markdownSource')?.value : chapter.markdown;
  const fromText = parseSpreadsheetText(source || chapter.markdown);
  const sheet = fromText || activeDoc.spreadsheetSheets[chapter.id] || { rows: 30, columns: 12, cells: {} };
  activeDoc.spreadsheetSheets[chapter.id] = sheet;
  return sheet;
}

function updateCollaboratorDraft(markdown) {
  const chapter = currentChapter();
  if (!activeDoc || !chapter || !isCollaboratorSession || collaboratorRole !== 'edit') return;
  activeDoc.pendingProposalDrafts ||= {};
  if (markdown === (chapter.markdown || '')) delete activeDoc.pendingProposalDrafts[chapter.id];
  else activeDoc.pendingProposalDrafts[chapter.id] = {
    base: activeDoc.pendingProposalDrafts[chapter.id]?.base ?? chapter.markdown ?? '',
    proposed: markdown,
    baseRevision: activeDoc.pendingProposalDrafts[chapter.id]?.baseRevision ?? activeDoc.ownerStateRevision ?? 0,
    updatedAt: Date.now()
  };
  activeDoc.markdown = composeDocumentMarkdown(activeDoc);
  renderDocumentProposalSubmitButton();
  scheduleSave();
}

function renderChapterTabs() {
  const nav = el('chapterTabs');
  if (!nav || !activeDoc) return;
  nav.replaceChildren();
  for (const chapter of activeDoc.chapters) {
    const tab = document.createElement('button');
    tab.type = 'button'; tab.className = 'chapter-tab'; tab.dataset.chapterId = chapter.id;
    tab.setAttribute('role', 'tab'); tab.setAttribute('aria-selected', String(chapter.id === activeDoc.activeChapterId));
    tab.title = chapter.title; tab.textContent = chapter.title;
    if (chapter.id === activeDoc.activeChapterId) tab.classList.add('active');
    tab.addEventListener('dblclick', () => { if (canEditDocument()) renameChapter(chapter.id); });
    if (activeDoc.chapters.length > 1 && canEditDocument()) {
      const close = document.createElement('span'); close.className = 'chapter-tab-close'; close.setAttribute('aria-hidden', 'true'); close.textContent = '×'; tab.append(close);
    }
    nav.append(tab);
  }
  const add = document.createElement('button');
  add.type = 'button'; add.className = 'chapter-add'; add.textContent = activeDoc.type === 'spreadsheet' ? '+ Sheet' : '+ Chapter'; add.dataset.addChapter = 'true';
  add.disabled = activeDoc.chapters.length >= 200 || !canEditDocument();
  nav.append(add);
}

async function handleChapterTabClick(event) {
  const add = event.target.closest('[data-add-chapter]');
  if (add) return addChapter();
  const tab = event.target.closest('[data-chapter-id]');
  if (!tab) return;
  if (event.target.closest('.chapter-tab-close')) return removeChapter(tab.dataset.chapterId);
  await switchChapter(tab.dataset.chapterId);
}

async function switchChapter(id) {
  if (!activeDoc || id === activeDoc.activeChapterId) return;
  selectedDocumentQuote = ''; selectedDocumentChapterId = '';
  storeCurrentChapterText();
  activeDoc.activeChapterId = id;
  const chapter = currentChapter();
  if (!chapter) return;
  if (sharedChapterTexts?.has(id)) ytext = sharedChapterTexts.get(id);
  el('markdownSource').value = activeDoc.pendingProposalDrafts?.[id]?.proposed ?? chapter.markdown ?? '';
  renderVisualEditor(); renderChapterTabs(); refreshMergeMarkerButton();
  activeDoc.markdown = composeDocumentMarkdown(activeDoc);
  scheduleSave();
}

async function addChapter() {
  if (!activeDoc || activeDoc.chapters.length >= 200 || !canEditDocument()) return;
  const chapter = { id: crypto.randomUUID(), title: `${activeDoc.type === 'spreadsheet' ? 'Sheet' : 'Chapter'} ${activeDoc.chapters.length + 1}`, markdown: activeDoc.type === 'spreadsheet' ? JSON.stringify({ rows: 30, columns: 12, cells: {} }) : '' };
  if (activeDoc.type === 'spreadsheet') { activeDoc.spreadsheetSheets ||= {}; activeDoc.spreadsheetSheets[chapter.id] = { rows: 30, columns: 12, cells: {} }; }
  storeCurrentChapterText(); activeDoc.chapters.push(chapter);
  if (contentMeta) publishChapterList();
  if (sharedChapterTexts && !sharedChapterTexts.has(chapter.id)) sharedChapterTexts.set(chapter.id, new Y.Text());
  activeDoc.activeChapterId = chapter.id;
  if (sharedChapterTexts?.has(chapter.id)) ytext = sharedChapterTexts.get(chapter.id);
  el('markdownSource').value = ''; renderVisualEditor(); renderChapterTabs(); scheduleSave();
}

function renameChapter(id) {
  if (!canEditDocument()) return;
  const chapter = activeDoc?.chapters.find(item => item.id === id);
  if (!chapter) return;
  const title = prompt('Chapter name', chapter.title)?.trim();
  if (!title) return;
  chapter.title = title.slice(0, 160); publishChapterList(); activeDoc.markdown = composeDocumentMarkdown(activeDoc); renderChapterTabs(); scheduleSave();
}

function removeChapter(id) {
  if (!activeDoc || activeDoc.chapters.length <= 1 || !canEditDocument()) return;
  const chapter = activeDoc.chapters.find(item => item.id === id);
  if (!chapter || !confirm(`Delete “${chapter.title}” and all of its text?`)) return;
  activeDoc.chapters = activeDoc.chapters.filter(item => item.id !== id);
  if (activeDoc.activeChapterId === id) activeDoc.activeChapterId = activeDoc.chapters[0].id;
  publishChapterList();
  sharedChapterTexts?.delete(id);
  const next = currentChapter();
  if (next) { if (sharedChapterTexts?.has(next.id)) ytext = sharedChapterTexts.get(next.id); el('markdownSource').value = next.markdown || ''; renderVisualEditor(); }
  activeDoc.markdown = composeDocumentMarkdown(activeDoc); renderChapterTabs(); scheduleSave();
}

function publishChapterList() {
  if (!contentMeta || !activeDoc) return;
  contentMeta.set('chapter-list', JSON.stringify(activeDoc.chapters.map(({ id, title }) => ({ id, title }))));
}

function applyChapterSnapshot(chapters, activeChapterId = '') {
  if (!canEditDocument() || !activeDoc || !Array.isArray(chapters) || !chapters.length) return;
  activeDoc.chapters = structuredClone(chapters);
  activeDoc.activeChapterId = activeChapterId || activeDoc.chapters[0].id;
  normalizeDocumentStructure(activeDoc);
  publishChapterList();
  if (sharedChapterTexts) {
    const keep = new Set(activeDoc.chapters.map(chapter => chapter.id));
    for (const [id] of sharedChapterTexts.entries()) if (!keep.has(id)) sharedChapterTexts.delete(id);
    for (const chapter of activeDoc.chapters) {
      let text = sharedChapterTexts.get(chapter.id);
      if (!(text instanceof Y.Text)) { text = new Y.Text(); sharedChapterTexts.set(chapter.id, text); }
      applyTextDifference(text, chapter.markdown || '');
    }
  }
  ytext = sharedChapterTexts?.get(activeDoc.activeChapterId) || null;
  const chapter = currentChapter();
  el('markdownSource').value = chapter?.markdown || '';
  renderVisualEditor(); renderChapterTabs();
}

function syncChapterListFromShared() {
  if (!contentMeta || !activeDoc) return;
  const raw = contentMeta.get('chapter-list');
  if (typeof raw !== 'string') return;
  try {
    const definitions = JSON.parse(raw);
    if (!Array.isArray(definitions) || !definitions.length) return;
    const existing = new Map(activeDoc.chapters.map(chapter => [chapter.id, chapter]));
    const seen = new Set();
    activeDoc.chapters = definitions.slice(0, 200).filter(item => item && typeof item.id === 'string' && item.id.length <= 100 && !seen.has(item.id) && seen.add(item.id)).map(item => ({ id: item.id, title: String(item.title || 'Untitled chapter').slice(0, 160), markdown: existing.get(item.id)?.markdown || sharedChapterTexts?.get(item.id)?.toString() || '' }));
    if (!activeDoc.chapters.some(chapter => chapter.id === activeDoc.activeChapterId)) activeDoc.activeChapterId = activeDoc.chapters[0].id;
    if (sharedChapterTexts?.has(activeDoc.activeChapterId)) {
      ytext = sharedChapterTexts.get(activeDoc.activeChapterId);
      if (el('markdownSource').value !== ytext.toString()) { isApplyingRemoteText = true; el('markdownSource').value = ytext.toString(); isApplyingRemoteText = false; renderVisualEditor(); }
    }
    renderChapterTabs(); activeDoc.markdown = composeDocumentMarkdown(activeDoc);
  } catch { /* Ignore malformed collaborative chapter metadata. */ }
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
  selectedDocumentQuote = ''; selectedDocumentChapterId = '';
  decryptedChatMessages.clear();
  await ensureDocumentRuntime();
  el('emptyDocumentState').hidden = true;
  el('activeDocument').hidden = false;
  el('documentTitle').value = activeDoc.title || '';
  el('exportMarkdown').textContent = activeDoc.type === 'spreadsheet' ? 'Export spreadsheet workbook' : 'Export Markdown';
  el('guestOfflineControls').hidden = !isCollaboratorSession;
  el('hostOfflineControls').hidden = !isSessionHost;
  el('makeOfflineCopy').hidden = !isCollaboratorSession || !offlineCopyApproved || offlineCopySaved;
  el('makeOfflineCopy').disabled = !roomSynced || !activeDoc?.ownerStateRevision;
  el('requestOfflineCopy').disabled = isCollaboratorSession && !roomSynced;
  el('exportMarkdown').hidden = isCollaboratorSession && !offlineCopyApproved;
  el('deleteDocument').hidden = isCollaboratorSession;
  renderCollaborationRoleControls();
  applyCollaboratorRole();
  el('sessionClosedState').hidden = true;
  el('sessionConnectionNotice').hidden = true;
  const source = el('markdownSource');
  normalizeDocumentStructure(activeDoc);
  source.value = currentChapter()?.markdown || '';
  if (isCollaboratorSession && collaboratorRole === 'edit') source.value = activeDoc.pendingProposalDrafts?.[activeDoc.activeChapterId]?.proposed ?? source.value;
  renderVisualEditor();
  setEditorMode('document');
  if (ydoc) ydoc.destroy();
  if (contentDoc) contentDoc.destroy();
  ydoc = new Y.Doc();
  contentDoc = new Y.Doc();
  contentMeta = contentDoc.getMap('document-content-meta');
  ytext = null;
  sharedVersions = ydoc.getArray('document-versions');
  sharedBranches = ydoc.getMap('document-branches');
  sharedMeta = ydoc.getMap('document-meta');
  sharedChapterTexts = contentDoc.getMap('document-chapter-texts');
  offlineRequests = ydoc.getMap('offline-copy-requests');
  sharedChat = ydoc.getArray('document-chat');
  sharedComments = ydoc.getArray('document-comments');
  sharedSuggestions = ydoc.getArray('document-edit-suggestions');
  sharedEvidence = ydoc.getArray('document-agreement-evidence');
  sharedParticipants = ydoc.getMap('document-direct-peer-roster');
  sharedFiles = ydoc.getMap('document-shared-files');
  sharedCallStates = ydoc.getMap('document-video-call-status');
  sharedCallStates.observe(renderCallState);
  sharedFiles.observe(() => { renderSharedFiles(); if ((isSessionHost || offlineCopyApproved || offlineCopySaved) && vaultKey) scheduleSave(); });
  if (!isCollaboratorSession) {
    if (!sharedChat.length && activeDoc.chat?.length) sharedChat.insert(0, activeDoc.chat);
    if (!sharedComments.length && activeDoc.comments?.length) sharedComments.insert(0, activeDoc.comments);
    if (!sharedSuggestions.length && activeDoc.suggestions?.length) sharedSuggestions.insert(0, activeDoc.suggestions);
    if (!sharedEvidence.length && activeDoc.evidence?.length) sharedEvidence.insert(0, activeDoc.evidence);
    if (!sharedFiles.size && Array.isArray(activeDoc.sharedFiles)) activeDoc.sharedFiles.forEach(([id, manifest]) => sharedFiles.set(id, manifest));
  }
  sharedChat.observe(() => { renderCollaborationMessages(); scheduleSave(); });
  sharedComments.observe(() => { renderCollaborationMessages(); scheduleSave(); });
    sharedSuggestions.observe(() => {
      renderEditSuggestions(); renderVisualEditor(); scheduleSave();
      if (isSessionHost) processAutoAcceptedSuggestions().catch(error => console.warn('Could not process collaborator edit proposals', error));
    });
  sharedEvidence.observe(() => { syncAgreementEvidenceFromShare().catch(() => {}); });
  sharedParticipants.observe(() => {
    renderHostCollaboratorControls();
    syncCollaboratorPermission().catch(error => console.warn('Could not verify collaborator permission update', error));
    if (isSessionHost) processAutoAcceptedSuggestions().catch(error => console.warn('Could not process collaborator edit proposals', error));
  });
  syncCollaboratorPermission().catch(error => console.warn('Could not verify current collaborator permission', error));
  renderCollaborationMessages();
  renderDocumentEvidence();
  syncAgreementEvidenceFromShare().catch(() => {});
  renderSharedFiles();
  renderCallState();
  normalizeBranches(activeDoc);
  if (!sharedVersions.length && activeDoc.versions.length) sharedVersions.insert(0, activeDoc.versions);
  if (!sharedBranches.size) Object.entries(activeDoc.branches).forEach(([name, commitId]) => sharedBranches.set(name, commitId));
  if (!contentMeta.has('title')) contentMeta.set('title', activeDoc.title || 'Untitled document');
  if (!contentMeta.has('page-settings') && !isCollaboratorSession) contentMeta.set('page-settings', JSON.stringify(activeDoc.pageSettings));
  if (!isCollaboratorSession && !sharedMeta.has('document-id')) sharedMeta.set('document-id', activeDoc.id);
  if (!isCollaboratorSession && !contentMeta.has('chapter-list')) {
    for (const chapter of activeDoc.chapters) {
      const text = new Y.Text(); if (chapter.markdown) text.insert(0, chapter.markdown);
      sharedChapterTexts.set(chapter.id, text);
    }
    publishChapterList();
  }
  activeDoc.chapters.forEach(chapter => {
    const text = sharedChapterTexts.get(chapter.id);
    if (text instanceof Y.Text) chapter.markdown = text.toString();
  });
  ytext = sharedChapterTexts.get(activeDoc.activeChapterId) || null;
  attachChapterTextObservers();
  sharedChapterTexts.observe(() => { attachChapterTextObservers(); syncChapterListFromShared(); });
  if (ytext && !isCollaboratorSession && !ytext.length && source.value) ytext.insert(0, source.value);
  if (ytext && ytext.toString() !== source.value) source.value = ytext.toString();
  renderChapterTabs();
  applyPageLayout();
  const syncHistory = () => {
    const sharedPageSettings = contentMeta.get('page-settings');
    if (typeof sharedPageSettings === 'string') {
      try { activeDoc.pageSettings = { ...defaultPageSettings(), ...JSON.parse(sharedPageSettings), margins: { ...defaultPageSettings().margins, ...(JSON.parse(sharedPageSettings).margins || {}) } }; applyPageLayout(); renderVisualEditor(); }
      catch { /* Ignore malformed page settings from a collaborator. */ }
    }
    syncAgreementEvidenceFromShare().catch(() => {});
    if (isSessionHost) {
      queueMicrotask(() => repairSharedRevisionHistory());
      return;
    }
    syncSharedVersionsFromOwner().catch(error => console.warn('Could not verify shared revision signatures', error));
    syncChapterListFromShared();
    renderVersions(); scheduleSave();
  };
  sharedVersions.observe(syncHistory); sharedBranches.observe(syncHistory); sharedMeta.observe(syncHistory);
  contentMeta.observe(() => { if (isSessionHost) scheduleOwnerStateBroadcast(); });
  offlineRequests.observe(() => { renderOfflineCopyRequests(); renderHostCollaboratorControls(); });
  renderOfflineCopyRequests();
  renderHostCollaboratorControls();
  renderVisualEditor(); applyDocumentTypeView(); renderVersions(); renderLibrary(); renderDocumentEvidence();
}

async function syncSharedVersionsFromOwner() {
  if (!activeDoc || !sharedVersions) return;
  const run = ++sharedVersionSyncRun;
  const versions = [...new Map(sharedVersions.toArray().map(version => [version?.id, version])).values()].filter(Boolean).sort((a, b) => a.at - b.at);
  if (!isCollaboratorSession) { activeDoc.versions = versions; renderVersions(); return; }
  const verified = [];
  for (const version of versions) {
    try { if (version.sessionRoom === activeRoom && await verifyOwnerRevisionRecord(version)) verified.push(version); }
    catch { /* A malformed or unsigned shared revision is omitted from the collaborator's verified history. */ }
  }
  if (run !== sharedVersionSyncRun || !activeDoc) return;
  activeDoc.versions = verified;
  const branches = { main: null };
  for (const version of verified) if (version.branch && (!branches[version.branch] || (activeDoc.versions.find(item => item.id === branches[version.branch])?.at || 0) < version.at)) branches[version.branch] = version.id;
  activeDoc.branches = branches;
  renderVersions();
  scheduleSave();
}

function updateMarkdown() {
  if (!activeDoc || !canEditDraft()) return;
  const next = el('markdownSource').value;
  if (isCollaboratorSession) {
    updateCollaboratorDraft(next);
    renderVisualEditor();
    return;
  }
  if (ytext && !isApplyingRemoteText) applyTextDifference(ytext, next);
  storeCurrentChapterText();
  if (activeDoc.type === 'spreadsheet') renderSpreadsheet();
  else renderVisualEditor();
  scheduleSave();
}

function applyDocumentTypeView() {
  const spreadsheet = activeDoc?.type === 'spreadsheet';
  el('spreadsheetEditor').hidden = !spreadsheet;
  el('documentFormattingToolbar').hidden = spreadsheet || el('documentFormattingToolbar').hidden;
  document.querySelector('.editor-mode-tabs').hidden = spreadsheet;
  el('visualEditor').hidden = spreadsheet;
  el('markdownSourcePane').hidden = spreadsheet || editorMode !== 'source';
  el('openPageSetup').hidden = spreadsheet;
  el('pageDocumentStats').hidden = spreadsheet;
  if (spreadsheet) renderSpreadsheet();
}

function selectSpreadsheetCell(ref) {
  selectedSheetCell = ref;
  el('spreadsheetSelectedCell').textContent = ref;
  const sheet = spreadsheetSheet();
  el('spreadsheetFormula').value = sheet.cells[ref] || '';
  selectedDocumentChapterId = currentChapter()?.id || '';
  selectedDocumentQuote = `Cell ${ref}: ${sheet.cells[ref] || '(blank)'}`;
  el('spreadsheetAutocomplete').replaceChildren(...spreadsheetSuggestions(sheet.cells, ref, activeDoc.chapters.map(chapter => chapter.title).filter(name => name && name !== currentChapter()?.title)).map(value => {
    const option = document.createElement('option'); option.value = value; return option;
  }));
}

function commitSpreadsheetCell(ref, rawValue) {
  if (!activeDoc || activeDoc.type !== 'spreadsheet' || !canEditDraft()) return;
  const sheet = spreadsheetSheet();
  const value = String(rawValue ?? '').slice(0, 10000);
  if (value) sheet.cells[ref] = value; else delete sheet.cells[ref];
  const chapter = currentChapter();
  const serialized = JSON.stringify(sheet);
  if (isCollaboratorSession && collaboratorRole === 'edit') {
    activeDoc.pendingProposalDrafts ||= {};
    activeDoc.pendingProposalDrafts[chapter.id] = {
      base: activeDoc.pendingProposalDrafts[chapter.id]?.base ?? chapter.markdown ?? '',
      proposed: serialized,
      baseRevision: activeDoc.pendingProposalDrafts[chapter.id]?.baseRevision ?? activeDoc.ownerStateRevision ?? 0
    };
    el('markdownSource').value = serialized;
    updateCollaboratorDraft(serialized);
  } else {
    chapter.markdown = serialized;
    activeDoc.markdown = composeDocumentMarkdown(activeDoc);
    el('markdownSource').value = serialized;
    if (ytext && !isApplyingRemoteText) applyTextDifference(ytext, serialized);
    scheduleSave();
  }
  renderSpreadsheet();
  selectSpreadsheetCell(ref);
}

function addSpreadsheetRow() {
  if (!activeDoc || activeDoc.type !== 'spreadsheet' || !canEditDraft()) return;
  const sheet = spreadsheetSheet();
  if (sheet.rows >= 1000) return;
  sheet.rows += 1;
  persistSpreadsheetSheet(sheet);
}

function persistSpreadsheetSheet(sheet) {
  const chapter = currentChapter();
  if (!chapter) return;
  const serialized = JSON.stringify(sheet);
  activeDoc.spreadsheetSheets ||= {};
  activeDoc.spreadsheetSheets[chapter.id] = sheet;
  el('markdownSource').value = serialized;
  if (isCollaboratorSession && collaboratorRole === 'edit') updateCollaboratorDraft(serialized);
  else {
    chapter.markdown = serialized;
    activeDoc.markdown = composeDocumentMarkdown(activeDoc);
    if (ytext && !isApplyingRemoteText) applyTextDifference(ytext, serialized);
    scheduleSave();
  }
  renderSpreadsheet();
}

function addSpreadsheetChart(event) {
  event.preventDefault();
  if (!activeDoc || activeDoc.type !== 'spreadsheet' || !canEditDraft()) return;
  const range = el('spreadsheetChartRange').value.trim().toUpperCase();
  if (!readChartData(spreadsheetSheet(), range)) return alert('Use a range with a header row, category labels in the first column, and at least one numeric series, for example A1:B6.');
  const sheet = spreadsheetSheet();
  sheet.charts ||= [];
  if (sheet.charts.length >= 100) return alert('This sheet has reached the 100-chart limit.');
  sheet.charts.push({ id: crypto.randomUUID(), type: el('spreadsheetChartType').value, range, title: el('spreadsheetChartTitle').value.trim().slice(0, 100) || 'Chart' });
  persistSpreadsheetSheet(sheet);
}

function readChartData(sheet, range) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,4}):([A-Z]{1,3})([1-9]\d{0,4})$/i.exec(range || '');
  if (!match) return null;
  const c1 = columnIndex(match[1]), r1 = Number(match[2]), c2 = columnIndex(match[3]), r2 = Number(match[4]);
  const left = Math.min(c1, c2), right = Math.max(c1, c2), top = Math.min(r1, r2), bottom = Math.max(r1, r2);
  if (right <= left || bottom <= top || (right - left + 1) * (bottom - top + 1) > 2000) return null;
  const values = evaluateSpreadsheet(sheet.cells, workbookSheetCellMap());
  const categories = [], series = [];
  for (let col = left + 1; col <= right; col++) {
    const name = String(values[`${columnName(col)}${top}`] ?? '').trim() || `Series ${col - left}`;
    series.push({ name, values: [] });
  }
  for (let row = top + 1; row <= bottom; row++) {
    categories.push(String(values[`${columnName(left)}${row}`] ?? row));
    series.forEach((item, index) => {
      const value = values[`${columnName(left + index + 1)}${row}`];
      item.values.push(typeof value === 'number' ? value : (String(value ?? '').trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : null));
    });
  }
  if (series.some(item => !item.values.some(value => value !== null))) return null;
  return { categories, series };
}

function workbookSheetCellMap() {
  if (!activeDoc || activeDoc.type !== 'spreadsheet') return {};
  const sheets = {};
  for (const chapter of activeDoc.chapters) {
    const name = String(chapter.title || '').trim();
    if (name) sheets[name] = spreadsheetSheet(chapter).cells;
  }
  return sheets;
}

function renderSpreadsheetChart(chart, sheet) {
  const card = document.createElement('section'); card.className = 'spreadsheet-chart-card';
  const heading = document.createElement('div'); heading.className = 'spreadsheet-chart-heading';
  const title = document.createElement('h3'); title.textContent = chart.title || 'Chart';
  const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn-secondary'; remove.textContent = 'Remove'; remove.dataset.removeChart = chart.id; remove.disabled = !canEditDraft(); remove.setAttribute('aria-label', `Remove ${chart.title || 'chart'}`);
  heading.append(title, remove); card.append(heading);
  const data = readChartData(sheet, chart.range);
  if (!data) { const error = document.createElement('p'); error.className = 'spreadsheet-chart-error'; error.textContent = `Chart range ${chart.range} needs category labels and numeric values.`; card.append(error); return card; }
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 760 320'); svg.setAttribute('class', 'spreadsheet-chart-svg'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', `${chart.type} chart: ${chart.title || 'Chart'}`);
  const colors = ['#32b68a', '#4f82d8', '#e19a46', '#bd6ed2', '#d55b64', '#55a8b8', '#9aa83f'];
  const add = (name, attrs, textValue) => { const node = document.createElementNS(ns, name); Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, String(value))); if (textValue !== undefined) node.textContent = textValue; svg.append(node); return node; };
  if (chart.type === 'pie') {
    const items = data.categories.map((label, index) => ({ label, value: data.series[0].values[index] })).filter(item => item.value !== null && item.value > 0);
    const total = items.reduce((sum, item) => sum + item.value, 0);
    if (!total) { const error = document.createElement('p'); error.className = 'spreadsheet-chart-error'; error.textContent = 'A pie chart needs at least one positive numeric value.'; card.append(error); return card; }
    let angle = -Math.PI / 2;
    items.forEach((item, index) => {
      const next = angle + item.value / total * Math.PI * 2, x1 = 255 + 105 * Math.cos(angle), y1 = 150 + 105 * Math.sin(angle), x2 = 255 + 105 * Math.cos(next), y2 = 150 + 105 * Math.sin(next);
      add('path', { d: `M 255 150 L ${x1} ${y1} A 105 105 0 ${next - angle > Math.PI ? 1 : 0} 1 ${x2} ${y2} Z`, fill: colors[index % colors.length], stroke: 'var(--bg-primary)', 'stroke-width': 2 }); angle = next;
      add('rect', { x: 410, y: 35 + index * 25, width: 12, height: 12, fill: colors[index % colors.length] });
      add('text', { x: 430, y: 46 + index * 25 }, `${item.label}: ${item.value}`);
    });
  } else {
    const all = data.series.flatMap(item => item.values).filter(value => value !== null);
    const max = Math.max(0, ...all), min = Math.min(0, ...all), span = max - min || 1;
    const x0 = 52, y0 = 270, graphW = 680, graphH = 225, zeroY = y0 - (0 - min) / span * graphH;
    add('line', { x1: x0, y1: zeroY, x2: 735, y2: zeroY, class: 'chart-grid-line' });
    const step = graphW / Math.max(1, data.categories.length);
    if (chart.type === 'bar') {
      const barW = Math.max(2, Math.min(36, step * .72 / data.series.length));
      data.series.forEach((item, seriesIndex) => item.values.forEach((value, index) => {
        if (value === null) return;
        const height = Math.abs(value / span * graphH), x = x0 + index * step + step * .14 + seriesIndex * barW;
        add('rect', { x, y: value >= 0 ? zeroY - height : zeroY, width: Math.max(1, barW - 2), height, fill: colors[seriesIndex % colors.length], rx: 2 });
      }));
    } else {
      data.series.forEach((item, seriesIndex) => {
        const points = item.values.map((value, index) => value === null ? null : `${x0 + step * (index + .5)},${y0 - (value - min) / span * graphH}`).filter(Boolean);
        if (points.length > 1) add('polyline', { points: points.join(' '), fill: 'none', stroke: colors[seriesIndex % colors.length], 'stroke-width': 3, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' });
        item.values.forEach((value, index) => { if (value !== null) add('circle', { cx: x0 + step * (index + .5), cy: y0 - (value - min) / span * graphH, r: 3.5, fill: colors[seriesIndex % colors.length] }); });
      });
    }
    data.categories.forEach((label, index) => { if (data.categories.length <= 20 || index % Math.ceil(data.categories.length / 20) === 0) add('text', { x: x0 + step * (index + .5), y: 292, 'text-anchor': 'middle' }, label.slice(0, 18)); });
    data.series.forEach((item, index) => { add('rect', { x: 58 + index * 150, y: 12, width: 12, height: 12, fill: colors[index % colors.length] }); add('text', { x: 76 + index * 150, y: 23 }, item.name.slice(0, 20)); });
  }
  card.append(svg); return card;
}

function renderSpreadsheet() {
  if (!activeDoc || activeDoc.type !== 'spreadsheet') return;
  const sheet = spreadsheetSheet();
  const values = evaluateSpreadsheet(sheet.cells, workbookSheetCellMap());
  const grid = el('spreadsheetGrid');
  const head = document.createElement('thead');
  const header = document.createElement('tr');
  const corner = document.createElement('th'); corner.textContent = ''; header.append(corner);
  for (let col = 0; col < sheet.columns; col++) { const cell = document.createElement('th'); cell.scope = 'col'; cell.textContent = columnName(col); header.append(cell); }
  head.append(header);
  const body = document.createElement('tbody');
  const readOnly = !canEditDraft();
  el('spreadsheetFormula').readOnly = readOnly;
  el('spreadsheetChartType').disabled = readOnly;
  el('spreadsheetChartRange').disabled = readOnly;
  el('spreadsheetChartTitle').disabled = readOnly;
  el('spreadsheetAddChart').disabled = readOnly;
  for (let row = 1; row <= sheet.rows; row++) {
    const tr = document.createElement('tr');
    const rowHead = document.createElement('th'); rowHead.scope = 'row'; rowHead.textContent = String(row); tr.append(rowHead);
    for (let col = 0; col < sheet.columns; col++) {
      const ref = `${columnName(col)}${row}`;
      const td = document.createElement('td');
      const input = document.createElement('input'); input.type = 'text'; input.className = 'spreadsheet-cell-input'; input.value = sheet.cells[ref] || ''; input.dataset.sheetCell = ref; input.setAttribute('aria-label', `Cell ${ref}`); input.readOnly = readOnly; input.title = values[ref] === undefined || values[ref] === input.value ? '' : `Value: ${values[ref]}`;
      if (ref === selectedSheetCell) input.classList.add('selected');
      if (typeof values[ref] === 'string' && values[ref].startsWith('#')) { const error = document.createElement('span'); error.className = 'spreadsheet-cell-error'; error.textContent = values[ref]; td.append(input, error); }
      else if (input.value.startsWith('=')) { const result = document.createElement('span'); result.className = 'spreadsheet-cell-result'; result.textContent = values[ref] === undefined ? '' : String(values[ref]); td.append(input, result); }
      else td.append(input);
      tr.append(td);
    }
    body.append(tr);
  }
  grid.replaceChildren(head, body);
  const chartContainer = el('spreadsheetCharts');
  chartContainer.replaceChildren(...(sheet.charts || []).map(chart => renderSpreadsheetChart(chart, sheet)));
  el('spreadsheetAddRow').disabled = readOnly || sheet.rows >= 1000;
  selectSpreadsheetCell(selectedSheetCell);
}

const observedChapterTexts = new WeakSet();
function attachChapterTextObservers() {
  if (!sharedChapterTexts) return;
  for (const [id, text] of sharedChapterTexts.entries()) {
    if (!(text instanceof Y.Text) || observedChapterTexts.has(text)) continue;
    observedChapterTexts.add(text);
    text.observe(() => {
      const chapter = activeDoc?.chapters.find(item => item.id === id);
      if (chapter) chapter.markdown = text.toString();
      if (activeDoc?.activeChapterId === id && el('markdownSource').value !== text.toString()) {
        const caret = document.activeElement === el('visualEditor') ? getVisualCaretOffset() : null;
        isApplyingRemoteText = true; el('markdownSource').value = text.toString(); isApplyingRemoteText = false;
        if (activeDoc?.type === 'spreadsheet') renderSpreadsheet();
        else if (!isApplyingVisualText) { renderVisualEditor(); if (caret !== null) restoreVisualCaret(caret); }
      }
    if (activeDoc) activeDoc.markdown = composeDocumentMarkdown(activeDoc);
      scheduleSave();
      if (isSessionHost) scheduleOwnerStateBroadcast();
    });
  }
}

function applyTextDifference(sharedText, next) {
  const current = sharedText.toString();
  if (current === next) return;
  let prefix = 0;
  while (prefix < current.length && prefix < next.length && current[prefix] === next[prefix]) prefix++;
  let suffix = 0;
  while (suffix < current.length - prefix && suffix < next.length - prefix
    && current[current.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;
  sharedText.doc.transact(() => {
    const removeLength = current.length - prefix - suffix;
    if (removeLength) sharedText.delete(prefix, removeLength);
    const insertText = next.slice(prefix, next.length - suffix);
    if (insertText) sharedText.insert(prefix, insertText);
  });
}

function renderVisualEditor() {
  if (activeDoc?.type === 'spreadsheet') { renderSpreadsheet(); return; }
  const editor = el('visualEditor');
  if (editor) {
    const html = md.render(el('markdownSource')?.value || '');
    if (editor.classList.contains('page-layout')) paginateRenderedDocument(editor, html);
    else editor.innerHTML = html;
    decoratePendingEditSuggestions(editor);
  }
  refreshMergeMarkerButton();
}

function decoratePendingEditSuggestions(editor) {
  const pending = sharedSuggestions?.toArray().filter(item => item && (!item.status || item.status === 'pending')
    && !item.wholeChapter && item.chapterId === activeDoc?.activeChapterId && typeof item.original === 'string' && item.original) || [];
  for (const suggestion of pending) {
    const text = editor.textContent || '';
    const start = text.indexOf(suggestion.original);
    if (start < 0 || text.indexOf(suggestion.original, start + 1) >= 0) continue;
    const startPoint = textPointAt(editor, start);
    const endPoint = textPointAt(editor, start + suggestion.original.length);
    if (!startPoint || !endPoint) continue;
    const range = document.createRange();
    try { range.setStart(startPoint.node, startPoint.offset); range.setEnd(endPoint.node, endPoint.offset); }
    catch { continue; }
    if (range.toString() !== suggestion.original || range.commonAncestorContainer.parentElement?.closest('[data-edit-suggestion-original]')) continue;
    const mark = document.createElement('span');
    mark.className = 'inline-edit-suggestion';
    mark.contentEditable = 'false';
    mark.dataset.editSuggestionOriginal = suggestion.original;
    const original = document.createElement('del'); original.textContent = suggestion.original;
    const proposed = document.createElement('ins'); proposed.textContent = suggestion.proposed || '';
    mark.append(original, proposed);
    range.deleteContents(); range.insertNode(mark);
  }
}

function paginateRenderedDocument(editor, html) {
  const settings = activeDoc?.pageSettings || defaultPageSettings();
  const paperSizes = { letter: [8.5, 11], a4: [8.27, 11.69], legal: [8.5, 14], a5: [5.83, 8.27] };
  const paper = paperSizes[settings.paper] || paperSizes.letter;
  const [widthIn, heightIn] = settings.orientation === 'landscape' ? [paper[1], paper[0]] : paper;
  const margins = settings.margins || defaultPageSettings().margins;
  const width = Math.max(180, (widthIn - Number(margins.left || 0) - Number(margins.right || 0)) * 96);
  const height = Math.max(240, (heightIn - Number(margins.top || 0) - Number(margins.bottom || 0)) * 96);
  const source = document.createElement('div'); source.innerHTML = html;
  const measure = document.createElement('div'); measure.className = 'editor-page-content editor-page-measure';
  Object.assign(measure.style, { display: 'flow-root', position: 'fixed', left: '-100000px', top: '0', visibility: 'hidden', width: `${width}px`, height: 'auto', minHeight: '0', padding: '0', margin: '0', fontFamily: "Georgia, 'Times New Roman', serif", fontSize: `${settings.fontSize || 11}pt`, lineHeight: settings.lineSpacing || '1.15', boxSizing: 'border-box' });
  document.body.append(measure);
  const pages = [];
  const makePage = () => {
    const page = document.createElement('section'); page.className = `editor-page${settings.pageNumbers === 'none' ? '' : ` has-page-number ${settings.pageNumbers}`}`; page.style.setProperty('--page-content-height', `${height}px`); page.dataset.pageNumber = String(pages.length + 1);
    const content = document.createElement('div'); content.className = 'editor-page-content'; content.style.height = `${height}px`;
    page.append(content); pages.push(page); return content;
  };
  let pageContent = makePage();
  for (const node of [...source.childNodes]) {
    let blocks = [node.cloneNode(true)];
    measure.replaceChildren(blocks[0]);
    if (measure.scrollHeight > height) blocks = splitOversizedBlock(node, measure, height);
    measure.replaceChildren();
    for (const block of blocks) {
      measure.append(block.cloneNode(true));
      const blockHeight = measure.scrollHeight;
      measure.replaceChildren();
      if (pageContent.childNodes.length && blockHeight > height - pageContent.scrollHeight) pageContent = makePage();
      pageContent.append(block);
    }
  }
  measure.remove();
  editor.replaceChildren(...pages);
  updatePageDocumentStats(width, height, settings, pages.length);
}

function textPointAt(root, targetOffset) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let remaining = targetOffset;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (remaining <= node.length) return { node, offset: remaining };
    remaining -= node.length;
  }
  return null;
}

function isSplittableParagraph(node) {
  return node.nodeType === Node.ELEMENT_NODE && node.tagName === 'P' && !node.querySelector('[data-math-tex], [data-image-markdown], img');
}

function splitOversizedBlock(node, measure, maxHeight) {
  if (isSplittableParagraph(node)) return splitOversizedParagraph(node, measure, maxHeight);
  if (node.nodeType !== Node.ELEMENT_NODE) return [node.cloneNode(true)];
  if (node.tagName === 'UL' || node.tagName === 'OL') {
    const pages = []; let group = [], ordinal = 0;
    const measureGroup = items => {
      const list = node.cloneNode(false);
      if (node.tagName === 'OL' && ordinal) list.start = ordinal + 1;
      items.forEach(item => list.append(item.cloneNode(true)));
      measure.replaceChildren(list); return { list, height: measure.scrollHeight };
    };
    for (const item of [...node.children]) {
      const trial = measureGroup([...group, item]);
      if (group.length && trial.height > maxHeight) {
        pages.push(measureGroup(group).list); ordinal += group.length; group = [item];
      } else group.push(item);
    }
    if (group.length) pages.push(measureGroup(group).list);
    measure.replaceChildren(); return pages.length ? pages : [node.cloneNode(true)];
  }
  if (node.tagName === 'PRE') {
    const code = node.querySelector('code');
    const lines = (code?.textContent || node.textContent || '').split('\n');
    const pieces = []; let group = [];
    const makePre = content => {
      const pre = node.cloneNode(false); const inner = code ? code.cloneNode(false) : document.createElement('code');
      inner.textContent = content.join('\n'); pre.append(inner); measure.replaceChildren(pre); return { pre, height: measure.scrollHeight };
    };
    for (const line of lines) {
      const trial = makePre([...group, line]);
      if (group.length && trial.height > maxHeight) { pieces.push(makePre(group).pre); group = [line]; }
      else group.push(line);
    }
    if (group.length) pieces.push(makePre(group).pre);
    measure.replaceChildren(); return pieces.length ? pieces : [node.cloneNode(true)];
  }
  return [node.cloneNode(true)];
}

function fragmentTextRange(root, start, end) {
  const startPoint = textPointAt(root, start), endPoint = textPointAt(root, end);
  if (!startPoint || !endPoint) return root.cloneNode(true);
  const range = document.createRange();
  range.setStart(startPoint.node, startPoint.offset); range.setEnd(endPoint.node, endPoint.offset);
  const fragment = root.cloneNode(false); fragment.append(range.cloneContents()); return fragment;
}

function splitOversizedParagraph(paragraph, measure, maxHeight) {
  const text = paragraph.textContent || '';
  if (text.length < 2) return [paragraph.cloneNode(true)];
  const fragments = [];
  let start = 0;
  while (start < text.length) {
    let low = start + 1, high = text.length, bestEnd = start;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      let end = mid;
      if (mid < text.length) {
        const boundary = text.lastIndexOf(' ', mid);
        if (boundary >= start) end = boundary + 1;
        else { const next = text.indexOf(' ', mid); if (next >= 0) end = next + 1; }
      }
      if (end <= start) end = Math.min(text.length, start + 1);
      const fragment = fragmentTextRange(paragraph, start, end);
      measure.replaceChildren(fragment);
      const fits = measure.scrollHeight <= maxHeight;
      if (fits) { bestEnd = end; low = mid + 1; }
      else high = mid - 1;
    }
    if (bestEnd <= start) {
      const nextSpace = text.indexOf(' ', start + 1);
      bestEnd = nextSpace < 0 ? text.length : nextSpace + 1;
    }
    fragments.push(fragmentTextRange(paragraph, start, bestEnd));
    start = bestEnd;
  }
  measure.replaceChildren();
  return fragments;
}

function estimateHtmlPages(html, width, height, settings) {
  const measure = document.createElement('div');
  Object.assign(measure.style, { display: 'flow-root', position: 'fixed', left: '-100000px', top: '0', visibility: 'hidden', width: `${width}px`, height: 'auto', minHeight: '0', padding: '0', margin: '0', fontFamily: "Georgia, 'Times New Roman', serif", fontSize: `${settings.fontSize || 11}pt`, lineHeight: settings.lineSpacing || '1.15', boxSizing: 'border-box' });
  document.body.append(measure);
  const source = document.createElement('div'); source.innerHTML = html;
  let pages = 1, used = 0;
  for (const node of [...source.childNodes]) {
    let blocks = [node.cloneNode(true)]; measure.replaceChildren(blocks[0]);
    if (measure.scrollHeight > height) blocks = splitOversizedBlock(node, measure, height);
    for (const block of blocks) {
      measure.replaceChildren(block.cloneNode(true)); const blockHeight = measure.scrollHeight;
      if (used && blockHeight > height - used) { pages++; used = 0; }
      used += blockHeight;
    }
  }
  measure.remove(); return pages;
}

function countRenderedWords(html) {
  const container = document.createElement('div'); container.innerHTML = html;
  return (container.textContent || '').trim().split(/\s+/u).filter(Boolean).length;
}

function updatePageDocumentStats(width, height, settings, currentPages) {
  const stats = el('pageDocumentStats');
  if (!stats || !activeDoc) return;
  const current = currentChapter();
  const currentHtml = md.render(el('markdownSource').value || '');
  const currentWords = countRenderedWords(currentHtml);
  let totalPages = 0, totalWords = 0;
  for (const chapter of activeDoc.chapters) {
    const chapterHtml = chapter.id === activeDoc.activeChapterId ? currentHtml : md.render(chapter.markdown || '');
    totalPages += estimateHtmlPages(chapterHtml, width, height, settings);
    totalWords += countRenderedWords(chapterHtml);
  }
  stats.textContent = `${current?.title || 'Chapter'}: ${currentPages} estimated page${currentPages === 1 ? '' : 's'} · ${currentWords.toLocaleString()} words. Whole book: ${totalPages} estimated page${totalPages === 1 ? '' : 's'} · ${totalWords.toLocaleString()} words.`;
}

function schedulePagePagination() {
  const editor = el('visualEditor');
  if (!editor?.classList.contains('page-layout')) return;
  const caret = getVisualCaretOffset();
  clearTimeout(pagePaginationTimer);
  pagePaginationTimer = setTimeout(() => { renderVisualEditor(); if (caret !== null) restoreVisualCaret(caret); }, 450);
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
  if (!activeDoc || !canEditDraft() || isApplyingRemoteText) return;
  const markdown = serializeEditorNode(el('visualEditor'));
  isApplyingVisualText = true;
  el('markdownSource').value = markdown;
  if (isCollaboratorSession) {
    updateCollaboratorDraft(markdown);
    isApplyingVisualText = false;
    refreshMergeMarkerButton(); schedulePagePagination();
    return;
  }
  if (ytext) applyTextDifference(ytext, markdown);
  storeCurrentChapterText();
  isApplyingVisualText = false;
  refreshMergeMarkerButton();
  schedulePagePagination();
  scheduleSave();
}

function pastePlainText(event) {
  if (!canEditDraft()) { event.preventDefault(); return; }
  event.preventDefault();
  const text = event.clipboardData?.getData('text/plain') || '';
  document.execCommand('insertText', false, text);
}

function setEditorMode(mode) {
  if (isCollaboratorSession && collaboratorRole !== 'edit' && mode === 'source') return;
  editorMode = mode;
  el('visualEditorPane').hidden = mode !== 'document';
  el('markdownSourcePane').hidden = mode !== 'source';
  el('documentFormattingToolbar').hidden = mode !== 'document';
  el('showDocumentView').classList.toggle('active', mode === 'document');
  el('showMarkdownSource').classList.toggle('active', mode === 'source');
  el('showDocumentView').setAttribute('aria-pressed', String(mode === 'document'));
  el('showMarkdownSource').setAttribute('aria-pressed', String(mode === 'source'));
  applyCollaboratorRole();
  if (mode === 'document') el('visualEditor').focus(); else el('markdownSource').focus();
}

function applyPageLayout() {
  if (!activeDoc) return;
  const settings = activeDoc.pageSettings || defaultPageSettings();
  const paper = { letter: [8.5, 11], a4: [8.27, 11.69], legal: [8.5, 14], a5: [5.83, 8.27] }[settings.paper] || [8.5, 11];
  const [baseWidth, baseHeight] = settings.orientation === 'landscape' ? [paper[1], paper[0]] : paper;
  const margins = settings.margins || defaultPageSettings().margins;
  const editor = el('visualEditor');
  const enabled = el('togglePageLayout').getAttribute('aria-pressed') === 'true';
  editor.classList.toggle('page-layout', enabled);
  el('pageDocumentStats').hidden = !enabled;
  editor.style.setProperty('--paper-width', `${baseWidth}in`);
  editor.style.setProperty('--paper-height', `${baseHeight}in`);
  editor.style.setProperty('--paper-margin-top', `${Number(margins.top) || 0}in`);
  editor.style.setProperty('--paper-margin-right', `${Number(margins.right) || 0}in`);
  editor.style.setProperty('--paper-margin-bottom', `${Number(margins.bottom) || 0}in`);
  editor.style.setProperty('--paper-margin-left', `${Number(margins.left) || 0}in`);
  editor.style.setProperty('--paper-font-size', `${Number(settings.fontSize) || 11}pt`);
  editor.style.setProperty('--paper-line-spacing', settings.lineSpacing || '1.15');
}

function togglePageLayout() {
  const button = el('togglePageLayout');
  const active = button.getAttribute('aria-pressed') !== 'true';
  button.setAttribute('aria-pressed', String(active));
  button.classList.toggle('active', active); applyPageLayout(); renderVisualEditor();
}

function openPageSetup() {
  if (!activeDoc || !canUseDocumentExport()) return;
  const settings = { ...defaultPageSettings(), ...(activeDoc.pageSettings || {}), margins: { ...defaultPageSettings().margins, ...(activeDoc.pageSettings?.margins || {}) } };
  el('pagePaperSize').value = settings.paper;
  el('pageOrientation').value = settings.orientation;
  el('pageMarginTop').value = settings.margins.top;
  el('pageMarginRight').value = settings.margins.right;
  el('pageMarginBottom').value = settings.margins.bottom;
  el('pageMarginLeft').value = settings.margins.left;
  el('pageFontSize').value = settings.fontSize;
  el('pageLineSpacing').value = settings.lineSpacing;
  el('pageNumbering').value = settings.pageNumbers;
  el('pageHeaderText').value = settings.header || '';
  el('pageFooterText').value = settings.footer || '';
  renderPrintChapterChoices(); el('pageSetupStatus').textContent = '';
  el('pageSetupDialog').showModal();
}

function renderPrintChapterChoices() {
  const list = el('printChapterList'); list.replaceChildren();
  for (const chapter of activeDoc?.chapters || []) {
    const label = document.createElement('label'); label.className = 'print-chapter-option';
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = chapter.id; checkbox.checked = true;
    const name = document.createElement('span'); name.textContent = chapter.title;
    label.append(checkbox, name); list.append(label);
  }
}

function readPageSettings() {
  return {
    paper: el('pagePaperSize').value,
    orientation: el('pageOrientation').value,
    margins: { top: Number(el('pageMarginTop').value), right: Number(el('pageMarginRight').value), bottom: Number(el('pageMarginBottom').value), left: Number(el('pageMarginLeft').value) },
    fontSize: Number(el('pageFontSize').value), lineSpacing: el('pageLineSpacing').value,
    pageNumbers: el('pageNumbering').value, header: el('pageHeaderText').value.trim(), footer: el('pageFooterText').value.trim()
  };
}

async function savePageSettings() {
  if (!canEditDocument()) return;
  const settings = readPageSettings();
  if (Object.values(settings.margins).some(value => !Number.isFinite(value) || value < 0 || value > 3)
    || !Number.isFinite(settings.fontSize) || settings.fontSize < 8 || settings.fontSize > 24) {
    el('pageSetupStatus').textContent = 'Use margins from 0 to 3 inches and a font size from 8 to 24 points.'; return;
  }
  activeDoc.pageSettings = settings;
  if (contentMeta && canEditDocument()) contentMeta.set('page-settings', JSON.stringify(settings));
  applyPageLayout(); renderVisualEditor(); await saveDocument();
  el('pageSetupStatus').textContent = vaultKey ? 'Page settings saved with this document.' : 'Page settings applied for this session.';
}

async function printSelectedChapters() {
  if (!activeDoc || !canUseDocumentExport()) return alert('The document owner must approve an offline copy before you can print or export it.');
  const selectedIds = [...el('printChapterList').querySelectorAll('input:checked')].map(input => input.value);
  const chapters = (activeDoc?.chapters || []).filter(chapter => selectedIds.includes(chapter.id));
  if (!chapters.length) { el('pageSetupStatus').textContent = 'Select at least one chapter to print.'; return; }
  storeCurrentChapterText();
  await savePageSettings();
  const settings = activeDoc.pageSettings;
  const root = document.createElement('main'); root.id = 'bookPrintRoot'; root.className = 'book-print-root';
  chapters.forEach((chapter, index) => {
    const section = document.createElement('section'); section.className = `print-chapter${index ? ' print-chapter-next' : ''}`;
    const heading = document.createElement('h1'); heading.textContent = chapter.title;
    const body = document.createElement('div'); body.innerHTML = md.render(chapter.markdown || '');
    section.append(heading, body); root.append(section);
  });
  document.body.append(root); document.body.classList.add('is-printing-book');
  const dimensions = { letter: 'Letter', a4: 'A4', legal: 'Legal', a5: 'A5' }[settings.paper] || 'Letter';
  const margins = settings.margins;
  const cssString = value => JSON.stringify(String(value).replace(/[\r\n]/g, ' '));
  const pageRules = [`@page{size:${dimensions} ${settings.orientation};margin:${margins.top}in ${margins.right}in ${margins.bottom}in ${margins.left}in;}`];
  if (settings.header) pageRules.push(`@page{@top-center{content:${cssString(settings.header)};font-size:9pt;}}`);
  if (settings.footer) pageRules.push(`@page{@bottom-left{content:${cssString(settings.footer)};font-size:9pt;}}`);
  if (settings.pageNumbers === 'bottom-center') pageRules.push('@page{@bottom-center{content:counter(page);font-size:9pt;}}');
  if (settings.pageNumbers === 'bottom-right') pageRules.push('@page{@bottom-right{content:counter(page);font-size:9pt;}}');
  const style = document.createElement('style'); style.id = 'bookPrintStyle';
  style.textContent = `${pageRules.join('')}@media print{body.is-printing-book>*:not(#bookPrintRoot){display:none!important}#bookPrintRoot{display:block!important;color:#111;background:#fff;font-family:serif;font-size:${settings.fontSize}pt;line-height:${settings.lineSpacing}}.print-chapter{break-before:page;page-break-before:always}.print-chapter:first-child{break-before:auto;page-break-before:auto}.print-chapter h1{font-size:1.7em;margin:0 0 1.2em}#bookPrintRoot img{max-width:100%}#bookPrintRoot pre{white-space:pre-wrap;overflow-wrap:anywhere}}`;
  document.head.append(style);
  const cleanup = () => { document.body.classList.remove('is-printing-book'); root.remove(); style.remove(); window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup, { once: true });
  el('pageSetupDialog').close();
  setTimeout(() => window.print(), 50);
}

function serializeEditorNode(node) {
  const serialize = current => {
    if (current.nodeType === Node.TEXT_NODE) return current.nodeValue.replace(/\\/g, '\\\\').replace(/([*_`])/g, '\\$1');
    if (current.nodeType !== Node.ELEMENT_NODE) return '';
    if (current.dataset.editSuggestionOriginal !== undefined) return current.dataset.editSuggestionOriginal;
    if (current.classList.contains('editor-page') || current.classList.contains('editor-page-content')) return [...current.childNodes].map(serialize).join('');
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
      const orderedParent = current.parentElement?.tagName === 'OL' ? current.parentElement : null;
      const orderedNumber = orderedParent ? (current.hasAttribute('value') ? Number(current.getAttribute('value')) : Number(orderedParent.getAttribute('start') || 1) + [...orderedParent.children].indexOf(current)) : 0;
      const prefix = task ? `- [${task.checked ? 'x' : ' '}] ` : orderedParent ? `${orderedNumber}. ` : '- ';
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
  storeCurrentChapterText();
  activeDoc.markdown = composeDocumentMarkdown(activeDoc);
  if (activeConnectionReceipt && (!isCollaboratorSession || offlineCopySaved)) activeDoc.connectionReceipts = [...(activeDoc.connectionReceipts || []).filter(item => item.invite?.room !== activeConnectionReceipt.invite?.room), activeConnectionReceipt];
  if (sharedChat) activeDoc.chat = sharedChat.toArray();
  if (sharedComments) activeDoc.comments = sharedComments.toArray();
  if (sharedSuggestions) activeDoc.suggestions = sharedSuggestions.toArray();
  if (sharedFiles) activeDoc.sharedFiles = Array.from(sharedFiles.entries());
  if (contentMeta && contentMeta.get('title') !== activeDoc.title) contentMeta.set('title', activeDoc.title);
  activeDoc.updatedAt = Date.now();
  const encrypted = await encryptPayload(activeDoc, activeDoc.id);
  await putStoredDocument({ id: activeDoc.id, updatedAt: activeDoc.updatedAt, ...encrypted });
  cachedDocs.set(activeDoc.id, activeDoc);
  el('saveState').textContent = 'Saved locally';
  renderLibrary();
}

function renderCollaborationMessages() {
  for (const [listId, entries, prefix] of [
    ['documentChatMessages', sharedChat?.toArray() || activeDoc?.chat || [], ''],
    ['documentCommentsList', sharedComments?.toArray() || activeDoc?.comments || [], '']
  ]) {
    const list = el(listId);
    if (!list) continue;
    list.replaceChildren();
    entries.slice(-200).forEach(entry => {
      const item = document.createElement('article');
      item.className = 'collaboration-message';
      const meta = document.createElement('small');
      meta.textContent = `${entry.role || 'Guest'} · ${new Date(entry.at).toLocaleString()}`;
      const body = document.createElement('p');
      if (listId === 'documentChatMessages' && entry.encryptedPayload) {
        const revealed = decryptedChatMessages.get(entry.id);
        body.textContent = revealed || 'Encrypted message. Enter the passphrase shared by the sender to view it.';
        item.append(meta, body);
        if (!revealed) {
          const unlock = document.createElement('button'); unlock.type = 'button'; unlock.className = 'btn-secondary'; unlock.textContent = 'Decrypt'; unlock.dataset.decryptChatMessage = entry.id;
          item.append(unlock);
        }
      } else { body.textContent = entry.text || ''; item.append(meta, body); }
      if (listId === 'documentCommentsList' && entry.quote) {
        const quote = document.createElement('blockquote'); quote.textContent = entry.quote; item.insertBefore(quote, body);
      }
      list.append(item);
    });
  }
  renderEditSuggestions();
}

function collaborationDisplayName() {
  return isSessionHost ? activeConnectionReceipt?.invite?.hostName || 'Host'
    : isCollaboratorSession ? activeSessionName || 'Collaborator'
      : activeDoc?.localSessionIdentity?.name || 'Owner';
}

function addDocumentComment(event) {
  event.preventDefault();
  if (!canCommentOnDocument() || !sharedComments) return;
  const text = el('documentCommentInput').value.trim();
  if (!text) return;
  const selection = selectedDocumentQuote || window.getSelection()?.toString().trim() || '';
  sharedComments.push([{ id: crypto.randomUUID(), text, quote: selection.slice(0, 500), at: Date.now(), role: collaborationDisplayName() }]);
  selectedDocumentQuote = ''; selectedDocumentChapterId = '';
  el('documentCommentInput').value = '';
  renderCollaborationMessages();
}

async function addEditSuggestion(event) {
  event.preventDefault();
  if (!canSuggestDocumentEdits() || !sharedSuggestions) return;
  const sheetCellRef = activeDoc?.type === 'spreadsheet' ? selectedSheetCell : null;
  const original = sheetCellRef ? (spreadsheetSheet().cells[sheetCellRef] || '') : (selectedDocumentQuote || window.getSelection()?.toString().trim() || '');
  const proposed = el('suggestEditInput').value.trim();
  if (!sheetCellRef && !original) return alert('Select the exact passage to replace in the document first.');
  if (!proposed) return;
  if (original.length > 500) return alert('Select no more than 500 characters for one suggestion.');
  const chapterId = selectedDocumentChapterId || currentChapter()?.id || '';
  const suggestion = { id: crypto.randomUUID(), chapterId, original, proposed, wholeChapter: false, ...(sheetCellRef ? { cellRef: sheetCellRef } : {}), baseRevision: activeDoc.ownerStateRevision || 0, at: Date.now(), author: collaborationDisplayName(), authorParticipantId: isSessionHost ? `host:${activeRoom}` : isCollaboratorSession ? `guest:${activeRoom}` : null, status: 'pending' };
  if (activeRoom && (isCollaboratorSession || isSessionHost)) {
    if (isSessionHost) {
      const signer = hostApprovalPrivateKeys.get(activeRoom);
      if (!signer) throw new Error('This owner session cannot sign edit proposals.');
      suggestion.authorPublicKey = expectedHostApprovalKeys.get(activeRoom);
      suggestion.authorSignature = toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer, editSuggestionBytes(suggestion))));
    } else {
      const signer = await getDocumentSigningIdentity();
      suggestion.authorPublicKey = signer.publicKey;
      suggestion.authorSignature = toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer.privateKey, editSuggestionBytes(suggestion))));
    }
  }
  sharedSuggestions.push([suggestion]);
  selectedDocumentQuote = ''; selectedDocumentChapterId = '';
  el('suggestEditInput').value = '';
  renderEditSuggestions();
}

async function submitDocumentProposal() {
  if (!isCollaboratorSession || collaboratorRole !== 'edit' || !sharedSuggestions || !activeDoc) return;
  const drafts = Object.entries(activeDoc.pendingProposalDrafts || {});
  if (!drafts.length) return;
  const signer = await getDocumentSigningIdentity();
  const proposals = [];
  for (const [chapterId, draft] of drafts) {
    if (typeof draft.base !== 'string' || typeof draft.proposed !== 'string' || draft.base === draft.proposed) continue;
    if (draft.base.length > 100_000 || draft.proposed.length > 100_000) throw new Error('A chapter proposal is too large to send. Submit smaller chapter changes.');
    const proposal = {
      id: crypto.randomUUID(), chapterId, original: draft.base, proposed: draft.proposed, wholeChapter: true,
      baseRevision: Number.isSafeInteger(draft.baseRevision) ? draft.baseRevision : 0,
      at: Date.now(), author: collaborationDisplayName(), authorParticipantId: `guest:${activeRoom}`, status: 'pending', authorPublicKey: signer.publicKey
    };
    proposal.authorSignature = toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer.privateKey, editSuggestionBytes(proposal))));
    proposals.push(proposal);
  }
  if (!proposals.length) return;
  sharedSuggestions.push(proposals);
  activeDoc.pendingProposalDrafts = {};
  el('markdownSource').value = currentChapter()?.markdown || '';
  renderVisualEditor(); scheduleSave(); renderDocumentProposalSubmitButton(); renderEditSuggestions();
  updatePeerStatus(`${proposals.length} signed chapter proposal${proposals.length === 1 ? '' : 's'} sent to the owner.`);
}

function renderEditSuggestions() {
  const list = el('suggestedChangesList');
  if (!list) return;
  list.replaceChildren();
  const suggestions = sharedSuggestions?.toArray() || activeDoc?.suggestions || [];
  if (!suggestions.length) { list.textContent = 'No suggested edits.'; return; }
  suggestions.slice(-200).forEach(suggestion => {
    const row = document.createElement('article');
    row.className = `collaboration-message edit-suggestion edit-suggestion-${suggestion.status || 'pending'}`;
    const meta = document.createElement('small');
    meta.textContent = `${suggestion.author || 'Collaborator'} · ${new Date(suggestion.at).toLocaleString()} · ${suggestion.status || 'pending'}`;
    const before = document.createElement('p');
    before.className = 'edit-suggestion-original';
    before.textContent = suggestion.cellRef ? `Cell ${suggestion.cellRef} · original: ${suggestion.original || '(blank)'}` : `Original: ${suggestion.original || ''}`;
    const after = document.createElement('p');
    after.className = 'edit-suggestion-proposed';
    after.textContent = `Suggested: ${suggestion.proposed || ''}`;
    row.append(meta, before, after);
    if ((!suggestion.status || suggestion.status === 'pending') && isSessionHost) {
      const actions = document.createElement('div');
      actions.className = 'edit-suggestion-actions';
      const accept = document.createElement('button');
      accept.type = 'button'; accept.className = 'btn-secondary'; accept.textContent = 'Accept';
      accept.dataset.suggestionAction = 'accept'; accept.dataset.suggestionId = suggestion.id;
      const reject = document.createElement('button');
      reject.type = 'button'; reject.className = 'btn-secondary'; reject.textContent = 'Reject';
      reject.dataset.suggestionAction = 'reject'; reject.dataset.suggestionId = suggestion.id;
      actions.append(accept, reject); row.append(actions);
    }
    list.append(row);
  });
}

function handleSuggestionAction(event) {
  const button = event.target.closest('[data-suggestion-action]');
  if (!button || !canEditDocument() || !sharedSuggestions) return;
  const index = sharedSuggestions.toArray().findIndex(item => item.id === button.dataset.suggestionId);
  if (index < 0) return;
  const suggestion = sharedSuggestions.get(index);
  if (!suggestion || (suggestion.status && suggestion.status !== 'pending')) return;
  if (button.dataset.suggestionAction === 'accept') {
    verifyEditSuggestion(suggestion).then(valid => {
      if (!valid) throw new Error('The proposal author or permission could not be verified.');
    }).then(() => {
    if (suggestion.chapterId !== activeDoc?.activeChapterId) {
      const chapter = activeDoc?.chapters.find(item => item.id === suggestion.chapterId);
      if (!chapter) return alert('The chapter for this suggestion no longer exists.');
      switchChapter(chapter.id).then(() => applySuggestionReplacement(index, suggestion)).catch(error => updatePeerStatus(`Could not accept this proposal: ${error.message}`));
      return;
    }
    applySuggestionReplacement(index, suggestion).catch(error => updatePeerStatus(`Could not accept this proposal: ${error.message}`));
    }).catch(error => updatePeerStatus(`Could not verify this proposal: ${error.message}`));
    return;
  }
  sharedSuggestions.delete(index, 1);
  sharedSuggestions.insert(index, [{ ...suggestion, status: 'rejected', resolvedAt: Date.now(), resolvedBy: collaborationDisplayName() }]);
}

function editSuggestionBytes(suggestion) {
  const statement = { id: suggestion.id, chapterId: suggestion.chapterId, original: suggestion.original, proposed: suggestion.proposed, wholeChapter: Boolean(suggestion.wholeChapter), ...(suggestion.cellRef ? { cellRef: suggestion.cellRef } : {}), baseRevision: Number(suggestion.baseRevision || 0), at: suggestion.at, author: suggestion.author, authorParticipantId: suggestion.authorParticipantId };
  return new TextEncoder().encode(canonicalJson(statement));
}

async function verifyEditSuggestion(suggestion) {
  if (!suggestion?.authorParticipantId) return !activeRoom && !isCollaboratorSession;
  if (!suggestion.authorPublicKey || !suggestion.authorSignature || !sharedParticipants) return false;
  const record = sharedParticipants.get(suggestion.authorParticipantId);
  if (!record || !['host', 'comment', 'edit'].includes(record.role) || record.id !== suggestion.authorParticipantId || record.name !== suggestion.author || canonicalJson(record.publicKey) !== canonicalJson(suggestion.authorPublicKey)) return false;
  await verifyParticipantRecord(record, record.room, expectedHostApprovalKeys.get(record.room));
  const key = await crypto.subtle.importKey('jwk', record.publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64(suggestion.authorSignature), editSuggestionBytes(suggestion));
}

async function applySuggestionReplacement(index, suggestion) {
  if (!canEditDocument() || !sharedSuggestions || !ytext) return;
  const current = ytext.toString();
  let updated;
  if (suggestion.cellRef) {
    const sheet = parseSpreadsheetText(current);
    const actual = sheet.cells[suggestion.cellRef] || '';
    if (actual !== suggestion.original) return alert('That spreadsheet cell changed after the proposal was prepared. Review its current value and ask the collaborator to refresh the proposal.');
    sheet.cells[suggestion.cellRef] = suggestion.proposed;
    updated = JSON.stringify(sheet);
  } else if (suggestion.wholeChapter) {
    if (current !== suggestion.original) return alert('This chapter changed after the proposal was prepared. Review the conflict and submit a refreshed proposal.');
    updated = suggestion.proposed;
  } else {
    const start = current.indexOf(suggestion.original);
    if (start < 0 || current.indexOf(suggestion.original, start + 1) >= 0) {
      return alert('The original text is missing or appears more than once. Review the document and apply this suggestion manually to avoid changing the wrong passage.');
    }
    updated = current.slice(0, start) + suggestion.proposed + current.slice(start + suggestion.original.length);
  }
  applyTextDifference(ytext, updated);
  el('markdownSource').value = updated;
  renderVisualEditor();
  storeCurrentChapterText();
  sharedSuggestions.delete(index, 1);
  sharedSuggestions.insert(index, [{ ...suggestion, status: 'accepted', resolvedAt: Date.now(), resolvedBy: collaborationDisplayName() }]);
  el('versionNote').value = `Accepted edit proposal from ${suggestion.author || 'collaborator'}`;
  await createCheckpoint({ force: true, note: el('versionNote').value });
  updatePeerStatus('Proposal accepted and added to the owner-signed revision history.');
}

async function processAutoAcceptedSuggestions() {
  if (!isSessionHost || !sharedSuggestions || !sharedParticipants || !activeDoc) return;
  for (const suggestion of sharedSuggestions.toArray()) {
    if (!suggestion || suggestion.status !== 'pending' || !suggestion.authorParticipantId || autoAcceptingSuggestionIds.has(suggestion.id)) continue;
    const record = sharedParticipants.get(suggestion.authorParticipantId);
    if (record?.role !== 'edit' || record.editPolicy !== 'auto') continue;
    autoAcceptingSuggestionIds.add(suggestion.id);
    try {
      await verifyParticipantRecord(record, record.room, expectedHostApprovalKeys.get(record.room));
      if (!await verifyEditSuggestion(suggestion)) continue;
      if (suggestion.baseRevision !== (activeDoc.ownerStateRevision || 0)) continue;
      const index = sharedSuggestions.toArray().findIndex(item => item.id === suggestion.id && item.status === 'pending');
      if (index < 0) continue;
      if (suggestion.chapterId !== activeDoc.activeChapterId) {
        if (!activeDoc.chapters.some(chapter => chapter.id === suggestion.chapterId)) continue;
        await switchChapter(suggestion.chapterId);
      }
      await applySuggestionReplacement(index, suggestion);
    } catch (error) { console.warn('Automatic proposal acceptance was skipped', error); }
    finally { autoAcceptingSuggestionIds.delete(suggestion.id); }
  }
}

async function sendDocumentChatMessage(event) {
  event.preventDefault();
  if (!sharedChat) return;
  const text = el('documentChatInput').value.trim();
  const passphrase = el('documentChatPassphrase').value;
  if (!text) return;
  const message = { id: crypto.randomUUID(), at: Date.now(), role: collaborationDisplayName() };
  if (passphrase) {
    if (passphrase.length < 12) return alert('Use at least 12 characters for an encrypted chat passphrase.');
    const documentId = activeDoc?.sharedDocumentId || activeDoc?.id || 'document';
    try { message.encryptedPayload = await encryptCustomPayload({ text }, passphrase, `chat:${documentId}:${message.id}`); }
    catch (error) { return alert(`Could not encrypt this message: ${error.message}`); }
  } else message.text = text;
  sharedChat.push([message]);
  el('documentChatInput').value = '';
  el('documentChatPassphrase').value = '';
  renderCollaborationMessages();
}

async function handleEncryptedChatAction(event) {
  const button = event.target.closest('[data-decrypt-chat-message]');
  if (!button) return;
  const entry = sharedChat?.toArray().find(item => item.id === button.dataset.decryptChatMessage);
  if (!entry?.encryptedPayload) return;
  const passphrase = prompt('Enter the message passphrase shared by the sender.');
  if (passphrase === null) return;
  try {
    const documentId = activeDoc?.sharedDocumentId || activeDoc?.id || 'document';
    const decoded = await decryptCustomPayload(entry.encryptedPayload, passphrase, `chat:${documentId}:${entry.id}`);
    if (typeof decoded.text !== 'string') throw new Error('Invalid encrypted chat content.');
    decryptedChatMessages.set(entry.id, decoded.text);
    renderCollaborationMessages();
  } catch { alert('Could not decrypt this chat message. Check the passphrase and try again.'); }
}

function setFileShareStatus(message) { el('fileShareStatus').textContent = message; }

function filePieceKey(fileId, index) { return `${fileId}:${index}`; }

async function encryptSharedPiece(keyBytes, plainBytes) {
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plainBytes));
  return { iv: toBase64(iv), cipher: cipher.buffer };
}

async function decryptSharedPiece(manifest, piece) {
  const key = await crypto.subtle.importKey('raw', fromBase64(manifest.key), 'AES-GCM', false, ['decrypt']);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(piece.iv) }, key, piece.cipher));
}

async function shareDocumentFile(file) {
  if (!canEditDocument() || !canUseDocumentExport()) throw new Error('Only editors with offline-copy access can share files.');
  if (!sharedFiles || !ydoc || !roomSynced) throw new Error('Wait for the shared document to connect before sharing a file.');
  setFileShareStatus(`Preparing ${file.name} in encrypted pieces…`);
  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const count = Math.ceil(file.size / FILE_PIECE_SIZE);
  const hashes = [];
  const id = crypto.randomUUID();
  for (let index = 0; index < count; index++) {
    const plain = new Uint8Array(await file.slice(index * FILE_PIECE_SIZE, Math.min(file.size, (index + 1) * FILE_PIECE_SIZE)).arrayBuffer());
    hashes.push(await hashBytes(plain));
    const encrypted = await encryptSharedPiece(keyBytes, plain);
    await storeRequest('document-file-pieces', 'readwrite', store => store.put({ id: filePieceKey(id, index), fileId: id, index, iv: encrypted.iv, cipher: encrypted.cipher }));
    if (index % 8 === 0) setFileShareStatus(`Preparing encrypted pieces: ${Math.min(file.size, (index + 1) * FILE_PIECE_SIZE).toLocaleString()} / ${file.size.toLocaleString()} bytes`);
  }
  const signer = await getDocumentSigningIdentity();
  const manifest = { id, name: file.name.slice(0, 240), size: file.size, type: file.type.slice(0, 120), pieceSize: FILE_PIECE_SIZE, hashes, key: toBase64(keyBytes), uploadedBy: activeSessionName || (isSessionHost ? 'Owner' : 'Collaborator'), createdAt: Date.now(), signer: signer.publicKey };
  manifest.signature = toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer.privateKey, fileManifestSigningBytes(manifest))));
  sharedFiles.set(id, manifest);
  scheduleSave();
  directPeerMeshes.forEach(mesh => mesh.start());
  setFileShareStatus('File shared. Each peer can request or upload any missing piece directly.');
  renderSharedFiles();
}

async function hashBytes(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map(value => value.toString(16).padStart(2, '0')).join('');
}

function fileManifestSigningBytes(manifest) {
  const body = { ...manifest }; delete body.signature;
  return new TextEncoder().encode(canonicalJson(body));
}

function connectFilePeer(connection) {
  const peer = connection.peer;
  if (peer._myplanFileListener) return;
  peer._myplanFileListener = true;
  peer.on('data', data => handleFilePeerData(peer, data).catch(error => console.warn('Peer file transfer message rejected', error)));
  peer.on('stream', stream => { remoteMediaStreams.set(connection.id, { name: connection.record.name, stream }); renderVideoGrid(); });
  peer.on('close', () => {
    if (directPeerConnections.get(connection.id)?.peer === peer) directPeerConnections.delete(connection.id);
    remoteMediaStreams.delete(connection.id);
    renderVideoGrid();
    const pending = pendingFilePieces.get(peer);
    if (pending) { clearTimeout(pending.timer); pending.reject(new Error('Peer disconnected. Your completed pieces are saved; resume when a peer reconnects.')); pendingFilePieces.delete(peer); }
  });
}

function addMediaToPeer(peer, stream) {
  peer._myplanMediaStreams ||= new WeakSet();
  if (peer._myplanMediaStreams.has(stream)) return;
  try { peer.addStream(stream); peer._myplanMediaStreams.add(stream); } catch (error) { console.warn('Could not add local media to a peer', error); }
}

async function joinVideoCall() {
  try {
    if (!activeRoom || !directPeerMeshes.size) throw new Error('Open an active collaboration before joining a group call.');
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser does not support camera and microphone access.');
    localVideoStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    directPeerMeshes.forEach(mesh => mesh.start());
    directPeerConnections.forEach(connection => addMediaToPeer(connection.peer, localVideoStream));
    if (sharedCallStates && activeRoom) {
      const id = `${isSessionHost ? 'host' : 'guest'}:${activeRoom}`;
      sharedCallStates.set(id, { id, name: activeSessionName || (isSessionHost ? activeConnectionReceipt?.invite?.hostName : activeConnectionReceipt?.reply?.signerName) || 'Collaborator', active: true, at: Date.now() });
    }
    el('joinVideoCall').hidden = true;
    el('leaveVideoCall').hidden = false;
    el('videoCallStatus').textContent = 'Connected peers receive your audio and video directly.';
    renderVideoGrid();
  } catch (error) { el('videoCallStatus').textContent = `Could not join video call: ${error.message}`; }
}

function leaveVideoCall() {
  if (sharedCallStates && activeRoom) {
    const id = `${isSessionHost ? 'host' : 'guest'}:${activeRoom}`;
    sharedCallStates.set(id, { id, name: activeSessionName || 'Collaborator', active: false, at: Date.now() });
  }
  if (localVideoStream) {
    directPeerConnections.forEach(connection => { try { connection.peer.removeStream(localVideoStream); connection.peer._myplanMediaStreams?.delete(localVideoStream); } catch {} });
    localVideoStream.getTracks().forEach(track => track.stop());
  }
  localVideoStream = null;
  el('joinVideoCall').hidden = false;
  el('leaveVideoCall').hidden = true;
  el('videoCallStatus').textContent = 'You left the group call.';
  renderVideoGrid();
}

function renderVideoGrid() {
  const grid = el('documentVideoGrid');
  if (!grid) return;
  grid.replaceChildren();
  const streams = [...remoteMediaStreams.entries()];
  if (localVideoStream) streams.unshift(['local', { name: activeSessionName || (isSessionHost ? 'Owner' : 'You'), stream: localVideoStream }]);
  streams.forEach(([id, item]) => {
    const tile = document.createElement('div'); tile.className = 'document-video-tile';
    const video = document.createElement('video'); video.autoplay = true; video.playsInline = true; video.srcObject = item.stream; video.muted = id === 'local';
    const label = document.createElement('span'); label.textContent = item.name || 'Collaborator';
    tile.append(video, label); grid.appendChild(tile);
  });
}

function renderCallState() {
  if (!sharedCallStates) return;
  const activeCalls = [...sharedCallStates.values()].filter(call => call?.active && Date.now() - Number(call.at || 0) < 10 * 60 * 1000);
  const ownId = `${isSessionHost ? 'host' : 'guest'}:${activeRoom || ''}`;
  const otherCall = activeCalls.find(call => call.id !== ownId);
  if (!localVideoStream && otherCall) el('videoCallStatus').textContent = `${otherCall.name || 'A collaborator'} started a group call. Join when you’re ready.`;
  else if (!localVideoStream && !otherCall && el('videoCallStatus').textContent.includes('started a group call')) el('videoCallStatus').textContent = '';
}

async function handleFilePeerData(peer, data) {
  if (typeof data !== 'string') {
    const pending = pendingFilePieces.get(peer);
    if (!pending) return;
    const bytes = new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength || data.length);
    pending.frames.push(bytes.slice());
    pending.received += bytes.length;
    if (pending.received > pending.total) throw new Error('Peer sent an oversized file piece.');
    if (pending.received === pending.total) {
      clearTimeout(pending.timer);
      pendingFilePieces.delete(peer);
      const cipher = new Uint8Array(pending.total);
      let offset = 0;
      pending.frames.forEach(frame => { cipher.set(frame, offset); offset += frame.length; });
      const piece = { id: filePieceKey(pending.fileId, pending.index), fileId: pending.fileId, index: pending.index, iv: pending.iv, cipher: cipher.buffer };
      const plain = await decryptSharedPiece(pending.manifest, piece);
      if (await hashBytes(plain) !== pending.manifest.hashes[pending.index]) throw new Error('Downloaded piece failed its integrity check.');
      await storeRequest('document-file-pieces', 'readwrite', store => store.put(piece));
      pending.resolve(plain);
    }
    return;
  }
  let message;
  try { message = JSON.parse(data); } catch { return; }
  if (message.type === 'piece-request') {
    const piece = await storeRequest('document-file-pieces', 'readonly', store => store.get(filePieceKey(message.fileId, message.index)));
    if (!piece) return peer.send(JSON.stringify({ type: 'piece-missing', requestId: message.requestId }));
    peer.send(JSON.stringify({ type: 'piece-start', requestId: message.requestId, fileId: message.fileId, index: message.index, iv: piece.iv, total: piece.cipher.byteLength }));
    const bytes = new Uint8Array(piece.cipher);
    for (let offset = 0; offset < bytes.length; offset += FILE_FRAME_SIZE) peer.send(bytes.subarray(offset, Math.min(bytes.length, offset + FILE_FRAME_SIZE)));
  } else if (message.type === 'piece-missing') {
    const pending = pendingFilePieces.get(peer);
    if (pending?.requestId === message.requestId) { clearTimeout(pending.timer); pendingFilePieces.delete(peer); pending.reject(new Error('This peer does not have that piece.')); }
  } else if (message.type === 'piece-start') {
    const pending = pendingFilePieces.get(peer);
    if (!pending || pending.requestId !== message.requestId || !Number.isSafeInteger(message.total) || message.total <= 16 || message.total > FILE_PIECE_SIZE + 32 || message.index !== pending.index || message.fileId !== pending.fileId) return;
    pending.total = message.total;
    pending.iv = message.iv;
  }
}

async function requestFilePiece(peer, manifest, index) {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const pending = { requestId: id, fileId: manifest.id, index, manifest, frames: [], received: 0, total: null, iv: null, resolve, reject, timer: null };
    pending.timer = setTimeout(() => { pendingFilePieces.delete(peer); reject(new Error('Peer piece request timed out.')); }, 15000);
    pendingFilePieces.set(peer, pending);
    try { peer.send(JSON.stringify({ type: 'piece-request', requestId: id, fileId: manifest.id, index })); }
    catch (error) { clearTimeout(pending.timer); pendingFilePieces.delete(peer); reject(error); }
  });
}

function localFilePieceCount(fileId, count) {
  return storeRequest('document-file-pieces', 'readonly', store => store.index('fileId').count(fileId));
}

function renderSharedFiles() {
  const list = el('sharedFilesList');
  if (!list || !sharedFiles) return;
  list.replaceChildren();
  const manifests = [...sharedFiles.values()].filter(isValidFileManifest);
  if (manifests.length) directPeerMeshes.forEach(mesh => mesh.start());
  if (!manifests.length) { list.textContent = 'No files shared in this session.'; return; }
  manifests.forEach(manifest => {
    const row = document.createElement('div');
    row.className = 'shared-file-row';
    const info = document.createElement('div');
    const title = document.createElement('strong'); title.textContent = manifest.name;
    const detail = document.createElement('small'); detail.textContent = `${formatFileSize(manifest.size)} · shared by ${manifest.uploadedBy || 'Collaborator'}`;
    const progress = document.createElement('small');
    info.append(title, detail, progress);
    const download = document.createElement('button'); download.type = 'button'; download.className = 'btn-secondary'; download.textContent = 'Download / resume';
    download.hidden = !canUseDocumentExport();
    download.addEventListener('click', () => downloadSharedFile(manifest).catch(error => setFileShareStatus(error.message)));
    row.append(info, download); list.appendChild(row);
    localFilePieceCount(manifest.id, manifest.hashes.length).then(count => { progress.textContent = `Saved pieces: ${count} / ${manifest.hashes.length}`; });
  });
}

function isValidFileManifest(item) {
  return item && typeof item.id === 'string' && item.id.length <= 80
    && typeof item.name === 'string' && item.name.length <= 240
    && Number.isSafeInteger(item.size) && item.size >= 0
    && item.pieceSize === FILE_PIECE_SIZE
    && Array.isArray(item.hashes) && item.hashes.length === Math.ceil(item.size / FILE_PIECE_SIZE)
    && item.hashes.every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))
    && typeof item.key === 'string' && /^[A-Za-z0-9+/]+=*$/.test(item.key)
    && item.signer && typeof item.signer === 'object' && typeof item.signature === 'string';
}

async function verifySharedFileManifest(manifest) {
  if (!isValidFileManifest(manifest) || !sharedParticipants || !activeConnectionReceipt) throw new Error('This file manifest is invalid.');
  const participant = [...sharedParticipants.values()].find(record => canonicalJson(record.publicKey) === canonicalJson(manifest.signer));
  if (!participant) throw new Error('The file sender is not in the approved collaboration roster.');
  const role = participant.role === 'host' ? 'host' : participant.receipt?.invite?.role;
  await verifyConnectionReceipt(participant.receipt, participant.publicKey, participant.name, role);
  const approval = participant.approvalSignatures?.find(item => item.room === activeRoom);
  if (!approval) throw new Error('The owner did not approve this sender for the current session.');
  const approvalKey = await crypto.subtle.importKey('jwk', activeConnectionReceipt.invite.approvalPublicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, approvalKey, fromBase64(approval.signature), participantApprovalBytes(participant))) throw new Error('The owner approval for this sender is invalid.');
  const senderKey = await crypto.subtle.importKey('jwk', participant.publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, senderKey, fromBase64(manifest.signature), fileManifestSigningBytes(manifest))) throw new Error('The file manifest signature is invalid.');
}

function formatFileSize(size) {
  if (!Number.isFinite(size) || size < 0) return 'Unknown size';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let amount = size; let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit++; }
  return `${amount.toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

async function downloadSharedFile(manifest) {
  if (!canUseDocumentExport()) throw new Error('The document owner must approve an offline copy before you can download shared files.');
  await verifySharedFileManifest(manifest);
  directPeerMeshes.forEach(mesh => mesh.start());
  await new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      const peers = [...directPeerConnections.values()].map(item => item.peer).filter(peer => peer.connected);
      if (peers.length) return resolve(peers);
      if (Date.now() - started > 20000) return reject(new Error('No direct peer connection is ready. Retry when collaborators are online.'));
      setTimeout(check, 250);
    };
    check();
  }).then(async peers => {
    let output = null;
    if ('showSaveFilePicker' in window) {
      const handle = await window.showSaveFilePicker({ suggestedName: manifest.name });
      output = await handle.createWritable();
    }
    const parts = output ? null : [];
    try {
      for (let index = 0; index < manifest.hashes.length; index++) {
        let stored = await storeRequest('document-file-pieces', 'readonly', store => store.get(filePieceKey(manifest.id, index)));
        let plain;
        if (stored) {
          plain = await decryptSharedPiece(manifest, stored);
          if (await hashBytes(plain) !== manifest.hashes[index]) throw new Error('A saved piece failed its integrity check.');
        } else {
          let lastError = null;
          for (const peer of peers) {
            try { plain = await requestFilePiece(peer, manifest, index); break; }
            catch (error) { lastError = error; }
          }
          if (!plain) throw lastError || new Error('No connected peer has the next piece. Reconnect and resume this download.');
        }
        if (output) await output.write({ type: 'write', position: index * manifest.pieceSize, data: plain });
        else parts.push(plain);
        setFileShareStatus(`Downloading ${manifest.name}: ${index + 1} / ${manifest.hashes.length} pieces`);
      }
      if (output) await output.close();
      else {
        const blob = new Blob(parts, { type: manifest.type || 'application/octet-stream' });
        const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = manifest.name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
      }
      setFileShareStatus(`Downloaded ${manifest.name}.`);
    } catch (error) { await output?.abort().catch(() => {}); throw error; }
  });
}

async function createCheckpoint({ force = false, localOnly = false, note = null } = {}) {
  if (!canEditDocument() || !activeDoc) return;
  storeCurrentChapterText();
  const current = composeDocumentMarkdown(activeDoc);
  const title = el('documentTitle').value.trim() || 'Untitled document';
  normalizeBranches(activeDoc);
  const latest = activeDoc.versions.find(version => version.id === activeDoc.branches[activeDoc.currentBranch]);
  if (!force && latest?.markdown === current && latest.title === title) return;
  activeDoc.title = title; activeDoc.markdown = current;
  const identity = await getDocumentSigningIdentity();
  const body = { id: crypto.randomUUID(), parentId: activeDoc.branches[activeDoc.currentBranch] || null, parentHash: latest?.commitHash || null, branch: activeDoc.currentBranch, at: Date.now(), title, markdown: current, chapters: structuredClone(activeDoc.chapters), activeChapterId: activeDoc.activeChapterId, note: note || el('versionNote').value.trim() };
  body.commitHash = await sha256Hex(canonicalJson(body));
  body.signerPublicKey = identity.publicKey;
  body.signature = toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, identity.privateKey, new TextEncoder().encode(body.commitHash))));
  if (isSessionHost && activeRoom) {
    const ownerKey = hostApprovalPrivateKeys.get(activeRoom);
    if (ownerKey) {
      const message = new TextEncoder().encode(`myplan-owner-revision-v1|${activeRoom}|${body.commitHash}`);
      body.sessionRoom = activeRoom;
      body.ownerApproval = toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, ownerKey, message)));
    }
  }
  const version = body;
  const keepLocal = localOnly || isSessionHost || !isCollaboratorSession;
  if (keepLocal) {
    activeDoc.versions.push(version);
    activeDoc.branches[activeDoc.currentBranch] = version.id;
  }
  if (!localOnly && sharedVersions && (isSessionHost || !isCollaboratorSession)) sharedVersions.push([version]);
  if (sharedBranches && !localOnly && (isSessionHost || !isCollaboratorSession)) sharedBranches.set(activeDoc.currentBranch, version.id);
  el('versionNote').value = '';
  await saveDocument(); renderVersions();
  if (latest) showVersionDiff(latest.markdown, current, 'Changes since the previous commit');
}

async function verifyOwnerRevisionSignature(version) {
  const room = version?.sessionRoom;
  const publicKeyJwk = expectedHostApprovalKeys.get(room);
  if (!room || !publicKeyJwk || typeof version.ownerApproval !== 'string' || typeof version.commitHash !== 'string') return false;
  const key = await crypto.subtle.importKey('jwk', publicKeyJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const message = new TextEncoder().encode(`myplan-owner-revision-v1|${room}|${version.commitHash}`);
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64(version.ownerApproval), message);
}

async function verifyOwnerRevisionRecord(version) {
  if (!await verifyOwnerRevisionSignature(version) || !version.signerPublicKey || !version.signature) return false;
  const body = { id: version.id, parentId: version.parentId, parentHash: version.parentHash || null, branch: version.branch, at: version.at, title: version.title, markdown: version.markdown, chapters: version.chapters || [], activeChapterId: version.activeChapterId || '', note: version.note || '' };
  if (await sha256Hex(canonicalJson(body)) !== version.commitHash) return false;
  const key = await crypto.subtle.importKey('jwk', version.signerPublicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64(version.signature), new TextEncoder().encode(version.commitHash));
}

function scheduleOwnerStateBroadcast() {
  if (!isSessionHost || !contentDoc) return;
  clearTimeout(ownerStateBroadcastTimer);
  ownerStateBroadcastTimer = setTimeout(() => {
    const rooms = new Set([...directPeerConnections.values()].map(connection => connection.record?.room).filter(Boolean));
    for (const room of rooms) broadcastOwnerState(room).catch(error => updatePeerStatus(`Could not publish the owner-approved document state: ${error.message}`));
  }, 500);
}

async function broadcastOwnerState(room = activeRoom) {
  if (!isSessionHost || !room || !activeDoc || !contentDoc) return;
  const signingKey = hostApprovalPrivateKeys.get(room);
  if (!signingKey) throw new Error('The owner session signing key is unavailable.');
  storeCurrentChapterText();
  const previousHash = ownerStateHeads.get(room) || null;
  const revision = Math.max(Date.now(), Number(ownerStateRevisions.get(room) || 0) + 1, Number(activeDoc.ownerStateRevision || 0) + 1);
  const payload = {
    format: 'myplan-owner-canonical-state', version: 1, room,
    documentId: activeDoc.sharedDocumentId || activeDoc.id,
    revision, previousHash, title: activeDoc.title || 'Untitled document',
    chapters: activeDoc.chapters.map(chapter => ({ id: chapter.id, title: chapter.title, markdown: chapter.markdown || '' })),
    activeChapterId: activeDoc.activeChapterId, pageSettings: structuredClone(activeDoc.pageSettings || defaultPageSettings())
  };
  const hash = await sha256Hex(canonicalJson(payload));
  const bytes = new TextEncoder().encode(`myplan-owner-canonical-state-v1|${room}|${revision}|${hash}`);
  const signature = toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signingKey, bytes)));
  const envelope = JSON.stringify({ type: 'owner-canonical-state', payload, hash, signature });
  activeDoc.ownerStateRevision = revision;
  activeDoc.ownerStateHash = hash;
  ownerStateRevisions.set(room, revision);
  ownerStateHeads.set(room, hash);
  scheduleSave();
  for (const connection of directPeerConnections.values()) {
    if (connection.record?.room !== room || !connection.peer?.connected) continue;
    try { await sendOwnerStateEnvelope(connection.peer, envelope); }
    catch (error) { console.warn('Could not send an owner state snapshot to a collaborator', error); }
  }
}

async function sendOwnerStateEnvelope(peer, envelope) {
  const bytes = new TextEncoder().encode(envelope);
  const maxChunkBytes = 30_000;
  if (bytes.byteLength <= maxChunkBytes) { peer.send(envelope); return; }
  const total = Math.ceil(bytes.byteLength / maxChunkBytes);
  if (total > 512) throw new Error('The document snapshot exceeds the direct message transfer limit.');
  const transferId = crypto.randomUUID();
  for (let index = 0; index < total; index++) {
    const chunk = bytes.subarray(index * maxChunkBytes, Math.min(bytes.byteLength, (index + 1) * maxChunkBytes));
    peer.send(JSON.stringify({ type: 'owner-canonical-state-part', transferId, index, total, data: toBase64(chunk) }));
  }
}

async function signSharedRevisionHistory(room) {
  if (!isSessionHost || !sharedVersions || !hostApprovalPrivateKeys.has(room)) return;
  const key = hostApprovalPrivateKeys.get(room);
  const signed = [];
  for (const version of sharedVersions.toArray()) {
    if (!version?.commitHash || !version.signature) continue;
    const message = new TextEncoder().encode(`myplan-owner-revision-v1|${room}|${version.commitHash}`);
    const ownerApproval = toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, message)));
    signed.push({ ...version, sessionRoom: room, ownerApproval });
  }
  sharedVersions.delete(0, sharedVersions.length);
  if (signed.length) sharedVersions.insert(0, signed);
}

async function repairSharedRevisionHistory() {
  if (!isSessionHost || !activeRoom || !activeDoc || !sharedVersions) return;
  const currentById = new Map(sharedVersions.toArray().map(version => [version?.id, version]));
  const privateKey = hostApprovalPrivateKeys.get(activeRoom);
  if (!privateKey) return;
  const missing = [];
  for (const version of activeDoc.versions) {
    if (!version?.id || !version.commitHash) continue;
    const current = currentById.get(version.id);
    if (current?.commitHash === version.commitHash && await verifyOwnerRevisionRecord(current)) continue;
    const message = new TextEncoder().encode(`myplan-owner-revision-v1|${activeRoom}|${version.commitHash}`);
    const ownerApproval = toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, message)));
    missing.push({ ...version, sessionRoom: activeRoom, ownerApproval });
  }
  if (missing.length) sharedVersions.push(missing);
}

async function handleOwnerAuthorityPeerData(connection, data) {
  if (isSessionHost || !isCollaboratorSession || !activeRoom || connection.id !== `host:${activeRoom}`) return;
  let message;
  try { message = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
  catch { return; }
  if (message?.type === 'owner-canonical-state-part') {
    if (typeof message.transferId !== 'string' || !Number.isSafeInteger(message.total) || message.total < 2 || message.total > 512
      || !Number.isSafeInteger(message.index) || message.index < 0 || message.index >= message.total || typeof message.data !== 'string') return;
    const transferKey = `${connection.id}:${message.transferId}`;
    let transfer = ownerStateTransfers.get(transferKey);
    if (!transfer) {
      transfer = { total: message.total, parts: new Map(), size: 0, timer: setTimeout(() => ownerStateTransfers.delete(transferKey), 30_000) };
      ownerStateTransfers.set(transferKey, transfer);
    }
    if (transfer.total !== message.total || transfer.parts.has(message.index)) return;
    let part;
    try { part = fromBase64(message.data); } catch { return; }
    transfer.size += part.byteLength;
    if (transfer.size > 15_360_000) { clearTimeout(transfer.timer); ownerStateTransfers.delete(transferKey); return; }
    transfer.parts.set(message.index, part);
    if (transfer.parts.size === transfer.total) {
      clearTimeout(transfer.timer); ownerStateTransfers.delete(transferKey);
      const bytes = new Uint8Array(transfer.size); let offset = 0;
      for (let index = 0; index < transfer.total; index++) { const chunk = transfer.parts.get(index); bytes.set(chunk, offset); offset += chunk.byteLength; }
      try { message = JSON.parse(new TextDecoder().decode(bytes)); } catch { return; }
    } else return;
  }
  if (message?.type !== 'owner-canonical-state') return;
  const payload = message.payload;
  if (payload?.format !== 'myplan-owner-canonical-state' || payload.version !== 1 || payload.room !== activeRoom
    || !Number.isSafeInteger(payload.revision) || payload.revision <= (ownerStateRevisions.get(activeRoom) || 0)
    || typeof payload.documentId !== 'string' || typeof payload.title !== 'string'
    || !Array.isArray(payload.chapters) || payload.chapters.length < 1 || payload.chapters.length > 200
    || typeof message.hash !== 'string' || typeof message.signature !== 'string') return;
  const documentId = activeDoc?.sharedDocumentId;
  if (documentId && payload.documentId !== documentId) return;
  const ids = new Set();
  let contentSize = payload.title.length;
  for (const chapter of payload.chapters) {
    if (!chapter || typeof chapter.id !== 'string' || !chapter.id || chapter.id.length > 100 || ids.has(chapter.id)
      || typeof chapter.title !== 'string' || chapter.title.length > 160 || typeof chapter.markdown !== 'string') return;
    ids.add(chapter.id); contentSize += chapter.title.length + chapter.markdown.length;
  }
  if (contentSize > 12_000_000 || !ids.has(payload.activeChapterId)) return;
  const keyJwk = expectedHostApprovalKeys.get(activeRoom);
  if (!keyJwk || await sha256Hex(canonicalJson(payload)) !== message.hash) return;
  const key = await crypto.subtle.importKey('jwk', keyJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const bytes = new TextEncoder().encode(`myplan-owner-canonical-state-v1|${activeRoom}|${payload.revision}|${message.hash}`);
  if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64(message.signature), bytes)) return;
  applyVerifiedOwnerState(payload, message.hash);
  ownerStateRevisions.set(activeRoom, payload.revision);
}

function applyVerifiedOwnerState(payload, hash) {
  if (!activeDoc || !contentDoc || !sharedChapterTexts || !contentMeta) return;
  activeDoc.title = payload.title;
  activeDoc.sharedDocumentId = payload.documentId;
  activeDoc.chapters = payload.chapters.map(chapter => ({ ...chapter }));
  activeDoc.activeChapterId = payload.activeChapterId;
  activeDoc.pageSettings = { ...defaultPageSettings(), ...(payload.pageSettings || {}), margins: { ...defaultPageSettings().margins, ...(payload.pageSettings?.margins || {}) } };
  activeDoc.ownerStateRevision = payload.revision;
  activeDoc.ownerStateHash = hash;
  if (!Object.hasOwn(activeDoc, 'forkBaseMarkdown')) {
    activeDoc.forkBaseMarkdown = composeDocumentMarkdown(activeDoc);
    activeDoc.forkBaseChapters = structuredClone(activeDoc.chapters);
  }
  contentDoc.transact(() => {
    for (const [id] of sharedChapterTexts.entries()) sharedChapterTexts.delete(id);
    for (const chapter of activeDoc.chapters) {
      const text = new Y.Text();
      if (chapter.markdown) text.insert(0, chapter.markdown);
      sharedChapterTexts.set(chapter.id, text);
    }
    contentMeta.set('title', activeDoc.title);
    contentMeta.set('chapter-list', JSON.stringify(activeDoc.chapters.map(({ id, title }) => ({ id, title }))));
    contentMeta.set('page-settings', JSON.stringify(activeDoc.pageSettings));
  });
  ytext = sharedChapterTexts.get(activeDoc.activeChapterId) || null;
  attachChapterTextObservers();
  el('documentTitle').value = activeDoc.title;
  el('markdownSource').value = activeDoc.pendingProposalDrafts?.[activeDoc.activeChapterId]?.proposed ?? currentChapter()?.markdown ?? '';
  applyPageLayout(); renderChapterTabs(); renderVisualEditor(); renderCollaborationRoleControls(); renderOfflineCopyRequests(); scheduleSave();
  updatePeerStatus(`Received owner-signed document revision ${payload.revision}.`);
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
    restore.hidden = !canEditDocument();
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
  if (isCollaboratorSession) return;
  if (!activeDoc) return;
  const rawName = prompt('Name this branch:');
  if (!rawName) return;
  const name = rawName.trim().replace(/[^\p{L}\p{N}._ -]/gu, '').slice(0, 40);
  if (!name || activeDoc.branches[name]) return alert('Enter a new branch name.');
  await createCheckpoint();
  if (sharedBranches && !isSessionHost) sharedBranches.set(name, activeDoc.branches[activeDoc.currentBranch] || null);
  activeDoc.branches[name] = activeDoc.branches[activeDoc.currentBranch] || null;
  activeDoc.currentBranch = name;
  await saveDocument(); renderVersions();
}

async function finishCollaboration() {
  if (!isSessionHost || !activeDoc || !collaborationBranch || !collaborationParentBranch) return;
  el('versionNote').value = 'After collaboration';
  await createCheckpoint({ force: true, localOnly: true });
  const collabHead = activeDoc.versions.find(version => version.id === activeDoc.branches[collaborationBranch]);
  const parentHead = activeDoc.versions.find(version => version.id === activeDoc.branches[collaborationParentBranch]);
  if (collabHead && parentHead) showVersionDiff(parentHead.markdown, collabHead.markdown, 'Collaboration branch changes');
  const pullIn = confirm('The collaboration branch is saved locally. Pull its changes into the previous branch now? Choose Cancel to keep the branch for later.');
  if (pullIn && collabHead) {
    activeDoc.currentBranch = collaborationParentBranch;
    if (Array.isArray(collabHead.chapters) && collabHead.chapters.length) applyChapterSnapshot(collabHead.chapters, collabHead.activeChapterId);
    else { const merged = mergeThreeWayText(parentHead?.markdown || '', parentHead?.markdown || '', collabHead.markdown, collaborationParentBranch, collaborationBranch); el('markdownSource').value = merged; updateMarkdown(); }
    el('versionNote').value = `Merge ${collaborationBranch} into ${collaborationParentBranch}`;
    await createCheckpoint({ localOnly: true });
  }
  collaborationBranch = null; collaborationParentBranch = null;
  await stopCollaboration();
  isSessionHost = false;
  renderCollaborationRoleControls();
}

async function switchBranch() {
  if (isCollaboratorSession) return;
  if (!activeDoc) return;
  const target = el('branchSelect').value;
  if (target === activeDoc.currentBranch) return;
  const currentHead = activeDoc.versions.find(version => version.id === activeDoc.branches[activeDoc.currentBranch]);
  storeCurrentChapterText();
  const hasUncommittedChanges = composeDocumentMarkdown(activeDoc) !== (currentHead?.markdown ?? '');
  if (hasUncommittedChanges && !confirm('Discard uncommitted edits when switching branches?')) {
    el('branchSelect').value = activeDoc.currentBranch; return;
  }
  const commit = activeDoc.versions.find(version => version.id === activeDoc.branches[target]);
  activeDoc.currentBranch = target;
  if (commit) {
    activeDoc.title = commit.title;
    if (Array.isArray(commit.chapters) && commit.chapters.length) {
      applyChapterSnapshot(commit.chapters, commit.activeChapterId);
    } else {
      activeDoc.chapters = [{ id: currentChapter()?.id || crypto.randomUUID(), title: 'Chapter 1', markdown: commit.markdown || '' }];
      activeDoc.activeChapterId = activeDoc.chapters[0].id;
      ytext = sharedChapterTexts?.get(activeDoc.activeChapterId) || ytext;
      el('markdownSource').value = commit.markdown;
      if (ytext) applyTextDifference(ytext, commit.markdown);
    }
    activeDoc.markdown = composeDocumentMarkdown(activeDoc);
    el('documentTitle').value = commit.title;
    renderVisualEditor();
  }
  await saveDocument(); renderVersions();
}

async function mergeBranch() {
  if (isCollaboratorSession) return;
  if (!activeDoc) return;
  const sourceBranch = el('mergeBranchSelect').value;
  const source = activeDoc.versions.find(version => version.id === activeDoc.branches[sourceBranch]);
  const target = activeDoc.versions.find(version => version.id === activeDoc.branches[activeDoc.currentBranch]);
  if (!source || !target) return alert('Commit both branches before merging.');
  if (Array.isArray(target.chapters) && Array.isArray(source.chapters)) {
    const base = findCommonAncestor(activeDoc, activeDoc.branches[activeDoc.currentBranch], activeDoc.branches[sourceBranch]);
    const baseById = new Map((base?.chapters || []).map(chapter => [chapter.id, chapter]));
    const targetById = new Map(target.chapters.map(chapter => [chapter.id, chapter]));
    const sourceById = new Map(source.chapters.map(chapter => [chapter.id, chapter]));
    const mergedChapters = [];
    for (const id of new Set([...targetById.keys(), ...sourceById.keys()])) {
      const left = targetById.get(id), right = sourceById.get(id), ancestor = baseById.get(id);
      if (!left) { mergedChapters.push(structuredClone(right)); continue; }
      if (!right) { mergedChapters.push(structuredClone(left)); continue; }
      mergedChapters.push({ ...left, title: left.title === ancestor?.title ? right.title : left.title, markdown: mergeThreeWayText(ancestor?.markdown || '', left.markdown || '', right.markdown || '', activeDoc.currentBranch, sourceBranch) });
    }
    applyChapterSnapshot(mergedChapters, activeDoc.activeChapterId);
  } else {
    const merged = mergeCommittedText(target.markdown, source.markdown);
    el('markdownSource').value = merged; updateMarkdown();
  }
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
  if (!canEditDocument()) return;
  if (!confirm(`Restore “${version.title}” from ${new Date(version.at).toLocaleString()}? Current text will be saved as a new version first.`)) return;
  await createCheckpoint();
  el('documentTitle').value = version.title;
  if (Array.isArray(version.chapters) && version.chapters.length) applyChapterSnapshot(version.chapters, version.activeChapterId);
  else { el('markdownSource').value = version.markdown; updateMarkdown(); }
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
  if (!canEditDraft()) return;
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
  if (!canEditDraft()) return;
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
  if (!canUseDocumentExport()) return alert('The document owner must approve an offline copy before you can export this shared document.');
  storeCurrentChapterText();
  if (activeDoc.type === 'spreadsheet') {
    const workbook = { format: 'myplan-spreadsheet-v1', title: activeDoc.title, sheets: activeDoc.chapters.map(chapter => ({ name: chapter.title, ...parseSpreadsheetText(chapter.markdown) })) };
    const blob = new Blob([JSON.stringify(workbook, null, 2)], { type: 'application/json;charset=utf-8' });
    downloadBlob(blob, `${safeFilename(el('documentTitle').value || 'spreadsheet')}.myplan-sheet.json`);
    return;
  }
  const blob = new Blob([composeDocumentMarkdown(activeDoc)], { type: 'text/markdown;charset=utf-8' });
  downloadBlob(blob, `${safeFilename(el('documentTitle').value || 'document')}.md`);
}

async function importSpreadsheetFile(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  try {
    const workbook = JSON.parse(await file.text());
    if (workbook?.format !== 'myplan-spreadsheet-v1' || !Array.isArray(workbook.sheets) || !workbook.sheets.length || workbook.sheets.length > 200) {
      throw new Error('This is not a supported MyPlan spreadsheet export.');
    }
    const sheets = workbook.sheets.map((sheet, index) => ({ id: crypto.randomUUID(), title: String(sheet?.name || `Sheet ${index + 1}`).slice(0, 160), markdown: JSON.stringify(parseSpreadsheetText(JSON.stringify(sheet))) }));
    await createDocument('spreadsheet');
    activeDoc.title = String(workbook.title || file.name.replace(/\.myplan-sheet\.json$/i, '') || 'Imported spreadsheet').slice(0, 160);
    activeDoc.chapters = sheets;
    activeDoc.activeChapterId = sheets[0].id;
    activeDoc.spreadsheetSheets = Object.fromEntries(sheets.map(sheet => [sheet.id, parseSpreadsheetText(sheet.markdown)]));
    el('documentTitle').value = activeDoc.title;
    el('markdownSource').value = sheets[0].markdown;
    renderChapterTabs(); renderSpreadsheet();
    await saveDocument();
    renderLibrary();
    showLibraryNotice(`Imported ${sheets.length} spreadsheet tab${sheets.length === 1 ? '' : 's'}.`);
  } catch (error) { showLibraryNotice(`Could not import spreadsheet: ${error.message}`); }
}

function openEncryptedDocumentExport() {
  if (!activeDoc) return;
  if (!canUseDocumentExport()) return alert('The document owner must approve an offline copy before you can export it.');
  if (!vaultKey || guestSession) return alert('Create or unlock a local vault before exporting an encrypted document.');
  el('encryptedDocumentForm').reset();
  el('encryptedDocumentError').hidden = true;
  el('encryptedDocumentDialog').showModal();
}

function toggleDocumentPassphraseVisibility() {
  const input = el('encryptedDocumentPassphrase');
  const visible = input.type === 'text';
  input.type = visible ? 'password' : 'text';
  el('toggleDocumentPassphrase').textContent = visible ? 'Show passphrase' : 'Hide passphrase';
  el('toggleDocumentPassphrase').setAttribute('aria-pressed', String(!visible));
}

async function copyDocumentPassphrase() {
  const input = el('encryptedDocumentPassphrase');
  if (!input.value) {
    el('documentPassphraseStatus').textContent = 'Generate or enter a passphrase first.';
    return;
  }
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable.');
    await navigator.clipboard.writeText(input.value);
    el('documentPassphraseStatus').textContent = 'Passphrase copied. Save it somewhere safe before sharing the encrypted file.';
  } catch {
    input.type = 'text';
    el('toggleDocumentPassphrase').textContent = 'Hide passphrase';
    el('toggleDocumentPassphrase').setAttribute('aria-pressed', 'true');
    input.focus();
    input.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { /* Manual copy remains available from the selected field. */ }
    el('documentPassphraseStatus').textContent = copied
      ? 'Passphrase copied. Save it somewhere safe before sharing the encrypted file.'
      : 'Passphrase selected. Press Ctrl+C or use Copy from the context menu.';
  }
}

async function exportEncryptedDocument(event) {
  event.preventDefault();
  if (!activeDoc || !canUseDocumentExport()) return alert('The document owner must approve an offline copy before you can export it.');
  const passphrase = el('encryptedDocumentPassphrase').value;
  const error = el('encryptedDocumentError');
  error.hidden = true;
  if (passphrase.length < 12) { error.textContent = 'Use a passphrase with at least 12 characters.'; error.hidden = false; return; }
  if (passphrase !== el('encryptedDocumentPassphraseConfirm').value) { error.textContent = 'The passphrases do not match.'; error.hidden = false; return; }
  try {
    if (sharedEvidence) await syncAgreementEvidenceFromShare();
    const copy = structuredClone(activeDoc);
    storeCurrentChapterText();
    copy.chapters = structuredClone(activeDoc.chapters);
    copy.activeChapterId = activeDoc.activeChapterId;
    copy.pageSettings = structuredClone(activeDoc.pageSettings);
    copy.title = el('documentTitle').value.trim() || 'Untitled document';
    copy.markdown = composeDocumentMarkdown(activeDoc);
    if (sharedVersions) copy.versions = sharedVersions.toArray().sort((a, b) => a.at - b.at);
    if (sharedBranches) copy.branches = Object.fromEntries(sharedBranches.entries());
    if (sharedChat) copy.chat = sharedChat.toArray();
    if (sharedComments) copy.comments = sharedComments.toArray();
    if (sharedSuggestions) copy.suggestions = sharedSuggestions.toArray();
    if (sharedEvidence) copy.evidence = activeDoc.evidence || [];
    if (sharedFiles) copy.sharedFiles = Array.from(sharedFiles.entries());
    const envelope = await encryptCustomPayload(copy, passphrase, `document:${copy.id}`);
    const exported = { format: 'myplan-encrypted-document', version: 1, documentId: copy.id, kdf: 'PBKDF2-SHA-256', iterations: PBKDF2_ITERATIONS, ...envelope };
    downloadBlob(new Blob([JSON.stringify(exported)], { type: 'application/json' }), `${safeFilename(copy.title)}.myplan`);
    el('encryptedDocumentDialog').close();
    showLibraryNotice('Encrypted document downloaded. Send the passphrase to the recipient separately.');
  } catch (err) { error.textContent = err.message || 'Could not encrypt this document.'; error.hidden = false; }
  finally { el('encryptedDocumentPassphrase').value = ''; el('encryptedDocumentPassphraseConfirm').value = ''; }
}

function chooseEncryptedDocumentImport(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  if (file.size > 100 * 1024 * 1024) return showLibraryNotice('This encrypted document is larger than the 100 MB import limit.');
  selectedEncryptedDocumentFile = file;
  el('importEncryptedDocumentName').textContent = file.name;
  el('importEncryptedDocumentPassphrase').value = '';
  el('importEncryptedDocumentError').hidden = true;
  el('importEncryptedDocumentDialog').showModal();
}

async function importEncryptedDocument(event) {
  event.preventDefault();
  const error = el('importEncryptedDocumentError');
  error.hidden = true;
  const passphrase = el('importEncryptedDocumentPassphrase').value;
  if (!selectedEncryptedDocumentFile) { error.textContent = 'Choose an encrypted document first.'; error.hidden = false; return; }
  if (!vaultKey || guestSession) { error.textContent = 'Create or unlock a local vault before importing an encrypted document.'; error.hidden = false; return; }
  try {
    const envelope = JSON.parse(await selectedEncryptedDocumentFile.text());
    if (envelope?.format !== 'myplan-encrypted-document' || envelope.version !== 1
      || envelope.kdf !== 'PBKDF2-SHA-256' || envelope.iterations !== PBKDF2_ITERATIONS
      || typeof envelope.documentId !== 'string' || !envelope.salt || !envelope.iv || !envelope.ciphertext) {
      throw new Error('This is not a supported MyPlan encrypted document file.');
    }
    let imported;
    try { imported = await decryptCustomPayload(envelope, passphrase, `document:${envelope.documentId}`); }
    catch { throw new Error('The passphrase is incorrect, or the document file is damaged.'); }
    if (!imported || imported.id !== envelope.documentId || typeof imported.title !== 'string' || typeof imported.markdown !== 'string') throw new Error('The passphrase is incorrect, or the document file is damaged.');
    if (await getStoredDocument(imported.id)) imported.id = crypto.randomUUID();
    imported.updatedAt = Date.now();
    normalizeBranches(imported);
    await stopCollaboration();
    isSessionHost = false; isCollaboratorSession = false; offlineCopyApproved = false; offlineCopySaved = false; activeRoom = null; collaboratorSessionEnded = false;
    activeDoc = imported;
    cachedDocs.set(imported.id, imported);
    await attachEditor();
    await saveDocument();
    closeMobileLibrary();
    el('importEncryptedDocumentDialog').close();
    selectedEncryptedDocumentFile = null;
    showLibraryNotice('Encrypted document imported into this vault.');
  } catch (err) { error.textContent = err instanceof SyntaxError ? 'The selected file is not valid JSON.' : err.message || 'Could not decrypt this document.'; error.hidden = false; }
  finally { el('importEncryptedDocumentPassphrase').value = ''; }
}

function generateMemorablePassphrase() {
  // Five pronounceable CVCVCV words provide about 80 bits of entropy while
  // remaining easier to read aloud than a random character string.
  const consonants = ['b', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'v', 'z', 'ch', 'sh', 'th', 'br'];
  const vowels = ['a', 'e', 'i', 'o', 'u'];
  const random = new Uint32Array(1);
  const choose = list => { crypto.getRandomValues(random); return list[random[0] % list.length]; };
  return Array.from({ length: 5 }, () => `${choose(consonants)}${choose(vowels)}${choose(consonants)}${choose(vowels)}${choose(consonants)}${choose(vowels)}`).join('-');
}

async function encryptCustomPayload(value, passphrase, additionalData) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveVaultKey(passphrase, salt);
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(additionalData) }, key, plaintext);
  return { kdf: 'PBKDF2-SHA-256', iterations: PBKDF2_ITERATIONS, salt: toBase64(salt), iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(ciphertext)) };
}

async function decryptCustomPayload(envelope, passphrase, additionalData) {
  if (envelope.kdf !== 'PBKDF2-SHA-256' || envelope.iterations !== PBKDF2_ITERATIONS) throw new Error('Unsupported encryption settings.');
  const key = await deriveVaultKey(passphrase, fromBase64(envelope.salt));
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(envelope.iv), additionalData: new TextEncoder().encode(additionalData) }, key, fromBase64(envelope.ciphertext));
  return JSON.parse(new TextDecoder().decode(plaintext));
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
    if (!existingVault || !vaultKey) {
      const replacingLockedVault = Boolean(existingVault);
      await new Promise((resolve, reject) => {
        const transaction = db.transaction('meta', 'readwrite');
        const store = transaction.objectStore('meta');
        if (existingVault) store.put({ ...existingVault, key: `vault-locked-recovery-${Date.now()}-${crypto.randomUUID()}` });
        store.put(backup.vault);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error('Could not save the restored vault marker.'));
        transaction.onabort = () => reject(transaction.error || new Error('Could not save the restored vault marker.'));
      });
      const existingIds = new Set(existingRecords.map(record => record.id));
      for (const { record, doc } of decoded) {
        if (!existingIds.has(record.id)) {
          await putStoredDocument(record);
          existingIds.add(record.id);
          continue;
        }
        let alreadyRestored = false;
        const existingRecord = existingRecords.find(candidate => candidate.id === record.id);
        try {
          const existingDoc = await decryptPayloadWithKey(existingRecord, backupKey);
          alreadyRestored = existingDoc?.id === record.id;
        } catch { /* Keep the existing ciphertext and add the backup document under a fresh ID. */ }
        if (alreadyRestored) continue;
        const copy = structuredClone(doc);
        copy.id = crypto.randomUUID();
        const encrypted = await encryptPayloadWithKey(copy, copy.id, backupKey);
        await putStoredDocument({ id: copy.id, updatedAt: copy.updatedAt || Date.now(), ...encrypted });
      }
      vaultKey = backupKey;
      hasLocalVault = true;
      el('restoreBackupDialog').close();
      el('vaultGate').hidden = true;
      el('documentsApp').hidden = false;
      el('lockVault').hidden = false;
      el('documentStatus').textContent = 'Encrypted local vault unlocked';
      await refreshLibrary();
      el('emptyDocumentState').hidden = false;
      const orphanCount = unreadableDocCount;
      showLibraryNotice(`Restored ${decoded.length} encrypted document${decoded.length === 1 ? '' : 's'} from backup.${replacingLockedVault ? ' The previous locked vault marker and its encrypted records were preserved.' : ''}${orphanCount ? ` ${orphanCount} pre-existing encrypted record${orphanCount === 1 ? '' : 's'} could not be opened with this backup and remain preserved.` : ''}`);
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
    currentChapter().title = activeDoc.title;
    renderChapterTabs();
    el('documentTitle').value = activeDoc.title;
    el('markdownSource').value = markdown; updateMarkdown(); await saveDocument();
  } catch (error) { alert(`Could not import Markdown: ${error.message}`); }
  finally { event.target.value = ''; }
}

async function createPeerInvite({ skipMergeCheck = false } = {}) {
  if (!activeDoc || isCollaboratorSession) return updatePeerStatus('Only the document owner can invite collaborators.');
  if (!collaborationBranch && !skipMergeCheck) {
    await refreshLibrary();
    const localCopies = [...cachedDocs.entries()].filter(([id, doc]) => id !== activeDoc.id && doc.sharedDocumentId === activeDoc.id && typeof doc.forkBaseMarkdown === 'string');
    if (localCopies.length) {
      inviteMergePromptActive = true;
      el('closeMergeOffline').textContent = 'Skip merge and continue';
      await showOfflineMergeChoices(localCopies);
      return;
    }
  }
  if (!collaborationBranch) {
    normalizeBranches(activeDoc);
    collaborationParentBranch = activeDoc.currentBranch;
    el('versionNote').value = 'Before collaboration';
    await createCheckpoint({ force: true, localOnly: true });
    collaborationBranch = `collaboration-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    activeDoc.branches[collaborationBranch] = activeDoc.branches[collaborationParentBranch] || null;
    activeDoc.currentBranch = collaborationBranch;
    await saveDocument(); renderVersions();
  }
  await ensureCollaborationRuntime();
  isSessionHost = true;
  renderCollaborationRoleControls();
  renderOfflineCopyRequests();
  const [handshake, approvalKeys] = await Promise.all([
    ml_kem768.keygen(),
    crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  ]);
  const approvalPublicKey = await crypto.subtle.exportKey('jwk', approvalKeys.publicKey);
  const role = ['view', 'comment', 'edit'].includes(el('inviteRole').value) ? el('inviteRole').value : 'view';
  const hostName = el('collaborationHostName').value.trim().slice(0, 80) || 'Document host';
  const invite = { v: 2, room: crypto.randomUUID(), publicKey: toBase64(handshake.publicKey), approvalPublicKey, role, hostName };
  invite.signature = toBase64(new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, approvalKeys.privateKey, inviteSigningBytes(invite)
  )));
  handshake.room = invite.room;
  handshake.invite = invite;
  // Keep the role on the host side as well as in the invitation. The host's
  // local record is the source used when approving this room's reply code.
  handshake.role = role;
  handshake.approvalPrivateKey = approvalKeys.privateKey;
  hostApprovalPrivateKeys.set(invite.room, approvalKeys.privateKey);
  expectedHostApprovalKeys.set(invite.room, approvalPublicKey);
  pendingHostHandshakes.set(invite.room, handshake);
  const code = encodeCode(invite);
  el('inviteInput').value = code;
  const shareUrl = new URL('/documents.html', location.origin);
  shareUrl.searchParams.set('invite', code);
  el('inviteLinkOutput').value = shareUrl.toString();
  el('inviteShareExtras').hidden = false;
  el('shareInviteLink').hidden = typeof navigator.share !== 'function';
  el('emailInviteLink').href = `mailto:?subject=${encodeURIComponent(`MyPlan document invite: ${activeDoc.title || 'Document'}`)}&body=${encodeURIComponent(`Join this MyPlan document collaboration:\n\n${shareUrl.toString()}`)}`;
  await renderInviteQr(shareUrl.toString());
  showCollaborationDialog();
  await copyCode(el('inviteLinkOutput'));
  updatePeerStatus('Invite link created and copied. Send it to one person; approve their reply code to connect.');
}

async function renderInviteQr(inviteUrl) {
  const image = el('inviteQrImage');
  try {
    currentInviteQrSvg = await QRCode.toString(inviteUrl, {
      type: 'svg', errorCorrectionLevel: 'L', margin: 4, width: 600,
      color: { dark: '#111827', light: '#ffffff' }
    });
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(currentInviteQrSvg)}`;
    image.hidden = false;
    const version = QRCode.create(inviteUrl, { errorCorrectionLevel: 'L' }).version;
    el('inviteQrStatus').textContent = `Scan this QR version ${version} code with a camera to open the invite. It is generated on this device.`;
  } catch (error) {
    currentInviteQrSvg = '';
    image.removeAttribute('src');
    el('inviteQrStatus').textContent = `Could not fit this invite in a QR code: ${error.message}. Copy the link instead.`;
  }
}

function downloadInviteQr() {
  if (!currentInviteQrSvg || !el('inviteLinkOutput').value) return;
  const blob = new Blob([currentInviteQrSvg], { type: 'image/svg+xml;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${safeFilename(activeDoc?.title || 'document')}-invite-qr.svg`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function shareInviteLink() {
  const url = el('inviteLinkOutput').value;
  if (!url || typeof navigator.share !== 'function') return;
  try { await navigator.share({ title: `MyPlan document invite: ${activeDoc?.title || 'Document'}`, text: 'Join this MyPlan document collaboration.', url }); }
  catch (error) { if (error.name !== 'AbortError') el('inviteQrStatus').textContent = `Could not open the share sheet: ${error.message}`; }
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
    if (invite.role && !invite.signature) throw new Error('This invite has no role signature. Ask the owner to create a fresh invite.');
    if (invite.signature) {
      const hostKey = await crypto.subtle.importKey('jwk', invite.approvalPublicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, hostKey, fromBase64(invite.signature), inviteSigningBytes(invite));
      if (!valid) throw new Error('Invite signature check failed. The role or connection details may have been changed. Ask the owner for a fresh invite.');
    }
    const publicKey = fromBase64(invite.publicKey);
    if (publicKey.length !== 1184) throw new Error('Invite has an invalid ML-KEM-768 public key.');
    // Keep the collaborator's existing documents untouched: each invite gets a fresh local replica.
    if (activeDoc) await saveDocument();
    await stopCollaboration();
    isSessionHost = false;
    isCollaboratorSession = true;
    collaboratorRole = ['view', 'comment', 'edit'].includes(invite.role) ? invite.role : 'edit';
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
    activeSessionName = el('collaboratorDisplayName').value.trim().slice(0, 80) || 'Collaborator';
    const signer = await getDocumentSigningIdentity();
    const reply = { v: 2, room: invite.room, cipherText: toBase64(cipherText), signerPublicKey: signer.publicKey, signerName: activeSessionName };
    reply.signature = toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer.privateKey, replySigningBytes(reply))));
    activeConnectionReceipt = { invite, reply };
    el('replyOutput').value = encodeCode(reply);
    el('sessionConnectionNotice').textContent = 'Connecting to the document owner… Your edits are temporary until the owner connection is confirmed.';
    el('sessionConnectionNotice').hidden = false;
    await connectToRoom(invite.room, sharedSecret);
    pendingPeerInvite = null;
    el('peerStatus').textContent = 'Joined the invite. Copy the reply code and send it to the invite creator to complete the encrypted connection.';
  } catch (error) { alert(`Could not accept invite: ${error.message}`); }
}

function inviteSigningBytes(invite) {
  return new TextEncoder().encode(JSON.stringify({
    v: invite.v, room: invite.room, publicKey: invite.publicKey,
    approvalPublicKey: invite.approvalPublicKey, role: invite.role || 'edit', hostName: invite.hostName || 'Document host'
  }));
}

async function acceptPeerReply() {
  try {
    await ensureCollaborationRuntime();
    const reply = decodeCode(el('replyInput').value);
    const handshake = pendingHostHandshakes.get(reply.room);
    if (reply.v !== 2 || !handshake || !reply.cipherText) throw new Error('Create an invite for this collaborator first, then paste the reply code from that invite.');
    const cipherText = fromBase64(reply.cipherText);
    if (cipherText.length !== 1088) throw new Error('Reply has an invalid ML-KEM-768 ciphertext.');
    if (reply.v !== 2 || !reply.signerPublicKey || !reply.signature || typeof reply.signerName !== 'string' || !reply.signerName.trim()) throw new Error('This reply has no signed collaborator identity. Ask them to rejoin with the current page.');
    const peerKey = await crypto.subtle.importKey('jwk', reply.signerPublicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, peerKey, fromBase64(reply.signature), replySigningBytes(reply))) throw new Error('Collaborator identity signature is invalid.');
    roomPeerIdentity.set(reply.room, { publicKey: reply.signerPublicKey, name: reply.signerName.trim().slice(0, 80) });
    activeConnectionReceipt = { invite: handshake.invite, reply };
    await rememberRecentContact(activeConnectionReceipt);
    if (sharedParticipants) {
      const hostRecord = { id: `host:${reply.room}`, room: reply.room, role: 'host', name: handshake.invite.hostName, publicKey: handshake.invite.approvalPublicKey, receipt: activeConnectionReceipt };
      const guestRecord = { id: `guest:${reply.room}`, room: reply.room, role: handshake.invite.role, name: reply.signerName, publicKey: reply.signerPublicKey, receipt: activeConnectionReceipt };
      sharedParticipants.set(hostRecord.id, await addOwnerApprovals(hostRecord));
      sharedParticipants.set(guestRecord.id, await addOwnerApprovals(guestRecord));
      for (const [participantId, record] of sharedParticipants.entries()) {
        if (record.role !== 'host') sharedParticipants.set(participantId, await addOwnerApprovals(record));
      }
    }
    const sharedSecret = ml_kem768.decapsulate(cipherText, handshake.secretKey);
    handshake.approvedRole = handshake.role;
    await connectToRoom(reply.room, sharedSecret);
    pendingHostHandshakes.delete(reply.room);
    el('replyInput').value = '';
    updatePeerStatus('Approval sent. Waiting for this collaborator to connect.');
  } catch (error) { alert(`Could not accept reply: ${error.message}`); }
}

function replySigningBytes(reply) {
  return new TextEncoder().encode(JSON.stringify({ v: reply.v, room: reply.room, cipherText: reply.cipherText, signerPublicKey: reply.signerPublicKey, signerName: reply.signerName }));
}

function participantApprovalBytes(record) {
  const statement = { id: record.id, room: record.room, role: record.role, name: record.name, publicKey: record.publicKey, receipt: record.receipt };
  if (record.editPolicy) statement.editPolicy = record.editPolicy;
  return new TextEncoder().encode(canonicalJson(statement));
}

async function addOwnerApprovals(record) {
  const approvalSignatures = [];
  for (const [room, privateKey] of hostApprovalPrivateKeys) {
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, participantApprovalBytes(record));
    approvalSignatures.push({ room, signature: toBase64(new Uint8Array(signature)) });
  }
  return { ...record, approvalSignatures };
}

async function verifyConnectionReceipt(receipt, proofKey, proofName, proofRole) {
  const invite = receipt?.invite, reply = receipt?.reply;
  if (!invite?.signature || !reply?.signature || invite.room !== reply.room) throw new Error('The proof has no complete signed connection receipt.');
  const hostKey = await crypto.subtle.importKey('jwk', invite.approvalPublicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, hostKey, fromBase64(invite.signature), inviteSigningBytes(invite))) throw new Error('Host connection signature is invalid.');
  const peerKey = await crypto.subtle.importKey('jwk', reply.signerPublicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, peerKey, fromBase64(reply.signature), replySigningBytes(reply))) throw new Error('Collaborator connection signature is invalid.');
  if (proofRole === 'host' && (canonicalJson(proofKey) !== canonicalJson(invite.approvalPublicKey) || proofName !== invite.hostName)) throw new Error('The proof signer does not match the acknowledged host identity.');
  if (proofRole === 'comment' || proofRole === 'view' || proofRole === 'edit') {
    if (proofRole !== invite.role) throw new Error('The proof role does not match the signed invite.');
    if (canonicalJson(proofKey) !== canonicalJson(reply.signerPublicKey) || proofName !== reply.signerName) throw new Error('The proof signer does not match the acknowledged collaborator identity.');
  }
}

async function verifyParticipantRecord(record, room, ownerKeyJwk) {
  if (!record || record.room !== room || record.id !== `${record.role === 'host' ? 'host' : 'guest'}:${room}`
    || !['host', 'view', 'comment', 'edit'].includes(record.role) || !record.receipt?.invite || !ownerKeyJwk) throw new Error('The participant role approval is malformed.');
  const originalRole = record.role === 'host' ? 'host' : record.receipt.invite.role;
  await verifyConnectionReceipt(record.receipt, record.publicKey, record.name, originalRole);
  const approval = record.approvalSignatures?.find(item => item.room === room);
  if (!approval) throw new Error('The owner did not sign this participant role.');
  const ownerKey = await crypto.subtle.importKey('jwk', ownerKeyJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, ownerKey, fromBase64(approval.signature), participantApprovalBytes(record))) throw new Error('The owner participant-role signature is invalid.');
  return true;
}

async function syncCollaboratorPermission() {
  if (!isCollaboratorSession || !activeRoom || !sharedParticipants) return;
  const record = sharedParticipants.get(`guest:${activeRoom}`);
  if (!record || !['view', 'comment', 'edit'].includes(record.role)) return;
  await verifyParticipantRecord(record, activeRoom, expectedHostApprovalKeys.get(activeRoom));
  if (record.role === collaboratorRole) return;
  collaboratorRole = record.role;
  if (activeDoc?.localSessionIdentity) activeDoc.localSessionIdentity.role = record.role;
  applyCollaboratorRole();
  renderCollaborationRoleControls();
  renderEditSuggestions();
  renderVisualEditor();
  updatePeerStatus(`The document owner changed your role to ${record.role === 'view' ? 'viewer' : record.role === 'comment' ? 'commenter' : 'editor'}.`);
}

async function connectToRoom(room, sharedSecret) {
  await ensureCollaborationRuntime();
  roomSynced = false;
  activeRoom = room;
  if (isCollaboratorSession) ownerStateRevisions.set(room, Math.max(ownerStateRevisions.get(room) || 0, Number(activeDoc?.ownerStateRevision || 0)));
  if (ytext && ytext.length === 0 && el('markdownSource').value) ytext.insert(0, el('markdownSource').value);
  const password = toBase64(sharedSecret);
  providers.get(room)?.destroy();
  const provider = new WebrtcProvider(room, ydoc, { password, signaling: signalingServersForRoom(room) });
  providers.set(room, provider);
  const localReceipt = activeConnectionReceipt;
  const trustedOwnerKeyJwk = localReceipt?.invite?.approvalPublicKey;
  const localId = isSessionHost ? `host:${room}` : `guest:${room}`;
  const localSigner = await getDocumentSigningIdentity();
  const mesh = new DocumentPeerMesh(ydoc, {
    id: localId,
    publicKey: localSigner.publicKey,
    sign: async envelope => toBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, localSigner.privateKey, new TextEncoder().encode(canonicalJson(envelope)))))
  }, async record => {
    try {
      if (!record?.receipt?.invite || record.room !== record.receipt.invite.room) return false;
      await verifyParticipantRecord(record, room, trustedOwnerKeyJwk);
      return true;
    } catch { return false; }
  }, async (record, envelope, signature) => {
    try {
      const key = await crypto.subtle.importKey('jwk', record.publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64(signature), new TextEncoder().encode(canonicalJson(envelope)));
    } catch { return false; }
  }, connection => {
    directPeerConnections.set(connection.id, connection);
    connectFilePeer(connection);
    if (localVideoStream) addMediaToPeer(connection.peer, localVideoStream);
    connection.peer.on('connect', () => {
      renderHostCollaboratorControls();
      if (isSessionHost) broadcastOwnerState(connection.record?.room).catch(error => updatePeerStatus(`Could not publish the owner-approved document state: ${error.message}`));
    });
    connection.peer.on('data', data => handleOwnerAuthorityPeerData(connection, data).catch(error => console.warn('Could not validate owner document state', error)));
    connection.peer.on('close', renderHostCollaboratorControls);
    connection.peer.on('error', renderHostCollaboratorControls);
    renderHostCollaboratorControls();
    renderPeerStatus();
  }, record => isSessionHost
    ? record.role !== 'host' && record.room === room
    : record.id === `host:${room}` || (record.role !== 'host' && record.id !== localId));
  directPeerMeshes.set(room, mesh);
  if (isSessionHost && localReceipt) {
    const hostRecord = { id: localId, room, role: 'host', name: localReceipt.invite.hostName, publicKey: localReceipt.invite.approvalPublicKey, receipt: localReceipt };
    const guestRecord = { id: `guest:${room}`, room, role: localReceipt.invite.role, editPolicy: 'review', name: localReceipt.reply.signerName, publicKey: localReceipt.reply.signerPublicKey, receipt: localReceipt };
    sharedParticipants.set(localId, await addOwnerApprovals(hostRecord));
    sharedParticipants.set(guestRecord.id, await addOwnerApprovals(guestRecord));
    await signSharedRevisionHistory(room);
  }
  mesh.start();
  provider.awareness.setLocalState({ ...(provider.awareness.getLocalState() || {}), myplanRole: isSessionHost ? 'host' : isCollaboratorSession ? collaboratorRole : 'editor', myplanParticipantId: localId });
  const advertiseSessionRole = () => {
    if (!provider.room) return;
    const state = provider.awareness.getLocalState() || {};
    provider.awareness.setLocalState({ ...state, myplanRole: isSessionHost ? 'host' : isCollaboratorSession ? 'collaborator' : 'editor', myplanParticipantId: localId, myplanPeerIds: { ...(state.myplanPeerIds || {}), [room]: provider.room.peerId } });
  };
  const diagnostics = {
    startedAt: Date.now(),
    signalingOpen: provider.signalingConns.filter(connection => connection.connected).length,
    signalingTotal: provider.signalingConns.length,
    signalingConnections: provider.signalingConns,
    announcedPeers: 0,
    connectedPeerIds: new Set(),
    boundPeers: new WeakSet(),
    signalingWatchers: [],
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
      el('makeOfflineCopy').disabled = !activeDoc?.ownerStateRevision;
      el('requestOfflineCopy').disabled = false;
      renderOfflineCopyRequests();
    }
    renderPeerStatus();
  });
  watchSignalingConnections(provider, diagnostics);
  provider.awareness.on('change', () => {
    updateHostPresence(provider, room);
    renderOfflineCopyRequests();
    renderHostCollaboratorControls();
    renderPeerStatus();
  });
  startPeerDiagnosticTimer(room, diagnostics);
  renderPeerStatus();
}

function watchSignalingConnections(provider, diagnostics) {
  for (const watcher of diagnostics.signalingWatchers || []) {
    watcher.connection.off('connect', watcher.onConnect);
    watcher.connection.off('disconnect', watcher.onDisconnect);
  }
  diagnostics.signalingWatchers = [];
  for (const connection of provider.signalingConns) {
    const onConnect = () => {
      diagnostics.signalingOpen = provider.signalingConns.filter(item => item.connected).length;
      renderPeerStatus();
    };
    const onDisconnect = event => {
      diagnostics.signalingOpen = provider.signalingConns.filter(item => item.connected).length;
      if (event?.error) diagnostics.lastSignalingError = event.error.message || 'A signaling socket closed.';
      renderPeerStatus();
    };
    connection.on('connect', onConnect);
    connection.on('disconnect', onDisconnect);
    diagnostics.signalingWatchers.push({ connection, onConnect, onDisconnect });
  }
}

function startPeerDiagnosticTimer(room, diagnostics) {
  clearTimeout(peerDiagnosticTimers.get(room));
  const diagnosticTimer = setTimeout(() => {
    diagnostics.timedOut = true;
    if (isCollaboratorSession && !hostSeen) {
      diagnostics.waitingForHost = true;
      renderPeerStatus();
      return;
    }
    renderPeerStatus();
  }, 20000);
  peerDiagnosticTimers.set(room, diagnosticTimer);
}

function retryCollaborationConnection() {
  const room = activeRoom;
  const provider = providers.get(room);
  const diagnostics = peerDiagnosticsByRoom.get(room);
  if (!room || !provider || !diagnostics || diagnostics.connectedPeerIds.size > 0) return;

  // Reuse the current provider and Yjs room so retrying preserves the invite,
  // reply, derived room key, and any in-memory guest state.
  diagnostics.startedAt = Date.now();
  diagnostics.timedOut = false;
  diagnostics.waitingForHost = false;
  diagnostics.announcedPeers = 0;
  diagnostics.errors = [];
  diagnostics.lastSignalingError = null;
  provider.disconnect();
  // disconnect() detaches this provider from shared signaling sockets; clear
  // stale references before connect() attaches the current room again.
  provider.signalingConns.length = 0;
  provider.connect();
  watchSignalingConnections(provider, diagnostics);
  diagnostics.signalingOpen = provider.signalingConns.filter(connection => connection.connected).length;
  diagnostics.signalingTotal = provider.signalingConns.length;
  startPeerDiagnosticTimer(room, diagnostics);
  el('retryCollaboration').disabled = true;
  el('retryCollaboration').textContent = 'Retrying…';
  updatePeerStatus('Retrying this collaboration room. Keep this page open and use the same invite and reply codes.');
  setTimeout(() => {
    const button = el('retryCollaboration');
    if (button) {
      button.disabled = false;
      button.textContent = 'Retry connection';
      renderPeerStatus();
    }
  }, 1200);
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
    for (const [chapterId, draft] of Object.entries(activeDoc.pendingProposalDrafts || {})) {
      const chapter = activeDoc.chapters.find(item => item.id === chapterId);
      if (chapter && typeof draft.proposed === 'string') chapter.markdown = draft.proposed;
    }
    activeDoc.pendingProposalDrafts = {};
    activeDoc.markdown = composeDocumentMarkdown(activeDoc);
    el('documentTitle').value = activeDoc.title || '';
    el('markdownSource').value = currentChapter()?.markdown || '';
    renderVisualEditor();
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
  if (contentDoc) contentDoc.destroy();
  ydoc = null; contentDoc = null; contentMeta = null; ytext = null; sharedVersions = null; sharedBranches = null; sharedMeta = null; sharedChapterTexts = null; sharedParticipants = null; sharedFiles = null; sharedCallStates = null;
  el('activeDocument').hidden = true; el('emptyDocumentState').hidden = false;
  renderLibrary();
}

async function stopCollaboration() {
  if (localVideoStream) leaveVideoCall();
  remoteMediaStreams.clear();
  renderVideoGrid();
  for (const mesh of directPeerMeshes.values()) mesh.destroy();
  directPeerMeshes.clear();
  directPeerConnections.clear();
  for (const provider of providers.values()) provider.destroy();
  providers.clear();
  clearTimeout(ownerStateBroadcastTimer);
  for (const transfer of ownerStateTransfers.values()) clearTimeout(transfer.timer);
  ownerStateTransfers.clear();
  if (contentDoc) contentDoc.destroy();
  contentDoc = null; contentMeta = null; sharedVersions = null; sharedBranches = null; sharedMeta = null; sharedChapterTexts = null;
  sharedChat = null; sharedComments = null; sharedSuggestions = null; sharedEvidence = null;
  sharedParticipants = null; sharedFiles = null; sharedCallStates = null; offlineRequests = null; ytext = null;
  for (const timer of peerDiagnosticTimers.values()) clearTimeout(timer);
  peerDiagnosticTimers.clear();
  peerDiagnosticsByRoom.clear();
  if (hostLossTimer) clearTimeout(hostLossTimer);
  hostLossTimer = null;
  roomSynced = false;
  selectedDocumentQuote = ''; selectedDocumentChapterId = '';
  pendingHostHandshakes.clear();
  hostApprovalPrivateKeys.clear();
  expectedHostApprovalKeys.clear();
  roomPeerIdentity.clear();
  activeConnectionReceipt = null;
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
  const retryButton = el('retryCollaboration');
  if (retryButton) {
    const activeDiagnostics = peerDiagnosticsByRoom.get(activeRoom);
    retryButton.hidden = !activeDiagnostics || activeDiagnostics.connectedPeerIds.size > 0;
  }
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
    if (item.signalingOpen === 0) {
      const endpoints = (item.signalingConnections || []).map(connection => {
        let host = connection.url;
        try { host = new URL(connection.url).host; } catch { /* Keep the raw endpoint for diagnostics. */ }
        return `${host} ${connection.connected ? 'connected' : 'unreachable'}`;
      }).join(', ');
      const waitNote = item.waitingForHost ? ' The guest session is still open; share the reply code and wait for host approval.' : '';
      return `SIGNAL-001: No signaling WebSocket is connected yet. Automatic reconnect attempts continue; this status does not close the collaboration room. Endpoints: ${endpoints || 'none reported'}. Check the browser console for a Content Security Policy or network error, or press Retry connection.${waitNote}`;
    }
    if (item.announcedPeers === 0) return 'SIGNAL-002: Signaling is reachable, but no peer has been discovered yet. Keep both pages open and confirm the host approved this reply; press Retry connection to announce the same room again.';
    return 'WEBRTC-ICE-001: A peer was discovered, but the direct channel did not open. The network may block WebRTC/UDP; this beta has no TURN relay.';
  });
  const pending = waitingApprovals ? [`INVITE-WAITING: ${waitingApprovals} invite reply/replies still need approval.`] : [];
  detail.textContent = [...details, ...pending].join(' ');
}

async function copyReplyCode() {
  await copyCode(el('replyOutput'));
}
async function shareReplyCode() {
  const code = el('replyOutput').value;
  if (!code) return updatePeerStatus('Join an invite first to create a reply code.');
  if (typeof navigator.share !== 'function') return copyReplyCode();
  try {
    await navigator.share({ title: 'MyPlan collaboration reply code', text: code });
  } catch (error) {
    if (error.name !== 'AbortError') updatePeerStatus(`Could not open the share sheet: ${error.message}. Use Copy reply code instead.`);
  }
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
