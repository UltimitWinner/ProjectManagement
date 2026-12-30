import { sortTasks, excludeDoneTasks, buildGanttDependencyEdges, ganttDependencyPath, taskCustomFieldEntries, formatCustomFieldValue, getFolderPath, buildGanttRows, buildGanttWeekRanges, taskGanttDateRange, ganttTimeOffset, ganttCalendarDaysBetween, folderTreeGradePotential, pointsGradeProjection, weightedGradeContribution, currentGradeWithUngradedFolderDefault, buildFolderTaskIndex, tasksInFolderTree, tasksInFolderSubtree, getNextTaskOccurrence, expandRecurringTasks } from './task-utils.js';
import { parseCsv, serializeCsv, detectCsvProfile, normalizeImportRow, normalizeHeader, getCsvProfile, parseTransferDateValue, parseTransferTimeValue } from './transfer-utils.js';
import { parseLearningSuiteHtml, previewLearningSuiteMatches, normalizeTaskMatchTitle } from './learning-suite-utils.js';
import { canvasCourseToBackup, canvasCourseLabel, parseCanvasAssignmentsHtml, detectCanvasAssignmentsHtml } from './canvas-utils.js';
import { startAuthentication, startRegistration, browserSupportsWebAuthn } from './passkeys.bundle.js';
import { localProjectApi } from './local-project-api.js';
import { createLocalProject, deleteLocalProject, exportLocalProject, getLocalProject, importLocalProjectCopy, listLocalProjects, mergeLocalProjectExport, verifyLocalProjectExport } from './local-project-store.js';
import { setupSiteColorPickers } from './color-picker.js';

// State
let currentUser = null; // { id, username, name, systemRole }
let currentProjectAccess = 'none'; // 'none', 'view', 'edit', or 'creator' for the current project
let projectSelectionVersion = 0;
let projects = [];
let currentProjectId = new URLSearchParams(location.search).get('canvas_project') || null;
let currentProject = null;
let projectCalendarCache = null;
let selectedStatsFolderId;
let folders = []; // All folders & subfolders
let customFields = [];
let tasks = [];
let currentView = 'folder';
let timeEntries = [];
let timeLoadedProjectId = null;
let lastTimeSyncAt = null;
let lastTaskSyncAt = null;
let lastBackgroundSyncAt = 0;
let timeEntryVisibleCount = 50;
let timeEntryLoadVersion = 0;
let timeBusiness = { currency: 'USD', rates: [], expenses: [], billedTime: [] };
let timeBusinessMembers = [];
let timeBudgets = { project_budget: 0, folders: [] };
let timeSchedule = [];
let timeSheets = [];
let timeDisplayRefresh = null;
let ganttNowRefresh = null;
let runningTaskTimers = [];
let taskActualsLoadedAt = Date.now();
let pomodoroAudioContext = null;
let pomodoroTitleTimer = null;
let pomodoroOriginalTitle = '';
const timePieCalloutsVisible = new Set();

// Multi-column sort state for list view: array of { key, dir } — primary sort first
// Sortable keys: 'status','title','folder','priority','start_date','due_date','grade','progress'
let listSortState = [{ key: 'status', dir: 'asc' }];
let excludeDoneFromList = false;
let onlyActiveTasks = false;
let hiddenListColumns = [];
let listPriorityFilter = '';
let listSearchFilter = '';
let personalLists = [];
let activePersonalListId = '';
let accountIsPasswordless = false;
let goals = [];
let ganttShowTrackedTime = false;
let ganttTimeDataLoaded = false;
let activeListEditor = null; // { taskId, field } keeps list edits isolated to one cell.
let selectedTaskIds = new Set();
let currentDroppedGradeTaskIds = new Set();
let lastBoardDropAt = 0;
let lastGanttDropAt = 0;
let lastListDropAt = 0;
let projectHolidayDraft = [];
function hasProjectEditAccess(accessLevel = currentProjectAccess) {
  return accessLevel === 'edit' || accessLevel === 'creator';
}

let pendingImport = null;
let exportSelectedOnly = false;
let canvasCourses = [];
let canvasStatus = null;

// Remove the legacy bearer token. Sessions now use an HttpOnly cookie.
localStorage.removeItem('myplan_auth_token');

// UI Elements
const authGateOverlay = document.getElementById('authGateOverlay');
const gateLoginForm = document.getElementById('gateLoginForm');
const gateLoginError = document.getElementById('gateLoginError');

const projectList = document.getElementById('projectList');
const currentProjectTitle = document.getElementById('currentProjectTitle');
const currentProjectDesc = document.getElementById('currentProjectDesc');
const btnNewProject = document.getElementById('btnNewProject');
const btnEditProject = document.getElementById('btnEditProject');
const btnManageMembers = document.getElementById('btnManageMembers');
const btnManageFields = document.getElementById('btnManageFields');
const btnAddTask = document.getElementById('btnAddTask');
const btnNewFolderTop = document.getElementById('btnNewFolderTop');
const btnLogout = document.getElementById('btnLogout');
const userDisplayName = document.getElementById('userDisplayName');
const projectAccessBadge = document.getElementById('projectAccessBadge');
const userRoleSubtext = document.getElementById('userRoleSubtext');

// Modals
const taskModal = document.getElementById('taskModal');
const folderModal = document.getElementById('folderModal');
const projectModal = document.getElementById('projectModal');
const membersModal = document.getElementById('membersModal');
const emailPreferencesModal = document.getElementById('emailPreferencesModal');
const fieldsModal = document.getElementById('fieldsModal');
const dataTransferModal = document.getElementById('dataTransferModal');

// Forms
const taskForm = document.getElementById('taskForm');
const folderForm = document.getElementById('folderForm');
const projectForm = document.getElementById('projectForm');
const newFieldForm = document.getElementById('newFieldForm');

// Views
const restrictedView = document.getElementById('restrictedView');
const folderView = document.getElementById('folderView');
const boardView = document.getElementById('boardView');
const listView = document.getElementById('listView');
const ganttView = document.getElementById('ganttView');
const timeView = document.getElementById('timeView');

// Init
document.addEventListener('DOMContentLoaded', async () => {
  setupEventListeners();
  registerPushServiceWorker();
  setInterval(refreshRunningTaskDisplays, 1000);
  applyProjectsSidebarPreference();
  applyThemePreference();
  await checkAuthAndBootstrap();
});

function setupEventListeners() {
  setupSiteColorPickers();
  document.getElementById('btnPersonalLists').addEventListener('click', openPersonalLists);
  document.getElementById('btnGoals').addEventListener('click', openGoals);
  document.getElementById('btnExportLocalProject').addEventListener('click', exportCurrentLocalProject);
  document.getElementById('btnImportLocalProject').addEventListener('click', () => document.getElementById('localProjectImportFile').click());
  document.getElementById('localProjectImportFile').addEventListener('change', importLocalProjectFile);
  document.getElementById('closeGoals').addEventListener('click', () => document.getElementById('goalsModal').classList.add('hidden'));
  document.getElementById('createGoalForm').addEventListener('submit', createGoal);
  document.getElementById('goalsList').addEventListener('submit', recordGoalEntry);
  document.getElementById('goalsList').addEventListener('click', event => {
    const button = event.target.closest('[data-delete-goal]');
    if (button) deleteGoal(button.dataset.deleteGoal, button.dataset.storage).catch(error => { document.getElementById('goalsStatus').textContent = error.message; });
  });
  document.getElementById('newGoalType').addEventListener('change', updateGoalCreateFields);
  document.getElementById('closePersonalLists').addEventListener('click', () => document.getElementById('personalListsModal').classList.add('hidden'));
  document.getElementById('createPersonalListForm').addEventListener('submit', createPersonalList);
  document.getElementById('personalListSelect').addEventListener('change', event => { activePersonalListId = event.target.value; renderPersonalListEditor(); });
  document.getElementById('addPersonalListItemForm').addEventListener('submit', addPersonalListItem);
  document.getElementById('addPersonalListTask').addEventListener('click', addPersonalListTask);
  document.getElementById('personalListTitle').addEventListener('change', saveActivePersonalList);
  document.getElementById('personalListItems').addEventListener('change', handlePersonalListItemChange);
  document.getElementById('personalListItems').addEventListener('click', event => { if (event.target.closest('[data-remove-item-id]')) handlePersonalListItemChange(event).catch(error => { document.getElementById('personalListStatus').textContent = error.message; }); });
  document.getElementById('deletePersonalList').addEventListener('click', deletePersonalList);
  document.getElementById('togglePasswordless').addEventListener('click', togglePasswordlessSignIn);
  document.getElementById('btnToggleProjectsSidebar').addEventListener('click', toggleProjectsSidebar);
  document.querySelectorAll('[data-theme-toggle]').forEach(button => button.addEventListener('click', toggleTheme));
  const topbarMoreActions = document.querySelector('.topbar-more-actions');
  topbarMoreActions.open = false;
  topbarMoreActions.querySelectorAll('button').forEach(button => {
    button.addEventListener('click', () => { topbarMoreActions.open = false; });
  });
  document.addEventListener('click', event => {
    if (topbarMoreActions.open && !topbarMoreActions.contains(event.target)) {
      topbarMoreActions.open = false;
    }
  });
  document.addEventListener('pointerdown', event => {
    document.querySelectorAll('.list-filter-menu[open], .gantt-settings-menu[open], .time-filter-menu[open]').forEach(menu => {
      if (!menu.contains(event.target)) menu.open = false;
    });
  });
  document.addEventListener('click', event => {
    const app = document.querySelector('.app-container');
    if (!window.matchMedia('(max-width: 760px)').matches
      || !app.classList.contains('mobile-chrome-collapsed')
      || event.target.closest('.modal-overlay:not(.hidden)')
      || event.clientY > 24) return;
    event.preventDefault();
    event.stopPropagation();
    setMobileChromeCollapsed(false);
  }, true);
  document.addEventListener('keydown', handleModalKeyboardShortcuts);
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-start-task-time]');
    if (!button) return;
    event.preventDefault(); event.stopPropagation();
    startTaskTimer(button.dataset.startTaskTime);
  }, true);
  installMobileScrollChrome();
  document.getElementById('mobileChromeReveal').addEventListener('click', () => setMobileChromeCollapsed(false));
  // View Switcher
  document.querySelectorAll('.view-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      // Links can share the view-btn styling, but navigation links must keep their normal URL behavior.
      if (!(btn instanceof HTMLButtonElement) || !btn.dataset.view) return;
      setMobileChromeCollapsed(false);
      document.querySelectorAll('.view-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentView = btn.dataset.view;
      renderCurrentView();
    });
  });
  document.getElementById('timeAddEntry').addEventListener('click', () => openTimeEntryForm());
  const closeTimeEntry = () => document.getElementById('timeEntryModal').classList.add('hidden');
  document.getElementById('timeCancelEntry').addEventListener('click', closeTimeEntry);
  document.getElementById('timeEntryClose').addEventListener('click', closeTimeEntry);
  document.getElementById('timeEntryForm').addEventListener('submit', saveTimeEntryForm);
  document.getElementById('timeDeleteEntry').addEventListener('click', deleteTimeEntryFromForm);
  document.getElementById('timeEntryLoadMore').addEventListener('click', () => { timeEntryVisibleCount += 50; renderTimeEntries(); });
  document.getElementById('pomodoroAlertDismiss').addEventListener('click', dismissPomodoroAlert);
  document.getElementById('pomodoroAlert').addEventListener('click', event => { if (event.target.id === 'pomodoroAlert') dismissPomodoroAlert(); });
  window.addEventListener('focus', stopPomodoroTitleAttention);
  document.getElementById('timeStartStop').addEventListener('click', toggleTimeTimer);
  document.getElementById('timeExport').addEventListener('click', exportTimeEntries);
  document.getElementById('timePdfExport').addEventListener('click', exportTimeReportPdf);
  document.querySelectorAll('[data-time-panel]').forEach(button => button.addEventListener('click', () => setTimePanel(button.dataset.timePanel)));
  document.getElementById('billingSettingsForm').addEventListener('submit', saveBillingSettings);
  document.getElementById('budgetForm').addEventListener('submit', saveBudgets);
  document.getElementById('expenseForm').addEventListener('submit', addExpense);
  document.getElementById('expensesBody').addEventListener('click', deleteExpense);
  document.getElementById('timesheetWeek').addEventListener('change', () => { normalizeTimesheetWeek(); loadTimesheets(); });
  document.getElementById('submitTimesheet').addEventListener('click', submitTimesheet);
  document.getElementById('timesheetsList').addEventListener('click', reviewTimesheet);
  document.getElementById('scheduleForm').addEventListener('submit', addScheduleAssignment);
  document.getElementById('scheduleForm').elements.repeat_frequency.addEventListener('change', renderScheduleRepeatFields);
  document.getElementById('scheduleForm').elements.starts_at.addEventListener('change', defaultScheduleRepeatDay);
  document.getElementById('scheduleCancelEdit').addEventListener('click', resetScheduleForm);
  document.getElementById('scheduleDeleteEdit').addEventListener('click', deleteEditedScheduleAssignment);
  document.getElementById('scheduleList').addEventListener('click', handleScheduleListAction);
  document.getElementById('pomodoroStart').addEventListener('click', startPomodoro);
  document.getElementById('enableMobileReminders').addEventListener('click', enableDeviceReminders);
  if (localStorage.getItem('myplan_device_reminders_enabled') === 'true' && 'Notification' in window && Notification.permission === 'granted') {
    document.getElementById('enableMobileReminders').textContent = 'Disable local reminders';
    window.myPlanReminderInterval = setInterval(checkDeviceReminders, 60000);
  }
  document.getElementById('timeImportFile').addEventListener('change', importTimeEntries);
  ['timeFrom', 'timeTo', 'timeUserFilter', 'timeTaskFilter', 'timeTagFilter', 'timeGroupBy'].forEach(id => document.getElementById(id).addEventListener('change', () => { timeEntryVisibleCount = 50; renderTimeEntries(); renderBilling(); }));
  ['timeCalendarDate', 'timeCalendarMode', 'timeHideNonWorking', 'timeShowTaskSchedule', 'timeShowScheduledAssignments'].forEach(id => document.getElementById(id).addEventListener('change', () => {
    if (id === 'timeShowTaskSchedule') localStorage.setItem('myplan_show_task_schedule', document.getElementById(id).checked ? 'true' : 'false');
    if (id === 'timeShowScheduledAssignments') localStorage.setItem('myplan_show_scheduled_assignments', document.getElementById(id).checked ? 'true' : 'false');
    renderTimeCalendar();
  }));
  document.getElementById('timeShowTaskSchedule').checked = localStorage.getItem('myplan_show_task_schedule') === 'true';
  document.getElementById('timeShowScheduledAssignments').checked = localStorage.getItem('myplan_show_scheduled_assignments') !== 'false';
  [['timeDashboardDetails', 'myplan_time_dashboard_open'], ['timeCalendarDetails', 'myplan_time_calendar_open'], ['timeEntriesDetails', 'myplan_time_entries_open']].forEach(([id, key]) => {
    const details = document.getElementById(id), saved = localStorage.getItem(key);
    if (saved !== null) details.open = saved === 'true';
    details.addEventListener('toggle', () => localStorage.setItem(key, String(details.open)));
  });
  document.getElementById('timeCalendarPrev').addEventListener('click', () => shiftTimeCalendar(-1));
  document.getElementById('timeCalendarNext').addEventListener('click', () => shiftTimeCalendar(1));
  document.getElementById('timeCalendarToday').addEventListener('click', () => { document.getElementById('timeCalendarDate').value = localDateString(new Date()); renderTimeCalendar(); });
  document.getElementById('enablePushNotifications').addEventListener('click', enablePushNotifications);
  document.getElementById('disablePushNotifications').addEventListener('click', disablePushNotifications);
  document.getElementById('timeEntriesBody').addEventListener('click', handleTimeEntryAction);
  document.getElementById('timePieLegend').addEventListener('change', event => {
    const checkbox = event.target.closest('[data-pie-callout]');
    if (!checkbox) return;
    if (checkbox.checked) timePieCalloutsVisible.add(checkbox.dataset.pieCallout);
    else timePieCalloutsVisible.delete(checkbox.dataset.pieCallout);
    renderTimeEntries();
  });
  document.getElementById('timeEntriesBody').addEventListener('dblclick', event => {
    const row = event.target.closest('tr[data-time-entry-id]');
    const entry = timeEntries.find(item => item.id === row?.dataset.timeEntryId);
    if (entry && hasProjectEditAccess()) openTimeEntryForm(entry);
  });
  document.getElementById('btnTrackTaskTime').addEventListener('click', () => startTaskTimer(document.getElementById('taskId').value));
  document.getElementById('btnTrackFolderTime').addEventListener('click', () => startFolderTimer(document.getElementById('folderId').value));
  document.getElementById('timesheetWeek').value = currentWeekStart();
  document.querySelector('#expenseForm [name="incurred_on"]').value = new Date().toISOString().slice(0, 10);
  document.querySelectorAll('[data-time-tools-panel]').forEach(panel => { panel.hidden = panel.dataset.timeToolsPanel !== 'overview'; });
  document.querySelector('[data-time-panel="overview"]').classList.add('active');
  setupTimeOverviewTabs();
  document.getElementById('timeCalendarGrid').addEventListener('click', event => {
    const completeSchedule = event.target.closest('[data-complete-calendar-schedule]');
    if (completeSchedule) { completeScheduleAssignment(completeSchedule.dataset.completeCalendarSchedule); return; }
    const button = event.target.closest('[data-time-calendar-entry]');
    if (button) { const entry = timeEntries.find(item => item.id === button.dataset.timeCalendarEntry); if (entry) openTimeEntryForm(entry); }
    const taskButton = event.target.closest('[data-calendar-task]');
    if (taskButton) { const task = tasks.find(item => item.id === taskButton.dataset.calendarTask); if (task) openTaskModal(task); }
  });

  // Auth Gate Form
  gateLoginForm.addEventListener('submit', handleGateLogin);
  document.getElementById('gateRegisterForm').addEventListener('submit', handleRegister);
  document.getElementById('toggleAuthMode').addEventListener('click', toggleAuthMode);
  document.getElementById('gatePasskeyLogin').addEventListener('click', handlePasskeyLogin);
  gateLoginForm.querySelectorAll('input').forEach(input => input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      gateLoginForm.requestSubmit();
    }
  }));
  btnLogout.addEventListener('click', handleLogout);
  document.getElementById('btnChangePassword').addEventListener('click', () => {
    document.getElementById('changePasswordForm').reset();
    document.getElementById('changePasswordError').classList.add('hidden');
    document.getElementById('changePasswordModal').classList.remove('hidden');
    refreshPasskeyList();
  });
  document.getElementById('addPasskey').addEventListener('click', addPasskey);
  document.getElementById('btnCloseChangePassword').addEventListener('click', closeChangePasswordModal);
  document.getElementById('btnCancelChangePassword').addEventListener('click', closeChangePasswordModal);
  document.getElementById('changePasswordForm').addEventListener('submit', handleChangePassword);
  document.getElementById('btnDeleteAccount').addEventListener('click', () => {
    document.getElementById('deleteAccountForm').reset();
    document.getElementById('deleteAccountError').classList.add('hidden');
    document.getElementById('deleteAccountModal').classList.remove('hidden');
  });
  document.getElementById('btnCloseDeleteAccount').addEventListener('click', closeDeleteAccountModal);
  document.getElementById('btnCancelDeleteAccount').addEventListener('click', closeDeleteAccountModal);
  document.getElementById('deleteAccountForm').addEventListener('submit', handleDeleteOwnAccount);
  document.getElementById('btnEmailPreferences').addEventListener('click', openEmailPreferencesModal);
  document.getElementById('notificationGreetingSettings').addEventListener('click', openEmailPreferencesModal);
  document.getElementById('notificationGreetingDismiss').addEventListener('click', () => { document.getElementById('notificationGreeting').hidden = true; });
  document.getElementById('btnCloseEmailPreferences').addEventListener('click', closeEmailPreferencesModal);
  document.getElementById('btnCancelEmailPreferences').addEventListener('click', closeEmailPreferencesModal);
  document.getElementById('emailEnabled').addEventListener('change', updateEmailPreferenceVisibility);
  document.getElementById('dailyDigestEnabled').addEventListener('change', updateEmailPreferenceVisibility);
  document.getElementById('alertDueSoon').addEventListener('change', updateEmailPreferenceVisibility);
  document.getElementById('digestLookaheadDays').addEventListener('input', updateDigestLookaheadUnit);
  document.getElementById('emailPreferencesForm').addEventListener('submit', handleSaveEmailPreferences);

  // Project Modals
  btnNewProject.addEventListener('click', () => openProjectModal());
  btnEditProject.addEventListener('click', () => openProjectModal(currentProject));
  document.getElementById('btnCloseProjModal').addEventListener('click', () => projectModal.classList.add('hidden'));
  document.getElementById('btnCancelProjModal').addEventListener('click', () => projectModal.classList.add('hidden'));
  projectForm.addEventListener('submit', handleSaveProject);
  document.getElementById('btnDeleteProject').addEventListener('click', handleDeleteProject);

  // Project Members & Permissions Modal
  btnManageMembers.addEventListener('click', () => openMembersModal());
  document.getElementById('btnCloseMembersModal').addEventListener('click', () => membersModal.classList.add('hidden'));
  document.getElementById('membersProjectSelect').addEventListener('change', event => {
    openMembersModal(event.target.value || null);
  });
  document.getElementById('addViewerForm').addEventListener('submit', handleAddViewer);
  document.getElementById('newUserForm').addEventListener('submit', handleCreateUser);

  // Folder Modal
  btnNewFolderTop.addEventListener('click', () => openFolderModal());
  document.getElementById('btnCloseFolderModal').addEventListener('click', () => folderModal.classList.add('hidden'));
  document.getElementById('btnCancelFolderModal').addEventListener('click', () => folderModal.classList.add('hidden'));
  folderForm.addEventListener('submit', handleSaveFolder);
  document.getElementById('btnDeleteFolder').addEventListener('click', handleDeleteFolder);

  // Task Modal
  btnAddTask.addEventListener('click', () => openTaskModal());
  document.getElementById('btnCloseTaskModal').addEventListener('click', () => taskModal.classList.add('hidden'));
  document.getElementById('btnCancelTaskModal').addEventListener('click', () => taskModal.classList.add('hidden'));
  taskForm.addEventListener('submit', handleSaveTask);
  document.getElementById('taskWordCount').addEventListener('input', updateTaskTimeEstimate);
  document.getElementById('btnDeleteTask').addEventListener('click', handleDeleteTask);
  document.getElementById('taskStatus').addEventListener('change', event => populateTaskStatusOptions(event.target.value));
  document.getElementById('taskStatusLabel').addEventListener('change', event => {
    const group = event.target.selectedOptions[0]?.dataset.group;
    if (group) document.getElementById('taskStatus').value = group;
  });
  document.getElementById('taskFolder').addEventListener('change', updateTaskGradeFieldVisibility);
  document.getElementById('taskRepeatEnabled').addEventListener('change', updateTaskRepeatVisibility);

  // Progress range label
  document.getElementById('taskProgress').addEventListener('input', (e) => {
    document.getElementById('progressLabel').textContent = e.target.value;
  });

  // Custom Fields Modal
  btnManageFields.addEventListener('click', () => openFieldsModal());
  document.getElementById('btnCloseFieldsModal').addEventListener('click', () => fieldsModal.classList.add('hidden'));
  document.getElementById('newFieldType').addEventListener('change', (e) => {
    document.getElementById('selectOptionsGroup').style.display = e.target.value === 'select' ? 'block' : 'none';
  });
  newFieldForm.addEventListener('submit', handleSaveField);
  document.getElementById('btnCancelEditField').addEventListener('click', resetFieldForm);

  document.getElementById('ganttDayWidth').addEventListener('input', event => {
    document.getElementById('ganttDayWidthValue').textContent = `${event.target.value} px`;
    const preferences = getGanttPreferences();
    preferences.dayWidth = Number(event.target.value);
    saveGanttPreferences(preferences);
    renderGanttView();
  });
  document.getElementById('ganttRowHeight').addEventListener('input', event => {
    document.getElementById('ganttRowHeightValue').textContent = `${event.target.value} px`;
    const preferences = getGanttPreferences();
    preferences.rowHeight = Number(event.target.value);
    saveGanttPreferences(preferences);
    renderGanttView();
  });
  document.getElementById('applyGanttRange').addEventListener('click', applyGanttDateRange);
  document.getElementById('resetGanttRange').addEventListener('click', () => {
    const preferences = getGanttPreferences();
    preferences.rangeStart = '';
    preferences.rangeEnd = '';
    saveGanttPreferences(preferences);
    renderGanttView();
  });
  document.getElementById('toggleGanttSidebar').addEventListener('click', toggleGanttSidebar);
  document.getElementById('ganttResizeHandle').addEventListener('pointerdown', startGanttSidebarResize);
  document.getElementById('ganttResizeHandle').addEventListener('keydown', handleGanttSidebarResizeKey);
  document.getElementById('btnAddProjectHoliday').addEventListener('click', addProjectHoliday);
  document.getElementById('btnDataTransfer').addEventListener('click', () => openDataTransferModal(false));
  document.getElementById('btnExportSelectedFolderTasks').addEventListener('click', () => openDataTransferModal(true));
  document.getElementById('btnExportSelectedListTasks').addEventListener('click', () => openDataTransferModal(true));
  document.getElementById('btnCloseDataTransfer').addEventListener('click', closeDataTransferModal);
  document.getElementById('btnCancelDataTransfer').addEventListener('click', closeDataTransferModal);
  document.getElementById('btnExportTasks').addEventListener('click', exportTasks);
  document.getElementById('taskExportFormat').addEventListener('change', updateExportHint);
  document.getElementById('btnImportTasks').addEventListener('click', importTasks);
  document.getElementById('taskImportFile').addEventListener('change', previewTaskImport);
  document.getElementById('taskImportFormat').addEventListener('change', previewTaskImport);
  document.getElementById('taskImportCourseName').addEventListener('input', previewTaskImport);
  document.getElementById('taskImportUpdateMatches').addEventListener('change', previewTaskImport);
  document.getElementById('exportGanttSvg').addEventListener('click', () => exportGanttSvg());
  document.getElementById('exportGanttPdf').addEventListener('click', () => exportGanttSvg('pdf'));
  const ganttChart = document.getElementById('ganttChartArea');
  const ganttSidebar = document.getElementById('ganttSidebarCol');
  ganttSidebar.addEventListener('scroll', () => {
    if (ganttChart.scrollTop !== ganttSidebar.scrollTop) ganttChart.scrollTop = ganttSidebar.scrollTop;
  });
  ganttChart.addEventListener('scroll', () => {
    if (ganttSidebar.scrollTop !== ganttChart.scrollTop) ganttSidebar.scrollTop = ganttChart.scrollTop;
  });

  document.getElementById('folderTreeContainer').addEventListener('click', handleFolderTreeAction);
  document.getElementById('gradeScopeSelect').addEventListener('change', event => {
    selectedStatsFolderId = event.target.value || null;
    renderFolderView();
  });
  let listClickTimer = null;
  document.getElementById('listTableBody').addEventListener('click', handleListAction);
  document.getElementById('listTableBody').addEventListener('dblclick', event => {
    if (listClickTimer) { clearTimeout(listClickTimer); listClickTimer = null; }
    if (event.target.closest('button, a')) return;
    const taskId = event.target.closest('tr[data-task-id]')?.dataset.taskId;
    const task = tasks.find(item => item.id === taskId);
    if (task) {
      activeListEditor = null;
      renderListView();
      openTaskModal(task);
    }
  });
  const listTableBody = document.getElementById('listTableBody');
  listTableBody.addEventListener('click', event => {
    if (!hasProjectEditAccess() || Date.now() - lastListDropAt < 350
      || event.target.closest('button, input, select, textarea, a, .list-edit-control')) return;
    if (listClickTimer) clearTimeout(listClickTimer);
    const cell = event.target.closest('[data-list-edit-field]');
    if (!cell) return;
    listClickTimer = setTimeout(() => {
      listClickTimer = null;
      handleListFieldClick({ target: cell });
    }, 220);
  });
  document.addEventListener('pointerdown', handleListEditorOutsidePointerDown, true);
  listTableBody.addEventListener('dragstart', handleListDragStart);
  listTableBody.addEventListener('dragend', handleListDragEnd);
  listTableBody.addEventListener('dragover', handleListDragOver);
  listTableBody.addEventListener('dragleave', handleListDragLeave);
  listTableBody.addEventListener('drop', handleListDrop);
  document.getElementById('excludeDoneTasks').addEventListener('change', event => setExcludeDoneFilter(event.target.checked));
  document.getElementById('onlyActiveTasks').addEventListener('change', event => { onlyActiveTasks = event.target.checked; saveListPreferences(); renderListView(); });
  document.getElementById('listPriorityFilter').addEventListener('change', event => { listPriorityFilter = event.target.value; saveListPreferences(); renderListView(); });
  document.getElementById('listSearchFilter').addEventListener('input', event => { listSearchFilter = event.target.value; saveListPreferences(); renderListView(); });
  document.getElementById('listColumnOptions').addEventListener('change', event => {
    const input = event.target.closest('[data-list-column-toggle]');
    if (!input) return;
    const key = input.dataset.listColumnToggle;
    hiddenListColumns = input.checked ? hiddenListColumns.filter(item => item !== key) : [...new Set([...hiddenListColumns, key])];
    saveListPreferences(); renderListView();
  });
  document.getElementById('excludeDoneTasksGantt').addEventListener('change', event => setExcludeDoneFilter(event.target.checked));
  document.getElementById('ganttShowTrackedTime').addEventListener('change', async event => {
    ganttShowTrackedTime = event.target.checked;
    if (ganttShowTrackedTime && !ganttTimeDataLoaded) {
      try { timeEntries = await api(`/api/projects/${encodeURIComponent(currentProjectId)}/time-entries`); ganttTimeDataLoaded = true; }
      catch (error) { event.target.checked = false; ganttShowTrackedTime = false; alert(`Could not load tracked time: ${error.message}`); }
    }
    if (currentView === 'gantt') renderGanttView();
  });
  document.getElementById('ganttTimePerson').addEventListener('change', () => { if (currentView === 'gantt') renderGanttView(); });
  document.getElementById('clearListSort').addEventListener('click', () => {
    if (activeListEditor) return;
    listSortState = [];
    saveListPreferences();
    renderListView();
  });
  document.getElementById('btnDeleteSelectedTasks').addEventListener('click', handleBulkDeleteTasks);
  boardView.addEventListener('dragstart', handleBoardDragStart);
  boardView.addEventListener('dragend', handleBoardDragEnd);
  boardView.addEventListener('dragover', handleBoardDragOver);
  boardView.addEventListener('dragleave', handleBoardDragLeave);
  boardView.addEventListener('drop', handleBoardDrop);

  const ganttViewport = document.getElementById('ganttViewport');
  ganttViewport.addEventListener('dragstart', handleGanttDragStart);
  ganttViewport.addEventListener('dragend', handleGanttDragEnd);
  ganttViewport.addEventListener('dragover', handleGanttDragOver);
  ganttViewport.addEventListener('dragleave', handleGanttDragLeave);
  ganttViewport.addEventListener('drop', handleGanttDrop);
}

async function handlePasskeyLogin() {
  const error = gateLoginError;
  error.classList.add('hidden');
  try {
    if (!browserSupportsWebAuthn()) throw new Error('This browser does not support passkeys. Use your password to sign in.');
    const username = document.getElementById('gateUsername').value.trim();
    const { challengeId, options } = await api('/api/auth/passkeys/login/options', { method: 'POST', body: JSON.stringify({ username }) });
    const response = await startAuthentication({ optionsJSON: options });
    const result = await api('/api/auth/passkeys/login/verify', { method: 'POST', body: JSON.stringify({ challengeId, response }) });
    currentUser = result.user;
    userDisplayName.textContent = currentUser.name;
    userRoleSubtext.textContent = currentUser.systemRole === 'admin' ? '(System Admin)' : '';
    syncAccountControls();
    hideAuthGate();
    gateLoginForm.reset();
    await loadProjects();
  } catch (err) {
    error.textContent = err.message || 'Passkey sign-in failed.';
    error.classList.remove('hidden');
  }
}

async function refreshPasskeyList() {
  const list = document.getElementById('passkeyList');
  const status = document.getElementById('passkeyStatus');
  if (!list || !currentUser) return;
  try {
    const [passkeys, statusResult] = await Promise.all([api('/api/auth/passkeys'), api('/api/auth/passkeys/status')]);
    accountIsPasswordless = statusResult.passwordless === true;
    document.getElementById('passkeyManagerDescription').textContent = accountIsPasswordless
      ? 'This account uses passkey-only sign-in. Keep at least one passkey available; MyPlan cannot recover a lost passkey.'
      : 'Add a passkey to sign in without your password, or switch this account to passkey-only sign-in.';
    document.getElementById('passkeyCurrentPassword').closest('.form-group').hidden = accountIsPasswordless;
    document.getElementById('togglePasswordless').textContent = accountIsPasswordless ? 'Restore password sign-in' : 'Use passkey-only sign-in';
    list.replaceChildren();
    if (!passkeys.length) list.textContent = 'No passkeys added yet.';
    passkeys.forEach(passkey => {
      const row = document.createElement('div');
      row.className = 'passkey-row';
      const label = document.createElement('span');
      label.textContent = `${passkey.name}${passkey.backed_up ? ' · synced' : ''}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn-secondary';
      remove.textContent = 'Remove';
      remove.addEventListener('click', async () => {
        if (!confirm(`Remove passkey “${passkey.name}”?`)) return;
        const password = accountIsPasswordless ? '' : prompt('Enter your current password to remove this passkey.');
        if (password === null) return;
        try { await api(`/api/auth/passkeys/${encodeURIComponent(passkey.id)}`, { method: 'DELETE', body: JSON.stringify({ password }) }); await refreshPasskeyList(); }
        catch (err) { status.textContent = err.message; }
      });
      row.append(label, remove);
      list.appendChild(row);
    });
  } catch (err) { status.textContent = err.message; }
}

async function addPasskey() {
  const status = document.getElementById('passkeyStatus');
  status.textContent = '';
  try {
    if (!browserSupportsWebAuthn()) throw new Error('This browser does not support passkeys.');
    const passwordInput = document.getElementById('passkeyCurrentPassword');
    const password = passwordInput.value;
    if (!accountIsPasswordless && !password) throw new Error('Enter your current password to continue.');
    const name = prompt('Name this passkey (for example, “Laptop”):', 'My passkey');
    if (name === null) return;
    const { challengeId, options } = await api('/api/auth/passkeys/register/options', { method: 'POST', body: JSON.stringify({ password }) });
    const response = await startRegistration({ optionsJSON: options });
    await api('/api/auth/passkeys/register/verify', { method: 'POST', body: JSON.stringify({ challengeId, response, name }) });
    passwordInput.value = '';
    status.textContent = 'Passkey added.';
    await refreshPasskeyList();
  } catch (err) { status.textContent = err.message || 'Could not add passkey.'; }
  finally { document.getElementById('passkeyCurrentPassword').value = ''; }
}

async function togglePasswordlessSignIn() {
  const status = document.getElementById('passkeyStatus');
  const password = accountIsPasswordless
    ? prompt('Create a password to restore password sign-in.')
    : prompt('Enter your current password to switch this account to passkey-only sign-in.');
  if (password === null) return;
  try {
    const result = await api('/api/auth/passwordless', { method: 'POST', body: JSON.stringify({ enabled: !accountIsPasswordless, password }) });
    status.textContent = accountIsPasswordless ? 'Password sign-in restored.' : 'Password sign-in removed. Sign in again with a passkey.';
    if (result.signedOut) { location.reload(); return; }
    await refreshPasskeyList();
  } catch (error) { status.textContent = error.message || 'Could not update sign-in options.'; }
}

function localGoalStorageKey() { return `myplan_local_goals_${currentUser?.id || 'guest'}`; }

function readLocalGoals() {
  try {
    const parsed = JSON.parse(localStorage.getItem(localGoalStorageKey()) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function saveLocalGoals(items) { localStorage.setItem(localGoalStorageKey(), JSON.stringify(items)); }

async function openGoals() {
  const modal = document.getElementById('goalsModal');
  modal.classList.remove('hidden');
  document.getElementById('goalsStatus').textContent = 'Loading goals…';
  updateGoalCreateFields();
  try {
    const remoteGoals = await api('/api/goals');
    goals = [
      ...remoteGoals.map(goal => ({ ...goal, storage: 'remote' })),
      ...readLocalGoals().map(goal => ({ ...goal, storage: 'local' }))
    ];
    renderGoals();
    document.getElementById('goalsStatus').textContent = goals.length ? '' : 'Create a goal and record measurements or check-ins as you go.';
  } catch (error) { document.getElementById('goalsStatus').textContent = error.message; }
}

function updateGoalCreateFields() {
  const numerical = document.getElementById('newGoalType').value === 'number';
  document.getElementById('newGoalTarget').hidden = !numerical;
  document.getElementById('newGoalUnit').hidden = !numerical;
}

async function createGoal(event) {
  event.preventDefault();
  const titleInput = document.getElementById('newGoalTitle');
  const goalType = document.getElementById('newGoalType').value;
  const storage = document.getElementById('newGoalStorage').value;
  const targetRaw = document.getElementById('newGoalTarget').value;
  try {
    let goal;
    if (storage === 'remote') {
      goal = await api('/api/goals', { method: 'POST', body: JSON.stringify({
        title: titleInput.value.trim(), goal_type: goalType,
        unit: goalType === 'number' ? document.getElementById('newGoalUnit').value.trim() : '',
        target_value: goalType === 'number' && targetRaw !== '' ? Number(targetRaw) : null
      }) });
    } else {
      goal = {
        id: crypto.randomUUID(), title: titleInput.value.trim(), goal_type: goalType,
        unit: goalType === 'number' ? document.getElementById('newGoalUnit').value.trim() : '',
        target_value: goalType === 'number' && targetRaw !== '' ? Number(targetRaw) : null,
        entries: [], created_at: new Date().toISOString()
      };
      const local = readLocalGoals();
      if (local.length >= 100) throw new Error('You have reached the 100 local-goal limit.');
      local.unshift(goal); saveLocalGoals(local);
    }
    goal.storage = storage;
    goals.unshift(goal);
    event.target.reset();
    updateGoalCreateFields();
    renderGoals();
    document.getElementById('goalsStatus').textContent = `Goal saved ${storage === 'local' ? 'in this browser' : 'to your account'}.`;
  } catch (error) { document.getElementById('goalsStatus').textContent = error.message; }
}

function renderGoals() {
  const container = document.getElementById('goalsList');
  container.replaceChildren();
  for (const goal of goals) {
    const card = document.createElement('section'); card.className = 'goal-card';
    const header = document.createElement('div'); header.className = 'goal-card-header';
    const title = document.createElement('h3'); title.textContent = `${goal.title} · ${goal.storage === 'local' ? 'This browser' : 'Synced'}`;
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn-secondary'; remove.textContent = 'Delete'; remove.dataset.deleteGoal = goal.id; remove.dataset.storage = goal.storage;
    header.append(title, remove); card.append(header);
    const details = document.createElement('p'); details.className = 'form-hint';
    details.textContent = goal.goal_type === 'number'
      ? `Numerical${goal.target_value !== null && goal.target_value !== undefined ? ` · target ${goal.target_value}${goal.unit ? ` ${goal.unit}` : ''}` : ''}`
      : 'Boolean check-ins';
    card.append(details);
    const form = document.createElement('form'); form.className = 'goal-record-form'; form.dataset.goalId = goal.id; form.dataset.storage = goal.storage;
    if (goal.goal_type === 'number') {
      const value = document.createElement('input'); value.type = 'number'; value.step = 'any'; value.required = true; value.placeholder = `Measurement${goal.unit ? ` (${goal.unit})` : ''}`; value.name = 'value';
      form.append(value);
    } else {
      const value = document.createElement('select'); value.name = 'value'; value.innerHTML = '<option value="true">Yes / completed</option><option value="false">No / not completed</option>';
      form.append(value);
    }
    const submit = document.createElement('button'); submit.type = 'submit'; submit.className = 'btn-primary'; submit.textContent = 'Record'; form.append(submit); card.append(form);
    const entries = document.createElement('ul'); entries.className = 'goal-entries';
    (goal.entries || []).slice(0, 10).forEach(entry => {
      const item = document.createElement('li');
      const value = goal.goal_type === 'number' ? `${entry.numeric_value}${goal.unit ? ` ${goal.unit}` : ''}` : (Number(entry.boolean_value) === 1 ? 'Yes / completed' : 'No / not completed');
      item.textContent = `${value} · ${new Date(entry.recorded_at).toLocaleString()}`;
      entries.append(item);
    });
    if (!goal.entries?.length) { const empty = document.createElement('p'); empty.className = 'form-hint'; empty.textContent = 'No records yet.'; card.append(empty); }
    else card.append(entries);
    container.append(card);
  }
}

async function recordGoalEntry(event) {
  if (!event.target.matches('.goal-record-form')) return;
  event.preventDefault();
  const form = event.target;
  const goal = goals.find(item => item.id === form.dataset.goalId && item.storage === form.dataset.storage);
  if (!goal) return;
  const raw = new FormData(form).get('value');
  try {
    if (goal.storage === 'remote') {
      await api(`/api/goals/${encodeURIComponent(goal.id)}/entries`, { method: 'POST', body: JSON.stringify({ value: goal.goal_type === 'number' ? Number(raw) : raw === 'true' }) });
      await openGoals();
    } else {
      goal.entries ||= [];
      goal.entries.unshift({ id: crypto.randomUUID(), numeric_value: goal.goal_type === 'number' ? Number(raw) : null, boolean_value: goal.goal_type === 'boolean' ? (raw === 'true' ? 1 : 0) : null, recorded_at: new Date().toISOString() });
      saveLocalGoals(goals.filter(item => item.storage === 'local'));
      renderGoals();
      document.getElementById('goalsStatus').textContent = 'Recorded in this browser.';
    }
  } catch (error) { document.getElementById('goalsStatus').textContent = error.message; }
}

async function deleteGoal(id, storage) {
  if (!confirm('Delete this goal and its recorded history?')) return;
  const goal = goals.find(item => item.id === id && item.storage === storage);
  if (!goal) return;
  if (storage === 'remote') await api(`/api/goals/${encodeURIComponent(id)}`, { method: 'DELETE' });
  else saveLocalGoals(readLocalGoals().filter(item => item.id !== id));
  goals = goals.filter(item => item.id !== id || item.storage !== storage);
  renderGoals();
  document.getElementById('goalsStatus').textContent = 'Goal deleted.';
}

async function openPersonalLists() {
  const modal = document.getElementById('personalListsModal');
  modal.classList.remove('hidden');
  document.getElementById('personalListStatus').textContent = 'Loading lists…';
  try {
    personalLists = await api('/api/personal-lists');
    if (!personalLists.some(list => list.id === activePersonalListId)) activePersonalListId = personalLists[0]?.id || '';
    const taskSelect = document.getElementById('personalListTaskSelect');
    const canLinkTasks = !currentProject?.local_only;
    taskSelect.closest('.personal-list-create').hidden = !canLinkTasks;
    taskSelect.replaceChildren(new Option('Choose a task', ''), ...(canLinkTasks ? tasks : []).map(task => new Option(task.title, task.id)));
    renderPersonalLists();
    document.getElementById('personalListStatus').textContent = personalLists.length ? '' : 'Create a to-do or shopping list to get started.';
  } catch (error) { document.getElementById('personalListStatus').textContent = error.message; }
}

function renderPersonalLists() {
  const select = document.getElementById('personalListSelect');
  select.replaceChildren(new Option('Choose a list', ''), ...personalLists.map(list => new Option(`${list.title} · ${list.list_type === 'shopping' ? 'Shopping' : 'To-do'}`, list.id)));
  select.value = activePersonalListId;
  renderPersonalListEditor();
}

function renderPersonalListEditor() {
  const list = personalLists.find(item => item.id === activePersonalListId);
  const editor = document.getElementById('personalListEditor');
  editor.hidden = !list;
  if (!list) return;
  document.getElementById('personalListTitle').value = list.title;
  const items = document.getElementById('personalListItems');
  items.replaceChildren();
  [...list.items].sort((a, b) => a.position - b.position).forEach(item => {
    const row = document.createElement('div'); row.className = 'personal-list-item';
    const checked = document.createElement('input'); checked.type = 'checkbox'; checked.checked = item.checked; checked.dataset.itemId = item.id; checked.setAttribute('aria-label', `Mark ${item.title} complete`);
    const title = document.createElement('input'); title.type = 'text'; title.value = item.title; title.maxLength = 200; title.dataset.itemId = item.id; title.setAttribute('aria-label', 'List item');
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn-secondary'; remove.textContent = 'Remove'; remove.dataset.removeItemId = item.id;
    if (item.task_id) {
      const task = tasks.find(entry => entry.id === item.task_id);
      const link = document.createElement('button'); link.type = 'button'; link.className = 'btn-secondary'; link.textContent = task ? 'Open task' : 'Linked task';
      link.title = task ? `Open ${task.title}` : 'This task is in another project or is no longer loaded';
      link.disabled = !task;
      link.addEventListener('click', () => { document.getElementById('personalListsModal').classList.add('hidden'); openTaskModal(task); });
      row.append(checked, title, link, remove);
      items.append(row);
      return;
    }
    row.append(checked, title, remove); items.append(row);
  });
}

async function createPersonalList(event) {
  event.preventDefault();
  const titleInput = document.getElementById('newPersonalListTitle');
  try {
    const created = await api('/api/personal-lists', { method: 'POST', body: JSON.stringify({ title: titleInput.value.trim(), list_type: document.getElementById('newPersonalListType').value }) });
    personalLists.push(created); activePersonalListId = created.id; titleInput.value = ''; renderPersonalLists();
    document.getElementById('personalListStatus').textContent = 'List created and synced to your account.';
  } catch (error) { document.getElementById('personalListStatus').textContent = error.message; }
}

async function saveActivePersonalList() {
  const list = personalLists.find(item => item.id === activePersonalListId);
  if (!list) return;
  list.title = document.getElementById('personalListTitle').value.trim() || list.title;
  try {
    const result = await api(`/api/personal-lists/${encodeURIComponent(list.id)}`, { method: 'PUT', body: JSON.stringify({ title: list.title, items: list.items, revision: list.revision }) });
    list.revision = result.revision; renderPersonalLists(); document.getElementById('personalListStatus').textContent = 'Saved.';
  } catch (error) {
    document.getElementById('personalListStatus').textContent = `${error.message} Reload the lists to get the latest copy.`;
  }
}

async function addPersonalListItem(event) {
  event.preventDefault();
  const list = personalLists.find(item => item.id === activePersonalListId);
  const input = document.getElementById('newPersonalListItem');
  if (!list || !input.value.trim()) return;
  list.items.push({ id: crypto.randomUUID(), title: input.value.trim(), checked: false, position: list.items.length }); input.value = '';
  renderPersonalListEditor(); await saveActivePersonalList();
}

async function addPersonalListTask() {
  const list = personalLists.find(item => item.id === activePersonalListId);
  const select = document.getElementById('personalListTaskSelect');
  const task = tasks.find(item => item.id === select.value);
  if (!list || !task) return;
  if (list.items.some(item => item.task_id === task.id)) {
    document.getElementById('personalListStatus').textContent = 'That task is already linked in this list.';
    return;
  }
  list.items.push({ id: crypto.randomUUID(), task_id: task.id, title: task.title, checked: false, position: list.items.length });
  renderPersonalListEditor();
  await saveActivePersonalList();
}

async function handlePersonalListItemChange(event) {
  const list = personalLists.find(item => item.id === activePersonalListId);
  const itemId = event.target.dataset.itemId || event.target.dataset.removeItemId;
  if (!list || !itemId) return;
  const row = event.target.closest('.personal-list-item');
  if (event.target.dataset.removeItemId) list.items = list.items.filter(item => item.id !== itemId);
  else {
    const item = list.items.find(entry => entry.id === itemId);
    if (item && event.target.type === 'checkbox') item.checked = event.target.checked;
    else if (item) item.title = event.target.value.trim() || item.title;
  }
  renderPersonalListEditor(); await saveActivePersonalList();
}

async function deletePersonalList() {
  const list = personalLists.find(item => item.id === activePersonalListId);
  if (!list || !confirm(`Delete “${list.title}” and its items?`)) return;
  try {
    await api(`/api/personal-lists/${encodeURIComponent(list.id)}`, { method: 'DELETE' });
    personalLists = personalLists.filter(item => item.id !== list.id); activePersonalListId = personalLists[0]?.id || ''; renderPersonalLists();
    document.getElementById('personalListStatus').textContent = 'List deleted.';
  } catch (error) { document.getElementById('personalListStatus').textContent = error.message; }
}

function handleModalKeyboardShortcuts(event) {
  const openModals = [...document.querySelectorAll('.modal-overlay:not(.hidden)')];
  const modal = openModals.at(-1);
  const topbarMoreActions = document.querySelector('.topbar-more-actions');

  if (event.key === 'Escape') {
    if (modal) {
      event.preventDefault();
      const closeButton = modal.querySelector('.modal-close');
      if (closeButton) closeButton.click();
      else modal.classList.add('hidden');
    } else if (topbarMoreActions.open) {
      topbarMoreActions.open = false;
    } else {
      const popup = document.querySelector('.list-filter-menu[open], .gantt-settings-menu[open], .time-filter-menu[open]');
      if (popup) { event.preventDefault(); popup.open = false; popup.querySelector('summary')?.focus(); }
    }
    return;
  }

  if (event.key !== 'Enter' || event.repeat || event.isComposing || !modal) return;
  const target = event.target;
  if (target instanceof HTMLTextAreaElement && event.shiftKey) return;
  const isFormField = target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement;
  if (!isFormField) return;
  if (target instanceof HTMLInputElement
    && ['button', 'submit', 'reset', 'file', 'color'].includes(target.type)) return;
  const form = target.closest('form');
  if (!form || !modal.contains(form)) return;
  event.preventDefault();
  form.requestSubmit();
}

function closeChangePasswordModal() {
  document.getElementById('changePasswordModal').classList.add('hidden');
  document.getElementById('passkeyCurrentPassword').value = '';
}

function closeEmailPreferencesModal() {
  emailPreferencesModal.classList.add('hidden');
}

function populateEmailTimezoneOptions(selectedTimeZone) {
  const select = document.getElementById('dailyDigestTimezone');
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch { }
  const currentZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  zones = [...new Set([...zones, 'UTC', currentZone, selectedTimeZone].filter(Boolean))].sort();
  select.innerHTML = '';
  zones.forEach(zone => {
    const option = document.createElement('option');
    option.value = zone;
    option.textContent = zone.replaceAll('_', ' ');
    select.appendChild(option);
  });
  select.value = selectedTimeZone || currentZone;
}

function updateEmailPreferenceVisibility() {
  const enabled = document.getElementById('emailEnabled').checked;
  const digestEnabled = enabled && document.getElementById('dailyDigestEnabled').checked;
  document.getElementById('emailNotificationFields').classList.toggle('hidden', !enabled);
  document.getElementById('emailDigestFields').classList.toggle('hidden', !digestEnabled);
  const email = document.getElementById('notificationEmail');
  const time = document.getElementById('dailyDigestTime');
  const timezone = document.getElementById('dailyDigestTimezone');
  document.getElementById('dailyDigestEnabled').disabled = !enabled;
  document.getElementById('alertDueSoon').disabled = !enabled;
  document.getElementById('alertDueSoonMinutes').disabled = !enabled || !document.getElementById('alertDueSoon').checked;
  document.getElementById('alertOverdue').disabled = !enabled;
  document.querySelector('.project-digest-preferences').classList.toggle('hidden', !enabled);
  const digestControls = [
    document.getElementById('digestLookaheadDays'),
    document.getElementById('digestOverdue'),
    document.getElementById('digestUndatedOpen'),
    document.getElementById('digestWeekendDelivery'),
    document.getElementById('digestHolidayDelivery')
  ];
  email.required = enabled;
  email.disabled = !enabled;
  time.required = digestEnabled;
  timezone.required = enabled;
  time.disabled = !digestEnabled;
  timezone.disabled = !enabled;
  digestControls.forEach(input => {
    input.required = digestEnabled && input.id === 'digestLookaheadDays';
    input.disabled = !digestEnabled;
  });
  document.querySelectorAll('.project-digest-setting').forEach(row => {
    const includeProject = row.querySelector('.project-digest-include');
    includeProject.disabled = !enabled;
    row.querySelector('.project-digest-overrides').classList.toggle('hidden', !digestEnabled);
    row.querySelectorAll('.project-digest-override').forEach(input => {
      input.disabled = !digestEnabled || !includeProject.checked;
    });
  });
}

function updateDigestLookaheadUnit() {
  const days = Number(document.getElementById('digestLookaheadDays').value);
  document.getElementById('digestLookaheadUnit').textContent = days === 1 ? 'day' : 'days';
  document.getElementById('digestLookaheadLabel').textContent = days === 0
    ? 'Include tasks due today only'
    : 'Include tasks due today and the next';
}

function renderProjectDigestSettings(projectPreferences, preferences) {
  const container = document.getElementById('projectDigestSettingsList');
  if (!projectPreferences?.length) {
    container.innerHTML = '<p class="form-hint">No accessible projects to configure yet.</p>';
    return;
  }
  const options = [
    ['always', 'Send every day'],
    ['never', 'Never send on this day'],
    ['due_today', 'Only if a digest task is due today'],
    ['if_content', 'Only if a task is due on a project non-working day']
  ];
  const modeLabel = value => options.find(([mode]) => mode === value)?.[1] || 'Send every day';
  container.innerHTML = projectPreferences.map(project => {
    const label = escapeHtml(project.project_name);
    const id = escapeHtml(project.project_id);
    const lookaheadOptions = [`<option value="inherit">Use general setting (${Number(preferences.lookahead_days ?? 7)} days)</option>`];
    for (let days = 0; days <= 30; days += 1) {
      lookaheadOptions.push(`<option value="${days}" ${project.lookahead_days === days ? 'selected' : ''}>${days} day${days === 1 ? '' : 's'}</option>`);
    }
    const booleanOptions = (field, generalValue, includeLabel) => `
      <option value="inherit">Use general setting (${generalValue ? 'included' : 'excluded'})</option>
      <option value="include" ${project[field] === true ? 'selected' : ''}>${includeLabel}</option>
      <option value="exclude" ${project[field] === false ? 'selected' : ''}>Exclude</option>`;
    const deliveryOptions = (field, generalMode) => `
      <option value="inherit">Use general setting (${escapeHtml(modeLabel(generalMode))})</option>
      ${options.map(([mode, text]) => `<option value="${mode}" ${project[field] === mode ? 'selected' : ''}>${text}</option>`).join('')}`;
    return `
      <section class="project-digest-setting" data-project-id="${id}">
        <label class="project-digest-include-label">
          <input class="project-digest-include" type="checkbox" ${project.include_project ? 'checked' : ''}>
          <strong>${label}</strong>
          <span>Include in MyPlan emails</span>
        </label>
        <div class="project-digest-overrides">
          <label>Due-date window
            <select class="project-digest-override project-digest-lookahead">${lookaheadOptions.join('')}</select>
          </label>
          <label>Overdue tasks
            <select class="project-digest-override project-digest-overdue">${booleanOptions('include_overdue', preferences.include_overdue, 'Include')}</select>
          </label>
          <label>Undated open tasks
            <select class="project-digest-override project-digest-undated">${booleanOptions('include_undated_open', preferences.include_undated_open, 'Include')}</select>
          </label>
          <label>Weekend delivery
            <select class="project-digest-override project-digest-weekend">${deliveryOptions('weekend_delivery', preferences.weekend_delivery)}</select>
          </label>
          <label>Holiday delivery
            <select class="project-digest-override project-digest-holiday">${deliveryOptions('holiday_delivery', preferences.holiday_delivery)}</select>
          </label>
        </div>
      </section>`;
  }).join('');
  container.querySelectorAll('.project-digest-include').forEach(input => input.addEventListener('change', updateEmailPreferenceVisibility));
}

async function openEmailPreferencesModal() {
  const status = document.getElementById('emailPreferencesStatus');
  status.classList.add('hidden');
  status.style.color = '';
  try {
    const result = await api('/api/notifications/preferences');
    const preferences = result.preferences || {};
    document.getElementById('emailEnabled').checked = Boolean(preferences.email_enabled);
    document.getElementById('dailyDigestEnabled').checked = Boolean(preferences.daily_digest_enabled);
    document.getElementById('alertDueSoon').checked = Boolean(preferences.alert_due_soon);
    document.getElementById('alertDueSoonMinutes').value = String(preferences.alert_due_soon_minutes ?? 60);
    document.getElementById('alertOverdue').checked = Boolean(preferences.alert_overdue);
    document.getElementById('notificationEmail').value = preferences.email || '';
    document.getElementById('dailyDigestTime').value = preferences.daily_digest_time || '08:00';
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    populateEmailTimezoneOptions(result.hasSaved ? preferences.timezone : browserZone);
    document.getElementById('digestOverdue').checked = preferences.include_overdue !== false;
    document.getElementById('digestLookaheadDays').value = preferences.lookahead_days ?? 7;
    updateDigestLookaheadUnit();
    document.getElementById('digestUndatedOpen').checked = Boolean(preferences.include_undated_open);
    document.getElementById('digestWeekendDelivery').value = preferences.weekend_delivery || 'always';
    document.getElementById('digestHolidayDelivery').value = preferences.holiday_delivery || 'always';
    renderProjectDigestSettings(result.project_preferences || [], preferences);
    document.getElementById('enableMobileReminders').textContent = localStorage.getItem('myplan_device_reminders_enabled') === 'true' ? 'Disable local reminders' : 'Enable local reminders';
    document.getElementById('deviceNotificationStatus').textContent = localStorage.getItem('myplan_device_reminders_enabled') === 'true' ? 'Local reminders are enabled on this device.' : 'Local reminders run while MyPlan is open on this device.';
    updatePushNotificationControls();
    document.getElementById('emailSenderStatus').textContent = result.senderConfigured
      ? 'Email delivery is configured.'
      : 'Your preferences can be saved now. Email delivery will begin after the email provider is configured for this Worker.';
    updateEmailPreferenceVisibility();
    emailPreferencesModal.classList.remove('hidden');
  } catch (err) {
    alert('Failed to load email preferences: ' + err.message);
  }
}

async function handleSaveEmailPreferences(event) {
  event.preventDefault();
  const status = document.getElementById('emailPreferencesStatus');
  status.classList.add('hidden');
  const payload = {
    email_enabled: document.getElementById('emailEnabled').checked,
    daily_digest_enabled: document.getElementById('dailyDigestEnabled').checked,
    alert_due_soon: document.getElementById('alertDueSoon').checked,
    alert_due_soon_minutes: Number(document.getElementById('alertDueSoonMinutes').value),
    alert_overdue: document.getElementById('alertOverdue').checked,
    email: document.getElementById('notificationEmail').value.trim(),
    daily_digest_time: document.getElementById('dailyDigestTime').value,
    timezone: document.getElementById('dailyDigestTimezone').value,
    include_overdue: document.getElementById('digestOverdue').checked,
    lookahead_days: Number(document.getElementById('digestLookaheadDays').value),
    include_undated_open: document.getElementById('digestUndatedOpen').checked,
    weekend_delivery: document.getElementById('digestWeekendDelivery').value,
    holiday_delivery: document.getElementById('digestHolidayDelivery').value,
    project_preferences: Array.from(document.querySelectorAll('.project-digest-setting')).map(row => ({
      project_id: row.dataset.projectId,
      include_project: row.querySelector('.project-digest-include').checked,
      lookahead_days: row.querySelector('.project-digest-lookahead').value === 'inherit'
        ? null : Number(row.querySelector('.project-digest-lookahead').value),
      include_overdue: row.querySelector('.project-digest-overdue').value === 'inherit'
        ? null : row.querySelector('.project-digest-overdue').value === 'include',
      include_undated_open: row.querySelector('.project-digest-undated').value === 'inherit'
        ? null : row.querySelector('.project-digest-undated').value === 'include',
      weekend_delivery: row.querySelector('.project-digest-weekend').value,
      holiday_delivery: row.querySelector('.project-digest-holiday').value
    }))
  };
  try {
    const result = await api('/api/notifications/preferences', { method: 'PUT', body: JSON.stringify(payload) });
    status.textContent = result.senderConfigured
      ? 'Email preferences saved.'
      : 'Preferences saved. Digests will begin sending once the email provider is configured.';
    status.style.color = '';
    status.classList.remove('hidden');
  } catch (err) {
    status.textContent = err.message;
    status.style.color = 'var(--danger)';
    status.classList.remove('hidden');
  }
}

async function handleChangePassword(event) {
  event.preventDefault();
  const error = document.getElementById('changePasswordError');
  error.classList.add('hidden');
  const newPassword = document.getElementById('newPassword').value;
  if (newPassword !== document.getElementById('confirmNewPassword').value) {
    error.textContent = 'The new passwords do not match.';
    error.classList.remove('hidden');
    return;
  }
  try {
    await api('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({
        current_password: document.getElementById('currentPassword').value,
        new_password: newPassword
      })
    });
    closeChangePasswordModal();
    alert('Password changed. Other sessions have been signed out.');
  } catch (err) {
    error.textContent = err.message;
    error.classList.remove('hidden');
  }
}

function applyProjectsSidebarPreference() {
  let savedPreference = null;
  try { savedPreference = localStorage.getItem('pulseplan_projects_sidebar_hidden'); } catch {}
  const hidden = savedPreference === null
    ? false
    : savedPreference === 'true';
  setProjectsSidebarHidden(hidden, false);
}

function toggleProjectsSidebar() {
  const hidden = !document.querySelector('.app-container').classList.contains('projects-sidebar-hidden');
  setProjectsSidebarHidden(hidden, true);
}

function setProjectsSidebarHidden(hidden, persist) {
  document.querySelector('.app-container').classList.toggle('projects-sidebar-hidden', hidden);
  const button = document.getElementById('btnToggleProjectsSidebar');
  button.setAttribute('aria-expanded', String(!hidden));
  button.setAttribute('aria-label', hidden ? 'Show projects sidebar' : 'Hide projects sidebar');
  button.title = hidden ? 'Show projects sidebar' : 'Hide projects sidebar';
  if (persist) {
    try { localStorage.setItem('pulseplan_projects_sidebar_hidden', String(hidden)); } catch {}
  }
}

function setMobileChromeCollapsed(collapsed, viewElement = document.querySelector('.view-section.active')) {
  const isMobile = window.matchMedia('(max-width: 760px)').matches;
  document.querySelector('.app-container').classList.toggle('mobile-chrome-collapsed', isMobile && collapsed);
  document.querySelectorAll('.view-section').forEach(view => view.classList.remove('mobile-controls-collapsed'));
  if (isMobile && collapsed && viewElement) viewElement.classList.add('mobile-controls-collapsed');
}

function installMobileScrollChrome() {
  const contentBodySelector = [
    '#folderTreeContainer',
    '#boardView .kanban-grid', '#boardView .column-tasks',
    '#listView .list-container',
    '#ganttView .gantt-viewport', '#ganttView .gantt-chart-area', '#ganttView .gantt-sidebar-col'
  ].join(',');
  const isMobile = () => window.matchMedia('(max-width: 760px)').matches;
  const isOutsideContent = target => target instanceof Element
    && !target.closest(contentBodySelector)
    && !target.closest('.modal-overlay:not(.hidden)');

  document.addEventListener('wheel', event => {
    if (!isMobile() || !isOutsideContent(event.target) || Math.abs(event.deltaY) < 8) return;
    setMobileChromeCollapsed(event.deltaY > 0);
  }, { capture: true, passive: true });

  let touchY = null;
  let accumulatedTouchMovement = 0;
  let touchStartedOutsideContent = false;
  document.addEventListener('touchstart', event => {
    if (!isMobile() || event.touches.length !== 1) {
      touchY = null;
      accumulatedTouchMovement = 0;
      touchStartedOutsideContent = false;
      return;
    }
    touchStartedOutsideContent = isOutsideContent(event.target);
    touchY = touchStartedOutsideContent ? event.touches[0].clientY : null;
    accumulatedTouchMovement = 0;
  }, { capture: true, passive: true });
  document.addEventListener('touchmove', event => {
    if (touchY === null || !touchStartedOutsideContent || event.touches.length !== 1) return;
    const nextY = event.touches[0].clientY;
    accumulatedTouchMovement += touchY - nextY;
    touchY = nextY;
    if (Math.abs(accumulatedTouchMovement) >= 16) {
      setMobileChromeCollapsed(accumulatedTouchMovement > 0);
      accumulatedTouchMovement = 0;
    }
  }, { capture: true, passive: true });
  document.addEventListener('touchend', () => {
    touchY = null;
    accumulatedTouchMovement = 0;
    touchStartedOutsideContent = false;
  }, { capture: true, passive: true });

  window.addEventListener('resize', () => {
    if (!window.matchMedia('(max-width: 760px)').matches) setMobileChromeCollapsed(false);
  }, { passive: true });
}

function applyThemePreference() {
  let theme = 'dark';
  try {
    const saved = localStorage.getItem('myplan_theme');
    if (saved === 'light' || saved === 'dark') theme = saved;
  } catch {}
  setTheme(theme, false);
}

function toggleTheme() {
  const nextTheme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  setTheme(nextTheme, true);
}

function setTheme(theme, persist) {
  const isLight = theme === 'light';
  document.documentElement.dataset.theme = isLight ? 'light' : 'dark';
  document.querySelectorAll('[data-theme-toggle]').forEach(button => {
    button.textContent = isLight ? 'Dark mode' : 'Light mode';
    button.setAttribute('aria-pressed', String(isLight));
    button.setAttribute('aria-label', isLight ? 'Switch to dark mode' : 'Switch to light mode');
  });
  if (persist) {
    try { localStorage.setItem('myplan_theme', isLight ? 'light' : 'dark'); } catch {}
  }
}

function handleBoardDragStart(event) {
  const card = event.target.closest('.task-card');
  if (!card || currentProjectAccess !== 'edit') {
    event.preventDefault();
    return;
  }
  card.classList.add('dragging');
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', card.dataset.taskId);
}

function handleBoardDragEnd(event) {
  event.target.closest('.task-card')?.classList.remove('dragging');
  boardView.querySelectorAll('.kanban-column.drag-over').forEach(column => column.classList.remove('drag-over'));
  boardView.querySelectorAll('.kanban-status-bucket.drag-over').forEach(bucket => bucket.classList.remove('drag-over'));
  boardView.querySelectorAll('.task-card.drop-before, .task-card.drop-after').forEach(card => card.classList.remove('drop-before', 'drop-after'));
}

function handleBoardDragOver(event) {
  const column = event.target.closest('.kanban-column');
  if (!column || currentProjectAccess !== 'edit') return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  column.classList.add('drag-over');
  boardView.querySelectorAll('.kanban-status-bucket.drag-over').forEach(bucket => bucket.classList.remove('drag-over'));
  event.target.closest('.kanban-status-bucket')?.classList.add('drag-over');
  boardView.querySelectorAll('.task-card.drop-before, .task-card.drop-after').forEach(card => card.classList.remove('drop-before', 'drop-after'));
  const targetCard = event.target.closest('.task-card');
  if (targetCard && !targetCard.classList.contains('dragging')) {
    const after = event.clientY >= targetCard.getBoundingClientRect().top + targetCard.offsetHeight / 2;
    targetCard.classList.add(after ? 'drop-after' : 'drop-before');
  }
}

function handleBoardDragLeave(event) {
  const column = event.target.closest('.kanban-column');
  if (column && !column.contains(event.relatedTarget)) column.classList.remove('drag-over');
}

async function handleBoardDrop(event) {
  const column = event.target.closest('.kanban-column');
  if (!column || currentProjectAccess !== 'edit') return;
  event.preventDefault();
  const taskId = event.dataTransfer.getData('text/plain');
  const task = tasks.find(item => item.id === taskId);
  const targetStatus = column.dataset.status;
  if (!task) return;

  const orderedByStatus = new Map(['todo', 'in_progress', 'done'].map(status => [
    status,
    [...column.parentElement.querySelectorAll(`#tasks-${status} .task-card`)]
      .map(card => card.dataset.taskId)
      .filter(id => id !== taskId)
  ]));
  const targetIds = orderedByStatus.get(targetStatus);
  const targetBucket = event.target.closest('.kanban-status-bucket');
  const targetCard = event.target.closest('.task-card');
  let targetIndex = targetIds.length;
  if (targetCard && targetCard.dataset.taskId !== taskId) {
    targetIndex = targetIds.indexOf(targetCard.dataset.taskId)
      + (event.clientY >= targetCard.getBoundingClientRect().top + targetCard.offsetHeight / 2 ? 1 : 0);
  } else if (targetBucket) {
    const buckets = [...column.querySelectorAll('.kanban-status-bucket')];
    const bucketIndex = buckets.indexOf(targetBucket);
    const cardsBefore = buckets.slice(0, bucketIndex)
      .flatMap(bucket => [...bucket.querySelectorAll('.task-card')])
      .filter(card => card.dataset.taskId !== taskId).length;
    const cardsInBucket = [...targetBucket.querySelectorAll('.task-card')]
      .filter(card => card.dataset.taskId !== taskId).length;
    targetIndex = cardsBefore + cardsInBucket;
  }
  targetIds.splice(Math.max(0, targetIndex), 0, taskId);
  const taskIds = [...orderedByStatus.values()].flat();
  const statuses = task.status === targetStatus ? {} : { [taskId]: targetStatus };
  const targetLabel = targetBucket
    ? targetBucket.dataset.statusLabel || projectStatusOptions()[targetStatus][0]
    : task.status === targetStatus ? (task.status_label || projectStatusOptions()[targetStatus][0]) : projectStatusOptions()[targetStatus][0];
  const statusLabels = (task.status_label || '') === targetLabel ? {} : { [taskId]: targetLabel };

  lastBoardDropAt = Date.now();
  try {
    await persistTaskOrder(taskIds, statuses, statusLabels);
  } catch (error) {
    alert(`Could not move task: ${error.message}`);
    renderBoardView();
  } finally {
    boardView.querySelectorAll('.kanban-column.drag-over').forEach(el => el.classList.remove('drag-over'));
    boardView.querySelectorAll('.kanban-status-bucket.drag-over').forEach(el => el.classList.remove('drag-over'));
    boardView.querySelectorAll('.task-card.drop-before, .task-card.drop-after').forEach(card => card.classList.remove('drop-before', 'drop-after'));
  }
}

async function persistTaskOrder(taskIds, statuses = {}, statusLabels = {}) {
  await api(`/api/projects/${currentProjectId}/tasks/order`, {
    method: 'PATCH',
    body: JSON.stringify({ task_ids: taskIds, statuses, status_labels: statusLabels })
  });
  const positions = new Map(taskIds.map((id, index) => [id, index]));
  tasks.forEach(task => {
    task.sort_order = positions.get(task.id);
    if (Object.hasOwn(statuses, task.id)) task.status = statuses[task.id];
    if (Object.hasOwn(statusLabels, task.id)) task.status_label = statusLabels[task.id];
  });
  tasks.sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
  listSortState = [{ key: 'manual_order', dir: 'asc' }];
  saveListPreferences();
  renderCurrentView();
}

function listPreferencesKey() {
  return `myplan_list_preferences_${currentProjectId || 'none'}`;
}

function loadListPreferences() {
  activeListEditor = null;
  listSortState = [{ key: 'status', dir: 'asc' }];
  excludeDoneFromList = false;
  onlyActiveTasks = false;
  hiddenListColumns = [];
  listPriorityFilter = '';
  listSearchFilter = '';
  try {
    const saved = JSON.parse(localStorage.getItem(listPreferencesKey()) || 'null');
    if (saved && Array.isArray(saved.sort)) {
      listSortState = saved.sort
        .filter(item => item && typeof item.key === 'string'
          && (['status', 'title', 'folder', 'priority', 'start_date', 'due_date', 'grade', 'progress', 'manual_order'].includes(item.key)
            || /^custom:[A-Za-z0-9_-]+$/.test(item.key))
          && ['asc', 'desc'].includes(item.dir))
        .slice(0, 20);
    }
    excludeDoneFromList = saved?.excludeDone === true;
    onlyActiveTasks = saved?.onlyActive === true;
    hiddenListColumns = Array.isArray(saved?.hiddenColumns) ? saved.hiddenColumns.filter(key => typeof key === 'string').slice(0, 100) : [];
    listPriorityFilter = ['urgent', 'high', 'medium', 'low', 'none'].includes(saved?.priority) ? saved.priority : '';
    listSearchFilter = typeof saved?.search === 'string' ? saved.search.slice(0, 120) : '';
  } catch {
    // Keep defaults when browser storage is unavailable or malformed.
  }
  const listFilter = document.getElementById('excludeDoneTasks');
  const ganttFilter = document.getElementById('excludeDoneTasksGantt');
  if (listFilter) listFilter.checked = excludeDoneFromList;
  const activeFilter = document.getElementById('onlyActiveTasks');
  if (activeFilter) activeFilter.checked = onlyActiveTasks;
  if (ganttFilter) ganttFilter.checked = excludeDoneFromList;
  const priorityFilter = document.getElementById('listPriorityFilter');
  const searchFilter = document.getElementById('listSearchFilter');
  if (priorityFilter) priorityFilter.value = listPriorityFilter;
  if (searchFilter) searchFilter.value = listSearchFilter;
}

function saveListPreferences() {
  if (!currentProjectId) return;
  try {
    localStorage.setItem(listPreferencesKey(), JSON.stringify({
      sort: listSortState,
      excludeDone: excludeDoneFromList,
      onlyActive: onlyActiveTasks,
      hiddenColumns: hiddenListColumns,
      priority: listPriorityFilter,
      search: listSearchFilter
    }));
  } catch {
    // The current session still uses the selected options if storage is unavailable.
  }
}

function learningSuiteSyncMapKey(courseId, source = 'learning_suite') {
  return `myplan_${source}_sync_${currentProjectId || 'none'}_${String(courseId || 'unknown')}`;
}

function loadLearningSuiteSyncMap(courseId, source = 'learning_suite') {
  try {
    const saved = JSON.parse(localStorage.getItem(learningSuiteSyncMapKey(courseId, source)) || '{}');
    return {
      folders: saved.folders && typeof saved.folders === 'object' ? saved.folders : {},
      tasks: saved.tasks && typeof saved.tasks === 'object' ? saved.tasks : {}
    };
  } catch {
    return { folders: {}, tasks: {} };
  }
}

function saveLearningSuiteSyncMap(courseId, map, source = 'learning_suite') {
  try { localStorage.setItem(learningSuiteSyncMapKey(courseId, source), JSON.stringify(map)); } catch {}
}

async function handleCanvasOAuthRedirect() {
  const params = new URLSearchParams(location.search);
  const result = params.get('canvas_oauth');
  if (!result) return;
  history.replaceState({}, document.title, location.pathname + location.hash);
  openDataTransferModal(false);
  canvasStatus = { pendingOAuth: true };
  document.getElementById('taskImportFormat').value = 'canvas';
  previewTaskImport();
  if (result === 'connected') {
    document.getElementById('canvasConnectionStatus').textContent = 'Canvas connected. Loading your active courses…';
    await refreshCanvasConnection(true);
  } else {
    document.getElementById('canvasConnectionStatus').textContent = result === 'denied'
      ? 'Canvas access was not granted.'
      : 'Canvas could not finish connecting. Check the developer key setup and try again.';
  }
}

async function refreshCanvasConnection(loadCourses = false) {
  const statusText = document.getElementById('canvasConnectionStatus');
  const courseControls = document.getElementById('canvasCourseControls');
  const connectButton = document.getElementById('btnConnectCanvas');
  const disconnectButton = document.getElementById('btnDisconnectCanvas');
  if (!currentProjectId) {
    statusText.textContent = 'Select a project before connecting Canvas.';
    courseControls.hidden = true;
    return;
  }
  try {
    const config = await api('/api/canvas/config');
    connectButton.disabled = currentProjectAccess !== 'edit';
    canvasStatus = await api(`/api/projects/${currentProjectId}/canvas/status`);
    if (!canvasStatus.connected) {
      statusText.textContent = 'Not connected. Connect to your school’s Canvas site to choose a course.';
      courseControls.hidden = true;
      disconnectButton.classList.add('hidden');
      return;
    }
    disconnectButton.classList.remove('hidden');
    document.getElementById('canvasInstanceUrl').value = canvasStatus.canvas_url;
    statusText.textContent = `Connected to ${canvasStatus.canvas_url}. The token is stored encrypted for your MyPlan account.`;
    courseControls.hidden = false;
    if (loadCourses || !canvasCourses.length) await loadCanvasCourses();
  } catch (error) {
    statusText.textContent = error.message;
  }
}

async function loadCanvasCourses() {
  const statusText = document.getElementById('canvasConnectionStatus');
  const select = document.getElementById('canvasCourseSelect');
  try {
    statusText.textContent = 'Loading Canvas courses…';
    canvasCourses = await api(`/api/projects/${currentProjectId}/canvas/courses`);
    select.innerHTML = '<option value="">Choose a course</option>';
    canvasCourses.forEach(course => {
      const option = document.createElement('option');
      option.value = course.id;
      option.textContent = [canvasCourseLabel(course), course.term].filter(Boolean).join(' · ');
      select.appendChild(option);
    });
    statusText.textContent = canvasCourses.length
      ? `Connected to ${canvasStatus.canvas_url}. Found ${canvasCourses.length} active course(s).`
      : `Connected to ${canvasStatus.canvas_url}, but no active courses were returned.`;
    document.getElementById('canvasCourseControls').hidden = false;
    updateCanvasLoadButton();
  } catch (error) {
    statusText.textContent = error.message;
  }
}

function updateCanvasLoadButton() {
  const selected = document.getElementById('canvasCourseSelect').value;
  document.getElementById('btnLoadCanvasCourse').disabled = !selected || currentProjectAccess !== 'edit';
}

async function connectCanvasAccount() {
  const button = document.getElementById('btnConnectCanvas');
  const statusText = document.getElementById('canvasConnectionStatus');
  if (!currentProjectId || currentProjectAccess !== 'edit') return;
  button.disabled = true;
  statusText.textContent = 'Checking Canvas token…';
  try {
    const result = await api(`/api/projects/${currentProjectId}/canvas/connect-token`, {
      method: 'POST',
      body: JSON.stringify({ canvas_url: document.getElementById('canvasInstanceUrl').value.trim(), access_token: document.getElementById('canvasAccessToken').value })
    });
    document.getElementById('canvasAccessToken').value = '';
    canvasStatus = { connected: true, canvas_url: result.canvas_url };
    statusText.textContent = `Connected to ${result.canvas_url}. The token is stored encrypted for your MyPlan account.`;
    await refreshCanvasConnection(true);
  } catch (error) {
    statusText.textContent = error.message;
    button.disabled = false;
  }
}

async function disconnectCanvasAccount() {
  if (!currentProjectId || currentProjectAccess !== 'edit') return;
  const button = document.getElementById('btnDisconnectCanvas');
  const statusText = document.getElementById('canvasConnectionStatus');
  button.disabled = true;
  try {
    await api(`/api/projects/${currentProjectId}/canvas/connection`, { method: 'DELETE' });
    canvasStatus = { connected: false, canvas_url: '' };
    canvasCourses = [];
    document.getElementById('canvasInstanceUrl').value = '';
    document.getElementById('canvasCourseSelect').innerHTML = '<option value="">Choose a course</option>';
    document.getElementById('canvasCourseControls').hidden = true;
    button.classList.add('hidden');
    statusText.textContent = 'Canvas token removed from MyPlan. Revoke it in Canvas separately if you want to invalidate it.';
  } catch (error) {
    statusText.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function loadCanvasCoursePreview() {
  const course = canvasCourses.find(item => item.id === document.getElementById('canvasCourseSelect').value);
  if (!course || currentProjectAccess !== 'edit') return;
  const button = document.getElementById('btnLoadCanvasCourse');
  const preview = document.getElementById('taskImportPreview');
  button.disabled = true;
  preview.textContent = 'Reading Canvas assignments and grades…';
  pendingImport = null;
  try {
    const groups = await api(`/api/projects/${currentProjectId}/canvas/courses/${encodeURIComponent(course.id)}/assignment-groups`);
    const backup = canvasCourseToBackup(course, groups, canvasStatus?.canvas_url || '');
    const syncMap = loadLearningSuiteSyncMap(backup.source.course_id, 'canvas');
    const mergePreview = previewLearningSuiteMatches(backup, folders, tasks, syncMap);
    pendingImport = { type: 'canvas', data: backup, count: backup.tasks.length, skipped: 0, mergePreview };
    document.getElementById('taskImportUpdateMatchesGroup').hidden = false;
    renderCanvasCoursePreview();
  } catch (error) {
    preview.textContent = `Could not load Canvas course: ${error.message}`;
  } finally {
    updateCanvasLoadButton();
  }
}

function renderCanvasCoursePreview() {
  if (pendingImport?.type !== 'canvas') return;
  const { data: backup, mergePreview } = pendingImport;
  const updateMatches = document.getElementById('taskImportUpdateMatches').checked;
  const updates = updateMatches ? mergePreview.updated : 0;
  const adds = updateMatches ? mergePreview.added : backup.tasks.length;
  const categories = backup.folders.filter(folder => folder.parent_id);
  const existingCategories = categories.filter(folder => mergePreview.matchedFolders.has(folder.id)).length;
  document.getElementById('taskImportPreview').textContent =
    `Canvas: ${pluralize(backup.tasks.length, 'assignment')} in ${pluralize(categories.length, 'assignment group')}. Ready to add ${pluralize(adds, 'task')} and update ${pluralize(updates, 'matching task')}; ${pluralize(categories.length - existingCategories, 'group folder')} will be added and ${pluralize(existingCategories, 'folder')} refreshed.`;
  document.getElementById('btnImportTasks').disabled = !backup.tasks.length || currentProjectAccess !== 'edit';
}

function clearGanttDropMarkers(clearDragging = true) {
  if (clearDragging) document.querySelectorAll('.gantt-sidebar-cell.dragging, .gantt-bar-item.dragging').forEach(el => el.classList.remove('dragging'));
  document.querySelectorAll('.gantt-sidebar-cell.drop-before, .gantt-sidebar-cell.drop-after, .gantt-row.drop-before, .gantt-row.drop-after')
    .forEach(el => el.classList.remove('drop-before', 'drop-after'));
}

function handleGanttDragStart(event) {
  const draggable = event.target.closest('.gantt-sidebar-cell[draggable="true"], .gantt-bar-item[draggable="true"]');
  if (!draggable || currentProjectAccess !== 'edit') {
    event.preventDefault();
    return;
  }
  draggable.classList.add('dragging');
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', draggable.dataset.taskId);
}

function handleGanttDragEnd() {
  clearGanttDropMarkers();
  ganttViewportDragPosition = null;
}

function handleGanttDragOver(event) {
  const target = event.target.closest('.gantt-sidebar-cell, .gantt-row, .gantt-bar-item');
  if (!target || currentProjectAccess !== 'edit') return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  clearGanttDropMarkers(false);
  const taskId = target.dataset.taskId || target.closest('[data-task-id]')?.dataset.taskId;
  const sidebarCell = target.classList.contains('gantt-sidebar-cell') ? target : document.querySelector(`.gantt-sidebar-cell[data-task-id="${CSS.escape(taskId || '')}"]`);
  const row = target.classList.contains('gantt-row') ? target : document.querySelector(`.gantt-row[data-task-id="${CSS.escape(taskId || '')}"]`);
  if (!taskId) return;
  const after = event.clientY >= target.getBoundingClientRect().top + target.offsetHeight / 2;
  [sidebarCell, row].filter(Boolean).forEach(el => el.classList.add(after ? 'drop-after' : 'drop-before'));
  ganttViewportDragPosition = { taskId, after };
}

let ganttViewportDragPosition = null;

function handleGanttDragLeave(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) clearGanttDropMarkers();
}

async function handleGanttDrop(event) {
  const draggedId = event.dataTransfer.getData('text/plain');
  const target = event.target.closest('.gantt-sidebar-cell, .gantt-row, .gantt-bar-item');
  const targetId = ganttViewportDragPosition?.taskId || target?.dataset.taskId;
  const after = ganttViewportDragPosition?.after ?? false;
  event.preventDefault();
  clearGanttDropMarkers();
  ganttViewportDragPosition = null;
  if (!draggedId || !targetId || draggedId === targetId || currentProjectAccess !== 'edit') return;

  const ordered = sortTasks(tasks, folders, listSortState, projectStatusOptions()).map(task => task.id);
  const fromIndex = ordered.indexOf(draggedId);
  const targetIndex = ordered.indexOf(targetId);
  if (fromIndex < 0 || targetIndex < 0) return;
  ordered.splice(fromIndex, 1);
  const insertAt = ordered.indexOf(targetId) + (after ? 1 : 0);
  ordered.splice(insertAt, 0, draggedId);
  try {
    lastGanttDropAt = Date.now();
    await persistTaskOrder(ordered);
  } catch (error) {
    alert(`Could not reorder Gantt tasks: ${error.message}`);
  }
}

function getGanttPreferenceKey() {
  return `myplan_gantt_preferences_${currentProjectId || 'none'}`;
}

function getGanttPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(getGanttPreferenceKey()) || '{}');
    return {
      dayWidth: Math.max(16, Math.min(160, Number(saved.dayWidth) || 40)),
      rowHeight: Math.max(1, Math.min(80, Number(saved.rowHeight) || 42)),
      sidebarWidth: Math.max(180, Math.min(600, Number(saved.sidebarWidth) || 250)),
      sidebarHidden: Boolean(saved.sidebarHidden),
      rangeStart: typeof saved.rangeStart === 'string' ? saved.rangeStart : '',
      rangeEnd: typeof saved.rangeEnd === 'string' ? saved.rangeEnd : '',
    };
  } catch {
    return { dayWidth: 40, rowHeight: 42, sidebarWidth: 250, sidebarHidden: false, rangeStart: '', rangeEnd: '' };
  }
}

function saveGanttPreferences(preferences) {
  localStorage.setItem(getGanttPreferenceKey(), JSON.stringify(preferences));
}

function toggleGanttSidebar() {
  const preferences = getGanttPreferences();
  preferences.sidebarHidden = !preferences.sidebarHidden;
  saveGanttPreferences(preferences);
  renderGanttView();
}

function applyGanttDateRange() {
  const rangeStart = document.getElementById('ganttRangeStart').value;
  const rangeEnd = document.getElementById('ganttRangeEnd').value;
  if (!rangeStart || !rangeEnd || rangeEnd < rangeStart) {
    alert('Choose a start date and an end date on or after the start date.');
    return;
  }
  if ((currentProject?.start_date && rangeStart < currentProject.start_date)
    || (currentProject?.end_date && rangeEnd > currentProject.end_date)) {
    alert('Choose dates within the project date range.');
    return;
  }
  const preferences = getGanttPreferences();
  preferences.rangeStart = rangeStart;
  preferences.rangeEnd = rangeEnd;
  saveGanttPreferences(preferences);
  renderGanttView();
}

function startGanttSidebarResize(event) {
  if (getGanttPreferences().sidebarHidden) return;
  event.preventDefault();
  const viewport = document.getElementById('ganttViewport');
  const sidebar = document.getElementById('ganttSidebarCol');
  const preferences = getGanttPreferences();
  const resize = moveEvent => {
    const width = Math.max(180, Math.min(600, moveEvent.clientX - viewport.getBoundingClientRect().left));
    sidebar.style.width = `${width}px`;
    preferences.sidebarWidth = width;
  };
  const finish = () => {
    window.removeEventListener('pointermove', resize);
    window.removeEventListener('pointerup', finish);
    saveGanttPreferences(preferences);
  };
  window.addEventListener('pointermove', resize);
  window.addEventListener('pointerup', finish, { once: true });
}

function handleGanttSidebarResizeKey(event) {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const preferences = getGanttPreferences();
  preferences.sidebarWidth = Math.max(180, Math.min(600, preferences.sidebarWidth + (event.key === 'ArrowRight' ? 16 : -16)));
  saveGanttPreferences(preferences);
  renderGanttView();
  document.getElementById('ganttResizeHandle').focus();
}

function handleListDragStart(event) {
  const row = event.target.closest('tr[data-task-id]');
  if (!row || !hasProjectEditAccess() || activeListEditor || event.target.closest('button, input, select, textarea, a')) {
    event.preventDefault();
    return;
  }
  row.classList.add('dragging');
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', row.dataset.taskId);
}

function handleListDragEnd() {
  lastListDropAt = Date.now();
  const tbody = document.getElementById('listTableBody');
  tbody.querySelectorAll('tr.dragging, tr.drop-before, tr.drop-after').forEach(row => row.classList.remove('dragging', 'drop-before', 'drop-after'));
}

function handleListDragOver(event) {
  const targetRow = event.target.closest('tr[data-task-id]');
  if (!targetRow || !hasProjectEditAccess() || activeListEditor) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('#listTableBody tr.drop-before, #listTableBody tr.drop-after').forEach(row => row.classList.remove('drop-before', 'drop-after'));
  if (targetRow.classList.contains('dragging')) return;
  const after = event.clientY >= targetRow.getBoundingClientRect().top + targetRow.offsetHeight / 2;
  targetRow.classList.add(after ? 'drop-after' : 'drop-before');
}

function handleListDragLeave(event) {
  const tbody = event.currentTarget;
  if (!tbody.contains(event.relatedTarget)) {
    tbody.querySelectorAll('tr.drop-before, tr.drop-after').forEach(row => row.classList.remove('drop-before', 'drop-after'));
  }
}

async function handleListDrop(event) {
  const targetRow = event.target.closest('tr[data-task-id]');
  if (!targetRow || !hasProjectEditAccess() || activeListEditor) return;
  event.preventDefault();
  const draggedId = event.dataTransfer.getData('text/plain');
  const targetId = targetRow.dataset.taskId;
  if (!draggedId || draggedId === targetId) return;

  const visibleIds = sortedTasks().map(task => task.id);
  const fromIndex = visibleIds.indexOf(draggedId);
  const targetIndex = visibleIds.indexOf(targetId);
  if (fromIndex < 0 || targetIndex < 0) return;
  visibleIds.splice(fromIndex, 1);
  const after = event.clientY >= targetRow.getBoundingClientRect().top + targetRow.offsetHeight / 2;
  visibleIds.splice(visibleIds.indexOf(targetId) + (after ? 1 : 0), 0, draggedId);

  // Keep hidden done tasks in their existing slots while reordering visible rows.
  const allSortedIds = sortTasks(tasks, folders, listSortState, projectStatusOptions()).map(task => task.id);
  const visibleSet = new Set(sortedTasks().map(task => task.id));
  let visibleIndex = 0;
  const completeOrder = allSortedIds.map(id => visibleSet.has(id) ? visibleIds[visibleIndex++] : id);
  lastListDropAt = Date.now();
  try {
    await persistTaskOrder(completeOrder);
  } catch (error) {
    alert(`Could not reorder list tasks: ${error.message}`);
  }
}

function handleFolderTreeAction(event) {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const taskRow = button.closest('.tree-task-row');
  if (taskRow && button.dataset.action === 'edit-task') {
    event.stopPropagation();
    const task = tasks.find(item => item.id === taskRow.dataset.taskId);
    if (task) openTaskModal(task);
    return;
  }
  const node = button.closest('.folder-node');
  const folder = folders.find(item => item.id === node?.dataset.folderId);
  if (!folder) return;
  event.stopPropagation();
  if (button.dataset.action === 'add-subfolder') openFolderModal(null, folder.id);
  else if (button.dataset.action === 'add-task') openTaskModal(null, folder.id);
  else if (button.dataset.action === 'edit-folder') openFolderModal(folder);
}

async function handleListAction(event) {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  event.stopPropagation();
  const taskId = button.closest('tr[data-task-id]')?.dataset.taskId;
  if (!taskId || !['open-task-details', 'save-list-edit'].includes(button.dataset.action)) return;
  if (button.dataset.action === 'save-list-edit') {
    const row = button.closest('tr[data-task-id]');
    const editor = activeListEditor;
    if (!editor || editor.taskId !== taskId) return;
    const customFieldId = editor.field.startsWith('custom:') ? editor.field.slice('custom:'.length) : '';
    const control = customFieldId
      ? [...(row?.querySelectorAll('[data-list-custom-field]') || [])].find(input => input.dataset.listCustomField === customFieldId)
      : row?.querySelector(`[data-list-field="${CSS.escape(editor.field)}"]`);
    if (control?.reportValidity()) await saveListFieldInline(taskId, control);
    return;
  }
  const task = tasks.find(item => item.id === taskId);
  if (task) {
    activeListEditor = null;
    openTaskModal(task);
  }
}

function handleListEditorOutsidePointerDown(event) {
  const editor = activeListEditor;
  if (!editor || (event.target instanceof Element && event.target.closest('.list-edit-control, [data-action="save-list-edit"]'))) return;

  // Wait until the click handler can switch to a newly clicked field before closing the previous draft.
  setTimeout(() => {
    if (activeListEditor !== editor) return;
    activeListEditor = null;
    if (currentView === 'list') renderListView();
  }, 0);
}

function handleListEditKeydown(event, taskId) {
  if (!activeListEditor || activeListEditor.taskId !== taskId || !event.target.matches('.list-edit-control')) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    activeListEditor = null;
    renderListView();
  } else if (event.key === 'Enter' && !(event.target.tagName === 'TEXTAREA' && event.shiftKey)) {
    event.preventDefault();
    saveListFieldInline(taskId, event.target);
  }
}

function handleListFieldClick(event) {
  if (!hasProjectEditAccess() || Date.now() - lastListDropAt < 350
    || event.target.closest('button, input, select, textarea, a, .list-edit-control')) return;
  const cell = event.target.closest('[data-list-edit-field]');
  const row = cell?.closest('tr[data-task-id]');
  const taskId = row?.dataset.taskId;
  if (!taskId) return;

  const field = cell.dataset.listEditField;
  activeListEditor = { taskId, field };
  renderListView();
  const editRow = document.querySelector(`#listTableBody tr[data-task-id="${CSS.escape(taskId)}"]`);
  const customFieldId = field.startsWith('custom:') ? field.slice('custom:'.length) : '';
  const control = customFieldId
    ? [...(editRow?.querySelectorAll('[data-list-custom-field]') || [])].find(input => input.dataset.listCustomField === customFieldId)
    : editRow?.querySelector(`[data-list-field="${CSS.escape(field)}"]`);
  control?.focus();
}

async function saveListFieldInline(taskId, control) {
  if (!hasProjectEditAccess() || !activeListEditor || activeListEditor.taskId !== taskId) return;
  const field = activeListEditor.field;
  const value = control.multiple
    ? [...control.selectedOptions].map(option => option.value).filter(Boolean)
    : control.value;
  const payload = field.startsWith('custom:')
    ? { field: 'custom_value', custom_field_id: field.slice('custom:'.length), value }
    : { field, value };
  try {
    await api(`/api/tasks/${encodeURIComponent(taskId)}/field`, { method: 'PATCH', body: JSON.stringify(payload) });
    activeListEditor = null;
    await loadTasks();
  } catch (error) {
    alert(`Could not save this field: ${error.message}`);
  }
}

function getTaskFolderColor(task) {
  const visited = new Set();
  let folder = folders.find(item => item.id === task.folder_id);
  while (folder && !visited.has(folder.id)) {
    visited.add(folder.id);
    if (typeof folder.color === 'string' && /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(folder.color)) {
      return folder.color;
    }
    folder = folders.find(item => item.id === folder.parent_id);
  }
  return '';
}

function applyTaskFolderColor(element, task) {
  const color = getTaskFolderColor(task);
  if (color) element.style.setProperty('--folder-color', color);
}

function readableTextColor(hexColor) {
  const value = String(hexColor || '').replace('#', '');
  const expanded = value.length === 3 ? value.split('').map(char => char + char).join('') : value;
  if (!/^[\da-f]{6}$/i.test(expanded)) return '#f1f7f5';
  const channels = [0, 2, 4].map(index => parseInt(expanded.slice(index, index + 2), 16) / 255)
    .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  return luminance > 0.42 ? '#06231c' : '#f1f7f5';
}

// ----------------- Strict API Helper -----------------
async function api(path, options = {}) {
  if (currentUser) {
    if (path === '/api/projects' && (options.method || 'GET').toUpperCase() === 'GET') {
      const [remote, local] = await Promise.all([fetch(path, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } }).then(async response => {
        if (response.status === 401) { showAuthGate(); throw new Error('Unauthenticated'); }
        if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error || `HTTP ${response.status}`); }
        return response.json();
      }), listLocalProjects(currentUser.id)]);
      return [...remote, ...local];
    }
    if (path === '/api/projects' && (options.method || 'GET').toUpperCase() === 'POST') {
      const payload = JSON.parse(options.body || '{}');
      if (payload.storage_mode === 'local') return createLocalProject(currentUser, payload);
    }
    const localResult = await localProjectApi(path, options, currentUser);
    if (localResult !== undefined) return localResult;
  }
  const headers = { 'Content-Type': 'application/json' };

  const res = await fetch(path, {
    ...options,
    headers: { ...headers, ...(options.headers || {}) }
  });

  if (res.status === 401) {
    // Session expired or unauthenticated -> Force Login Gate!
    showAuthGate();
    throw new Error('Unauthenticated');
  }

  if (!res.ok) {
    let errMessage = 'API Error';
    try {
      const errJson = await res.json();
      errMessage = errJson.error || JSON.stringify(errJson);
    } catch {
      errMessage = await res.text();
    }
    throw new Error(errMessage || `HTTP ${res.status}`);
  }
  return res.json();
}

// ----------------- Mandatory Initial Authentication -----------------
async function checkAuthAndBootstrap() {
  try {
    const res = await api('/api/auth/me');
    currentUser = res.user;
    hideAuthGate();
    userDisplayName.textContent = currentUser.name;
    userRoleSubtext.textContent = currentUser.systemRole === 'admin' ? '(System Admin)' : '';
    syncAccountControls();
    await loadProjects();
  } catch (err) {
    showAuthGate();
  }
}

function showAuthGate() {
  authGateOverlay.classList.remove('hidden');
  gateLoginError.classList.add('hidden');
  gateLoginError.textContent = '';
  document.getElementById('registerError').classList.add('hidden');
  setAuthMode('login');
}

function hideAuthGate() {
  authGateOverlay.classList.add('hidden');
}

async function handleGateLogin(e) {
  e.preventDefault();
  const username = document.getElementById('gateUsername').value.trim();
  const password = document.getElementById('gatePassword').value;
  await performLogin(username, password);
}

function setAuthMode(mode) {
  const registering = mode === 'register';
  gateLoginForm.classList.toggle('hidden', registering);
  document.getElementById('gateRegisterForm').classList.toggle('hidden', !registering);
  document.getElementById('authModeDescription').textContent = registering
    ? 'Create an account to start your own projects.'
    : 'Sign in with your account.';
  const toggle = document.getElementById('toggleAuthMode');
  toggle.textContent = registering ? 'Back to sign in' : 'Create an account';
  gateLoginError.classList.add('hidden');
  document.getElementById('registerError').classList.add('hidden');
}

function toggleAuthMode() {
  setAuthMode(gateLoginForm.classList.contains('hidden') ? 'login' : 'register');
}

async function handleRegister(event) {
  event.preventDefault();
  const error = document.getElementById('registerError');
  error.classList.add('hidden');
  const password = document.getElementById('registerPassword').value;
  if (password !== document.getElementById('registerPasswordConfirm').value) {
    error.textContent = 'The passwords do not match.';
    error.classList.remove('hidden');
    return;
  }
  try {
    const response = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: document.getElementById('registerName').value.trim(),
        username: document.getElementById('registerUsername').value.trim(),
        password
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not create account.');
    currentUser = result.user;
    userDisplayName.textContent = currentUser.name;
    userRoleSubtext.textContent = '';
    syncAccountControls();
    document.getElementById('gateRegisterForm').reset();
    hideAuthGate();
    await loadProjects();
  } catch (err) {
    error.textContent = err.message;
    error.classList.remove('hidden');
  }
}

function syncAccountControls() {
  document.getElementById('btnDeleteAccount').classList.toggle('hidden', !currentUser || currentUser.systemRole === 'admin');
}

async function performLogin(username, password) {
  gateLoginError.classList.add('hidden');
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });

    const responseText = await res.text();
    let data;
    try { data = responseText ? JSON.parse(responseText) : {}; }
    catch {
      const detail = responseText.trim().slice(0, 240);
      throw new Error(`Login service returned a non-JSON response (HTTP ${res.status}).${detail ? ` ${detail}` : ' Check the local Worker logs.'}`);
    }
    if (!res.ok) throw new Error(data.error || `Login failed (HTTP ${res.status}).`);
    currentUser = data.user;
    userDisplayName.textContent = currentUser.name;
    userRoleSubtext.textContent = currentUser.systemRole === 'admin' ? '(System Admin)' : '';
    syncAccountControls();

    hideAuthGate();
    gateLoginForm.reset();
    await loadProjects();
  } catch (err) {
    gateLoginError.textContent = err.message;
    gateLoginError.classList.remove('hidden');
  }
}

async function handleLogout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch (e) { }
  currentUser = null;
  syncAccountControls();
  currentProjectId = null;
  currentProject = null;
  projects = [];
  tasks = [];
  folders = [];
  showAuthGate();
}

function closeDeleteAccountModal() {
  document.getElementById('deleteAccountModal').classList.add('hidden');
}

async function handleDeleteOwnAccount(event) {
  event.preventDefault();
  const error = document.getElementById('deleteAccountError');
  error.classList.add('hidden');
  if (!confirm('Delete your account permanently? This cannot be undone.')) return;
  try {
    await api('/api/auth/account', {
      method: 'DELETE',
      body: JSON.stringify({ password: document.getElementById('deleteAccountPassword').value })
    });
    closeDeleteAccountModal();
    currentUser = null;
    currentProjectId = null;
    currentProject = null;
    projects = [];
    tasks = [];
    folders = [];
    syncAccountControls();
    showAuthGate();
  } catch (err) {
    error.textContent = err.message;
    error.classList.remove('hidden');
  }
}

// ----------------- Projects & Project-Dependent Permissions -----------------
async function loadProjects() {
  if (!currentUser) return;
  try {
    projects = await api('/api/projects');
    try {
      const preferences = await api('/api/user/preferences');
      if (preferences.project_order) localStorage.setItem(projectPreferenceKey('order'), preferences.project_order);
      if (preferences.default_project) localStorage.setItem(projectPreferenceKey('default'), preferences.default_project);
    } catch { /* Older deployments may not have applied the preferences migration yet. */ }
    renderSidebarProjects();
    updateProjectPermissionsButton();

    if (projects.length > 0) {
      if (!currentProjectId || !projects.find(p => p.id === currentProjectId)) {
        const savedDefault = localStorage.getItem(projectPreferenceKey('default'));
        await selectProject(projects.some(project => project.id === savedDefault) ? savedDefault : projects[0].id);
      } else {
        await selectProject(currentProjectId);
      }
    } else {
      currentProjectId = null;
      currentProject = null;
      currentProjectAccess = 'none';
      document.getElementById('btnExportLocalProject').hidden = true;
      updateProjectPermissionsButton();
      currentProjectTitle.textContent = 'No Projects Available';
      currentProjectDesc.textContent = 'No projects to show.';
      document.getElementById('restrictedMsg').textContent = currentUser.systemRole === 'admin'
        ? 'No projects are currently visible.'
        : 'No accessible projects.';
      tasks = [];
      folders = [];
      customFields = [];
      document.querySelectorAll('.edit-required').forEach(element => {
        if (element.id !== 'btnManageMembers') element.disabled = true;
      });
      document.getElementById('btnDataTransfer').disabled = true;
      document.querySelector('.view-switcher').style.display = 'none';
      folderView.classList.remove('active');
      boardView.classList.remove('active');
      listView.classList.remove('active');
      ganttView.classList.remove('active');
      timeView.classList.remove('active');
      restrictedView.classList.remove('hidden');
    }
  } catch (err) {
    console.error('Failed to load projects', err);
  }
}

async function loadProjectWorkspace(projectId = currentProjectId, selectionVersion = projectSelectionVersion, render = true) {
  // Fetch all project view data together to avoid serial requests during project switches.
  const [workspace, running] = await Promise.all([
    api(`/api/projects/${projectId}/workspace`),
    api(`/api/projects/${projectId}/time-entries/running-tasks`).catch(() => [])
  ]);
  if (projectId !== currentProjectId || selectionVersion !== projectSelectionVersion) return false;
  currentProject = { ...currentProject, ...workspace.project };
  currentProjectAccess = workspace.project.user_access_level || 'none';
  folders = workspace.folders || [];
  customFields = workspace.customFields || [];
  tasks = workspace.tasks || [];
  runningTaskTimers = running || [];
  taskActualsLoadedAt = Date.now();
  if (render) renderCurrentView();
  return true;
}

function liveTaskActualSeconds(task) {
  const base = Number(task.actual_seconds || 0);
  const hasActiveTimer = runningTaskTimers.some(timer => timer.task_id === task.id);
  return base + (hasActiveTimer ? Math.max(0, Date.now() - taskActualsLoadedAt) / 1000 : 0);
}

function refreshRunningTaskDisplays() {
  document.querySelectorAll('[data-live-task-actual]').forEach(element => {
    const task = tasks.find(item => item.id === element.dataset.liveTaskActual);
    if (task) element.textContent = formatElapsed(liveTaskActualSeconds(task) * 1000);
  });
  const taskId = document.getElementById('taskId')?.value;
  if (taskId) {
    const task = tasks.find(item => item.id === taskId);
    if (task) document.getElementById('taskActualTime').textContent = formatElapsed(liveTaskActualSeconds(task) * 1000);
  }
}

async function selectProject(id) {
  const selectionVersion = ++projectSelectionVersion;
  const projectChanged = currentProjectId !== id;
  if (projectChanged) setMobileChromeCollapsed(false);
  if (projectChanged) {
    selectedStatsFolderId = undefined;
    selectedTaskIds.clear();
    canvasStatus = null;
    canvasCourses = [];
    tasks = [];
    folders = [];
    customFields = [];
    timeEntries = [];
    timeEntryVisibleCount = 50;
    timeBusiness = { currency: 'USD', rates: [], expenses: [], billedTime: [] };
    timeBusinessMembers = [];
    timeBudgets = { project_budget: 0, folders: [] };
    timeSchedule = [];
    timeSheets = [];
    document.getElementById('scheduleList').textContent = 'Loading schedule…';
    runningTaskTimers = [];
    taskActualsLoadedAt = Date.now();
    ganttTimeDataLoaded = false;
  }
  currentProjectId = id;
  currentProject = projects.find(p => p.id === id);
  if (!currentProject) return;
  currentProjectAccess = currentProject.user_access_level || 'none';
  if (projectChanged) resetScheduleForm();
  loadListPreferences();

  if (projectChanged) renderCurrentView();

  // Load the project and its view data in one authorized workspace request.
  try {
    const loaded = await loadProjectWorkspace(id, selectionVersion, false);
    if (!loaded) return;
  } catch {
    if (selectionVersion !== projectSelectionVersion || currentProjectId !== id) return;
    currentProjectAccess = 'none';
  }
  if (selectionVersion !== projectSelectionVersion || currentProjectId !== id) return;

  currentProjectTitle.textContent = currentProject.name;
  currentProjectDesc.textContent = currentProject.description || 'No description provided';
  const localOnly = currentProject.local_only === true || String(id).startsWith('local-');
  document.getElementById('btnExportLocalProject').hidden = !localOnly;
  document.getElementById('btnManageMembers').hidden = localOnly;
  if (currentProjectAccess !== 'none' && !localOnly) loadNotificationGreeting(id, selectionVersion);
  else document.getElementById('notificationGreeting').hidden = true;

  // Update Access Badge
  projectAccessBadge.textContent = currentProjectAccess.toUpperCase();
  projectAccessBadge.className = 'badge';
  if (hasProjectEditAccess()) {
    projectAccessBadge.classList.add('badge-success');
  } else if (currentProjectAccess === 'view') {
    projectAccessBadge.classList.add('badge-medium');
  } else {
    projectAccessBadge.classList.add('badge-urgent');
  }

  // Enforce Project-Dependent Permissions in UI
  const canEdit = hasProjectEditAccess();
  const hasAccess = currentProjectAccess !== 'none';
  document.getElementById('btnDataTransfer').disabled = !hasAccess;
  updateProjectPermissionsButton();

  document.querySelectorAll('.edit-required').forEach(el => {
    if (el.id === 'btnManageMembers') {
      el.disabled = false;
      el.style.opacity = '1';
      el.style.pointerEvents = 'auto';
      return;
    }
    if (canEdit) {
      el.removeAttribute('disabled');
      el.style.opacity = '1';
      el.style.pointerEvents = 'auto';
    } else {
      el.setAttribute('disabled', 'true');
      el.style.opacity = '0.5';
      el.style.pointerEvents = 'none';
    }
  });

  if (!hasAccess) {
    restrictedView.classList.remove('hidden');
    folderView.classList.remove('active');
    boardView.classList.remove('active');
    listView.classList.remove('active');
    ganttView.classList.remove('active');
    document.querySelector('.view-switcher').style.display = 'none';
    return;
  } else {
    restrictedView.classList.add('hidden');
    document.querySelector('.view-switcher').style.display = 'flex';
  }

  // Set default view preference: personal override first, then project-wide default
  const userDefaultView = currentProject.user_default_view || currentProject.default_view;
  if (userDefaultView) {
    currentView = userDefaultView;
    document.querySelectorAll('.view-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.view === currentView);
    });
  }

  renderSidebarProjects();
  renderCurrentView();
}

async function loadNotificationGreeting(projectId, selectionVersion) {
  const banner = document.getElementById('notificationGreeting');
  banner.hidden = true;
  try {
    const status = await api('/api/notifications/status');
    if (selectionVersion !== projectSelectionVersion || projectId !== currentProjectId) return;
    const emailEnabled = status.email_enabled && (status.daily_digest_enabled || status.alert_due_soon || status.alert_overdue);
    const deviceReminders = 'Notification' in window && Notification.permission === 'granted'
      && localStorage.getItem('myplan_device_reminders_enabled') === 'true';
    const pushEnabled = status.push_enabled || deviceReminders;
    const failedCount = Number(status.failed_count || 0);
    if (emailEnabled || pushEnabled) {
      if (!failedCount) return;
      document.getElementById('notificationGreetingTitle').textContent = `${currentProject?.name || 'Project'} notifications need attention`;
      document.getElementById('notificationGreetingMessage').textContent = `${failedCount} email notification${failedCount === 1 ? '' : 's'} could not be delivered in the past 7 days. Check your notification settings.`;
    } else {
      document.getElementById('notificationGreetingTitle').textContent = `Welcome to ${currentProject?.name || 'your project'}`;
      document.getElementById('notificationGreetingMessage').textContent = failedCount
        ? `No notification methods are enabled, and ${failedCount} email notification${failedCount === 1 ? '' : 's'} could not be delivered in the past 7 days. Set up notifications to stay informed.`
        : 'No notification methods are enabled yet. Set up email or browser notifications to stay informed about project activity.';
    }
    banner.hidden = false;
  } catch {
    // Notification status is supplemental; keep project loading independent of this check.
  }
}

function updateProjectPermissionsButton() {
  const canManage = !currentProject?.local_only && (currentUser?.systemRole === 'admin'
    || projects.some(project => hasProjectEditAccess(project.user_access_level)));
  btnManageMembers.classList.toggle('hidden', !canManage);
}

async function loadFolders(projectId = currentProjectId, selectionVersion = projectSelectionVersion) {
  if (!projectId || currentProjectAccess === 'none') return;
  const result = await api(`/api/projects/${projectId}/folders`);
  if (projectId !== currentProjectId || selectionVersion !== projectSelectionVersion) return;
  folders = result;
}

async function loadCustomFields(projectId = currentProjectId, selectionVersion = projectSelectionVersion) {
  if (!projectId || currentProjectAccess === 'none') return;
  const result = await api(`/api/projects/${projectId}/fields`);
  if (projectId !== currentProjectId || selectionVersion !== projectSelectionVersion) return;
  customFields = result;
}

async function loadTasks(projectId = currentProjectId, selectionVersion = projectSelectionVersion) {
  if (!projectId || currentProjectAccess === 'none') return;
  const result = await api(`/api/projects/${projectId}/tasks`);
  if (projectId !== currentProjectId || selectionVersion !== projectSelectionVersion) return;
  tasks = result;
  lastTaskSyncAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
  renderCurrentView();
}

function renderSidebarProjects() {
  projectList.innerHTML = '';
  const orderKey = projectPreferenceKey('order');
  let savedOrder = [];
  try { savedOrder = JSON.parse(localStorage.getItem(orderKey) || '[]'); } catch { savedOrder = []; }
  const positions = new Map(savedOrder.map((id, index) => [id, index]));
  const orderedProjects = [...projects].sort((a, b) => (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity));
  const persistProjectOrder = ids => {
    localStorage.setItem(orderKey, JSON.stringify(ids));
    api('/api/user/preferences/project_order', { method: 'PUT', body: JSON.stringify({ value: JSON.stringify(ids) }) }).catch(() => {});
    renderSidebarProjects();
  };
  orderedProjects.forEach(p => {
    const li = document.createElement('li');
    li.className = `project-item ${p.id === currentProjectId ? 'active' : ''}`;
    li.draggable = true;
    li.dataset.projectId = p.id;
    li.addEventListener('dragstart', event => {
      event.dataTransfer.setData('text/plain', p.id);
      event.dataTransfer.effectAllowed = 'move';
      li.classList.add('dragging');
    });
    li.addEventListener('dragend', () => li.classList.remove('dragging'));
    li.addEventListener('dragover', event => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; });
    li.addEventListener('drop', event => {
      event.preventDefault();
      const draggedId = event.dataTransfer.getData('text/plain');
      const ids = [...projectList.querySelectorAll('[data-project-id]')].map(item => item.dataset.projectId);
      const from = ids.indexOf(draggedId), to = ids.indexOf(p.id);
      if (from < 0 || to < 0 || from === to) return;
      ids.splice(to, 0, ids.splice(from, 1)[0]);
      persistProjectOrder(ids);
    });
    li.innerHTML = `
      <div class="project-name-wrapper">
        <span class="project-indicator" style="background-color: ${p.color || '#38d8aa'}"></span>
        <span>${escapeHtml(p.name)}</span>
      </div>
      <span class="default-view-tag">${p.id === localStorage.getItem(projectPreferenceKey('default')) ? 'Default · ' : ''}${escapeHtml(p.default_view || 'folder')}</span>
    `;
    li.addEventListener('click', () => selectProject(p.id));
    projectList.appendChild(li);
  });
}

function projectPreferenceKey(name) {
  return `myplan_project_${name}_${currentUser?.id || 'guest'}`;
}

function renderCurrentView() {
  if (currentView === 'time' && !timeDisplayRefresh) timeDisplayRefresh = setInterval(() => { if (currentView === 'time') renderTimeEntries(); }, 1000);
  else if (currentView !== 'time' && timeDisplayRefresh) { clearInterval(timeDisplayRefresh); timeDisplayRefresh = null; }
  if (currentView === 'gantt' && !ganttNowRefresh) ganttNowRefresh = setInterval(() => { if (currentView === 'gantt') renderGanttView(); }, 60000);
  else if (currentView !== 'gantt' && ganttNowRefresh) { clearInterval(ganttNowRefresh); ganttNowRefresh = null; }
  if (currentProjectAccess === 'none') return;
  const hasGrades = hasGradedCategories();
  document.getElementById('folderViewTabLabel').textContent = hasGrades ? 'Folders & Grades' : 'Folders';
  const statusOptions = projectStatusOptions();
  document.querySelector('#boardView [data-status="todo"] .column-title').textContent = statusOptions.todo[0];
  document.querySelector('#boardView [data-status="in_progress"] .column-title').textContent = statusOptions.in_progress[0];
  document.querySelector('#boardView [data-status="done"] .column-title').textContent = statusOptions.done[0];
  document.querySelector('.grade-cards-grid').classList.toggle('completion-only', !hasGrades);
  document.querySelectorAll('.grade-info-card').forEach(element => element.classList.toggle('hidden', !hasGrades));
  if (currentView !== 'folder') {
    if (hasGrades) calculateFolderTreeGrades();
    else currentDroppedGradeTaskIds = new Set();
  }

  folderView.classList.remove('active');
  boardView.classList.remove('active');
  listView.classList.remove('active');
  ganttView.classList.remove('active');
  timeView.classList.remove('active');

  if (currentView === 'folder') {
    folderView.classList.add('active');
    renderFolderView();
  } else if (currentView === 'board') {
    boardView.classList.add('active');
    renderBoardView();
  } else if (currentView === 'list') {
    listView.classList.add('active');
    renderListView();
  } else if (currentView === 'gantt') {
    ganttView.classList.add('active');
    renderGanttView();
  } else if (currentView === 'time') {
    timeView.classList.add('active');
    renderBilling();
    if (!timeDisplayRefresh) timeDisplayRefresh = setInterval(() => { if (currentView === 'time') renderTimeEntries(); }, 1000);
    if (timeLoadedProjectId === currentProjectId && ganttTimeDataLoaded) {
      renderTimeEntries();
      if (Date.now() - lastBackgroundSyncAt > 60000) syncProjectDeltas();
    } else {
      loadTimeEntries();
    }
  }
}

function toLocalDateTimeInput(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

async function loadTimeEntries(forceFull = false) {
  const version = ++timeEntryLoadVersion;
  try {
    const useDelta = !forceFull && timeLoadedProjectId === currentProjectId && lastTimeSyncAt;
    const url = useDelta
      ? `/api/projects/${encodeURIComponent(currentProjectId)}/time-entries?since=${encodeURIComponent(lastTimeSyncAt)}`
      : `/api/projects/${encodeURIComponent(currentProjectId)}/time-entries`;
    const entries = await api(url);
    if (version !== timeEntryLoadVersion || currentView !== 'time') return;
    if (useDelta) {
      if (entries.length > 0) {
        const byId = new Map(timeEntries.map(e => [e.id, e]));
        entries.forEach(e => byId.set(e.id, e));
        timeEntries = [...byId.values()].sort((a, b) => (b.started_at || '').localeCompare(a.started_at || ''));
      }
    } else {
      timeEntries = entries;
      timeLoadedProjectId = currentProjectId;
      loadTimeBusinessData();
      loadSchedule();
    }
    lastTimeSyncAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
    ganttTimeDataLoaded = true;
    renderTimeEntries();
  } catch (error) { document.getElementById('timeSummary').textContent = `Could not load time entries: ${error.message}`; }
}

async function syncProjectDeltas() {
  if (!currentProjectId || currentProjectAccess === 'none') return;
  const now = Date.now();
  if (now - lastBackgroundSyncAt < 30000) return;
  lastBackgroundSyncAt = now;
  try {
    if (lastTaskSyncAt) {
      const changedTasks = await api(`/api/projects/${encodeURIComponent(currentProjectId)}/tasks?since=${encodeURIComponent(lastTaskSyncAt)}`);
      lastTaskSyncAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
      if (Array.isArray(changedTasks) && changedTasks.length > 0) {
        const byId = new Map(tasks.map(t => [t.id, t]));
        changedTasks.forEach(t => byId.set(t.id, t));
        tasks = [...byId.values()];
        renderCurrentView();
      }
    }
    if (currentView === 'time' && timeLoadedProjectId === currentProjectId && lastTimeSyncAt) {
      await loadTimeEntries();
    }
  } catch { /* ignore background sync errors */ }
}

setInterval(() => {
  if (!document.hidden && currentProjectId) syncProjectDeltas();
}, 90000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && currentProjectId) syncProjectDeltas();
});

function renderTimeEntries() {
  const from = document.getElementById('timeFrom').value;
  const to = document.getElementById('timeTo').value;
  const userFilter = document.getElementById('timeUserFilter');
  const taskFilter = document.getElementById('timeTaskFilter');
  const people = [...new Map(timeEntries.map(entry => [entry.user_id, entry.user_name])).entries()];
  const selectedUser = userFilter.value;
  userFilter.innerHTML = '<option value="">All people</option>' + people.map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join('');
  userFilter.value = selectedUser;
  const selectedTask = taskFilter.value;
  taskFilter.innerHTML = '<option value="">All tasks</option>' + sortedTasks().map(task => {
    const path = task.folder_id ? getFolderPath(task.folder_id, folders) : 'Unfiled';
    return `<option value="${escapeHtml(task.id)}">${escapeHtml(path)} / ${escapeHtml(task.title)}</option>`;
  }).join('');
  taskFilter.value = selectedTask;
  const tagFilter = document.getElementById('timeTagFilter').value.trim().toLocaleLowerCase();
  const filtered = timeEntries.filter(entry => {
    const day = entry.started_at.slice(0, 10);
    return (!from || day >= from) && (!to || day <= to) && (!selectedUser || entry.user_id === selectedUser)
      && (!selectedTask || entry.task_id === selectedTask) && (!tagFilter || entry.tags?.toLocaleLowerCase().includes(tagFilter));
  });
  const total = filtered.reduce((sum, entry) => sum + Math.max(0, (entry.ended_at ? Date.parse(entry.ended_at) : Date.now()) - Date.parse(entry.started_at)), 0);
  const hours = (total / 3600000).toFixed(2);
  document.getElementById('timeSummary').textContent = `${hours} hours across ${filtered.length} entries`;
  const visibleEntries = filtered.slice(0, timeEntryVisibleCount);
  document.getElementById('timeEntryPaginationStatus').textContent = `Showing ${visibleEntries.length} of ${filtered.length} entries`;
  const loadMoreEntries = document.getElementById('timeEntryLoadMore');
  loadMoreEntries.hidden = visibleEntries.length >= filtered.length;
  loadMoreEntries.disabled = visibleEntries.length >= filtered.length;
  document.getElementById('timeStartStop').textContent = timeEntries.some(entry => !entry.ended_at && entry.user_id === currentUser?.id) ? 'Stop timer' : 'Start timer';
  const canEditTimes = hasProjectEditAccess();
  ['timeStartStop', 'timeAddEntry', 'timeExport', 'timePdfExport', 'pomodoroStart', 'timeImportFile'].forEach(id => { document.getElementById(id).disabled = !canEditTimes; });
  const renderEntryRow = entry => {
    const elapsed = Math.max(0, (entry.ended_at ? Date.parse(entry.ended_at) : Date.now()) - Date.parse(entry.started_at));
    const duration = formatElapsed(elapsed);
    const started = new Date(entry.started_at);
    const subject = entry.task_title || entry.folder_name || 'Unassigned';
    const actions = hasProjectEditAccess() ? `<button class="btn-secondary" data-time-action="edit" data-id="${escapeHtml(entry.id)}">Edit</button> <button class="btn-secondary" data-time-action="delete" data-id="${escapeHtml(entry.id)}">Delete</button>` : '';
    return `<tr data-time-entry-id="${escapeHtml(entry.id)}"><td>${escapeHtml(started.toLocaleDateString())}</td><td>${escapeHtml(entry.user_name)}</td><td title="Created by ${escapeHtml(entry.created_by_name || 'deleted user')}; last edited by ${escapeHtml(entry.edited_by_name || 'deleted user')}">${escapeHtml(entry.title || 'Untitled')}${entry.tags ? `<small>Tags: ${escapeHtml(entry.tags)}</small>` : ''}${entry.notes ? `<small>${escapeHtml(entry.notes)}</small>` : ''}</td><td>${escapeHtml(subject)}</td><td><span class="time-entry-duration" data-duration-id="${escapeHtml(entry.id)}">${duration}${entry.ended_at ? '' : ' · running'}</span></td><td>${entry.billable === 0 ? 'Non-billable' : 'Billable'}</td><td>${actions}</td></tr>`;
  };
  const groupBy = document.getElementById('timeGroupBy').value;
  if (!groupBy) document.getElementById('timeEntriesBody').innerHTML = visibleEntries.map(renderEntryRow).join('');
  else {
    const getGroup = entry => groupBy === 'task' ? (entry.task_title || 'No task')
      : groupBy === 'folder' ? (entry.folder_name || 'Unfiled') : entry.user_name;
    const groups = new Map();
    visibleEntries.forEach(entry => { const key = getGroup(entry); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(entry); });
    document.getElementById('timeEntriesBody').innerHTML = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([label, entries]) => `<tr class="time-group-row"><th colspan="7">${escapeHtml(label)} · ${pluralize(entries.length, 'entry')}</th></tr>${entries.map(renderEntryRow).join('')}`).join('');
  }
  const entryById = new Map(timeEntries.map(entry => [entry.id, entry]));
  document.querySelectorAll('#timeEntriesBody tr[data-time-entry-id]').forEach(row => {
    const entry = entryById.get(row.dataset.timeEntryId);
    row.style.setProperty('--folder-color', entry?.folder_color || '#64748b');
  });
  renderTimeDashboard(filtered);
  renderTimeCalendar();
}

function entryDurationMs(entry) {
  return Math.max(0, (entry.ended_at ? Date.parse(entry.ended_at) : Date.now()) - Date.parse(entry.started_at));
}

function formatElapsed(milliseconds) {
  const totalSeconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds % 3600 / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function renderTimeDashboard(entries) {
  const total = entries.reduce((sum, entry) => sum + entryDurationMs(entry), 0);
  const people = new Map();
  entries.forEach(entry => people.set(entry.user_id, (people.get(entry.user_id) || 0) + entryDurationMs(entry)));
  const days = new Set(entries.map(entry => entry.started_at.slice(0, 10))).size;
  const cards = [
    ['Tracked hours', (total / 3600000).toFixed(1)],
    ['People with entries', String(people.size)],
    ['Average hours per person', people.size ? (total / people.size / 3600000).toFixed(1) : '0.0'],
    ['Days with entries', String(days)]
  ];
  document.getElementById('timeDashboardCards').innerHTML = cards.map(([label, value]) => `<article class="time-dashboard-card"><span>${label}</span><strong>${value}</strong></article>`).join('');
  document.getElementById('timePeopleSummary').innerHTML = [...people.entries()].map(([id, ms]) => {
    const name = entries.find(entry => entry.user_id === id)?.user_name || 'Unknown';
    return `<span class="badge">${escapeHtml(name)} · ${(ms / 3600000).toFixed(1)} h</span>`;
  }).join(' ');
  const weekly = new Map(), directFolderTime = new Map(), folderOnlyTime = new Map(), directTaskTime = new Map();
  const folderById = new Map(folders.map(folder => [folder.id, folder]));
  const taskById = new Map(tasks.map(task => [task.id, task]));
  entries.forEach(entry => {
    const date = new Date(`${entry.started_at.slice(0, 10)}T12:00:00`);
    date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
    const week = date.toISOString().slice(0, 10);
    weekly.set(week, (weekly.get(week) || 0) + entryDurationMs(entry));
    const task = taskById.get(entry.task_id);
    const folderId = entry.resolved_folder_id || entry.folder_id || task?.folder_id || null;
    const duration = entryDurationMs(entry);
    if (folderId && folderById.has(folderId)) {
      directFolderTime.set(folderId, (directFolderTime.get(folderId) || 0) + duration);
      if (task) {
        if (!directTaskTime.has(folderId)) directTaskTime.set(folderId, new Map());
        const taskTimes = directTaskTime.get(folderId);
        taskTimes.set(task.id, (taskTimes.get(task.id) || 0) + duration);
      } else folderOnlyTime.set(folderId, (folderOnlyTime.get(folderId) || 0) + duration);
    } else {
      directFolderTime.set('__unfiled__', (directFolderTime.get('__unfiled__') || 0) + duration);
    }
  });
  document.getElementById('timeWeeklySummary').innerHTML = [...weekly.entries()].sort(([a], [b]) => b.localeCompare(a))
    .map(([week, ms]) => `<div>${escapeHtml(week)}: ${(ms / 3600000).toFixed(1)} h</div>`).join('') || 'No tracked time';
  const folderTotals = new Map();
  for (const [folderId, ms] of directFolderTime) {
    if (folderId === '__unfiled__') { folderTotals.set(folderId, ms); continue; }
    let folder = folderById.get(folderId), seen = new Set();
    while (folder && !seen.has(folder.id)) {
      seen.add(folder.id);
      folderTotals.set(folder.id, (folderTotals.get(folder.id) || 0) + ms);
      folder = folder.parent_id ? folderById.get(folder.parent_id) : null;
    }
  }
  const topLevel = folders.filter(folder => !folder.parent_id && folderTotals.has(folder.id))
    .map(folder => ({ id: folder.id, label: folder.name, ms: folderTotals.get(folder.id), color: getFolderDisplayColor(folder) }))
    .sort((a, b) => b.ms - a.ms);
  if (folderTotals.has('__unfiled__')) topLevel.push({ id: '__unfiled__', label: 'Unfiled', ms: folderTotals.get('__unfiled__'), color: '#64748b' });

  const hours = ms => `${(ms / 3600000).toFixed(1)} h`;
  const renderFolderTree = (folder, depth = 0) => {
    const direct = directFolderTime.get(folder.id) || 0;
    const children = folders.filter(item => item.parent_id === folder.id && folderTotals.has(item.id));
    const taskLines = [...(directTaskTime.get(folder.id) || new Map()).entries()].map(([taskId, ms]) => {
      const task = taskById.get(taskId);
      return `<div class="time-folder-task" style="--folder-depth:${depth + 1}">${escapeHtml(task?.title || 'Deleted task')}: ${hours(ms)}</div>`;
    }).join('');
    const folderOpen = localStorage.getItem(`myplan_time_folder_summary_${currentProjectId}_${folder.id}`) !== 'false';
    return `<details class="time-folder-detail" data-time-folder-summary="${escapeHtml(folder.id)}" style="--folder-depth:${depth}" ${folderOpen ? 'open' : ''}><summary><i class="time-legend-swatch" style="background:${escapeHtml(getFolderDisplayColor(folder))}"></i>${escapeHtml(folder.name)}: ${hours(folderTotals.get(folder.id))}</summary>${taskLines}${children.map(child => renderFolderTree(child, depth + 1)).join('')}</details>`;
  };
  document.getElementById('timeFolderSummary').innerHTML = topLevel.length
    ? topLevel.map(item => item.id === '__unfiled__'
      ? `<div class="time-folder-total"><i class="time-legend-swatch" style="background:${item.color}"></i>Unfiled: ${hours(item.ms)}</div>`
      : renderFolderTree(folderById.get(item.id))).join('')
    : 'No tracked time';
  document.querySelectorAll('#timeFolderSummary details[data-time-folder-summary]').forEach(details => {
    details.addEventListener('toggle', () => {
      localStorage.setItem(`myplan_time_folder_summary_${currentProjectId}_${details.dataset.timeFolderSummary}`, String(details.open));
    });
  });

  const pieSlices = [];
  const addFolderSlices = (folder, rootColor, rootId, depth = 0) => {
    const path = getFolderPath(folder.id, folders);
    const tint = depth === 0 ? rootColor : `color-mix(in srgb, ${rootColor} ${Math.max(40, 88 - depth * 12)}%, white)`;
    const folderMs = folderOnlyTime.get(folder.id) || 0;
    if (folderMs > 0) pieSlices.push({ id: `folder:${folder.id}:time`, rootId, label: `${path} · Folder time`, calloutLabel: folder.name, ms: folderMs, color: tint });
    const tasksHere = [...(directTaskTime.get(folder.id) || new Map()).entries()].sort((a, b) => b[1] - a[1]);
    tasksHere.forEach(([taskId, ms]) => {
      const task = taskById.get(taskId);
      const taskTitle = task?.title || 'Deleted task';
      pieSlices.push({ id: `task:${taskId}`, rootId, label: `${path}/${taskTitle}`, calloutLabel: `${path}/${taskTitle}`, ms, color: `color-mix(in srgb, ${rootColor} ${Math.max(35, 78 - depth * 8)}%, white)` });
    });
    const children = folders.filter(child => child.parent_id === folder.id && folderTotals.has(child.id))
      .sort((a, b) => (folderTotals.get(b.id) || 0) - (folderTotals.get(a.id) || 0));
    children.forEach(child => addFolderSlices(child, rootColor, rootId, depth + 1));
  };
  topLevel.forEach(item => {
    if (item.id === '__unfiled__') pieSlices.push({ ...item, rootId: item.id, label: 'Unfiled' });
    else {
      const folder = folderById.get(item.id);
      if (folder) addFolderSlices(folder, item.color, item.id);
    }
  });
  const pieTotal = pieSlices.reduce((sum, item) => sum + item.ms, 0);
  const centerX = 300, radius = 130;
  let angle = -Math.PI / 2;
  const chartSlices = pieSlices.map(item => {
    const slice = pieTotal ? item.ms / pieTotal * Math.PI * 2 : 0;
    const result = { ...item, startAngle: angle, endAngle: angle + slice, slice, percent: pieTotal ? item.ms / pieTotal * 100 : 0 };
    angle += slice;
    return result;
  });
  const visibleCallouts = chartSlices.filter(item => timePieCalloutsVisible.has(item.rootId)).map(item => ({ ...item, side: Math.cos(item.startAngle + item.slice / 2) >= 0 ? 'right' : 'left', anchorY: 0 }));
  const rightCallouts = visibleCallouts.filter(item => item.side === 'right');
  const leftCallouts = visibleCallouts.filter(item => item.side === 'left');
  const chartHeight = Math.max(360, Math.max(rightCallouts.length, leftCallouts.length) * 20 + 36);
  const centerY = chartHeight / 2;
  const layoutSide = items => items.sort((a, b) => Math.sin(a.startAngle + a.slice / 2) - Math.sin(b.startAngle + b.slice / 2))
    .forEach((item, index, ordered) => { item.labelY = 18 + (index + 0.5) * (chartHeight - 36) / ordered.length; });
  layoutSide(leftCallouts);
  layoutSide(rightCallouts);
  const calloutsBySlice = new Map(visibleCallouts.map(item => [item.id, item]));
  // Tiny slices do not have enough room for readable text. Roll their share into
  // the largest labeled slice from the same top-level folder so in-slice labels
  // still account for every minute represented by the complete pie.
  const inSlicePercentById = new Map();
  const slicesByRoot = new Map();
  chartSlices.forEach(item => {
    if (!slicesByRoot.has(item.rootId)) slicesByRoot.set(item.rootId, []);
    slicesByRoot.get(item.rootId).push(item);
  });
  slicesByRoot.forEach(group => {
    const visible = group.filter(item => item.percent >= 2.5);
    const recipients = visible.length ? visible : [group.reduce((largest, item) => item.ms > largest.ms ? item : largest)];
    recipients.forEach(item => inSlicePercentById.set(item.id, item.percent));
    const suppressedPercent = group.filter(item => item.percent < 2.5).reduce((sum, item) => sum + item.percent, 0);
    if (suppressedPercent > 0 && recipients.length) {
      const largestRecipient = recipients.reduce((largest, item) => item.ms > largest.ms ? item : largest);
      inSlicePercentById.set(largestRecipient.id, (inSlicePercentById.get(largestRecipient.id) || 0) + suppressedPercent);
    }
  });
  const svgParts = [];
  chartSlices.forEach(item => {
    const slice = item.slice;
    if (!slice) return;
    const startAngle = item.startAngle, endAngle = item.endAngle, percent = item.percent;
    const x1 = centerX + radius * Math.cos(startAngle), y1 = centerY + radius * Math.sin(startAngle);
    const x2 = centerX + radius * Math.cos(endAngle), y2 = centerY + radius * Math.sin(endAngle);
    const largeArc = slice > Math.PI ? 1 : 0;
    const label = `${item.label}: ${hours(item.ms)} (${percent.toFixed(1)}%)`;
    const sector = chartSlices.length === 1
      ? `<circle cx="${centerX}" cy="${centerY}" r="${radius}" fill="${escapeHtml(item.color)}" stroke="#111" stroke-width="2"/>`
      : `<path d="M ${centerX} ${centerY} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${escapeHtml(item.color)}" stroke="#111" stroke-width="2" stroke-linejoin="round"/>`;
    svgParts.push(`<g role="img" aria-label="${escapeHtml(label)}"><title>${escapeHtml(label)}</title>${sector}</g>`);
    const inSlicePercent = inSlicePercentById.get(item.id);
    if (inSlicePercent !== undefined) {
      const mid = startAngle + slice / 2, labelRadius = radius * 0.64;
      const labelX = centerX + Math.cos(mid) * labelRadius, labelY = centerY + Math.sin(mid) * labelRadius;
      svgParts.push(`<text class="time-pie-slice-percent" x="${labelX.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" dominant-baseline="middle">${inSlicePercent.toFixed(1)}%</text>`);
    }
    const callout = calloutsBySlice.get(item.id);
    if (callout) {
      const mid = startAngle + slice / 2, cos = Math.cos(mid), sin = Math.sin(mid);
      const startX = centerX + cos * radius, startY = centerY + sin * radius;
      const elbowX = centerX + cos * (radius + 16), elbowY = centerY + sin * (radius + 16);
      const endX = callout.side === 'right' ? centerX + radius + 28 : centerX - radius - 28;
      const textX = callout.side === 'right' ? endX + 5 : endX - 5;
      const baseLabel = item.calloutLabel || item.label;
      const shortLabel = baseLabel.length > 17
        ? (item.id.startsWith('task:') ? `…${baseLabel.slice(-14)}` : `${baseLabel.slice(0, 16)}…`)
        : baseLabel;
      svgParts.push(`<path class="time-pie-callout-line" d="M ${startX.toFixed(1)} ${startY.toFixed(1)} L ${elbowX.toFixed(1)} ${elbowY.toFixed(1)} L ${endX} ${callout.labelY.toFixed(1)}" stroke="${escapeHtml(item.color)}"/><text class="time-pie-callout-label" x="${textX}" y="${callout.labelY.toFixed(1)}" text-anchor="${callout.side === 'right' ? 'start' : 'end'}" dominant-baseline="middle"><title>${escapeHtml(item.label)}</title>${escapeHtml(shortLabel)} ${percent.toFixed(1)}%</text>`);
    }
  });
  const pie = document.getElementById('timePieChart');
  pie.innerHTML = pieTotal
    ? `<svg viewBox="0 0 600 ${chartHeight}" role="img" aria-label="Time distribution by folder, subfolder, and task">${svgParts.join('')}</svg>`
    : '<span class="time-pie-empty">No tracked time</span>';
  document.getElementById('timePieLegend').innerHTML = topLevel.map(item => {
    const percent = pieTotal ? item.ms / pieTotal * 100 : 0;
    return `<label class="time-pie-key"><i class="time-legend-swatch" style="background:${escapeHtml(item.color)}"></i><span>${escapeHtml(item.label)} ${hours(item.ms)} (${percent.toFixed(1)}%)</span><input type="checkbox" data-pie-callout="${escapeHtml(item.id)}" aria-label="Call out ${escapeHtml(item.label)} slices" ${timePieCalloutsVisible.has(item.id) ? 'checked' : ''}></label>`;
  }).join('');
}

function isDateWithinProjectBounds(dateValue) {
  const dateKey = typeof dateValue === 'string' ? dateValue : localDateString(dateValue);
  return (!currentProject?.start_date || dateKey >= currentProject.start_date)
    && (!currentProject?.end_date || dateKey <= currentProject.end_date);
}

function getScheduledAssignmentsForCalendarDay(date) {
  if (!document.getElementById('timeShowScheduledAssignments').checked) return [];
  const dayStart = new Date(date); dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart); dayEnd.setDate(dayEnd.getDate() + 1);
  return timeSchedule.filter(item => !item.completed_at && new Date(item.starts_at) < dayEnd && new Date(item.ends_at) > dayStart);
}

function shiftTimeCalendar(delta) {
  const input = document.getElementById('timeCalendarDate');
  const date = new Date(`${input.value || localDateString(new Date())}T12:00:00`);
  const mode = document.getElementById('timeCalendarMode').value;
  if (mode === 'month') {
    const dayOfMonth = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + delta);
    date.setDate(Math.min(dayOfMonth, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()));
  }
  else date.setDate(date.getDate() + delta * (mode === 'week' ? 7 : 1));
  if (mode === 'month') {
    const monthStart = new Date(date.getFullYear(), date.getMonth(), 1);
    const monthEnd = new Date(date.getFullYear(), date.getMonth() + 1, 0);
    if ((currentProject?.start_date && localDateString(monthEnd) < currentProject.start_date)
      || (currentProject?.end_date && localDateString(monthStart) > currentProject.end_date)) return;
    if (currentProject?.start_date && localDateString(date) < currentProject.start_date) date.setTime(new Date(`${currentProject.start_date}T12:00:00`).getTime());
    if (currentProject?.end_date && localDateString(date) > currentProject.end_date) date.setTime(new Date(`${currentProject.end_date}T12:00:00`).getTime());
  } else if (!isDateWithinProjectBounds(date)) return;
  input.value = localDateString(date);
  renderTimeCalendar();
}

function renderTimeCalendar() {
  const grid = document.getElementById('timeCalendarGrid');
  if (!grid) return;
  const input = document.getElementById('timeCalendarDate');
  if (!input.value) input.value = localDateString(new Date());
  input.min = currentProject?.start_date || '';
  input.max = currentProject?.end_date || '';
  if (!isDateWithinProjectBounds(input.value)) input.value = input.value < (currentProject?.start_date || '')
    ? currentProject.start_date : currentProject.end_date;
  const selected = new Date(`${input.value}T12:00:00`), mode = document.getElementById('timeCalendarMode').value;
  const hideNonWorking = document.getElementById('timeHideNonWorking').checked;
  let nonWorkingDays = currentProject?.non_working_days || currentProject?.non_working_days_json || [0, 6];
  if (typeof nonWorkingDays === 'string') { try { nonWorkingDays = JSON.parse(nonWorkingDays); } catch { nonWorkingDays = [0, 6]; } }
  const nonWorking = new Set(Array.isArray(nonWorkingDays) ? nonWorkingDays.map(Number) : [0, 6]);
  const holidays = new Set(parseJsonArray(currentProject?.holidays_json, []));
  const todayKey = localDateString(new Date());
  const start = new Date(selected);
  if (mode === 'week') start.setDate(start.getDate() - start.getDay());
  if (mode === 'month') { start.setDate(1); start.setDate(start.getDate() - start.getDay()); }
  const count = mode === 'month' ? 42 : mode === 'week' ? 7 : 1;
  const days = Array.from({ length: count }, (_, index) => { const date = new Date(start); date.setDate(date.getDate() + index); return date; });
  const previousDate = new Date(selected), nextDate = new Date(selected);
  if (mode === 'month') {
    const dayOfMonth = selected.getDate();
    previousDate.setDate(1); previousDate.setMonth(previousDate.getMonth() - 1);
    previousDate.setDate(Math.min(dayOfMonth, new Date(previousDate.getFullYear(), previousDate.getMonth() + 1, 0).getDate()));
    nextDate.setDate(1); nextDate.setMonth(nextDate.getMonth() + 1);
    nextDate.setDate(Math.min(dayOfMonth, new Date(nextDate.getFullYear(), nextDate.getMonth() + 1, 0).getDate()));
  } else {
    previousDate.setDate(previousDate.getDate() - (mode === 'week' ? 7 : 1));
    nextDate.setDate(nextDate.getDate() + (mode === 'week' ? 7 : 1));
  }
  const previousAllowed = mode === 'month'
    ? (!currentProject?.start_date || localDateString(new Date(previousDate.getFullYear(), previousDate.getMonth() + 1, 0)) >= currentProject.start_date)
    : isDateWithinProjectBounds(previousDate);
  const nextAllowed = mode === 'month'
    ? (!currentProject?.end_date || localDateString(new Date(nextDate.getFullYear(), nextDate.getMonth(), 1)) <= currentProject.end_date)
    : isDateWithinProjectBounds(nextDate);
  document.getElementById('timeCalendarPrev').disabled = !previousAllowed;
  document.getElementById('timeCalendarNext').disabled = !nextAllowed;
  document.getElementById('timeCalendarToday').disabled = !isDateWithinProjectBounds(new Date());
  const startLabel = days[0], endLabel = days.at(-1);
  document.getElementById('timeCalendarRange').textContent = mode === 'day'
    ? selected.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    : `${startLabel.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} - ${endLabel.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;
  const dayKey = date => localDateString(date);
  const isHoliday = date => holidays.has(dayKey(date));
  const isNonWorking = date => nonWorking.has(date.getDay());
  const isInBounds = date => isDateWithinProjectBounds(date);
  const isHiddenDay = date => !isInBounds(date) || (hideNonWorking && (isNonWorking(date) || isHoliday(date)));
  const dayEntries = date => {
    const dayStart = new Date(date); dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart); dayEnd.setDate(dayEnd.getDate() + 1);
    return timeEntries.filter(entry => new Date(entry.started_at) < dayEnd && new Date(entry.ended_at || Date.now()) > dayStart);
  };
  const tasksByDay = new Map();
  if (document.getElementById('timeShowTaskSchedule').checked) sortedTasks().forEach(task => {
    const date = task.due_date || task.start_date;
    if (date) { if (!tasksByDay.has(date)) tasksByDay.set(date, []); tasksByDay.get(date).push(task); }
  });
  const dayTasks = date => tasksByDay.get(localDateString(date)) || [];
  const scheduleTitle = item => item.title || item.task_title || item.folder_name || 'Scheduled time';
  const canCompleteSchedule = item => item.user_id === currentUser?.id || hasProjectEditAccess();
  const monthScheduleCard = item => `<div class="time-month-schedule" style="--folder-color:${escapeHtml(currentProject?.color || '#25c2fd')}"><strong title="${escapeHtml(scheduleTitle(item))}">${escapeHtml(scheduleTitle(item))}</strong><small>${escapeHtml(new Date(item.starts_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))} · ${escapeHtml(item.person_name)}${item.billable === 0 ? ' · Non-billable' : ''}</small>${canCompleteSchedule(item) ? `<button type="button" class="time-calendar-complete" data-complete-calendar-schedule="${escapeHtml(item.id)}">Complete &amp; add time</button>` : ''}</div>`;
  if (mode === 'month') {
    grid.className = 'time-calendar-grid month';
    grid.innerHTML = days.map(date => {
      const inBounds = isInBounds(date);
      const entries = isHiddenDay(date) ? [] : dayEntries(date);
      const dayStart = new Date(date); dayStart.setHours(0, 0, 0, 0);
      const dayEnd = new Date(dayStart); dayEnd.setDate(dayEnd.getDate() + 1);
      const hours = entries.reduce((sum, entry) => sum + Math.max(0, Math.min(new Date(entry.ended_at || Date.now()), dayEnd) - Math.max(new Date(entry.started_at), dayStart)), 0) / 3600000;
      const bars = entries.map(entry => {
        const begins = Math.max(0, (new Date(entry.started_at) - dayStart) / 60000);
        const ends = Math.min(1440, (new Date(entry.ended_at || Date.now()) - dayStart) / 60000);
        return `<button class="time-month-bar" title="${escapeHtml(entry.title || 'Tracked time')} - ${escapeHtml(entry.user_name)}" style="--bar-start:${begins / 1440 * 100}%;--bar-width:${Math.max(0.8, (ends - begins) / 1440 * 100)}%;--folder-color:${escapeHtml(entry.folder_color || '#25c2fd')}" data-time-calendar-entry="${escapeHtml(entry.id)}"></button>`;
      }).join('');
      const scheduled = isHiddenDay(date) ? [] : dayTasks(date);
      const scheduledAssignments = isHiddenDay(date) ? [] : getScheduledAssignmentsForCalendarDay(date);
      const scheduleCards = scheduledAssignments.slice(0, 2).map(monthScheduleCard).join('');
      const moreSchedules = scheduledAssignments.length > 2 ? `<small>+${scheduledAssignments.length - 2} more scheduled</small>` : '';
      return `<article class="time-calendar-day ${!inBounds ? 'calendar-out-of-bounds' : ''} ${isHiddenDay(date) && inBounds ? 'non-working-hidden' : ''}"><span>${date.getDate()}</span>${hours ? `<strong>${hours.toFixed(1)} h</strong>` : ''}<small>${entries.length ? `${entries.length} entries` : !inBounds ? 'Outside project' : ''}</small><div class="time-month-timeline">${bars}</div>${scheduled.slice(0, 2).map(task => `<button class="time-calendar-task" style="--folder-color:${escapeHtml(getTaskFolderColor(task) || '#25c2fd')}" data-calendar-task="${escapeHtml(task.id)}">${escapeHtml(task.title)}</button>`).join('')}${scheduleCards}${moreSchedules}</article>`;
    }).join('');
    days.forEach((date, index) => {
      const day = grid.children[index];
      const holiday = isHoliday(date), offDay = isNonWorking(date);
      day.classList.toggle('calendar-holiday', holiday);
      day.classList.toggle('calendar-non-working', offDay && !holiday);
      day.classList.toggle('calendar-today', dayKey(date) === todayKey);
      day.classList.toggle('calendar-out-of-bounds', !isInBounds(date));
      if (holiday) {
        const marker = document.createElement('small'); marker.className = 'calendar-day-marker'; marker.textContent = 'Holiday';
        day.insertBefore(marker, day.firstChild);
      } else if (offDay) {
        const marker = document.createElement('small'); marker.className = 'calendar-day-marker'; marker.textContent = 'Non-working';
        day.insertBefore(marker, day.firstChild);
      }
    });
  } else {
    grid.className = `time-calendar-grid timeline ${mode}`;
    grid.innerHTML = renderTimeTimeline(days, isHiddenDay, {
      holidays, nonWorking, todayKey, isInBounds, getScheduledAssignmentsForCalendarDay, scheduleTitle, canCompleteSchedule
    });
  }
}

function renderTimeTimeline(days, isHiddenDay, calendar) {
  const columns = `repeat(${days.length}, minmax(130px, 1fr))`;
  const now = new Date(), nowKey = localDateString(now);
  const nowMinute = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  const color = currentProject?.color || '#38d8aa';
  const dayColumns = days.map((date, index) => {
    const key = localDateString(date), holiday = calendar.holidays.has(key), offDay = calendar.nonWorking.has(date.getDay());
    const inBounds = calendar.isInBounds(date);
    const dayClass = `${!inBounds ? 'calendar-out-of-bounds' : ''} ${holiday ? 'calendar-holiday' : offDay ? 'calendar-non-working' : ''}`;
    const current = inBounds && key === nowKey;
    const nowLine = current ? `<div class="time-now-line" style="top:${nowMinute}px;--now-color:${escapeHtml(color)}"><i></i></div>` : '';
    if (!inBounds) return `<div class="time-timeline-day ${dayClass}" style="grid-column:${index + 2};grid-row:1"></div>`;
    if (isHiddenDay(date)) return `<div class="time-timeline-day non-working-hidden ${dayClass}" style="grid-column:${index + 2};grid-row:1">${nowLine}</div>`;
    const dayStart = new Date(date); dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart); dayEnd.setDate(dayEnd.getDate() + 1);
    const entries = timeEntries.filter(entry => new Date(entry.started_at) < dayEnd && new Date(entry.ended_at || Date.now()) > dayStart).map(entry => {
      const startAt = new Date(Math.max(new Date(entry.started_at).getTime(), dayStart.getTime()));
      const endAt = new Date(Math.min(new Date(entry.ended_at || Date.now()).getTime(), dayEnd.getTime()));
      const top = (startAt - dayStart) / 60000, duration = Math.max(12, (endAt - startAt) / 60000);
      return `<button class="time-timeline-event" style="--event-top:${top}px;--event-height:${duration}px;--folder-color:${escapeHtml(entry.folder_color || '#25c2fd')}" data-time-calendar-entry="${escapeHtml(entry.id)}"><strong>${escapeHtml(entry.title || 'Tracked time')}</strong><small>${escapeHtml(entry.user_name)} - ${startAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} to ${endAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small></button>`;
    }).join('');
    const scheduled = (document.getElementById('timeShowTaskSchedule').checked ? sortedTasks() : []).filter(task => (task.due_date || task.start_date) === localDateString(date)).map(task => {
      const when = task.due_time || task.start_time || '12:00', minute = Number(when.slice(0, 2)) * 60 + Number(when.slice(3, 5));
      return `<button class="time-timeline-event time-timeline-task" style="--event-top:${minute}px;--event-height:40px;--folder-color:${escapeHtml(getTaskFolderColor(task) || '#db2777')}" data-calendar-task="${escapeHtml(task.id)}"><strong>${escapeHtml(task.title)}</strong><small>Task schedule</small></button>`;
    }).join('');
    const scheduledAssignments = calendar.getScheduledAssignmentsForCalendarDay(date).map(item => {
      const startsAt = new Date(Math.max(new Date(item.starts_at).getTime(), dayStart.getTime()));
      const endsAt = new Date(Math.min(new Date(item.ends_at).getTime(), dayEnd.getTime()));
      const top = (startsAt - dayStart) / 60000, duration = Math.max(24, (endsAt - startsAt) / 60000);
      return `<div class="time-timeline-event time-timeline-schedule" style="--event-top:${top}px;--event-height:${duration}px;--folder-color:${escapeHtml(currentProject?.color || '#25c2fd')}"><strong>${escapeHtml(calendar.scheduleTitle(item))}</strong><small>${escapeHtml(item.person_name)} · ${startsAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}–${endsAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${item.billable === 0 ? ' · Non-billable' : ''}</small>${calendar.canCompleteSchedule(item) ? `<button type="button" class="time-calendar-complete" data-complete-calendar-schedule="${escapeHtml(item.id)}">Complete &amp; add time</button>` : ''}</div>`;
    }).join('');
    return `<div class="time-timeline-day ${dayClass}" style="grid-column:${index + 2};grid-row:1">${entries}${scheduled}${scheduledAssignments}${nowLine}</div>`;
  }).join('');
  const hours = Array.from({ length: 24 }, (_, hour) => `<span style="top:${hour * 60}px">${String(hour).padStart(2, '0')}:00</span>`).join('');
  const headers = days.map((date, index) => {
    const key = localDateString(date), holiday = calendar.holidays.has(key), offDay = calendar.nonWorking.has(date.getDay());
    const inBounds = calendar.isInBounds(date);
    const dayClass = `${!inBounds ? 'calendar-out-of-bounds' : isHiddenDay(date) ? 'non-working-hidden' : ''} ${holiday ? 'calendar-holiday' : offDay ? 'calendar-non-working' : ''} ${inBounds && key === nowKey ? 'calendar-today' : ''}`;
    const marker = !inBounds ? '<small>Outside project</small>' : holiday ? '<small>Holiday</small>' : offDay ? '<small>Non-working</small>' : '';
    return `<span class="${dayClass}" style="grid-column:${index + 2};grid-row:1">${date.toLocaleDateString(undefined, { weekday: 'short', month: 'numeric', day: 'numeric' })}${marker}</span>`;
  }).join('');
  return `<div class="time-timeline-header" style="grid-template-columns:55px ${columns}"><span style="grid-column:1">Time</span>${headers}</div><div class="time-timeline-body" style="grid-template-columns:55px ${columns}"><div class="time-timeline-hours">${hours}</div>${dayColumns}</div>`;
}

async function openTimeEntryForm(entry = null) {
  const form = document.getElementById('timeEntryForm');
  const title = form.elements.title;
  form.dataset.entryId = entry?.id || '';
  document.getElementById('timeDeleteEntry').hidden = !entry || !hasProjectEditAccess();
  form.elements.started_at.value = toLocalDateTimeInput(entry?.started_at || new Date());
  form.elements.ended_at.value = entry?.ended_at ? toLocalDateTimeInput(entry.ended_at) : '';
  title.value = entry?.title || '';
  form.elements.notes.value = entry?.notes || '';
  form.elements.tags.value = entry?.tags || '';
  form.elements.billable.checked = entry?.billable !== 0;
  form.elements.billable.closest('label').hidden = !currentProject?.billing_enabled;
  const audit = document.getElementById('timeEntryAudit');
  audit.hidden = !entry;
  audit.textContent = entry ? `Created by ${entry.created_by_name || 'deleted account'} · ${new Date(entry.created_at).toLocaleString()} · Last edited by ${entry.edited_by_name || 'deleted account'} · ${new Date(entry.updated_at).toLocaleString()}` : '';
  let memberOptions = [...new Map([[currentUser.id, currentUser.name], ...timeEntries.map(item => [item.user_id, item.user_name])]).entries()];
  try {
    const members = await api(`/api/projects/${encodeURIComponent(currentProjectId)}/members`);
    memberOptions = members.filter(member => member.accessLevel !== 'none').map(member => [member.userId, member.name]);
  } catch { /* Existing entry assignees remain available if member management is restricted. */ }
  form.elements.user_id.innerHTML = memberOptions.map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join('');
  form.elements.user_id.value = entry?.user_id || currentUser.id;
  form.elements.user_id.disabled = !hasProjectEditAccess();
  const assignment = entry?.task_id ? `task:${entry.task_id}` : entry?.folder_id ? `folder:${entry.folder_id}` : '';
  form.elements.task_folder_ref.value = assignment;
  renderFolderTaskSelect(form.elements.task_folder_ref, assignment);
  document.getElementById('timeEntryModalTitle').textContent = entry ? 'Edit time entry' : 'Add time entry';
  document.getElementById('timeEntryModal').classList.remove('hidden');
  requestAnimationFrame(() => { title.focus(); title.scrollIntoView({ block: 'center', behavior: 'smooth' }); });
}

function folderTaskOptions(selected = '') {
  const options = ['<option value="">No task or folder</option>'];
  const folderOptions = [...folders].sort((a, b) => getFolderPath(a.id, folders).localeCompare(getFolderPath(b.id, folders)));
  if (folderOptions.length) options.push('<optgroup label="Folders">', ...folderOptions.map(folder => `<option value="folder:${escapeHtml(folder.id)}">${escapeHtml(getFolderPath(folder.id, folders))}</option>`), '</optgroup>');
  const taskOptions = [...sortedTasks()].sort((a, b) => {
    const pathA = a.folder_id ? getFolderPath(a.folder_id, folders) : 'Unfiled';
    const pathB = b.folder_id ? getFolderPath(b.folder_id, folders) : 'Unfiled';
    return pathA.localeCompare(pathB) || a.title.localeCompare(b.title);
  });
  if (taskOptions.length) options.push('<optgroup label="Tasks">', ...taskOptions.map(task => {
    const path = task.folder_id ? getFolderPath(task.folder_id, folders) : 'Unfiled';
    return `<option value="task:${escapeHtml(task.id)}">${escapeHtml(path)} / ${escapeHtml(task.title)}</option>`;
  }), '</optgroup>');
  if (selected && !options.join('').includes(`value="${escapeHtml(selected)}"`)) options.push(`<option value="${escapeHtml(selected)}">${escapeHtml(selected)}</option>`);
  return options.join('');
}

function renderFolderTaskSelect(select, selected = '') {
  select.innerHTML = folderTaskOptions(selected);
  select.value = selected;
}

async function saveTimeEntryForm(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const body = Object.fromEntries(data.entries());
  const assignment = body.task_folder_ref || '';
  body.task_id = assignment.startsWith('task:') ? assignment.slice(5) : '';
  body.folder_id = assignment.startsWith('folder:') ? assignment.slice(7) : '';
  delete body.task_folder_ref;
  body.started_at = new Date(body.started_at).toISOString();
  body.ended_at = body.ended_at ? new Date(body.ended_at).toISOString() : null;
  body.billable = form.elements.billable.checked ? 1 : 0;
  try {
    if (form.dataset.entryId) await api(`/api/time-entries/${encodeURIComponent(form.dataset.entryId)}`, { method: 'PUT', body: JSON.stringify(body) });
    else await api(`/api/projects/${encodeURIComponent(currentProjectId)}/time-entries`, { method: 'POST', body: JSON.stringify(body) });
    document.getElementById('timeEntryModal').classList.add('hidden');
    form.reset();
    await loadProjectWorkspace(currentProjectId, projectSelectionVersion, false);
    await loadTimeEntries();
  } catch (error) { alert(`Could not save entry: ${error.message}`); }
}

async function deleteTimeEntryFromForm() {
  const form = document.getElementById('timeEntryForm'), id = form.dataset.entryId;
  if (!id || !hasProjectEditAccess() || !confirm('Delete this time entry?')) return;
  try {
    await api(`/api/time-entries/${encodeURIComponent(id)}`, { method: 'DELETE' });
    document.getElementById('timeEntryModal').classList.add('hidden');
    form.reset();
    form.dataset.entryId = '';
    await loadTimeEntries();
    await loadSchedule();
  } catch (error) { alert(`Could not delete entry: ${error.message}`); }
}

async function toggleTimeTimer() {
  const running = timeEntries.find(entry => !entry.ended_at && entry.user_id === currentUser?.id);
  try {
    if (running) await api(`/api/time-entries/${encodeURIComponent(running.id)}`, { method: 'PUT', body: JSON.stringify({ ended_at: new Date().toISOString() }) });
    else await api(`/api/projects/${encodeURIComponent(currentProjectId)}/time-entries`, { method: 'POST', body: JSON.stringify({ title: 'Tracked time', started_at: new Date().toISOString(), user_id: currentUser.id }) });
    await loadProjectWorkspace(currentProjectId, projectSelectionVersion, false);
    await loadTimeEntries();
  } catch (error) { alert(`Timer action failed: ${error.message}`); }
}

async function startTaskTimer(taskId) {
  const task = tasks.find(item => item.id === taskId);
  if (!task || !hasProjectEditAccess()) return;
  try {
    await api(`/api/projects/${encodeURIComponent(currentProjectId)}/time-entries`, { method: 'POST', body: JSON.stringify({
      title: task.title, task_id: task.id, folder_id: task.folder_id || '', user_id: currentUser.id,
      started_at: new Date().toISOString(), tags: ''
    }) });
    await loadProjectWorkspace(currentProjectId, projectSelectionVersion, false);
    await loadTimeEntries();
    taskModal.classList.add('hidden');
    document.querySelector('.view-btn[data-view="time"]')?.click();
  } catch (error) { alert(`Could not start task timer: ${error.message}`); }
}

async function startFolderTimer(folderId) {
  const folder = folders.find(item => item.id === folderId);
  if (!folder || !hasProjectEditAccess()) return;
  try {
    await api(`/api/projects/${encodeURIComponent(currentProjectId)}/time-entries`, { method: 'POST', body: JSON.stringify({
      title: getFolderPath(folder.id, folders), folder_id: folder.id, user_id: currentUser.id,
      started_at: new Date().toISOString(), tags: ''
    }) });
    folderModal.classList.add('hidden');
    document.querySelector('.view-btn[data-view="time"]')?.click();
  } catch (error) { alert(`Could not start folder timer: ${error.message}`); }
}

async function handleTimeEntryAction(event) {
  const button = event.target.closest('[data-time-action]');
  if (!button) return;
  const entry = timeEntries.find(item => item.id === button.dataset.id);
  if (!entry) return;
  if (button.dataset.timeAction === 'edit') openTimeEntryForm(entry);
  else if (confirm('Delete this time entry?')) {
    try { await api(`/api/time-entries/${encodeURIComponent(entry.id)}`, { method: 'DELETE' }); await loadTimeEntries(); }
    catch (error) { alert(`Could not delete entry: ${error.message}`); }
  }
}

async function startPomodoro() {
  const minutes = Math.max(1, Math.min(180, Number(document.getElementById('pomodoroMinutes').value) || 25));
  const breakMinutes = Math.max(1, Math.min(90, Number(document.getElementById('pomodoroBreakMinutes').value) || 5));
  const taskName = document.getElementById('pomodoroTaskName').value.trim() || 'Focus session';
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) { pomodoroAudioContext ||= new AudioContextClass(); await pomodoroAudioContext.resume(); }
    if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission().catch(() => 'denied');
    const result = await api(`/api/projects/${encodeURIComponent(currentProjectId)}/time-entries`, { method: 'POST', body: JSON.stringify({
      title: taskName, started_at: new Date().toISOString(), user_id: currentUser.id, tags: 'pomodoro'
    }) });
    const status = document.getElementById('pomodoroStatus');
    const alarm = (title, message) => notifyPomodoroCompletion(title, message);
    const runPhase = (phase, duration, after) => {
      const endsAt = Date.now() + duration * 60000;
      const update = () => {
        const remaining = Math.max(0, endsAt - Date.now());
        status.textContent = `${phase}: ${Math.ceil(remaining / 60000)} min remaining`;
        if (remaining > 0) return;
        clearInterval(window.myPlanPomodoroInterval);
        alarm(phase === 'Focus' ? 'Focus time is up' : 'Break time is up', phase === 'Focus' ? `Your ${breakMinutes}-minute break has started.` : 'Your break is complete. Return to your focus session.');
        after();
      };
      clearInterval(window.myPlanPomodoroInterval);
      window.myPlanPomodoroInterval = setInterval(update, 1000);
      update();
    };
    runPhase('Focus', minutes, () => {
      api(`/api/time-entries/${encodeURIComponent(result.id)}`, { method: 'PUT', body: JSON.stringify({ ended_at: new Date().toISOString() }) }).then(loadTimeEntries).catch(() => {});
      runPhase('Break', breakMinutes, () => { status.textContent = 'Break complete'; });
    });
    await loadTimeEntries();
  } catch (error) { alert(`Could not start Pomodoro: ${error.message}`); }
}

function notifyPomodoroCompletion(title, message) {
  document.getElementById('pomodoroAlertTitle').textContent = title;
  document.getElementById('pomodoroAlertMessage').textContent = message;
  document.getElementById('pomodoroAlert').classList.remove('hidden');
  if (document.hasFocus()) document.getElementById('pomodoroAlertDismiss').focus();
  if (!pomodoroOriginalTitle) pomodoroOriginalTitle = document.title;
  clearInterval(pomodoroTitleTimer);
  let showingAlertTitle = true;
  const alertTitle = `⏰ ${title}`;
  document.title = alertTitle;
  pomodoroTitleTimer = setInterval(() => {
    showingAlertTitle = !showingAlertTitle;
    document.title = showingAlertTitle ? alertTitle : pomodoroOriginalTitle;
  }, 800);
  if ('Notification' in window && Notification.permission === 'granted') showDeviceNotification(title, message);
  else playNotificationSound();
}

function stopPomodoroTitleAttention() {
  if (!pomodoroTitleTimer) return;
  clearInterval(pomodoroTitleTimer);
  pomodoroTitleTimer = null;
  if (pomodoroOriginalTitle) document.title = pomodoroOriginalTitle;
  pomodoroOriginalTitle = '';
}

function dismissPomodoroAlert() {
  document.getElementById('pomodoroAlert').classList.add('hidden');
  stopPomodoroTitleAttention();
}

async function importTimeEntries(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const { records } = parseCsv(await file.text());
    const entries = records.map(row => ({
      started_at: row.started_at || row.start, ended_at: row.ended_at || row.end,
      title: row.title || row.entry || '', notes: row.notes || '', tags: row.tags || '', billable: row.billable === '0' || row.billable?.toLowerCase() === 'false' ? 0 : 1,
      task_id: row.task_id || '', folder_id: row.folder_id || ''
    }));
    if (!entries.length) throw new Error('The CSV has no data rows.');
    const result = await api(`/api/projects/${encodeURIComponent(currentProjectId)}/time-entries/import`, { method: 'POST', body: JSON.stringify({ entries }) });
    alert(`Imported ${result.imported} time entries.`);
    await loadTimeEntries();
  } catch (error) { alert(`Could not import time entries: ${error.message}`); }
  finally { event.target.value = ''; }
}

function exportTimeEntries() {
  const headers = ['id', 'person', 'title', 'task_id', 'folder_id', 'started_at', 'ended_at', 'notes', 'tags', 'billable', 'created_by', 'edited_by'];
  const from = document.getElementById('timeFrom').value, to = document.getElementById('timeTo').value;
  const userId = document.getElementById('timeUserFilter').value, taskId = document.getElementById('timeTaskFilter').value;
  const tag = document.getElementById('timeTagFilter').value.trim().toLocaleLowerCase();
  const rows = timeEntries.filter(entry => {
    const day = entry.started_at.slice(0, 10);
    return (!from || day >= from) && (!to || day <= to) && (!userId || entry.user_id === userId)
      && (!taskId || entry.task_id === taskId) && (!tag || entry.tags?.toLocaleLowerCase().includes(tag));
  }).map(entry => [entry.id, entry.user_name, entry.title, entry.task_id || '', entry.folder_id || '',
    entry.started_at, entry.ended_at || '', entry.notes, entry.tags || '', entry.billable === 0 ? 0 : 1, entry.created_by_name || '', entry.edited_by_name || '']);
  const filename = `time-entries-${new Date().toISOString().slice(0, 10)}.csv`;
  downloadFile(filename, '\uFEFF' + serializeCsv(headers, rows), 'text/csv;charset=utf-8');
}

function setTimePanel(name) {
  if (!['dashboard', 'calendar', 'list', 'billing', 'timesheets', 'schedule'].includes(name)) name = 'dashboard';
  if (name === 'billing' && !currentProject?.billing_enabled) name = 'dashboard';
  document.querySelectorAll('[data-time-tools-panel]').forEach(panel => { panel.hidden = panel.dataset.timeToolsPanel !== name; });
  document.querySelectorAll('[data-time-panel]').forEach(button => button.classList.toggle('active', button.dataset.timePanel === name));
  const filters = document.querySelector('.time-report-filters');
  const target = document.querySelector(`[data-time-tools-panel="${name}"]`);
  if (filters && target && ['dashboard', 'calendar', 'list'].includes(name)) target.prepend(filters);
  if (name === 'timesheets') loadTimesheets();
  if (name === 'schedule') loadSchedule();
  if (name === 'billing') loadBilling();
}

function setupTimeOverviewTabs() {
  const overview = document.getElementById('timeOverviewPanel');
  const dashboard = document.getElementById('timeDashboardDetails');
  const calendar = document.getElementById('timeCalendarDetails');
  const list = document.getElementById('timeEntriesDetails');
  const filters = document.querySelector('.time-report-filters');
  if (!overview || !dashboard || !calendar || !list || overview.dataset.tabsReady) return;
  overview.dataset.tabsReady = 'true';
  const nav = document.querySelector('.time-tools-nav');
  const overviewButton = document.querySelector('[data-time-panel="overview"]');
  if (overviewButton) { overviewButton.dataset.timePanel = 'dashboard'; overviewButton.textContent = 'Dashboard'; }
  for (const name of ['calendar', 'list']) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'btn-secondary';
    button.dataset.timePanel = name;
    button.textContent = name[0].toUpperCase() + name.slice(1);
    button.addEventListener('click', () => setTimePanel(name));
    nav?.insertBefore(button, document.querySelector('[data-time-panel="billing"]'));
  }
  const importLabel = overview.querySelector('.time-import');
  const summary = document.getElementById('timeSummary');
  const groupLabel = filters?.querySelector('label:has(#timeGroupBy)');
  const dashboardContent = dashboard.querySelector('.time-dashboard');
  const calendarContent = calendar.querySelector('.time-calendar');
  const listContent = [...list.children];
  const calendarPanel = document.createElement('section');
  calendarPanel.id = 'timeCalendarPanel'; calendarPanel.dataset.timeToolsPanel = 'calendar'; calendarPanel.hidden = true;
  calendarPanel.append(calendarContent);
  const listPanel = document.createElement('section');
  listPanel.id = 'timeListPanel'; listPanel.dataset.timeToolsPanel = 'list'; listPanel.hidden = true;
  listContent.forEach(child => listPanel.append(child));
  [dashboard, calendar, list].forEach(details => details.remove());
  overview.dataset.timeToolsPanel = 'dashboard';
  if (importLabel) overview.append(importLabel);
  if (summary) overview.append(summary);
  overview.append(dashboardContent);
  overview.insertAdjacentElement('afterend', calendarPanel);
  calendarPanel.insertAdjacentElement('afterend', listPanel);
  if (groupLabel) listPanel.insertBefore(groupLabel, listPanel.firstChild);
  if (filters) { overview.insertBefore(filters, overview.firstChild); }
  // The individual summary controls remain in the panel headers while retaining their open/closed state.
  const weeklyHeading = document.getElementById('timeWeeklySummary')?.previousElementSibling;
  const weeklySummary = document.getElementById('timeWeeklySummary');
  if (weeklyHeading && weeklySummary) {
    const details = document.createElement('details'); details.className = 'time-collapsible time-summary-details'; details.open = true;
    const summaryEl = document.createElement('summary'); summaryEl.textContent = weeklyHeading.textContent;
    weeklyHeading.replaceWith(details); details.append(summaryEl, weeklySummary);
  }
}

function currentWeekStart() {
  const date = new Date(); date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function normalizeTimesheetWeek() {
  const input = document.getElementById('timesheetWeek');
  if (!input.value) return;
  const [year, month, day] = input.value.split('-').map(Number);
  const date = new Date(year, month - 1, day, 12);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  input.value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function timeMembers() {
  const byId = new Map(timeEntries.map(entry => [entry.user_id, { userId: entry.user_id, name: entry.user_name }]));
  if (currentUser) byId.set(currentUser.id, { userId: currentUser.id, name: currentUser.name });
  timeBusinessMembers.forEach(member => byId.set(member.userId, member));
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function memberOptions(selected = '') {
  return timeMembers().map(member => `<option value="${escapeHtml(member.userId)}"${member.userId === selected ? ' selected' : ''}>${escapeHtml(member.name)}</option>`).join('');
}

async function loadTimeBusinessData() {
  if (!currentProjectId || currentView !== 'time') return;
  const projectId = currentProjectId;
  const billingEnabled = Boolean(currentProject?.billing_enabled);
  const requests = await Promise.allSettled([
    api(`/api/projects/${encodeURIComponent(projectId)}/billing`),
    api(`/api/projects/${encodeURIComponent(projectId)}/members`),
    billingEnabled ? api(`/api/projects/${encodeURIComponent(projectId)}/budgets`) : Promise.resolve({ project_budget: 0, folders: [] })
  ]);
  if (currentProjectId !== projectId || currentView !== 'time') return;
  if (requests[0].status === 'fulfilled') timeBusiness = requests[0].value;
  if (requests[1].status === 'fulfilled') timeBusinessMembers = requests[1].value.filter(member => member.accessLevel !== 'none');
  if (requests[2].status === 'fulfilled') timeBudgets = requests[2].value;
  renderBilling();
  renderPeopleSelects();
}

function renderPeopleSelects() {
  const options = memberOptions(currentUser?.id || '');
  document.querySelectorAll('#expenseForm select[name="user_id"], #scheduleForm select[name="user_id"]').forEach(select => { const previous = select.value; select.innerHTML = options; if (previous) select.value = previous; });
  const scheduleAssignment = document.querySelector('#scheduleForm select[name="task_folder_ref"]');
  if (scheduleAssignment) renderFolderTaskSelect(scheduleAssignment, scheduleAssignment.value);
  document.getElementById('scheduleBillableLabel').hidden = !currentProject?.billing_enabled;
}

function renderBilling() {
  const form = document.getElementById('billingSettingsForm');
  const billingEnabled = Boolean(currentProject?.billing_enabled);
  const billingButton = document.querySelector('[data-time-panel="billing"]');
  const billingPanel = document.getElementById('timeBillingPanel');
  billingButton.hidden = !billingEnabled;
  if (!billingEnabled && !billingPanel.hidden) setTimePanel('overview');
  form.hidden = !billingEnabled || !hasProjectEditAccess();
  form.elements.currency.value = timeBusiness.currency || 'USD';
  const expenseCurrency = document.querySelector('#expenseForm [name="currency"]');
  expenseCurrency.value = timeBusiness.currency || 'USD'; expenseCurrency.readOnly = true;
  form.querySelector('button[type="submit"]').disabled = !hasProjectEditAccess();
  document.getElementById('expenseForm').querySelectorAll('input,select,button').forEach(control => { control.disabled = !billingEnabled || !hasProjectEditAccess(); });
  const billableMembers = timeMembers().filter(member => member.accessLevel !== 'view');
  const rateMap = new Map(timeBusiness.rates.map(rate => [rate.user_id, rate.hourly_rate]));
  document.getElementById('billingRates').innerHTML = `<details class="time-rate-details"><summary>Hourly rates (${billableMembers.length})</summary><div class="billing-rate-list">${billableMembers.map(member => `<label>${escapeHtml(member.name)} hourly rate <input type="number" min="0" step="0.01" name="rate:${escapeHtml(member.userId)}" value="${escapeHtml(rateMap.get(member.userId) ?? 0)}" ${hasProjectEditAccess() ? '' : 'disabled'}></label>`).join('')}</div></details>`;
  renderBudgets();
  const money = amount => new Intl.NumberFormat(undefined, { style: 'currency', currency: timeBusiness.currency || 'USD' }).format(Number(amount) || 0);
  const from = document.getElementById('timeFrom').value, to = document.getElementById('timeTo').value;
  const selectedUser = document.getElementById('timeUserFilter').value, selectedTask = document.getElementById('timeTaskFilter').value;
  const tag = document.getElementById('timeTagFilter').value.trim().toLocaleLowerCase();
  const matches = item => {
    const day = item.started_at.slice(0, 10);
    return (!from || day >= from) && (!to || day <= to) && (!selectedUser || item.user_id === selectedUser)
      && (!selectedTask || item.task_id === selectedTask) && (!tag || item.tags?.toLocaleLowerCase().includes(tag));
  };
  const matchingTime = timeBusiness.billedTime.filter(matches);
  const matchingExpenses = timeBusiness.expenses.filter(expense => (!from || expense.incurred_on >= from) && (!to || expense.incurred_on <= to) && (!selectedUser || expense.user_id === selectedUser));
  const billable = matchingTime.reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
  const expenses = matchingExpenses.reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
  document.getElementById('billingSummary').innerHTML = `<p>Billable time: <strong>${money(billable)}</strong> · Expenses: <strong>${money(expenses)}</strong> · Total: <strong>${money(billable + expenses)}</strong></p>`;
  document.getElementById('expensesBody').innerHTML = matchingExpenses.map(expense => `<tr><td>${escapeHtml(expense.incurred_on)}</td><td>${escapeHtml(expense.person_name)}</td><td>${escapeHtml(expense.category)}</td><td>${escapeHtml(expense.description)}</td><td>${escapeHtml(new Intl.NumberFormat(undefined, { style: 'currency', currency: expense.currency || timeBusiness.currency }).format(Number(expense.amount)))}</td><td>${hasProjectEditAccess() ? `<button class="btn-secondary" data-delete-expense="${escapeHtml(expense.id)}">Delete</button>` : ''}</td></tr>`).join('');
}

function renderBudgets() {
  const canEdit = Boolean(currentProject?.billing_enabled) && hasProjectEditAccess(), currency = timeBusiness.currency || 'USD';
  const money = amount => new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(Number(amount) || 0);
  const existing = new Map(timeBudgets.folders.map(item => [item.folder_id, item.budget_amount]));
  const foldersWithBudget = [...folders].sort((a, b) => getFolderPath(a.id, folders).localeCompare(getFolderPath(b.id, folders)));
  const form = document.getElementById('budgetForm');
  form.elements.project_budget.value = Number(timeBudgets.project_budget || 0);
  form.elements.project_budget.disabled = !canEdit;
  form.querySelector('button[type="submit"]').disabled = !canEdit;
  document.getElementById('folderBudgets').innerHTML = foldersWithBudget.map(folder => `<label>${escapeHtml(getFolderPath(folder.id, folders))} allocation <input type="number" min="0" max="1000000000" step="0.01" name="budget:${escapeHtml(folder.id)}" value="${escapeHtml(existing.get(folder.id) ?? 0)}" ${canEdit ? '' : 'disabled'}></label>`).join('');
  const allocated = Number(timeBudgets.project_budget || 0);
  const actual = timeBusiness.billedTime.reduce((sum, entry) => sum + Number(entry.amount || 0), 0) + timeBusiness.expenses.reduce((sum, expense) => sum + Number(expense.amount || 0), 0);
  const folderSpend = new Map(), folderById = new Map(folders.map(folder => [folder.id, folder]));
  timeBusiness.billedTime.forEach(entry => {
    let folderId = entry.folder_id;
    // A child folder's actuals count against every ancestor allocation too.
    while (folderId && folderById.has(folderId)) {
      folderSpend.set(folderId, (folderSpend.get(folderId) || 0) + Number(entry.amount || 0));
      folderId = folderById.get(folderId).parent_id;
    }
  });
  document.getElementById('budgetSummary').innerHTML = `<p>Project budget ${money(allocated)} · Actuals ${money(actual)} · Remaining ${money(allocated - actual)}</p><ul>${foldersWithBudget.filter(folder => Number(existing.get(folder.id) || 0) > 0).map(folder => {
    const budget = Number(existing.get(folder.id)), spent = folderSpend.get(folder.id) || 0;
    return `<li>${escapeHtml(getFolderPath(folder.id, folders))}: ${money(spent)} of ${money(budget)} spent (${money(budget - spent)} remaining)</li>`;
  }).join('')}</ul>`;
}

async function saveBudgets(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const foldersPayload = [...form.querySelectorAll('[name^="budget:"]')].map(input => ({ folder_id: input.name.slice(7), budget_amount: Number(input.value) }));
  try {
    await api(`/api/projects/${encodeURIComponent(currentProjectId)}/budgets`, { method: 'PUT', body: JSON.stringify({ project_budget: Number(form.elements.project_budget.value), folders: foldersPayload }) });
    await loadTimeBusinessData();
  } catch (error) { alert(`Could not save budgets: ${error.message}`); }
}

async function loadBilling() { await loadTimeBusinessData(); }

async function saveBillingSettings(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const rates = [...form.querySelectorAll('[name^="rate:"]')].map(input => ({ user_id: input.name.slice(5), hourly_rate: Number(input.value) }));
  try {
    await api(`/api/projects/${encodeURIComponent(currentProjectId)}/billing`, { method: 'PUT', body: JSON.stringify({ currency: form.elements.currency.value.toUpperCase(), rates }) });
    await loadTimeBusinessData();
  } catch (error) { alert(`Could not save billing settings: ${error.message}`); }
}

async function addExpense(event) {
  event.preventDefault();
  const form = event.currentTarget, body = Object.fromEntries(new FormData(form));
  try {
    await api(`/api/projects/${encodeURIComponent(currentProjectId)}/expenses`, { method: 'POST', body: JSON.stringify(body) });
    form.reset(); form.elements.incurred_on.value = new Date().toISOString().slice(0, 10); form.elements.currency.value = timeBusiness.currency || 'USD';
    await loadTimeBusinessData();
  } catch (error) { alert(`Could not add expense: ${error.message}`); }
}

async function deleteExpense(event) {
  const button = event.target.closest('[data-delete-expense]'); if (!button) return;
  try { await api(`/api/expenses/${encodeURIComponent(button.dataset.deleteExpense)}`, { method: 'DELETE' }); await loadTimeBusinessData(); }
  catch (error) { alert(`Could not delete expense: ${error.message}`); }
}

async function loadTimesheets() {
  if (!currentProjectId) return;
  const input = document.getElementById('timesheetWeek');
  if (!input.value) input.value = currentWeekStart();
  normalizeTimesheetWeek();
  try {
    timeSheets = await api(`/api/projects/${encodeURIComponent(currentProjectId)}/timesheets?week=${encodeURIComponent(input.value)}`);
    const canReview = hasProjectEditAccess();
    document.getElementById('submitTimesheet').disabled = !currentUser || !input.value;
    document.getElementById('timesheetsList').innerHTML = timeSheets.length ? `<div class="time-table-wrap"><table class="data-table"><thead><tr><th>Person</th><th>Hours</th><th>Status</th><th>Review</th><th></th></tr></thead><tbody>${timeSheets.map(sheet => `<tr><td>${escapeHtml(sheet.person_name)}</td><td>${(Number(sheet.seconds || 0) / 3600).toFixed(2)}</td><td><strong>${escapeHtml(sheet.status === 'rejected' ? 'Returned' : sheet.status)}</strong>${sheet.status === 'rejected' && sheet.reviewer_note ? `<div class="form-hint">${escapeHtml(sheet.reviewer_note)}</div>` : ''}</td><td>${sheet.status === 'submitted' && canReview ? `<button class="btn-secondary" data-review-sheet="${escapeHtml(sheet.id)}" data-status="approved">Approve</button> <button class="btn-secondary" data-review-sheet="${escapeHtml(sheet.id)}" data-status="rejected">Return</button>` : escapeHtml(sheet.reviewer_name || '')}</td><td>${canReview ? `<button class="btn-secondary" data-delete-sheet="${escapeHtml(sheet.id)}">Remove</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p>No timesheets submitted for this week.</p>';
  } catch (error) { document.getElementById('timesheetsList').textContent = `Could not load timesheets: ${error.message}`; }
}

async function submitTimesheet() {
  const week = document.getElementById('timesheetWeek').value;
  try { await api(`/api/projects/${encodeURIComponent(currentProjectId)}/timesheets/${encodeURIComponent(week)}/submit`, { method: 'POST' }); await loadTimesheets(); }
  catch (error) { alert(`Could not submit timesheet: ${error.message}`); }
}

async function reviewTimesheet(event) {
  const removeButton = event.target.closest('[data-delete-sheet]');
  if (removeButton) {
    if (!confirm('Remove this timesheet? Its time entries will remain.')) return;
    try { await api(`/api/timesheets/${encodeURIComponent(removeButton.dataset.deleteSheet)}`, { method: 'DELETE' }); await loadTimesheets(); }
    catch (error) { alert(`Could not remove timesheet: ${error.message}`); }
    return;
  }
  const button = event.target.closest('[data-review-sheet]'); if (!button) return;
  const note = button.dataset.status === 'rejected' ? prompt('Optional note for the person:') : '';
  try {
    const result = await api(`/api/timesheets/${encodeURIComponent(button.dataset.reviewSheet)}/review`, { method: 'PUT', body: JSON.stringify({ status: button.dataset.status, note: note || '' }) });
    await loadTimesheets();
    if (button.dataset.status === 'rejected' && !result.notified) alert('Timesheet returned. No push device received the alert; the person can still see the returned status and note in Timesheets.');
  }
  catch (error) { alert(`Could not review timesheet: ${error.message}`); }
}

async function loadSchedule() {
  const projectId = currentProjectId, selectionVersion = projectSelectionVersion;
  if (!projectId) return;
  renderPeopleSelects();
  const scheduleForm = document.getElementById('scheduleForm');
  scheduleForm.querySelectorAll('input,select,button').forEach(control => { control.disabled = !hasProjectEditAccess(); });
  scheduleForm.elements.assignment_id.disabled = false;
  document.getElementById('scheduleCancelEdit').disabled = false;
  try {
    const assignments = await api(`/api/projects/${encodeURIComponent(projectId)}/schedule`);
    if (projectId !== currentProjectId || selectionVersion !== projectSelectionVersion) return;
    timeSchedule = assignments;
    if (currentView === 'time') renderTimeCalendar();
    document.getElementById('scheduleList').innerHTML = timeSchedule.length ? `<div class="time-table-wrap"><table class="data-table"><thead><tr><th>Starts</th><th>Ends</th><th>Person</th><th>Assignment</th><th>Status</th><th>Actions</th></tr></thead><tbody>${timeSchedule.map(item => {
      const assignedToViewer = item.user_id === currentUser?.id;
      const assignment = item.task_title || item.folder_name || item.title || 'Scheduled';
      let repeatDays = [];
      try { repeatDays = JSON.parse(item.repeat_days_json || '[]'); } catch { }
      const repeatDayLabels = repeatDays.map(day => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][Number(day)]).filter(Boolean);
      const repeatText = item.repeat_frequency === 'weekly' && repeatDayLabels.length
        ? `every ${Number(item.repeat_interval) > 1 ? `${item.repeat_interval} weeks on ` : 'week on '}${repeatDayLabels.join(', ')}`
        : `${item.repeat_frequency}${Number(item.repeat_interval) > 1 ? ` every ${item.repeat_interval}` : ''}`;
      const repeatLabel = item.series_id ? `<small>Repeats ${escapeHtml(repeatText)} through ${escapeHtml(item.repeat_until || '')}</small>` : '';
      return `<tr><td>${escapeHtml(new Date(item.starts_at).toLocaleString())}</td><td>${escapeHtml(new Date(item.ends_at).toLocaleString())}</td><td>${escapeHtml(item.person_name)}</td><td>${escapeHtml(assignment)}${repeatLabel}</td><td>${item.completed_at ? 'Completed' : 'Planned'}</td><td>${item.completed_at
        ? `${(assignedToViewer || hasProjectEditAccess()) ? `<button class="btn-secondary" data-edit-scheduled-entry="${escapeHtml(item.time_entry_id)}">Edit time entry</button>` : ''}`
        : `${(assignedToViewer || hasProjectEditAccess()) ? `<button class="btn-secondary" data-complete-schedule="${escapeHtml(item.id)}">Complete & add time</button>` : ''}${hasProjectEditAccess() ? ` <button class="btn-secondary" data-edit-schedule="${escapeHtml(item.id)}">Edit</button> <button class="btn-secondary" data-delete-schedule="${escapeHtml(item.id)}">Delete</button>` : ''}`}</td></tr>`;
    }).join('')}</tbody></table></div>` : '<p>No scheduled assignments yet.</p>';
  } catch (error) {
    if (projectId === currentProjectId && selectionVersion === projectSelectionVersion) {
      document.getElementById('scheduleList').textContent = `Could not load schedule: ${error.message}`;
    }
  }
}

function renderScheduleRepeatFields() {
  const form = document.getElementById('scheduleForm'), repeating = Boolean(form.elements.repeat_frequency.value) && !form.elements.assignment_id.value;
  const weekly = repeating && form.elements.repeat_frequency.value === 'weekly';
  document.querySelectorAll('.schedule-repeat-detail').forEach(element => {
    const visible = element.classList.contains('schedule-repeat-weekdays') ? weekly : repeating;
    element.hidden = !visible;
    element.querySelectorAll('input').forEach(input => { input.disabled = !visible; });
  });
  form.elements.repeat_until.required = repeating;
  form.elements.repeat_frequency.disabled = Boolean(form.elements.assignment_id.value);
  if (weekly) defaultScheduleRepeatDay();
}

function defaultScheduleRepeatDay() {
  const form = document.getElementById('scheduleForm');
  if (form.elements.repeat_frequency.value !== 'weekly') return;
  const days = [...form.querySelectorAll('input[name="repeat_days"]')];
  if (days.some(input => input.checked) || !form.elements.starts_at.value) return;
  const day = new Date(form.elements.starts_at.value).getDay();
  const selected = days.find(input => Number(input.value) === day);
  if (selected) selected.checked = true;
}

function resetScheduleForm() {
  const form = document.getElementById('scheduleForm');
  form.reset();
  form.elements.assignment_id.value = '';
  form.elements.repeat_interval.value = '1';
  form.elements.billable.checked = true;
  form.querySelector('button[type="submit"]').textContent = 'Add assignment';
  document.getElementById('scheduleCancelEdit').hidden = true;
  document.getElementById('scheduleDeleteEdit').hidden = true;
  renderFolderTaskSelect(form.elements.task_folder_ref, '');
  renderScheduleRepeatFields();
  form.querySelectorAll('input,select,button').forEach(control => { control.disabled = !hasProjectEditAccess(); });
  document.getElementById('scheduleCancelEdit').disabled = false;
}

function editScheduleAssignment(id) {
  const item = timeSchedule.find(assignment => assignment.id === id);
  if (!item) return;
  const form = document.getElementById('scheduleForm');
  form.elements.assignment_id.value = item.id;
  form.elements.user_id.value = item.user_id;
  const assignmentRef = item.task_id ? `task:${item.task_id}` : item.folder_id ? `folder:${item.folder_id}` : '';
  renderFolderTaskSelect(form.elements.task_folder_ref, assignmentRef);
  form.elements.title.value = item.title || '';
  form.elements.starts_at.value = toLocalDateTimeInput(item.starts_at);
  form.elements.ends_at.value = toLocalDateTimeInput(item.ends_at);
  form.elements.notes.value = item.notes || '';
  form.elements.billable.checked = item.billable !== 0;
  form.elements.repeat_frequency.value = '';
  form.querySelector('button[type="submit"]').textContent = 'Save assignment';
  document.getElementById('scheduleCancelEdit').hidden = false;
  document.getElementById('scheduleDeleteEdit').hidden = false;
  renderScheduleRepeatFields();
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function addScheduleAssignment(event) {
  event.preventDefault(); const form = event.currentTarget, formData = new FormData(form), body = Object.fromEntries(formData);
  const assignmentId = body.assignment_id;
  delete body.assignment_id;
  if (assignmentId && !timeSchedule.some(item => item.id === assignmentId)) {
    await loadSchedule();
    alert('This schedule assignment is no longer available. The schedule has been refreshed.');
    return;
  }
  const assignmentRef = body.task_folder_ref || '';
  body.billable = form.elements.billable.checked;
  body.repeat_days = formData.getAll('repeat_days').map(Number);
  body.time_zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  body.task_id = assignmentRef.startsWith('task:') ? assignmentRef.slice(5) : '';
  body.folder_id = assignmentRef.startsWith('folder:') ? assignmentRef.slice(7) : '';
  delete body.task_folder_ref;
  body.starts_at = new Date(body.starts_at).toISOString(); body.ends_at = new Date(body.ends_at).toISOString();
  if (assignmentId) { delete body.repeat_frequency; delete body.repeat_interval; delete body.repeat_until; delete body.repeat_days; }
  try {
    if (assignmentId) await api(`/api/schedule/${encodeURIComponent(assignmentId)}`, { method: 'PUT', body: JSON.stringify(body) });
    else await api(`/api/projects/${encodeURIComponent(currentProjectId)}/schedule`, { method: 'POST', body: JSON.stringify(body) });
    resetScheduleForm(); await loadSchedule();
  }
  catch (error) {
    if (error.message === 'Assignment not found') await loadSchedule();
    alert(`Could not save schedule assignment: ${error.message}`);
  }
}

async function handleScheduleListAction(event) {
  const edit = event.target.closest('[data-edit-schedule]');
  if (edit) { editScheduleAssignment(edit.dataset.editSchedule); return; }
  const complete = event.target.closest('[data-complete-schedule]');
  if (complete) {
    await completeScheduleAssignment(complete.dataset.completeSchedule);
    return;
  }
  const editEntry = event.target.closest('[data-edit-scheduled-entry]');
  if (editEntry) {
    try { await loadTimeEntries(); const entry = timeEntries.find(item => item.id === editEntry.dataset.editScheduledEntry); if (entry) openTimeEntryForm(entry); }
    catch (error) { alert(`Could not open the time entry: ${error.message}`); }
    return;
  }
  const remove = event.target.closest('[data-delete-schedule]'); if (!remove) return;
  try { await api(`/api/schedule/${encodeURIComponent(remove.dataset.deleteSchedule)}`, { method: 'DELETE' }); await loadSchedule(); }
  catch (error) {
    if (error.message === 'Assignment not found') await loadSchedule();
    alert(`Could not delete assignment: ${error.message}`);
  }
}

async function completeScheduleAssignment(id) {
  try {
    await api(`/api/schedule/${encodeURIComponent(id)}/complete`, { method: 'POST' });
    await loadTimeEntries();
    await loadSchedule();
  } catch (error) {
    if (error.message === 'Assignment not found') await loadSchedule();
    alert(`Could not complete scheduled time: ${error.message}`);
  }
}

async function deleteEditedScheduleAssignment() {
  const id = document.getElementById('scheduleForm').elements.assignment_id.value;
  if (!id) return;
  try {
    await api(`/api/schedule/${encodeURIComponent(id)}`, { method: 'DELETE' });
    resetScheduleForm();
    await loadSchedule();
  } catch (error) {
    if (error.message === 'Assignment not found') await loadSchedule();
    alert(`Could not delete schedule: ${error.message}`);
  }
}

function exportTimeReportPdf() {
  const popup = window.open('', '_blank');
  if (!popup) { alert('Allow pop-ups to print or save the report as a PDF.'); return; }
  const from = document.getElementById('timeFrom').value, to = document.getElementById('timeTo').value;
  const user = document.getElementById('timeUserFilter').value, task = document.getElementById('timeTaskFilter').value;
  const tag = document.getElementById('timeTagFilter').value.trim().toLocaleLowerCase();
  const entries = timeEntries.filter(entry => {
    const day = entry.started_at.slice(0, 10);
    return (!from || day >= from) && (!to || day <= to) && (!user || entry.user_id === user) && (!task || entry.task_id === task) && (!tag || entry.tags?.toLocaleLowerCase().includes(tag));
  });
  const billingEnabled = Boolean(currentProject?.billing_enabled);
  const hours = entries.reduce((sum, entry) => sum + entryDurationMs(entry), 0) / 3600000;
  const billed = billingEnabled ? entries.filter(entry => entry.billable !== 0).reduce((sum, entry) => sum + entryDurationMs(entry) / 3600000 * Number(timeBusiness.rates.find(rate => rate.user_id === entry.user_id)?.hourly_rate || 0), 0) : 0;
  const expenses = billingEnabled ? timeBusiness.expenses.filter(expense => (!from || expense.incurred_on >= from) && (!to || expense.incurred_on <= to) && (!user || expense.user_id === user)) : [];
  const expensesTotal = expenses.reduce((sum, expense) => sum + Number(expense.amount || 0), 0);
  const safe = escapeHtml;
  popup.document.write(`<!doctype html><html><head><title>Time report</title><style>body{font:14px Arial,sans-serif;color:#222;margin:32px}h1{font-size:22px}p{color:#555}.summary{display:flex;gap:28px;margin:24px 0}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{text-align:left;border-bottom:1px solid #ccc;padding:8px}th{background:#f2f2f2}@media print{button{display:none}}</style></head><body><h1>${safe(currentProject?.name || 'Project')} · Time report</h1><p>Period: ${safe(from || 'All dates')} to ${safe(to || 'Present')} · Generated ${safe(new Date().toLocaleString())}</p><div class="summary"><div><b>Total time</b><br>${hours.toFixed(2)} hours</div><div><b>Billable value</b><br>${new Intl.NumberFormat(undefined, { style: 'currency', currency: timeBusiness.currency || 'USD' }).format(billed)}</div><div><b>Expenses</b><br>${new Intl.NumberFormat(undefined, { style: 'currency', currency: timeBusiness.currency || 'USD' }).format(expensesTotal)}</div></div><h2>Time entries</h2><table><thead><tr><th>Date</th><th>Person</th><th>Entry</th><th>Task</th><th>Hours</th><th>Billable</th></tr></thead><tbody>${entries.map(entry => `<tr><td>${safe(new Date(entry.started_at).toLocaleDateString())}</td><td>${safe(entry.user_name)}</td><td>${safe(entry.title)}</td><td>${safe(entry.task_title || entry.folder_name || '')}</td><td>${(entryDurationMs(entry) / 3600000).toFixed(2)}</td><td>${entry.billable !== 0 ? 'Yes' : 'No'}</td></tr>`).join('')}</tbody></table><h2>Expenses</h2><table><thead><tr><th>Date</th><th>Person</th><th>Category</th><th>Description</th><th>Amount</th></tr></thead><tbody>${expenses.map(expense => `<tr><td>${safe(expense.incurred_on)}</td><td>${safe(expense.person_name)}</td><td>${safe(expense.category)}</td><td>${safe(expense.description)}</td><td>${safe(expense.amount)} ${safe(expense.currency)}</td></tr>`).join('')}</tbody></table><button onclick="window.print()">Print / Save as PDF</button><script>window.onload=()=>window.print()<\/script></body></html>`);
  popup.document.close();
}

async function registerPushServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  try { return await navigator.serviceWorker.register('/sw.js'); }
  catch { return null; }
}

function decodePushKey(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}

async function updatePushNotificationControls() {
  const status = document.getElementById('pushNotificationStatus');
  const enable = document.getElementById('enablePushNotifications'), disable = document.getElementById('disablePushNotifications');
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    status.textContent = 'Background push is not supported by this browser.'; enable.disabled = true; disable.classList.add('hidden'); return;
  }
  const registration = await registerPushServiceWorker();
  if (!registration) { status.textContent = 'Could not register the notification worker.'; return; }
  const subscription = await registration.pushManager.getSubscription();
  enable.classList.toggle('hidden', Boolean(subscription)); disable.classList.toggle('hidden', !subscription);
  status.textContent = subscription ? 'This device is subscribed for project alerts. The Worker must have both VAPID keys configured to deliver them.' : 'Enable push after the Worker public key is configured.';
}

async function enablePushNotifications() {
  const status = document.getElementById('pushNotificationStatus');
  try {
    if (!('Notification' in window) || !('PushManager' in window)) throw new Error('This browser does not support web push notifications.');
    if (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') throw new Error('Allow notifications in browser settings to continue.');
    const { publicKey } = await api('/api/push/public-key');
    if (!publicKey) throw new Error('The server needs its VAPID_PUBLIC_KEY configured before push can be enabled.');
    const registration = await registerPushServiceWorker();
    if (!registration) throw new Error('Could not register the notification worker.');
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodePushKey(publicKey) });
    await api('/api/push/subscriptions', { method: 'POST', body: JSON.stringify(subscription.toJSON()) });
    status.textContent = 'Push subscription saved. The Worker must have both VAPID keys configured to deliver alerts.';
    await updatePushNotificationControls();
    await showDeviceNotification('Push notifications enabled', 'This device is ready to receive MyPlan notifications.');
  } catch (error) { status.textContent = error.message; }
}

async function disablePushNotifications() {
  const status = document.getElementById('pushNotificationStatus');
  try {
    const registration = await navigator.serviceWorker.ready, subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      await api('/api/push/subscriptions', { method: 'DELETE', body: JSON.stringify({ endpoint: subscription.endpoint }) });
      await subscription.unsubscribe();
    }
    status.textContent = 'Push was disabled on this device.';
    await updatePushNotificationControls();
  } catch (error) { status.textContent = `Could not disable push: ${error.message}`; }
}

async function showDeviceNotification(title, body) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration?.showNotification) await registration.showNotification(title, { body, icon: '/myplan-icon-180.png', badge: '/myplan-icon-180.png', tag: `myplan-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` });
    else new Notification(title, { body });
    playNotificationSound();
  } catch { try { new Notification(title, { body }); playNotificationSound(); } catch { /* The browser may block notifications when the page is backgrounded. */ } }
}

function playNotificationSound() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    pomodoroAudioContext ||= new AudioContextClass();
    const sound = () => {
      const oscillator = pomodoroAudioContext.createOscillator(), gain = pomodoroAudioContext.createGain();
      oscillator.connect(gain); gain.connect(pomodoroAudioContext.destination);
      oscillator.frequency.value = 740; gain.gain.value = 0.12;
      oscillator.start(); oscillator.stop(pomodoroAudioContext.currentTime + 0.25);
    };
    if (pomodoroAudioContext.state === 'suspended') pomodoroAudioContext.resume().then(sound).catch(() => {}); else sound();
  } catch { /* Audio may be unavailable or blocked by the browser. */ }
}

async function enableDeviceReminders() {
  if (localStorage.getItem('myplan_device_reminders_enabled') === 'true') {
    localStorage.removeItem('myplan_device_reminders_enabled');
    clearInterval(window.myPlanReminderInterval); window.myPlanReminderInterval = null;
    document.getElementById('enableMobileReminders').textContent = 'Enable local reminders';
    document.getElementById('deviceNotificationStatus').textContent = 'Local reminders are disabled on this device.';
    return;
  }
  if (!('Notification' in window)) { alert('This browser does not support device notifications.'); return; }
  try { const AudioContextClass = window.AudioContext || window.webkitAudioContext; if (AudioContextClass) { pomodoroAudioContext ||= new AudioContextClass(); pomodoroAudioContext.resume().catch(() => {}); } } catch { }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') { alert('Allow notifications in your browser settings to receive reminders.'); return; }
  localStorage.setItem('myplan_device_reminders_enabled', 'true');
  document.getElementById('enableMobileReminders').textContent = 'Disable local reminders';
  if (!window.myPlanReminderInterval) window.myPlanReminderInterval = setInterval(checkDeviceReminders, 60000);
  document.getElementById('deviceNotificationStatus').textContent = 'Local reminders are enabled on this device.';
  await showDeviceNotification('MyPlan reminders enabled', 'You will be notified about tasks due soon and long-running timers while this app is open.');
  checkDeviceReminders();
}

async function checkDeviceReminders() {
  if (localStorage.getItem('myplan_device_reminders_enabled') !== 'true' || Notification.permission !== 'granted') return;
  const now = new Date();
  const notified = JSON.parse(localStorage.getItem('myplan_reminder_keys') || '{}');
  const projectToken = currentProjectId || 'none';
  tasks.filter(task => task.status !== 'done' && task.due_date).forEach(task => {
    const due = new Date(`${task.due_date}T${task.due_time || '23:59'}:00`);
    const minutes = (due.getTime() - now.getTime()) / 60000;
    const key = `due:${projectToken}:${task.id}:${task.due_date}`;
    if (minutes >= 0 && minutes <= 15 && !notified[key]) {
      showDeviceNotification('Task due soon', `${task.title} is due ${task.due_time ? `at ${task.due_time}` : 'today'}.`);
      notified[key] = now.toISOString();
    }
  });
  let running = [];
  try { running = await api(`/api/projects/${encodeURIComponent(projectToken)}/time-entries/running`); } catch { }
  running.forEach(entry => {
    const elapsedHours = Math.floor((now.getTime() - Date.parse(entry.started_at)) / 3600000);
    const key = `timer:${entry.id}:${elapsedHours}`;
    if (elapsedHours >= 1 && !notified[key]) {
      showDeviceNotification('Timer still running', `${entry.title || 'Time entry'} has been running for ${elapsedHours} hour${elapsedHours === 1 ? '' : 's'}.`);
      notified[key] = now.toISOString();
    }
  });
  localStorage.setItem('myplan_reminder_keys', JSON.stringify(notified));
}

// ----------------- Task Transfer & Gantt Export -----------------
function openDataTransferModal(selectedOnly = false) {
  exportSelectedOnly = Boolean(selectedOnly);
  pendingImport = null;
  document.getElementById('taskImportFile').value = '';
  document.getElementById('taskImportFormat').value = 'auto';
  document.getElementById('taskImportCourseName').value = '';
  document.getElementById('taskImportCourseNameGroup').hidden = true;
  document.getElementById('learningSuiteImportInstructions').hidden = true;
  document.getElementById('taskImportUpdateMatchesGroup').hidden = true;
  document.getElementById('taskImportUpdateMatches').checked = true;
  document.getElementById('taskImportPreview').textContent = 'Choose a file to preview its rows.';
  document.getElementById('btnImportTasks').disabled = true;
  document.getElementById('btnExportTasks').textContent = exportSelectedOnly ? 'Download selected tasks' : 'Download tasks';
  updateExportHint();
  dataTransferModal.classList.remove('hidden');
  previewTaskImport();
}

function updateExportHint() {
  const format = document.getElementById('taskExportFormat').value;
  const hints = {
    json: "JSON preserves this app's folders, custom fields, project settings, and task dependencies.",
    csv: 'Generic CSV includes task fields, full folder paths, dependencies, and custom-field columns.',
    planner: 'Planner profile CSV follows common Planner spreadsheet columns and includes the full folder path. Planner’s documented export is Excel; this file is a spreadsheet interchange format, not a direct upload to Planner.',
    monday: 'monday.com profile CSV uses Item, Group, Status, Priority, and date columns, plus folder paths and custom fields.',
    clickup: 'ClickUp profile CSV uses Task Name, List Name, Status, Priority, dates, tags, and custom-field columns.'
  };
  const selectionHint = exportSelectedOnly
    ? ` Exporting ${pluralize(tasks.filter(task => selectedTaskIds.has(task.id)).length, 'selected task')}.`
    : '';
  document.getElementById('taskExportHint').textContent = `${hints[format] || hints.json}${selectionHint}`;
}

function closeDataTransferModal() {
  dataTransferModal.classList.add('hidden');
  pendingImport = null;
}

function downloadFile(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function transferFilename(ext) {
  const name = (currentProject?.name || 'project').normalize('NFKD').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  return `${name || 'project'}-tasks.${ext}`;
}

function ganttFilename() {
  const name = (currentProject?.name || 'project').normalize('NFKD').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  return `${name || 'project'}-gantt.svg`;
}

function taskTransferRecords(sourceTasks = tasks) {
  return sourceTasks.map(task => {
    const folder = folders.find(item => item.id === task.folder_id);
    const folderPath = getFolderPath(task.folder_id, folders);
    return {
      ...task,
      title: task.title,
      status: getTaskStatusLabel(task),
      status_group: task.status,
      folder_path: folderPath,
      bucket_name: folderPath.split(' / ').at(-1) || '',
      group_name: folderPath.split(' / ').at(-1) || '',
      list_name: folderPath.split(' / ').at(-1) || '',
      planner_status: task.status === 'done' ? 'Completed' : task.status === 'in_progress' ? 'In progress' : 'Not started',
      planner_priority: ({ urgent: 1, high: 2, medium: 3, low: 4 })[task.priority] || 3,
      monday_status: task.status === 'done' ? 'Done' : task.status === 'in_progress' ? 'Working on it' : 'Not started',
      monday_priority: ({ none: 'None', urgent: 'Critical', high: 'High', medium: 'Medium', low: 'Low' })[task.priority] || 'Medium',
      clickup_status: task.status === 'done' ? 'complete' : task.status === 'in_progress' ? 'in progress' : 'to do',
      clickup_priority: ({ none: 'none', urgent: 1, high: 2, medium: 3, low: 4 })[task.priority] ?? 3,
      labels: '',
      tags: '',
      dependencies: (task.dependencies || []).join(';'),
      ...(customFields.reduce((values, field) => {
        values[`Custom: ${field.name}`] = task.custom_values?.[field.id] ?? '';
        return values;
      }, {})),
      _folder: folder,
    };
  });
}

function exportTasks() {
  const format = document.getElementById('taskExportFormat').value;
  const sourceTasks = exportSelectedOnly ? tasks.filter(task => selectedTaskIds.has(task.id)) : tasks;
  if (!sourceTasks.length) {
    alert('Select at least one task to export.');
    return;
  }
  if (format === 'json') {
    const selectedIds = new Set(sourceTasks.map(task => task.id));
    const includedFolderIds = new Set();
    if (exportSelectedOnly) {
      sourceTasks.forEach(task => {
        let folder = folders.find(item => item.id === task.folder_id);
        const visited = new Set();
        while (folder && !visited.has(folder.id)) {
          visited.add(folder.id);
          includedFolderIds.add(folder.id);
          folder = folders.find(item => item.id === folder.parent_id);
        }
      });
    }
    const backup = {
      format: 'myplan-task-backup',
      version: 1,
      exported_at: new Date().toISOString(),
      project: currentProject,
      folders: exportSelectedOnly ? folders.filter(folder => includedFolderIds.has(folder.id)) : folders,
      custom_fields: customFields,
      tasks: sourceTasks.map(task => exportSelectedOnly
        ? { ...task, dependencies: (task.dependencies || []).filter(id => selectedIds.has(id)) }
        : task)
    };
    downloadFile(transferFilename('json'), JSON.stringify(backup, null, 2), 'application/json;charset=utf-8');
    return;
  }

  const profile = getCsvProfile(format);
  const records = taskTransferRecords(sourceTasks);
  const headers = profile.map(([header]) => header);
  headers.push('Repeat Frequency', 'Repeat Interval', 'Repeat Until');
  for (const field of customFields) headers.push(`Custom: ${field.name}`);
  const rows = records.map(task => Object.fromEntries([
    ...profile.map(([header, getValue]) => [header, getValue(task)]),
    ['Repeat Frequency', task.repeat_frequency || ''],
    ['Repeat Interval', task.repeat_frequency ? task.repeat_interval : ''],
    ['Repeat Until', task.repeat_until || ''],
    ...customFields.map(field => [`Custom: ${field.name}`, task.custom_values?.[field.id] ?? ''])
  ]));
  downloadFile(transferFilename('csv'), '\uFEFF' + serializeCsv(headers, rows), 'text/csv;charset=utf-8');
}

function previewTaskImport() {
  const file = document.getElementById('taskImportFile').files[0];
  const preview = document.getElementById('taskImportPreview');
  const importButton = document.getElementById('btnImportTasks');
  const chosenFormat = document.getElementById('taskImportFormat').value;
  const existingPending = pendingImport;
  const isCanvasHtml = chosenFormat === 'canvas_html';
  const isHtmlFile = /\.html?$/i.test(file?.name || '');
  let isLearningSuiteFile = chosenFormat === 'learning_suite_html' || (isHtmlFile && !isCanvasHtml);
  document.getElementById('taskImportCourseNameGroup').hidden = !isLearningSuiteFile;
  document.getElementById('learningSuiteImportInstructions').hidden = !isLearningSuiteFile;
  document.getElementById('canvasHtmlImportInstructions').hidden = !isCanvasHtml;
  document.getElementById('taskImportUpdateMatchesGroup').hidden = !isLearningSuiteFile && !isCanvasHtml;
  pendingImport = null;
  importButton.disabled = true;
  if (!file) { preview.textContent = 'Choose a file to preview its rows.'; return; }
  const reader = new FileReader();
  reader.onload = () => {
    const content = String(reader.result || '');
    try {
      if (isHtmlFile || chosenFormat === 'learning_suite_html' || isCanvasHtml) {
        const htmlSource = isCanvasHtml || (chosenFormat === 'auto' && detectCanvasAssignmentsHtml(content)) ? 'canvas' : 'learning_suite';
        isLearningSuiteFile = htmlSource === 'learning_suite';
        document.getElementById('taskImportCourseNameGroup').hidden = !isLearningSuiteFile;
        document.getElementById('learningSuiteImportInstructions').hidden = !isLearningSuiteFile;
        document.getElementById('canvasHtmlImportInstructions').hidden = isLearningSuiteFile;
        document.getElementById('taskImportUpdateMatchesGroup').hidden = false;
        if (htmlSource === 'canvas') {
          const parsed = parseCanvasAssignmentsHtml(content, { courseName: document.getElementById('taskImportCourseName').value });
          const mergePreview = previewLearningSuiteMatches(parsed.backup, folders, tasks, loadLearningSuiteSyncMap(parsed.courseId, 'canvas'));
          pendingImport = { type: 'canvas_html', data: parsed.backup, count: parsed.backup.tasks.length, skipped: 0, mergePreview };
          document.getElementById('taskImportUpdateMatchesGroup').hidden = false;
          const graded = parsed.gradedCount;
          preview.textContent = `Canvas Grades page: ${parsed.backup.tasks.length} assignments, ${graded} graded. Review and import; available assignment categories, group weights, and scores are included.`;
        } else {
        const courseNameField = document.getElementById('taskImportCourseName');
        const parsed = parseLearningSuiteHtml(content, courseNameField.value);
        if (!courseNameField.value) courseNameField.value = parsed.courseName;
        const mergePreview = previewLearningSuiteMatches(
          parsed.backup,
          folders,
          tasks,
          loadLearningSuiteSyncMap(parsed.courseId)
        );
        pendingImport = {
          type: 'learning_suite_html', data: parsed.backup,
          count: parsed.backup.tasks.length, skipped: 0, mergePreview
        };
        const mergeEnabled = document.getElementById('taskImportUpdateMatches').checked;
        const updates = mergeEnabled ? mergePreview.updated : 0;
        const adds = mergeEnabled ? mergePreview.added : parsed.backup.tasks.length;
        const ambiguous = mergeEnabled ? mergePreview.ambiguous : 0;
        const existingCategories = parsed.backup.folders.filter(folder => folder.parent_id && mergePreview.matchedFolders.has(folder.id)).length;
        const categoryCount = parsed.backup.folders.filter(folder => folder.parent_id).length;
        const newCategories = Math.max(0, categoryCount - existingCategories);
        preview.textContent = `BYU Learning Suite: ${pluralize(parsed.backup.tasks.length, 'assignment')}, ${pluralize(parsed.backup.folders.length - 1, 'category')}, ${pluralize(parsed.gradedCount, 'graded item')}. Ready to add ${pluralize(adds, 'task')} and update ${pluralize(updates, 'matching task')}; ${pluralize(newCategories, 'category folder')} will be added and ${pluralize(existingCategories, 'folder')} refreshed. ${ambiguous} ambiguous title match(es) will be skipped.`;
        }
      } else if (file.name.toLowerCase().endsWith('.json') || content.trimStart().startsWith('{')) {
        const backup = JSON.parse(content);
        const rows = Array.isArray(backup) ? backup : backup.tasks;
        if (!Array.isArray(rows)) throw new Error('The JSON file does not contain a tasks array.');
        const validCount = rows.filter(row => String(row.title || row.name || row.task_name || '').trim()).length;
        pendingImport = { type: 'json', data: backup, count: validCount, skipped: rows.length - validCount };
        preview.textContent = `MyPlan/JSON data: ${pluralize(validCount, 'task')} ready; ${pluralize(rows.length - validCount, 'row')} without a task name will be skipped. Folders and custom fields: ${backup.folders?.length || 0} / ${backup.custom_fields?.length || 0}.`;
      } else {
        const { headers, records } = parseCsv(content);
        if (!headers.length) throw new Error('No CSV header row was found.');
        const chosen = document.getElementById('taskImportFormat').value;
        const profile = chosen === 'auto' ? detectCsvProfile(headers) : chosen;
        const mapped = records.map(record => normalizeImportRow(record, headers));
        const validRows = mapped.filter(row => row.title);
        const skipped = mapped.length - validRows.length;
        const known = new Set(['taskid', 'id', 'customtaskid', 'taskcustomid', 'myplantaskid', 'myplandependencies', 'taskname', 'tasktitle', 'title', 'name', 'item', 'task', 'description', 'taskcontent', 'notes', 'details', 'status', 'statusgroup', 'taskstatusgroup', 'progress', 'taskstatus', 'priority', 'folderpath', 'foldernamepath', 'folder', 'bucketname', 'group', 'groupname', 'listname', 'lists', 'list', 'startdate', 'startdatetext', 'start', 'starttime', 'remindertime', 'duedate', 'duedatetext', 'deadline', 'date', 'duetime', 'duedatetime', 'taskopensat', 'opensat', 'openat', 'progresspercent', 'completion', 'percentcomplete', 'earnedpoints', 'pointsreceived', 'maxpoints', 'pointstotal', 'gradeoverride', 'grade', 'gradepercent', 'weightoverride', 'gradeweight', 'dependencies', 'dependson', 'predecessors']);
        known.add('extracredit');
        known.add('myplanextracredit');
        known.add('bonuswork');
        const unknown = headers.filter(header => !known.has(normalizeHeader(header)));
        pendingImport = { type: 'csv', profile, headers, records, mapped, count: validRows.length, skipped };
        const sample = validRows.slice(0, 5).map(row => row.title).join(' · ');
        preview.textContent = `${profileLabel(profile)} CSV: ${pluralize(validRows.length, 'task')} ready; ${pluralize(skipped, 'row')} without a task name will be skipped. ${pluralize(unknown.length, 'custom column')}: ${unknown.map(header => header.replace(/^custom\s*:\s*/i, '')).join(', ') || 'none'}.${sample ? ` Sample: ${sample}` : ''}`;
      }
      const missingCourseName = isLearningSuiteFile && !document.getElementById('taskImportCourseName').value.trim();
      importButton.disabled = !pendingImport.count || currentProjectAccess !== 'edit' || missingCourseName;
    } catch (error) {
      const needsCourseName = isLearningSuiteFile && /does not show the course name/i.test(error.message);
      preview.textContent = needsCourseName
        ? 'This saved page does not show a readable course name. Enter the course name above, then preview again.'
        : `Could not read this file: ${error.message}`;
      pendingImport = null;
    }
  };
  reader.onerror = () => { preview.textContent = 'Could not read the selected file.'; };
  reader.readAsText(file);
}

function profileLabel(profile) {
  return ({ planner: 'Microsoft Planner', monday: 'monday.com', clickup: 'ClickUp', generic: 'Generic' })[profile] || 'Generic';
}

function parseTransferDate(value) {
  return parseTransferDateValue(value);
}

function parseTransferNumber(value) {
  if (value === '' || value == null) return null;
  const number = Number(String(value).replace(/[%,$\s]/g, ''));
  return Number.isFinite(number) ? number : null;
}

function normalizeTransferStatus(value, progressValue = '') {
  const status = String(value || '').toLowerCase().replace(/[_-]/g, ' ');
  if (/complete|finished|closed|done/.test(status)) return 'done';
  if (/^(todo|to do|not active|not started|open|new|pending)$/.test(status)) return 'todo';
  if (/progress|working|active|started|in work/.test(status)) return 'in_progress';
  const progress = parseTransferNumber(progressValue || value);
  return progress >= 100 ? 'done' : progress > 0 ? 'in_progress' : 'todo';
}

function isBuiltInStatusLabel(value) {
  return /^(todo|to do|not active|not started|open|new|pending|in progress|active|working|done|completed|complete|finished|closed)$/i
    .test(String(value || '').trim().replace(/[_-]/g, ' '));
}

function getTaskStatusLabel(task) {
  if (task?.status_label?.trim()) return task.status_label.trim();
  return projectStatusOptions()[task?.status]?.[0] || ({ todo: 'To do', in_progress: 'Doing', done: 'Finished' })[task?.status] || 'To do';
}

function projectStatusOptions() {
  try {
    const options = JSON.parse(currentProject?.status_options_json || '{}');
    return {
      todo: Array.isArray(options.todo) && options.todo.length ? options.todo : ['To do'],
      in_progress: Array.isArray(options.in_progress) && options.in_progress.length ? options.in_progress : ['Doing'],
      done: Array.isArray(options.done) && options.done.length ? options.done : ['Finished']
    };
  } catch {
    return { todo: ['To do'], in_progress: ['Doing'], done: ['Finished'] };
  }
}

function populateTaskStatusOptions(group, selectedLabel = '') {
  const select = document.getElementById('taskStatusLabel');
  const statusOptions = projectStatusOptions();
  const options = Object.entries(statusOptions).flatMap(([statusGroup, labels]) => labels.map(label => ({
    value: `${statusGroup}::${label}`, label, group: statusGroup
  })));
  const selected = options.find(option => option.group === group && option.label === selectedLabel)
    || options.find(option => option.group === group)
    || options[0];
  select.replaceChildren(...options.map(({ value, label, group: statusGroup }) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    option.dataset.group = statusGroup;
    return option;
  }));
  if (selected) { select.value = selected.value; document.getElementById('taskStatus').value = selected.group; }
}

function normalizeTransferPriority(value, profile) {
  const priority = String(value ?? '').trim().toLowerCase();
  if (['none', 'no priority', 'no priority set'].includes(priority)) return 'none';
  if (['1', 'p0', 'urgent', 'critical'].includes(priority)) return 'urgent';
  if (['2', 'p1', 'high', 'important'].includes(priority)) return 'high';
  if (['4', 'p3', 'low'].includes(priority)) return 'low';
  if (['3', 'p2', 'normal', 'medium'].includes(priority)) return 'medium';
  if (profile === 'planner' && priority === '0') return 'urgent';
  return 'medium';
}

function normalizeImportTime(value) {
  return parseTransferTimeValue(value);
}

async function getOrCreateImportFolder(path, folderCache, weight = null) {
  const names = String(path || '').split(/\s*(?:\/|>|\\|\|)\s*/).map(name => name.trim()).filter(Boolean);
  let parentId = null;
  let accumulated = '';
  for (const name of names) {
    accumulated = accumulated ? `${accumulated} / ${name}` : name;
    let folder = folderCache.find(item => item.parent_id === parentId && item.name.toLowerCase() === name.toLowerCase());
    if (!folder) {
      folder = await api(`/api/projects/${currentProjectId}/folders`, {
        method: 'POST',
        body: JSON.stringify({ name, parent_id: parentId, weight_percent: names.length === 1 ? weight : 0 })
      });
      folders.push(folder);
      folderCache.push(folder);
    }
    parentId = folder.id;
  }
  return parentId || '';
}

async function ensureImportCustomFields(names, definitions = []) {
  const byName = new Map(customFields.map(field => [normalizeHeader(field.name), field.id]));
  const ids = {};
  for (const name of names) {
    const cleanName = String(name || '').trim().slice(0, 100);
    if (!cleanName) continue;
    const key = normalizeHeader(cleanName);
    let id = byName.get(key);
    if (!id) {
      const definition = definitions.find(field => normalizeHeader(field.name) === key);
      const allowedTypes = ['text', 'number', 'select', 'date', 'checkbox'];
      const fieldType = allowedTypes.includes(definition?.field_type) ? definition.field_type : 'text';
      let options = Array.isArray(definition?.options) ? definition.options : [];
      if (!options.length && definition?.options_json) {
        try { options = JSON.parse(definition.options_json); } catch { options = []; }
      }
      const created = await api(`/api/projects/${currentProjectId}/fields`, {
        method: 'POST', body: JSON.stringify({ name: cleanName, field_type: fieldType, options })
      });
      id = created.id;
      customFields.push({ ...created, name: cleanName, field_type: fieldType, options });
      byName.set(key, id);
    }
    ids[key] = id;
  }
  return ids;
}

function inferCsvCustomFieldDefinitions(names, rows) {
  return names.map(name => {
    const values = rows.map(row => Object.entries(row.custom || {})
      .find(([column]) => normalizeHeader(column) === normalizeHeader(name))?.[1])
      .map(value => String(value ?? '').trim()).filter(Boolean);
    const looksNumeric = values.length > 0 && values.every(value => parseTransferNumber(value) !== null);
    const hoursColumn = /time\s*estimate.*hours/i.test(name);
    const dateColumn = /date/i.test(name) && values.length > 0 && values.every(value => parseTransferDate(value));
    return { name, field_type: dateColumn ? 'date' : (looksNumeric || hoursColumn) ? 'number' : 'text' };
  });
}

function makeTaskImportPayload(row, profile, folderId, customValueIds) {
  const progressRaw = parseTransferNumber(row.progress) ?? (normalizeTransferStatus(row.status) === 'done' ? 100 : 0);
  const custom_values = {};
  for (const [name, value] of Object.entries(row.custom || {})) {
    const id = customValueIds[normalizeHeader(name)];
    if (id) custom_values[id] = value;
  }
  return {
    title: String(row.title || '').trim().slice(0, 200),
    description: String(row.description || '').slice(0, 2000),
    folder_id: folderId,
    status: ['todo', 'in_progress', 'done'].includes(row.status_group) ? row.status_group : normalizeTransferStatus(row.status, progressRaw),
    status_label: isBuiltInStatusLabel(row.status) ? '' : String(row.status || '').trim().slice(0, 60),
    priority: normalizeTransferPriority(row.priority, profile),
    start_date: parseTransferDate(row.start_date_text || row.start_date) || null,
    due_date: parseTransferDate(row.due_date_text || row.due_date) || null,
    start_time: normalizeImportTime(row.start_time) || normalizeImportTime(row.start_date_text) || normalizeImportTime(row.start_date) || null,
    due_time: normalizeImportTime(row.due_time) || normalizeImportTime(row.due_date_text) || normalizeImportTime(row.due_date) || null,
    open_at: String(row.open_at || '').match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/) ? row.open_at : null,
    progress: Math.max(0, Math.min(100, progressRaw || 0)),
    earned_points: parseTransferNumber(row.earned_points),
    max_points: parseTransferNumber(row.max_points),
    grade: parseTransferNumber(row.grade),
    weight_override: parseTransferNumber(row.weight_override),
    extra_credit: /^(?:1|true|yes|y)$/i.test(String(row.extra_credit || '').trim()),
    never_drop: /^(?:1|true|yes|y)$/i.test(String(row.never_drop || '').trim()),
    repeat_frequency: ['daily', 'weekly', 'monthly', 'yearly'].includes(String(row.repeat_frequency || '').toLowerCase())
      ? String(row.repeat_frequency).toLowerCase() : '',
    repeat_interval: Math.max(1, Math.min(999, parseInt(row.repeat_interval, 10) || 1)),
    repeat_until: parseTransferDate(row.repeat_until) || null,
    dependencies: [],
    custom_values,
    _sourceId: row.id || '',
    _sourceDependencies: String(row.dependencies || '').split(/[;|]/).map(value => value.trim()).filter(Boolean)
  };
}

async function importTasks() {
  if (!pendingImport || currentProjectAccess !== 'edit') return;
  const button = document.getElementById('btnImportTasks');
  const preview = document.getElementById('taskImportPreview');
  button.disabled = true;
  let createdCount = 0;
  let updatedCount = 0;
  let updatedFolderCount = 0;
  let ambiguousCount = 0;
  try {
    const data = pendingImport;
    const isLearningSuite = data.type === 'learning_suite_html';
    const isCanvas = data.type === 'canvas' || data.type === 'canvas_html';
    const isExternalSync = isLearningSuite || isCanvas;
    const syncSource = isCanvas ? 'canvas' : 'learning_suite';
    const updateMatches = isExternalSync && document.getElementById('taskImportUpdateMatches').checked;
    const learningSuiteCourseId = data.data?.source?.course_id || 'unknown';
    const syncMap = isExternalSync ? loadLearningSuiteSyncMap(learningSuiteCourseId, syncSource) : null;
    let normalizedRows = [];
    let folderSourceMap = new Map();
    let customValueIds = {};
    let sourceFieldIdMap = new Map();
    let fieldNames = [];

    if (data.type === 'csv') {
      normalizedRows = data.mapped.map(row => ({ ...row, folder_path: row.folder_path || '' })).filter(row => row.title);
      fieldNames = [...new Set(normalizedRows.flatMap(row => Object.keys(row.custom || {})))];
      customValueIds = await ensureImportCustomFields(fieldNames, inferCsvCustomFieldDefinitions(fieldNames, normalizedRows));
    } else {
      const backup = data.data;
      const sourceFields = backup.custom_fields || backup.customFields || [];
      fieldNames = sourceFields.map(field => field.name).filter(Boolean);
      customValueIds = await ensureImportCustomFields(fieldNames, sourceFields);
      sourceFields.forEach(field => {
        const targetId = customValueIds[normalizeHeader(field.name)];
        if (field.id && targetId) sourceFieldIdMap.set(field.id, targetId);
      });
      const sourceFolders = backup.folders || [];
      for (const folder of [...sourceFolders].sort((a, b) => folderDepth(a, sourceFolders) - folderDepth(b, sourceFolders))) {
        const parentId = folder.parent_id ? folderSourceMap.get(folder.parent_id) || null : null;
        const mappedId = isExternalSync ? syncMap.folders[folder.id] : null;
        let match = mappedId ? folders.find(item => item.id === mappedId && item.parent_id === parentId) : null;
        if (!match) match = folders.find(item => item.parent_id === parentId && item.name.toLowerCase() === String(folder.name).toLowerCase());
        let id = match?.id;
        if (!id) {
          const made = await api(`/api/projects/${currentProjectId}/folders`, {
            method: 'POST', body: JSON.stringify({
              name: folder.name, parent_id: parentId, description: folder.description || '', color: folder.color || '',
              weight_percent: Number(folder.weight_percent) || 0, drop_lowest_count: Number(folder.drop_lowest_count) || 0,
              drop_highest_count: Number(folder.drop_highest_count) || 0,
              target_grade: Number(folder.target_grade) || 100,
              bonus_cap_enabled: Boolean(folder.bonus_cap_enabled),
              ...(folder.grade_enabled === undefined ? {} : { grade_enabled: Boolean(folder.grade_enabled) })
            })
          });
          folders.push(made); id = made.id;
        } else if (isExternalSync) {
          const isCourseRoot = !folder.parent_id;
          const nextWeight = isCourseRoot ? (Number(match.weight_percent) || 0) : (Number(folder.weight_percent) || 0);
          const nextDropLowest = isCourseRoot ? (Number(match.drop_lowest_count) || 0) : (Number(folder.drop_lowest_count) || 0);
          const nextDropHighest = isCourseRoot ? (Number(match.drop_highest_count) || 0) : (Number(folder.drop_highest_count) || 0);
          const nextName = String(folder.name || match.name);
          const nextBonusCap = isCourseRoot ? Boolean(match.bonus_cap_enabled) : Boolean(folder.bonus_cap_enabled);
          const nextGradeEnabled = folder.grade_enabled === undefined ? Boolean(match.grade_enabled) : Boolean(folder.grade_enabled);
          if (match.name !== nextName || Number(match.weight_percent) !== nextWeight
            || Number(match.drop_lowest_count) !== nextDropLowest || Number(match.drop_highest_count) !== nextDropHighest
            || Boolean(match.bonus_cap_enabled) !== nextBonusCap
            || (folder.grade_enabled !== undefined && Boolean(match.grade_enabled) !== nextGradeEnabled)) {
            await api(`/api/folders/${match.id}`, {
              method: 'PUT',
              body: JSON.stringify({
                name: nextName, parent_id: parentId, description: match.description || '', color: match.color || '',
                weight_percent: nextWeight, drop_lowest_count: nextDropLowest, drop_highest_count: nextDropHighest,
                target_grade: Number(match.target_grade) || 100,
                bonus_cap_enabled: nextBonusCap,
                grade_enabled: nextGradeEnabled
              })
            });
            Object.assign(match, { name: nextName, weight_percent: nextWeight, drop_lowest_count: nextDropLowest,
              drop_highest_count: nextDropHighest, bonus_cap_enabled: nextBonusCap, grade_enabled: nextGradeEnabled });
            updatedFolderCount += 1;
          }
        }
        folderSourceMap.set(folder.id, id);
        if (isExternalSync) syncMap.folders[folder.id] = id;
      }
      if (isExternalSync) saveLearningSuiteSyncMap(learningSuiteCourseId, syncMap, syncSource);
      const sourceTasks = Array.isArray(backup) ? backup : (backup.tasks || []);
      normalizedRows = sourceTasks.map(task => ({
        ...task,
        title: task.title || task.name || task.task_name,
        custom_values: task.custom_values || task.customValues || {},
        _sourceId: task.id || '',
        _sourceDependencies: task.dependencies || [],
        _json: true
      })).filter(row => String(row.title || '').trim());
    }

    const gradeValueNames = [
      ['earned_points', 'Earned Points'],
      ['max_points', 'Maximum Points'],
      ['grade', 'Grade Override (%)']
    ];
    const rowsNeedingGradeCustomFields = normalizedRows.filter(row => {
      const hasGrade = gradeValueNames.some(([key]) => row[key] !== null && row[key] !== undefined && row[key] !== '');
      if (!hasGrade) return false;
      if (data.type !== 'csv' && row.folder_id) return !isFolderGraded(folderSourceMap.get(row.folder_id) || '');
      const path = String(row.folder_path || row.folder || row.bucket_name || row.bucket || row.group || row.list_name || row.list || '')
        .split(/\s*(?:\/|>|\\|\|)\s*/).filter(Boolean);
      let parentId = null;
      let folderId = '';
      for (const name of path) {
        const folder = folders.find(item => (item.parent_id || null) === parentId && item.name.toLowerCase() === name.toLowerCase());
        if (!folder) { folderId = ''; break; }
        folderId = folder.id;
        parentId = folder.id;
      }
      return !isFolderGraded(folderId);
    });
    const presentGradeFields = rowsNeedingGradeCustomFields.length
      ? gradeValueNames.filter(([key]) => rowsNeedingGradeCustomFields.some(row => row[key] !== null && row[key] !== undefined && row[key] !== ''))
      : [];
    if (presentGradeFields.length) {
      const gradeFields = await ensureImportCustomFields(
        presentGradeFields.map(([, name]) => name),
        presentGradeFields.map(([, name]) => ({ name, field_type: 'number' }))
      );
      customValueIds = { ...customValueIds, ...gradeFields };
    }

    const folderCache = [...folders];
    const sourceTaskIdMap = new Map();
    const tasksToLink = [];
    const tasksToCreate = [];
    const claimedExistingTaskIds = new Set();
    for (const row of normalizedRows) {
      const path = row.folder_path || row.folder || row.bucket_name || row.bucket || row.group || row.list_name || row.list || '';
      const folderId = data.type !== 'csv' && row.folder_id
        ? folderSourceMap.get(row.folder_id) || ''
        : await getOrCreateImportFolder(path, folderCache);
      let payload;
      if (row._json) {
        const custom_values = {};
        for (const [sourceId, value] of Object.entries(row.custom_values || {})) {
          const mappedId = sourceFieldIdMap.get(sourceId);
          if (mappedId && value != null) custom_values[mappedId] = value;
        }
        payload = {
          title: String(row.title).trim().slice(0, 200), description: String(row.description || '').slice(0, 2000),
          folder_id: folderId, status: ['todo', 'in_progress', 'done'].includes(row.status) ? row.status : 'todo',
          status_label: String(row.status_label || '').trim().slice(0, 60),
          priority: ['none', 'low', 'medium', 'high', 'urgent'].includes(row.priority) ? row.priority : 'medium',
          start_date: row.start_date || null, due_date: row.due_date || null, start_time: row.start_time || null,
          due_time: row.due_time || null, open_at: row.open_at || null, progress: Number(row.progress) || 0,
          color: row.color || '', earned_points: row.earned_points ?? null, max_points: row.max_points ?? null,
          grade: row.grade ?? null, weight_override: row.weight_override ?? null,
          repeat_frequency: ['daily', 'weekly', 'monthly', 'yearly'].includes(String(row.repeat_frequency || '').toLowerCase())
            ? String(row.repeat_frequency).toLowerCase() : '',
          repeat_interval: Math.max(1, Math.min(999, Number(row.repeat_interval) || 1)),
          repeat_until: row.repeat_until || null,
          extra_credit: /^(?:1|true|yes|y)$/i.test(String(row.extra_credit || '').trim()),
          never_drop: /^(?:1|true|yes|y)$/i.test(String(row.never_drop || '').trim()),
          custom_values, dependencies: []
        };
        row._sourceDependencies = row._sourceDependencies || [];
      } else {
        payload = makeTaskImportPayload(row, data.profile, folderId, customValueIds);
      }
      if (!isFolderGraded(folderId)) {
        for (const [key, name] of gradeValueNames) {
          const value = row[key] ?? payload[key];
          const fieldId = customValueIds[normalizeHeader(name)];
          if (fieldId && value !== null && value !== undefined && value !== '') payload.custom_values[fieldId] = String(value);
          if (key !== 'weight_override') payload[key] = null;
        }
      }
      const sourceId = row._sourceId || payload._sourceId || row.id;
      let existing = null;
      if (isExternalSync && updateMatches) {
        const mappedTaskId = syncMap.tasks[String(sourceId || '')];
        existing = tasks.find(task => task.id === mappedTaskId && !claimedExistingTaskIds.has(task.id)) || null;
        if (!existing) {
          const candidates = tasks.filter(task => !claimedExistingTaskIds.has(task.id)
            && task.folder_id === folderId
            && normalizeTaskMatchTitle(task.title) === normalizeTaskMatchTitle(payload.title));
          if (candidates.length === 1) existing = candidates[0];
          else if (candidates.length > 1) {
            ambiguousCount += 1;
            continue;
          }
        }
      }

      if (existing) {
        claimedExistingTaskIds.add(existing.id);
        const hasGrade = row.earned_points !== null && row.earned_points !== undefined;
        const updatePayload = {
          ...payload,
          description: payload.description || existing.description || '',
          status: hasGrade ? 'done' : existing.status,
          status_label: existing.status_label || '',
          priority: existing.priority || payload.priority,
          start_date: payload.start_date || null,
          start_time: payload.start_time || null,
          due_date: payload.due_date || null,
          due_time: payload.due_time || null,
          open_at: existing.open_at || null,
          repeat_frequency: payload.repeat_frequency || existing.repeat_frequency || '',
          repeat_interval: payload.repeat_frequency ? payload.repeat_interval : (existing.repeat_interval || 1),
          repeat_until: payload.repeat_frequency ? payload.repeat_until : (existing.repeat_until || null),
          progress: hasGrade ? 100 : (Number(existing.progress) || 0),
          color: existing.color || '',
          custom_values: { ...(existing.custom_values || {}), ...(payload.custom_values || {}) },
          dependencies: existing.dependencies || []
        };
        await api(`/api/tasks/${existing.id}`, { method: 'PUT', body: JSON.stringify(updatePayload) });
        updatedCount += 1;
        if (sourceId) {
          sourceTaskIdMap.set(String(sourceId), existing.id);
          syncMap.tasks[String(sourceId)] = existing.id;
        }
      } else {
        tasksToCreate.push({ sourceId, payload, sourceDependencies: row._sourceDependencies || payload._sourceDependencies || [] });
      }
      if (isExternalSync) saveLearningSuiteSyncMap(learningSuiteCourseId, syncMap, syncSource);
      preview.textContent = `Processed ${createdCount + updatedCount + tasksToCreate.length} of ${normalizedRows.length} assignments (${createdCount + tasksToCreate.length} added, ${updatedCount} updated).`;
    }

    for (let index = 0; index < tasksToCreate.length; index += 50) {
      const batch = tasksToCreate.slice(index, index + 50);
      const result = await api(`/api/projects/${currentProjectId}/tasks/bulk-create`, {
        method: 'POST', body: JSON.stringify({ tasks: batch.map(item => item.payload) })
      });
      result.tasks.forEach((created, batchIndex) => {
        const item = batch[batchIndex];
        createdCount += 1;
        if (item.sourceId) {
          sourceTaskIdMap.set(String(item.sourceId), created.id);
          if (isExternalSync) syncMap.tasks[String(item.sourceId)] = created.id;
        }
        tasksToLink.push({ id: created.id, sourceDependencies: item.sourceDependencies });
      });
    }
    if (isExternalSync && tasksToCreate.length) saveLearningSuiteSyncMap(learningSuiteCourseId, syncMap, syncSource);

    const dependencyUpdates = tasksToLink.map(item => ({
      task_id: item.id,
      dependencies: item.sourceDependencies.map(value => sourceTaskIdMap.get(String(value))).filter(Boolean)
    })).filter(item => item.dependencies.length > 0);
    for (let index = 0; index < dependencyUpdates.length; index += 50) {
      await api(`/api/projects/${currentProjectId}/tasks/bulk-dependencies`, {
        method: 'PATCH', body: JSON.stringify({ tasks: dependencyUpdates.slice(index, index + 50) })
      });
    }
    await loadProjectWorkspace();
    preview.textContent = isLearningSuite
      ? `Learning Suite import complete: ${pluralize(createdCount, 'task')} added, ${pluralize(updatedCount, 'task')} updated, ${pluralize(updatedFolderCount, 'category folder')} refreshed${ambiguousCount ? `, ${pluralize(ambiguousCount, 'ambiguous match')} skipped` : ''}.`
      : isCanvas
        ? `Canvas import complete: ${pluralize(createdCount, 'task')} added, ${pluralize(updatedCount, 'task')} updated, ${pluralize(updatedFolderCount, 'assignment group')} refreshed${ambiguousCount ? `, ${pluralize(ambiguousCount, 'ambiguous title match')} skipped` : ''}.`
        : `Import complete: ${pluralize(createdCount, 'task')} added. ${pluralize(data.skipped || 0, 'nameless row')} skipped.`;
    pendingImport = null;
    setTimeout(closeDataTransferModal, 900);
  } catch (error) {
    preview.textContent = `Import stopped after ${pluralize(createdCount + updatedCount, 'task')}: ${error.message}. Completed adds and updates remain in the project; preview and retry the remaining items.`;
  } finally {
    button.disabled = currentProjectAccess !== 'edit' || !pendingImport;
  }
}

function folderDepth(folder, allFolders) {
  const byId = new Map(allFolders.map(item => [item.id, item]));
  let depth = 0, cursor = folder, seen = new Set();
  while (cursor?.parent_id && !seen.has(cursor.id)) { seen.add(cursor.id); cursor = byId.get(cursor.parent_id); depth += 1; }
  return depth;
}

function exportGanttSvg(format = 'svg') {
  const namespace = 'http://www.w3.org/2000/svg';
  const themeStyle = getComputedStyle(document.documentElement);
  const themeColors = format === 'pdf' ? {
    background: '#ffffff', surface: '#ffffff', border: '#d0d5dd', text: '#17212b',
    softText: '#344054', mutedText: '#667085', accent: '#178c78', info: '#176b87', warning: '#b54708'
  } : {
    background: themeStyle.getPropertyValue('--bg').trim() || '#070c14',
    surface: themeStyle.getPropertyValue('--card-bg').trim() || '#0d1420',
    border: themeStyle.getPropertyValue('--card-border').trim() || '#23404a',
    text: themeStyle.getPropertyValue('--text-main').trim() || '#f1f7f5',
    softText: themeStyle.getPropertyValue('--text-soft').trim() || '#c8ded9',
    mutedText: themeStyle.getPropertyValue('--text-muted').trim() || '#8fa6a6',
    accent: themeStyle.getPropertyValue('--accent-1').trim() || '#38d8aa',
    info: themeStyle.getPropertyValue('--accent-2').trim() || '#25c2fd',
    warning: themeStyle.getPropertyValue('--warning').trim() || '#f2c66d'
  };
  const sidebar = document.getElementById('ganttSidebarCol');
  const header = document.getElementById('ganttTimelineHeader');
  const bars = document.getElementById('ganttBarsContainer');
  const overlay = document.getElementById('ganttSvgLines');
  const hiddenSidebar = document.getElementById('ganttViewport').classList.contains('gantt-sidebar-hidden');
  const sideWidth = hiddenSidebar ? 0 : sidebar.getBoundingClientRect().width;
  const headerHeight = header.getBoundingClientRect().height;
  const contentWidth = Math.max(header.scrollWidth, bars.scrollWidth);
  const contentHeight = Math.max(bars.scrollHeight, 18);
  const width = sideWidth + contentWidth;
  const height = headerHeight + contentHeight;
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('xmlns', namespace);
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('role', 'img');
  const title = document.createElementNS(namespace, 'title');
  title.textContent = `${currentProject?.name || 'Project'} Gantt chart`;
  svg.appendChild(title);
  const add = (tag, attrs = {}, parent = svg) => {
    const node = document.createElementNS(namespace, tag);
    for (const [key, value] of Object.entries(attrs)) if (value !== null && value !== undefined) node.setAttribute(key, String(value));
    parent.appendChild(node); return node;
  };
  add('rect', { x: 0, y: 0, width, height, fill: themeColors.background });
  if (!hiddenSidebar) add('rect', { x: 0, y: 0, width: sideWidth, height, fill: themeColors.surface });
  add('rect', { x: 0, y: 0, width, height: headerHeight, fill: themeColors.surface });

  [...header.children].forEach(cell => {
    const x = sideWidth + cell.offsetLeft;
    const dayColor = getComputedStyle(cell).backgroundColor;
    add('rect', { x, y: 0, width: cell.offsetWidth, height: headerHeight, fill: dayColor === 'rgba(0, 0, 0, 0)' ? themeColors.surface : dayColor, stroke: themeColors.border, 'stroke-width': 1 });
    const text = add('text', { x: x + cell.offsetWidth / 2, y: headerHeight / 2 + 4, fill: themeColors.softText, 'font-size': 11, 'text-anchor': 'middle', 'font-family': 'Arial, sans-serif' });
    text.textContent = cell.textContent.trim();
  });

  bars.querySelectorAll('.gantt-calendar-band').forEach(band => {
    const fill = band.classList.contains('holiday') ? themeColors.warning : band.classList.contains('today') ? themeColors.accent : themeColors.mutedText;
    const opacity = band.classList.contains('holiday') ? 0.10 : 0.045;
    add('rect', {
      x: sideWidth + parseFloat(band.style.left || '0'), y: headerHeight,
      width: parseFloat(band.style.width || '0'), height: contentHeight, fill, opacity
    });
  });

  const rowNodes = [...bars.children].filter(node => node.classList.contains('gantt-folder-row') || node.classList.contains('gantt-row'));
  const sidebarNodes = [...sidebar.children];
  rowNodes.forEach((row, index) => {
    const rowY = headerHeight + row.offsetTop;
    const isFolder = row.classList.contains('gantt-folder-row');
    const rowHeight = row.offsetHeight || (isFolder ? 18 : 42);
    if (isFolder) {
      const labelCell = sidebarNodes[index];
      if (labelCell && !hiddenSidebar) {
        const color = getComputedStyle(labelCell).borderLeftColor || themeColors.mutedText;
        add('rect', { x: 0, y: rowY, width: sideWidth, height: rowHeight, fill: themeColors.surface });
        add('rect', { x: 0, y: rowY, width: 3, height: rowHeight, fill: color });
        const label = add('text', { x: parseFloat(labelCell.style.paddingLeft || '12'), y: rowY + rowHeight - 5, fill: themeColors.mutedText, 'font-size': 10, 'font-family': 'Arial, sans-serif' });
        label.textContent = labelCell.textContent;
      }
      const span = row.querySelector('.gantt-folder-span');
      if (span && !span.hidden) {
        const color = getComputedStyle(span).borderTopColor || themeColors.mutedText;
        const x = sideWidth + parseFloat(span.style.left || '0');
        const spanWidth = parseFloat(span.style.width || '0');
        add('line', { x1: x, x2: x + spanWidth, y1: rowY + 13, y2: rowY + 13, stroke: color, 'stroke-width': 2, opacity: 0.7 });
        const labelNode = span.querySelector('.gantt-folder-span-label');
        if (labelNode) {
          const label = add('text', { x: x + 3, y: rowY + 9, fill: color, 'font-size': 9, 'font-family': 'Arial, sans-serif' });
          label.textContent = labelNode.textContent;
        }
      }
    } else {
      if (!hiddenSidebar && sidebarNodes[index]) {
        add('rect', { x: 0, y: rowY, width: sideWidth, height: rowHeight, fill: themeColors.surface, stroke: themeColors.border, 'stroke-width': 1 });
        const label = add('text', { x: parseFloat(sidebarNodes[index].style.paddingLeft || '12'), y: rowY + rowHeight / 2 + 4, fill: themeColors.text, 'font-size': 12, 'font-family': 'Arial, sans-serif' });
        label.textContent = sidebarNodes[index].textContent;
      }
      add('line', { x1: sideWidth, x2: width, y1: rowY + rowHeight, y2: rowY + rowHeight, stroke: themeColors.border, 'stroke-width': 1 });
      // A recurring task has one chart row but a separate bar for each occurrence, so export them all.
      const taskBars = bars.querySelectorAll(`.gantt-bar-item[data-task-id="${CSS.escape(row.dataset.taskId || '')}"]`);
      taskBars.forEach(bar => {
        if (bar.hidden) return;
        const x = sideWidth + parseFloat(bar.style.left || '0');
        const y = headerHeight + parseFloat(bar.style.top || '0');
        const w = parseFloat(bar.style.width || '0');
        const h = bar.offsetHeight || 24;
        const fill = getComputedStyle(bar).backgroundColor;
        add('rect', { x, y, width: w, height: h, rx: 4, fill });
        const progress = bar.querySelector('.gantt-bar-progress');
        if (progress) add('rect', { x, y, width: Math.min(w, w * parseFloat(progress.style.width || '0') / 100), height: h, rx: 4, fill: getComputedStyle(progress).backgroundColor });
        const label = add('text', { x: x + 7, y: y + h / 2 + 4, fill: getComputedStyle(bar).color, 'font-size': 11, 'font-family': 'Arial, sans-serif' });
        label.textContent = bar.querySelector('span')?.textContent || '';
      });
    }
  });

  const depGroup = add('g', { transform: `translate(${sideWidth},${headerHeight})`, fill: 'none', stroke: themeColors.info, 'stroke-width': 1.5, 'stroke-dasharray': '4 3', opacity: 0.75 });
  [...overlay.children].forEach(child => depGroup.appendChild(child.cloneNode(true)));
  const xml = new XMLSerializer().serializeToString(svg);
  if (format === 'pdf') {
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      alert('Allow pop-ups to export the Gantt chart as a PDF.');
      return;
    }
    const titleText = `${currentProject?.name || 'Project'} Gantt chart`;
    printWindow.document.open();
    printWindow.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(titleText)}</title><style>
      @page { size: ${Math.max(1, width)}px ${Math.max(1, height)}px; margin: 0; }
      * { box-sizing: border-box; }
      html, body { width: 100%; height: 100%; margin: 0; padding: 0; }
      body { color: #17212b; font: 12px Arial, sans-serif; }
      svg { display: block; width: 100%; height: 100%; }
    </style></head><body></body></html>`);
    printWindow.document.close();
    // Use the browser's print-to-PDF support instead of bundling a PDF generation library.
    const parsedSvg = new DOMParser().parseFromString(xml, 'image/svg+xml');
    const printSvg = printWindow.document.importNode(parsedSvg.documentElement, true);
    printWindow.document.body.appendChild(printSvg);
    printWindow.onafterprint = () => printWindow.close();
    printWindow.setTimeout(() => {
      printWindow.focus();
      printWindow.print();
    }, 100);
    return;
  }
  downloadFile(ganttFilename(), `<?xml version="1.0" encoding="UTF-8"?>\n${xml}`, 'image/svg+xml;charset=utf-8');
}

// ----------------- 1. Folders, Nested Subfolders & Hierarchical Grades -----------------
function renderFolderView() {
  const container = document.getElementById('folderTreeContainer');
  container.innerHTML = '';

  // Build once per render so folder traversal and task counts do not repeatedly scan both arrays.
  const folderIndex = buildFolderTaskIndex(folders, tasks);
  const rootFolders = folderIndex.childFoldersByParent.get('') || [];
  const hasGradedFolders = hasGradedCategories();
  document.getElementById('folderViewTabLabel').textContent = hasGradedFolders ? 'Folders & Grades' : 'Folders';
  document.querySelector('.grade-cards-grid').classList.toggle('completion-only', !hasGradedFolders);
  document.querySelectorAll('.grade-info-card').forEach(element => element.classList.toggle('hidden', !hasGradedFolders));
  const scopeSelect = document.getElementById('gradeScopeSelect');
  if (selectedStatsFolderId === undefined || (selectedStatsFolderId && !rootFolders.some(folder => folder.id === selectedStatsFolderId))) {
    selectedStatsFolderId = rootFolders[0]?.id || null;
  }
  scopeSelect.innerHTML = '<option value="">All coursework</option>' + rootFolders
    .map(folder => `<option value="${escapeHtml(folder.id)}">${escapeHtml(folder.name)}</option>`).join('');
  scopeSelect.value = selectedStatsFolderId || '';

  const gradeData = hasGradedFolders
    ? calculateFolderTreeGrades(selectedStatsFolderId, folderIndex)
    : calculateFolderTaskCounts(folderIndex);

  // Summary Metrics
  document.getElementById('valCurrentGrade').textContent = gradeData.currentGrade !== '--' ? `${gradeData.currentGrade}%` : '--';
  document.getElementById('valMaxGrade').textContent = `${gradeData.maxGrade}%`;
  document.getElementById('valMinGrade').textContent = `${gradeData.minGrade}%`;

  const scopedTasks = selectedStatsFolderId ? tasksInFolderSubtree(selectedStatsFolderId, folders, tasks, folderIndex) : tasks;
  const totalTasks = scopedTasks.length;
  const doneTasks = scopedTasks.filter(task => task.status === 'done').length;
  const progressPct = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;
  document.getElementById('valClassProgress').textContent = `${progressPct}%`;
  document.getElementById('subClassProgress').textContent = `${doneTasks} of ${pluralize(totalTasks, 'task')} finished`;
  document.querySelector('.grade-card.pace .grade-card-label').textContent = 'Overall Completion';
  document.getElementById('subCurrentGrade').textContent = selectedStatsFolderId
    ? `Current score for ${folders.find(folder => folder.id === selectedStatsFolderId)?.name || 'selected folder'}`
    : 'Weighted course points earned so far';

  if (rootFolders.length === 0 && tasks.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.style.cssText = 'text-align:center;padding:3rem;color:var(--text-muted);';
    emptyDiv.innerHTML = '<p>No folders or tasks in this project yet.</p>';
    const createBtn = document.createElement('button');
    createBtn.className = 'btn-primary edit-required';
    createBtn.style.marginTop = '1rem';
    createBtn.textContent = '+ Create Root Folder / Class';
    createBtn.addEventListener('click', () => openFolderModal());
    emptyDiv.appendChild(createBtn);
    container.appendChild(emptyDiv);
    updateBulkDeleteControls();
    return;
  }

  // Render each root folder with its nested subfolders
  rootFolders.forEach(root => {
    const rootBlock = renderFolderNode(root, 0, gradeData, folderIndex);
    container.appendChild(rootBlock);
  });

  // Render Unassigned / General tasks if any
  const unassignedTasks = folderIndex.tasksByFolder.get('') || [];
  if (unassignedTasks.length > 0) {
    const generalBlock = document.createElement('div');
    generalBlock.className = 'folder-node root-folder';
    generalBlock.innerHTML = `
      <div class="folder-header-row">
        <div class="folder-name-cell folder-title-left">
          <span class="folder-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg></span>
          <strong class="folder-title-text" title="General Tasks (Unfiled)">General Tasks (Unfiled)</strong>
        </div>
        <div class="folder-weight-cell"><span class="grid-placeholder">—</span></div><div class="folder-rules-cell"><span class="grid-placeholder">—</span></div><div class="folder-grade-cell"><span class="grid-placeholder">—</span></div>
        <div class="folder-count-cell">${pluralize(unassignedTasks.length, 'task')}</div><div class="folder-actions-right"></div>
      </div>
      <div class="folder-content-area" id="tasks-unfiled"></div>
    `;
    const tasksContainer = generalBlock.querySelector('#tasks-unfiled');
    installTaskFolderDropTarget(tasksContainer, '');
    unassignedTasks.forEach(task => {
      const taskRow = createTaskTreeRow(task);
      installFolderTaskReorderHandlers(taskRow, task);
      tasksContainer.appendChild(taskRow);
    });
    container.appendChild(generalBlock);
  }
  updateBulkDeleteControls();
}

function calculateFolderTaskCounts(folderIndex) {
  currentDroppedGradeTaskIds = new Set();
  const folderStats = new Map();
  folders.forEach(folder => {
    folderStats.set(folder.id, {
      avg: '--', average: null, maxAverage: null, minAverage: null,
      weight: Number(folder.weight_percent) || 0, gradedCount: 0,
      totalCount: tasksInFolderSubtree(folder.id, folders, tasks, folderIndex).length
    });
  });
  return { currentGrade: '--', maxGrade: '--', minGrade: '--', folderStats };
}

function renderFolderNode(folder, depth, gradeData, folderIndex) {
  const node = document.createElement('div');
  node.dataset.folderId = folder.id;
  const isRoot = depth === 0;
  node.className = `folder-node ${isRoot ? 'root-folder' : 'sub-folder'}`;
  node.style.setProperty('--folder-depth', depth);
  node.style.setProperty('--folder-color', getFolderDisplayColor(folder));

  const folderIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>';

  // Subfolders belonging to this folder
  const subfolders = folderIndex.childFoldersByParent.get(folder.id) || [];
  // Tasks directly inside this folder
  const folderTasks = folderIndex.tasksByFolder.get(folder.id) || [];

  const folderStats = gradeData.folderStats.get(folder.id) || { avg: '--', earnedRate: 0, weight: folder.weight_percent, totalCount: folderTasks.length };

  const showFolderWeight = isFolderGraded(folder.id) && (Number(folder.weight_percent) > 0 || depth > 0);
  const weightBadge = showFolderWeight
    ? `<span class="badge badge-custom">${escapeHtml(formatCustomFieldValue({ name: 'Grade Weight %' }, Number(folder.weight_percent) || 0))}% ${folder.bonus_cap_enabled ? 'bonus cap' : 'weight'}</span>`
    : '';
  const dropRuleBadges = isFolderGraded(folder.id) ? [
    Number(folder.drop_lowest_count) > 0 ? `Drops ${Number(folder.drop_lowest_count)} lowest` : '',
    Number(folder.drop_highest_count) > 0 ? `Drops ${Number(folder.drop_highest_count)} highest` : ''
  ].filter(Boolean).map(label => `<span class="badge badge-custom">${escapeHtml(label)}</span>`).join(' ') : '';
  const gradeBadge = isFolderGraded(folder.id) && folderStats.avg !== '--' ? `<span class="badge badge-grade">Score: ${folderStats.avg}%</span>` : '';

  node.innerHTML = `
    <div class="folder-header-row">
      <div class="folder-name-cell folder-title-left">
        <button type="button" class="folder-collapse-toggle" aria-expanded="true" aria-label="Collapse ${escapeHtml(folder.name)}">▾</button>
        <span class="folder-icon">${folderIcon}</span>
        <strong class="folder-title-text" title="${escapeHtml(folder.name)}">${escapeHtml(folder.name)}</strong>
      </div>
      <div class="folder-weight-cell">${weightBadge || '<span class="grid-placeholder">—</span>'}</div>
      <div class="folder-rules-cell">${dropRuleBadges || '<span class="grid-placeholder">—</span>'}</div>
      <div class="folder-grade-cell">${gradeBadge || '<span class="grid-placeholder">—</span>'}</div>
      <div class="folder-count-cell">${pluralize(folderStats.totalCount, 'task')}</div>
      <div class="folder-actions-right">
        <button class="btn-icon-subtle edit-required" title="Add Task in this Folder" data-action="add-task">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="w-4 h-4"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/></svg>
        </button>
        <button class="btn-icon-subtle edit-required" title="Add Subfolder" data-action="add-subfolder">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="w-4 h-4" aria-hidden="true">
            <path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            <path d="M15.5 11.5v5M13 14h5" />
          </svg>
        </button>
        <button class="btn-icon-subtle edit-required" title="Edit Folder" data-action="edit-folder">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="w-4 h-4"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
        </button>
      </div>
    </div>
    <div class="folder-content-area" id="content-${folder.id}"></div>
  `;

  // Wire buttons via addEventListener (required — CSP blocks inline onclick)
  installFolderReorderHandlers(node.querySelector('.folder-header-row'), folder);
  const contentArea = node.querySelector('.folder-content-area');
  const collapseButton = node.querySelector('.folder-collapse-toggle');
  const collapseKey = `myplan_folder_collapsed_${currentProjectId}_${folder.id}`;
  contentArea.hidden = localStorage.getItem(collapseKey) === 'true';
  collapseButton.textContent = contentArea.hidden ? '▸' : '▾';
  collapseButton.setAttribute('aria-expanded', String(!contentArea.hidden));
  collapseButton.setAttribute('aria-label', `${contentArea.hidden ? 'Expand' : 'Collapse'} ${folder.name}`);
  collapseButton.addEventListener('click', event => {
    event.stopPropagation();
    contentArea.hidden = !contentArea.hidden;
    localStorage.setItem(collapseKey, String(contentArea.hidden));
    collapseButton.textContent = contentArea.hidden ? '▸' : '▾';
    collapseButton.setAttribute('aria-expanded', String(!contentArea.hidden));
    collapseButton.setAttribute('aria-label', `${contentArea.hidden ? 'Expand' : 'Collapse'} ${folder.name}`);
  });
  installTaskFolderDropTarget(contentArea, folder.id);
  // Render direct tasks inside this folder
  folderTasks.forEach(task => {
    const taskRow = createTaskTreeRow(task);
    installFolderTaskReorderHandlers(taskRow, task);
    contentArea.appendChild(taskRow);
  });

  // Render nested subfolders recursively
  subfolders.forEach(sub => {
    contentArea.appendChild(renderFolderNode(sub, depth + 1, gradeData, folderIndex));
  });

  return node;
}

function getFolderDepth(folderId) {
  let depth = 0;
  let current = folders.find(folder => folder.id === folderId);
  const seen = new Set();
  while (current?.parent_id && !seen.has(current.id)) {
    seen.add(current.id);
    current = folders.find(folder => folder.id === current.parent_id);
    if (current) depth += 1;
  }
  return depth;
}

let activeFolderDragId = null;

function installFolderReorderHandlers(header, folder) {
  if (!hasProjectEditAccess()) return;
  header.draggable = true;
  header.addEventListener('dragstart', event => {
    if (event.target.closest('button')) { event.preventDefault(); return; }
    activeFolderDragId = folder.id;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', folder.id);
    header.closest('.folder-node')?.classList.add('dragging');
  });
  header.addEventListener('dragover', event => {
    const draggedId = activeFolderDragId || event.dataTransfer?.getData('text/plain');
    const draggedFolder = folders.find(item => item.id === draggedId);
    if (!draggedFolder || draggedFolder.id === folder.id
      || (draggedFolder.parent_id || null) !== (folder.parent_id || null)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const node = header.closest('.folder-node');
    node?.classList.remove('folder-drop-before', 'folder-drop-after');
    const after = event.clientY >= header.getBoundingClientRect().top + header.offsetHeight / 2;
    node?.classList.add(after ? 'folder-drop-after' : 'folder-drop-before');
  });
  header.addEventListener('dragleave', event => {
    if (!header.contains(event.relatedTarget)) header.closest('.folder-node')?.classList.remove('folder-drop-before', 'folder-drop-after');
  });
  header.addEventListener('drop', async event => {
    const draggedId = activeFolderDragId || event.dataTransfer?.getData('text/plain');
    const draggedFolder = folders.find(item => item.id === draggedId);
    if (!draggedFolder || draggedFolder.id === folder.id
      || (draggedFolder.parent_id || null) !== (folder.parent_id || null)) return;
    event.preventDefault();
    event.stopPropagation();
    const after = event.clientY >= header.getBoundingClientRect().top + header.offsetHeight / 2;
    const ordered = folders.filter(item => (item.parent_id || null) === (folder.parent_id || null)).map(item => item.id);
    ordered.splice(ordered.indexOf(draggedId), 1);
    const targetIndex = ordered.indexOf(folder.id);
    ordered.splice(targetIndex + (after ? 1 : 0), 0, draggedId);
    activeFolderDragId = null;
    document.querySelectorAll('.folder-node.dragging, .folder-node.folder-drop-before, .folder-node.folder-drop-after')
      .forEach(item => item.classList.remove('dragging', 'folder-drop-before', 'folder-drop-after'));
    try {
      await persistFolderOrder(folder.parent_id || null, ordered);
    } catch (error) {
      alert(`Could not reorder folders: ${error.message}`);
      renderCurrentView();
    }
  });
  header.addEventListener('dragend', () => {
    activeFolderDragId = null;
    document.querySelectorAll('.folder-node.dragging, .folder-node.folder-drop-before, .folder-node.folder-drop-after')
      .forEach(item => item.classList.remove('dragging', 'folder-drop-before', 'folder-drop-after'));
  });
}

async function persistFolderOrder(parentId, folderIds) {
  await api(`/api/projects/${currentProjectId}/folders/order`, {
    method: 'PATCH',
    body: JSON.stringify({ parent_id: parentId, folder_ids: folderIds })
  });
  const positionById = new Map(folderIds.map((id, index) => [id, index]));
  folders.forEach(folder => {
    if (positionById.has(folder.id)) folder.sort_order = positionById.get(folder.id);
  });
  await loadFolders();
  renderCurrentView();
}

let activeFolderTaskDragId = null;

function installTaskFolderDropTarget(area, targetFolderId) {
  if (!hasProjectEditAccess()) return;
  // Each folder body is its own target; nested handlers stop propagation after a successful cross-folder move.
  area.addEventListener('dragover', event => {
    const draggedId = activeFolderTaskDragId || event.dataTransfer?.getData('text/plain');
    const draggedTask = tasks.find(item => item.id === draggedId);
    if (!draggedTask || draggedTask.folder_id === targetFolderId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    area.classList.add('folder-task-drop-target');
  });
  area.addEventListener('dragleave', event => {
    if (!area.contains(event.relatedTarget)) area.classList.remove('folder-task-drop-target');
  });
  area.addEventListener('drop', async event => {
    const draggedId = activeFolderTaskDragId || event.dataTransfer?.getData('text/plain');
    const draggedTask = tasks.find(item => item.id === draggedId);
    if (!draggedTask || draggedTask.folder_id === targetFolderId) return;
    event.preventDefault();
    event.stopPropagation();
    activeFolderTaskDragId = null;
    document.querySelectorAll('.tree-task-row.dragging, .folder-task-drop-target')
      .forEach(item => item.classList.remove('dragging', 'folder-task-drop-target'));
    try {
      await api(`/api/tasks/${encodeURIComponent(draggedId)}/folder`, {
        method: 'PATCH',
        body: JSON.stringify({ folder_id: targetFolderId })
      });
      await loadProjectWorkspace();
    } catch (error) {
      alert(`Could not move task: ${error.message}`);
      renderCurrentView();
    }
  });
}

function installFolderTaskReorderHandlers(row, task) {
  if (!hasProjectEditAccess()) return;
  row.draggable = true;
  row.addEventListener('dragstart', event => {
    if (event.target.closest('button, input')) { event.preventDefault(); return; }
    activeFolderTaskDragId = task.id;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', task.id);
    row.classList.add('dragging');
  });
  row.addEventListener('dragover', event => {
    const draggedId = activeFolderTaskDragId || event.dataTransfer?.getData('text/plain');
    const draggedTask = tasks.find(item => item.id === draggedId);
    if (!draggedTask || draggedTask.id === task.id || draggedTask.folder_id !== task.folder_id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    row.classList.remove('drop-before', 'drop-after');
    const after = event.clientY >= row.getBoundingClientRect().top + row.offsetHeight / 2;
    row.classList.add(after ? 'drop-after' : 'drop-before');
  });
  row.addEventListener('dragleave', event => {
    if (!row.contains(event.relatedTarget)) row.classList.remove('drop-before', 'drop-after');
  });
  row.addEventListener('drop', async event => {
    const draggedId = activeFolderTaskDragId || event.dataTransfer?.getData('text/plain');
    const draggedTask = tasks.find(item => item.id === draggedId);
    if (!draggedTask || draggedTask.id === task.id || draggedTask.folder_id !== task.folder_id) return;
    event.preventDefault();
    event.stopPropagation();
    const after = event.clientY >= row.getBoundingClientRect().top + row.offsetHeight / 2;
    const siblingIds = tasks.filter(item => item.folder_id === task.folder_id).map(item => item.id);
    siblingIds.splice(siblingIds.indexOf(draggedId), 1);
    siblingIds.splice(siblingIds.indexOf(task.id) + (after ? 1 : 0), 0, draggedId);
    const reorderedSiblings = new Set(siblingIds);
    let nextSiblingIndex = 0;
    const orderedTaskIds = tasks.map(item => reorderedSiblings.has(item.id) ? siblingIds[nextSiblingIndex++] : item.id);
    activeFolderTaskDragId = null;
    document.querySelectorAll('.tree-task-row.dragging, .tree-task-row.drop-before, .tree-task-row.drop-after')
      .forEach(item => item.classList.remove('dragging', 'drop-before', 'drop-after'));
    try {
      await persistTaskOrder(orderedTaskIds);
    } catch (error) {
      alert(`Could not reorder tasks in this folder: ${error.message}`);
      renderCurrentView();
    }
  });
  row.addEventListener('dragend', () => {
    activeFolderTaskDragId = null;
    row.classList.remove('dragging', 'drop-before', 'drop-after');
    document.querySelectorAll('.folder-task-drop-target').forEach(area => area.classList.remove('folder-task-drop-target'));
  });
}

function taskGradeScoreMarkup(task) {
  const droppedClass = currentDroppedGradeTaskIds.has(task.id) ? ' dropped-grade-score' : '';
  const score = value => `<span class="${droppedClass.trim()}">${escapeHtml(value)}</span>`;
  if (task.grade !== null && task.grade !== undefined) {
    return `${score(`${task.grade}%`)} <span style="font-size:0.68rem;opacity:0.7;">(override)</span>`;
  }
  if (task.earned_points !== null && task.earned_points !== undefined && Number(task.max_points) > 0) {
    const percent = Math.round((Number(task.earned_points) / Number(task.max_points)) * 100);
    return `${score(`${task.earned_points}/${task.extra_credit ? '+' : ''}${task.max_points}`)} (${score(`${percent}%`)})`;
  }
  return task.max_points ? `-/${task.extra_credit ? '+' : ''}${escapeHtml(task.max_points)}` : '-';
}

function createTaskTreeRow(task) {
  const row = document.createElement('div');
  row.className = 'tree-task-row';
  row.dataset.taskId = task.id;

  const gradeText = taskGradeScoreMarkup(task);
  const taskIsGraded = isFolderGraded(task.folder_id);
  const displayTask = getProjectNextTaskOccurrence(task) || task;

  // Build custom field chips for fields that have a value on this task
  const cfChips = taskCustomFieldEntries(task, customFields)
    .map(({ name, value }) => `<span class="badge badge-custom" style="font-size:0.68rem;">${escapeHtml(name)}: ${escapeHtml(value)}</span>`)
    .join('');

  row.innerHTML = `
    <div class="tree-task-main">
      <div class="tree-task-status"><input type="checkbox" class="tree-task-select" aria-label="Select ${escapeHtml(task.title)}" ${selectedTaskIds.has(task.id) ? 'checked' : ''} ${currentProjectAccess === 'none' ? 'disabled' : ''}><span class="badge badge-${task.status}">${escapeHtml(getTaskStatusLabel(task))}</span></div>
      <span class="tree-task-title" title="${escapeHtml(task.title)}">${escapeHtml(task.title)}</span>
      <span class="tree-task-priority"><span class="badge badge-${task.priority}">${task.priority}</span>${taskIsGraded && task.never_drop ? '<span class="badge badge-custom">Never drop</span>' : ''}${cfChips ? `<span class="tree-task-custom-fields" title="Custom fields">${cfChips}</span>` : ''}</span>
    </div>
    <div class="tree-task-meta">
      <span class="tree-task-grade">${taskIsGraded ? `Score: <strong>${gradeText}</strong>` : '<span class="grid-placeholder">—</span>'}</span>
      <span class="tree-task-date" title="${escapeHtml(displayTask.due_date ? formatTaskDateAndTime(displayTask.due_date, displayTask.due_time) : 'No due date')}">${escapeHtml(displayTask.due_date ? formatTaskDateAndTime(displayTask.due_date, displayTask.due_time) : 'No due date')}</span>
      <span class="tree-task-progress">${Number(task.progress) || 0}%</span>
      <span class="tree-task-actions">${hasProjectEditAccess() ? `<button class="btn-secondary start-task-time" type="button" data-start-task-time="${escapeHtml(task.id)}" aria-label="Start tracking ${escapeHtml(task.title)}">Track</button>` : ''}<button class="btn-secondary edit-required" style="padding: 2px 8px; font-size: 0.75rem;" data-action="edit-task">Edit</button></span>
    </div>
  `;

  // Wire via addEventListener (CSP blocks inline onclick)
  row.querySelector('.tree-task-select').addEventListener('change', event => {
    if (event.target.checked) selectedTaskIds.add(task.id);
    else selectedTaskIds.delete(task.id);
    updateBulkDeleteControls();
  });
  row.addEventListener('dblclick', event => {
    if (!event.target.closest('.tree-task-select')) openTaskModal(task);
  });
  return row;
}

// Grade calculation engine across folders and nested subfolders
function calculateFolderTreeGrades(scopeFolderId = null, folderIndex = buildFolderTaskIndex(folders, tasks)) {
  const folderStats = new Map();
  const assignmentWeightFieldId = customFields.find(field => /\bweight\b/i.test(field.name))?.id || null;
  currentDroppedGradeTaskIds = new Set();
  let totalAssignedWeight = 0;
  let earnedWeighted = 0;
  let remainingWeight = 0;
  let minimumWeighted = 0;

  // Calculate individual folder averages
  folders.forEach(f => {
    // Display counts follow the full folder hierarchy; grade traversal separately applies weight rules.
    const fTasks = tasksInFolderSubtree(f.id, folders, tasks, folderIndex);
    const potential = folderTreeGradePotential(f.id, folders, tasks, assignmentWeightFieldId, folderIndex);
    (potential.droppedTaskIdsCurrent || []).forEach(taskId => currentDroppedGradeTaskIds.add(taskId));
    const { average: avg, minAverage, maxAverage, gradedCount } = potential;
    const weight = Number(f.weight_percent) || 0;

    folderStats.set(f.id, {
      avg: avg !== null ? avg.toFixed(1) : '--',
      average: avg,
      maxAverage,
      minAverage,
      weight,
      gradedCount,
      totalCount: fTasks.length
    });
  });

  if (scopeFolderId) {
    const potential = folderStats.get(scopeFolderId);
    return {
      currentGrade: currentGradeWithUngradedFolderDefault(potential.average).toFixed(1),
      maxGrade: (potential.maxAverage ?? 0).toFixed(1),
      minGrade: (potential.minAverage ?? 0).toFixed(1),
      folderStats
    };
  }

  // Only the highest weighted folder in each branch contributes to the course
  // total. Its score already includes any weighted subfolders beneath it.
  const topWeightedFolders = folders.filter(folder => {
    if (!(Number(folder.weight_percent) > 0)) return false;
    const visited = new Set([folder.id]);
    let parentId = folder.parent_id;
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      const parent = folderIndex.foldersById.get(parentId);
      if (!parent) break;
      if (Number(parent.weight_percent) > 0) return false;
      parentId = parent.parent_id;
    }
    return true;
  });

  topWeightedFolders.forEach(folder => {
    const stats = folderStats.get(folder.id);
    const weight = Number(folder.weight_percent) || 0;
    totalAssignedWeight += weight;
    earnedWeighted += weightedGradeContribution(currentGradeWithUngradedFolderDefault(stats.average), weight);
    if (stats.maxAverage !== null) remainingWeight += weightedGradeContribution(stats.maxAverage, weight);
    if (stats.minAverage !== null) minimumWeighted += weightedGradeContribution(stats.minAverage, weight);
  });

  if (totalAssignedWeight > 0) {
    const currentGrade = earnedWeighted.toFixed(1);
    const maxGrade = remainingWeight.toFixed(1);
    const minGrade = minimumWeighted.toFixed(1);
    return { currentGrade, maxGrade, minGrade, folderStats };
  } else {
    const projection = pointsGradeProjection(tasks);
    return {
      currentGrade: projection.currentGrade !== null ? projection.currentGrade.toFixed(1) : '--',
      maxGrade: projection.maxGrade.toFixed(1),
      minGrade: projection.minGrade.toFixed(1),
      folderStats
    };
  }
}

// ----------------- 2. Kanban Board View -----------------
function renderBoardView() {
  const statuses = ['todo', 'in_progress', 'done'];
  const statusOptions = projectStatusOptions();
  const boardStatusFor = task => {
    if (statuses.includes(task.status)) return task.status;
    const label = String(task.status_label || '').trim();
    const labelStatus = statuses.find(status => statusOptions[status].some(option => option.toLocaleLowerCase() === label.toLocaleLowerCase()));
    if (labelStatus) return labelStatus;
    return Number(task.progress) >= 100 || task.completed_at ? 'done' : 'todo';
  };
  const boardLabelFor = task => {
    const status = boardStatusFor(task);
    const label = String(task.status_label || '').trim();
    if (label && statusOptions[status].includes(label)) return label;
    return status === 'done' ? statusOptions.done.at(-1) : statusOptions[status][0];
  };
  const sortedByManualOrder = sortTasks(tasks, folders, [{ key: 'manual_order', dir: 'asc' }]);
  statuses.forEach(status => {
    const col = document.getElementById(`tasks-${status}`);
    const countEl = document.getElementById(`count-${status}`);
    col.innerHTML = '';

    // Imported or older tasks can have a missing/unknown status. Resolve those
    // before filtering so the bucket count and rendered card use the same group.
    const filtered = sortedByManualOrder.filter(t => boardStatusFor(t) === status);
    countEl.textContent = filtered.length;
    const groupName = projectStatusOptions()[status][0];
    const labels = [...new Set([
      ...projectStatusOptions()[status],
      ...filtered.map(task => task.status_label).filter(Boolean)
    ])].filter(label => label !== groupName);
    const bucketCards = new Map();
    const bucketTasksByLabel = new Map([['', []], ...labels.map(label => [label, []])]);
    filtered.forEach(task => {
      const rawLabel = boardLabelFor(task);
      const label = rawLabel === groupName ? '' : rawLabel;
      if (!bucketTasksByLabel.has(label)) bucketTasksByLabel.set(label, []);
      bucketTasksByLabel.get(label).push(task);
    });
    [['', groupName], ...labels.map(label => [label, label])].forEach(([statusLabel, labelText]) => {
      const bucket = document.createElement('div');
      bucket.className = 'kanban-status-bucket';
      bucket.dataset.status = status;
      bucket.dataset.statusLabel = statusLabel;
      const bucketTasks = bucketTasksByLabel.get(statusLabel) || [];
      const bucketHeader = document.createElement('div');
      bucketHeader.className = 'kanban-status-bucket-header';
      const title = document.createElement('span');
      title.textContent = labelText;
      const bucketCount = document.createElement('span');
      bucketCount.className = 'task-count';
      bucketCount.textContent = bucketTasks.length;
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'kanban-bucket-toggle';
      toggle.setAttribute('aria-expanded', 'true');
      toggle.setAttribute('aria-label', `Collapse ${labelText}`);
      toggle.textContent = '▾';
      bucketHeader.append(toggle, title, bucketCount);
      const bucketContent = document.createElement('div');
      bucketContent.className = 'kanban-status-cards';
      toggle.addEventListener('click', () => {
        const collapsed = bucketContent.hidden;
        bucketContent.hidden = !collapsed;
        toggle.textContent = collapsed ? '▾' : '▸';
        toggle.setAttribute('aria-expanded', String(collapsed));
        toggle.setAttribute('aria-label', `${collapsed ? 'Collapse' : 'Expand'} ${labelText}`);
      });
      bucket.append(bucketHeader, bucketContent);
      col.appendChild(bucket);
      bucketCards.set(statusLabel, bucketContent);
    });

    filtered.forEach(task => {
      const displayTask = getProjectNextTaskOccurrence(task) || task;
      const card = document.createElement('div');
      card.className = 'task-card';
      card.dataset.taskId = task.id;
      card.draggable = hasProjectEditAccess();

      const folderPath = getFolderPath(task.folder_id, folders);
      const folderBadge = folderPath ? `<span class="badge badge-course">Folder: ${escapeHtml(folderPath)}</span>` : '';
      const taskIsGraded = isFolderGraded(task.folder_id);
      const extraCreditBadge = taskIsGraded && task.extra_credit ? '<span class="badge badge-custom">Extra Credit · 2×</span>' : '';
      const neverDropBadge = taskIsGraded && task.never_drop ? '<span class="badge badge-custom">Never drop</span>' : '';
      applyTaskFolderColor(card, task);

      let gradeBadge = '';
      if (taskIsGraded && task.grade !== null && task.grade !== undefined) {
        gradeBadge = `<span class="badge badge-grade">Grade: ${taskGradeScoreMarkup(task)}</span>`;
      } else if (taskIsGraded && task.earned_points !== null && task.earned_points !== undefined && task.max_points) {
        gradeBadge = `<span class="badge badge-grade">Score: ${taskGradeScoreMarkup(task)}</span>`;
      }

      let depBadge = '';
      if (task.dependencies && task.dependencies.length > 0) {
        depBadge = `<span class="badge badge-dep">${task.dependencies.length} dependencies</span>`;
      }

      card.innerHTML = `
        <div class="task-card-header">
          <span class="task-card-title">${escapeHtml(task.title)}</span>
          <span class="badge badge-${task.priority}">${task.priority}</span>
        </div>
        ${task.description ? `<p class="task-card-desc">${escapeHtml(task.description)}</p>` : ''}
        <div class="task-card-badges">
          <span class="badge badge-${task.status}">${escapeHtml(getTaskStatusLabel(task))}</span>
          ${folderBadge}
          ${extraCreditBadge}
          ${neverDropBadge}
          ${gradeBadge}
          ${depBadge}
        </div>
        <div class="task-dates">
          ${displayTask.due_date ? `Due: ${escapeHtml(formatTaskDateAndTime(displayTask.due_date, displayTask.due_time))}` : 'No due date'}
          ${task.planned_minutes != null ? ` · Planned ${escapeHtml(task.planned_minutes)} min` : ''}${Number(task.actual_seconds) > 0 ? ` · Tracked <span data-live-task-actual="${escapeHtml(task.id)}">${formatElapsed(liveTaskActualSeconds(task) * 1000)}</span>` : ''}
        </div>
        <div class="progress-bar-bg">
          <div class="progress-bar-fill" style="width: ${task.progress}%"></div>
        </div>
        ${hasProjectEditAccess() ? `<button class="btn-secondary start-task-time" type="button" data-start-task-time="${escapeHtml(task.id)}">Track time</button>` : ''}
      `;

      card.addEventListener('click', () => {
        if (Date.now() - lastBoardDropAt < 350) return;
        openTaskModal(task);
      });
      card.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        openTaskModal(task);
      });
      const taskStatus = boardStatusFor(task);
      const resolvedLabel = boardLabelFor(task);
      const statusLabel = resolvedLabel === statusOptions[taskStatus][0] ? '' : resolvedLabel;
      bucketCards.get(statusLabel)?.appendChild(card);
    });
  });
}

// ----------------- 3. List View -----------------
function sortedTasks() {
  // Pass only the task. Array.map otherwise supplies the row index as the
  // second argument, which getNextTaskOccurrence interprets as fromDate.
  const filtered = excludeDoneTasks(tasks, excludeDoneFromList).filter(task => !onlyActiveTasks || task.status === 'in_progress');
  return sortTasks(filtered
    .map(task => getProjectNextTaskOccurrence(task))
    .filter(Boolean), folders, listSortState, projectStatusOptions());
}

function setExcludeDoneFilter(enabled) {
  excludeDoneFromList = Boolean(enabled);
  saveListPreferences();
  document.getElementById('excludeDoneTasks').checked = excludeDoneFromList;
  document.getElementById('excludeDoneTasksGantt').checked = excludeDoneFromList;
  if (currentView === 'list') renderListView();
  else if (currentView === 'gantt') renderGanttView();
}

function listEditSelect(field, options, value, label, multiple = false) {
  const selectedValues = multiple ? new Set(value || []) : null;
  return `<select class="list-edit-control" data-list-field="${escapeHtml(field)}" aria-label="${escapeHtml(label)}"${multiple ? ' multiple size="3"' : ''}>${options.map(([optionValue, optionLabel]) => {
    const selected = multiple ? selectedValues.has(optionValue) : optionValue === (value ?? '');
    return `<option value="${escapeHtml(optionValue)}" ${selected ? 'selected' : ''}>${escapeHtml(optionLabel)}</option>`;
  }).join('')}</select>`;
}

function listEditInput(field, value, label, type = 'text', extraAttributes = '') {
  const dateBounds = type === 'date' && ['start_date', 'due_date'].includes(field)
    ? `${currentProject?.start_date ? `min="${escapeHtml(currentProject.start_date)}"` : ''} ${currentProject?.end_date ? `max="${escapeHtml(currentProject.end_date)}"` : ''}`
    : '';
  return `<input class="list-edit-control" data-list-field="${escapeHtml(field)}" type="${type}" value="${escapeHtml(value ?? '')}" aria-label="${escapeHtml(label)}" ${dateBounds} ${extraAttributes}>`;
}

function listFolderOptions() {
  return [
    ['', 'Unfiled'],
    ...folders.map(folder => [folder.id, getFolderPath(folder.id, folders) || folder.name])
      .sort((a, b) => a[1].localeCompare(b[1]))
  ];
}

function listCustomFieldEditor(task, field) {
  const value = task.custom_values?.[field.id] ?? '';
  const common = `class="list-edit-control" data-list-custom-field="${escapeHtml(field.id)}" aria-label="${escapeHtml(field.name)}"`;
  if (field.field_type === 'select' || field.field_type === 'checkbox') {
    let options = [];
    if (field.field_type === 'select') {
      try { options = JSON.parse(field.options_json || '[]').map(option => [option, option]); } catch { options = []; }
    } else {
      options = [['Yes', 'Yes'], ['No', 'No']];
    }
    return `<select ${common}><option value="">—</option>${options.map(([optionValue, label]) => `<option value="${escapeHtml(optionValue)}" ${String(value) === String(optionValue) ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}</select>`;
  }
  const type = ['number', 'date'].includes(field.field_type) ? field.field_type : 'text';
  return `<input ${common} type="${type}" value="${escapeHtml(value)}" ${type === 'number' ? 'step="any"' : ''}>`;
}

function renderListView() {
  const theadRow = document.getElementById('listTableHeaders');
  const tbody = document.getElementById('listTableBody');
  const sortSummary = document.getElementById('listSortSummary');
  const clearSortButton = document.getElementById('clearListSort');
  const cols = [
    ['Select', null], ['Status', 'status'], ['Task Title', 'title'],
    ['Folder Path', 'folder'], ['Priority', 'priority'], ['Start Date', 'start_date'], ['Due Date', 'due_date'],
    ['Grade / Score', 'grade'], ['Dependencies', null], ['Progress', 'progress'],
    ...customFields.map(field => [field.name, `custom:${field.id}`]), ['Actions', null]
  ].filter(([label]) => label !== 'Grade / Score' || hasGradedCategories());
  const columnKey = ([label, key]) => key || `label:${label}`;
  const hiddenColumns = new Set(hiddenListColumns);
  const columnOptions = document.getElementById('listColumnOptions');
  columnOptions.replaceChildren();
  cols.forEach(column => {
    const [label] = column;
    const id = `list-column-${columnKey(column).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const option = document.createElement('label');
    option.className = 'list-column-option';
    option.innerHTML = `<input id="${escapeHtml(id)}" type="checkbox" data-list-column-toggle="${escapeHtml(columnKey(column))}" ${hiddenColumns.has(columnKey(column)) ? '' : 'checked'} ${['Select', 'Task Title', 'Actions'].includes(label) ? 'disabled' : ''}><span>${escapeHtml(label)}</span>`;
    columnOptions.append(option);
  });
  const columnLabels = new Map(cols.filter(([, key]) => key).map(([label, key]) => [key, label]));
  columnLabels.set('manual_order', 'Saved order');
  sortSummary.textContent = listSortState.length
    ? `Sort: ${listSortState.map(({ key, dir }) => `${columnLabels.get(key) || key} ${dir === 'asc' ? '\u2191' : '\u2193'}`).join(' \u2192 ')}`
    : 'Default order';
  document.getElementById('excludeDoneTasks').disabled = Boolean(activeListEditor);
  clearSortButton.disabled = listSortState.length === 0 || Boolean(activeListEditor);
  const existingTaskIds = new Set(tasks.map(task => task.id));
  if (activeListEditor && !existingTaskIds.has(activeListEditor.taskId)) activeListEditor = null;
  selectedTaskIds = new Set([...selectedTaskIds].filter(id => existingTaskIds.has(id)));
  const searchNeedle = listSearchFilter.trim().toLocaleLowerCase();
  const visibleTasks = sortedTasks().filter(task => {
    if (listPriorityFilter && task.priority !== listPriorityFilter) return false;
    if (!searchNeedle) return true;
    const searchText = `${task.title || ''} ${getFolderPath(task.folder_id, folders) || ''}`.toLocaleLowerCase();
    return searchText.includes(searchNeedle);
  });
  const isEditing = (taskId, field) => activeListEditor?.taskId === taskId && activeListEditor.field === field;

  theadRow.innerHTML = '';
  cols.forEach(([label, key]) => {
    const th = document.createElement('th');
    th.dataset.listColumnKey = columnKey([label, key]);
    th.hidden = hiddenColumns.has(th.dataset.listColumnKey);
    if (label === 'Select') {
      const selectAll = document.createElement('input');
      selectAll.type = 'checkbox';
      selectAll.className = 'task-select-all';
      selectAll.setAttribute('aria-label', 'Select all visible tasks');
      const selectedVisibleCount = visibleTasks.filter(task => selectedTaskIds.has(task.id)).length;
      selectAll.checked = visibleTasks.length > 0 && selectedVisibleCount === visibleTasks.length;
      selectAll.indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < visibleTasks.length;
      selectAll.disabled = currentProjectAccess === 'none' || visibleTasks.length === 0 || Boolean(activeListEditor);
      selectAll.addEventListener('change', () => {
        visibleTasks.forEach(task => selectAll.checked ? selectedTaskIds.add(task.id) : selectedTaskIds.delete(task.id));
        renderListView();
      });
      th.appendChild(selectAll);
    } else if (key) {
      const sortEntry = listSortState.find(item => item.key === key);
      const arrow = sortEntry ? (sortEntry.dir === 'asc' ? ' \u25b2' : ' \u25bc') : '';
      const rank = sortEntry ? ` <sup style="opacity:0.6;">${listSortState.indexOf(sortEntry) + 1}</sup>` : '';
      th.innerHTML = `<span class="sort-th">${escapeHtml(label)}${arrow}${rank}</span>`;
      th.style.cursor = 'pointer';
      th.title = `Sort by ${label}`;
      th.addEventListener('click', event => {
        if (activeListEditor) return;
        if (event.shiftKey) {
          const index = listSortState.findIndex(item => item.key === key);
          if (index === -1) listSortState.push({ key, dir: 'asc' });
          else if (listSortState[index].dir === 'asc') listSortState[index].dir = 'desc';
          else listSortState.splice(index, 1);
        } else {
          const current = listSortState.find(item => item.key === key);
          const nextDir = current && listSortState.length === 1 ? (current.dir === 'asc' ? 'desc' : 'asc') : 'asc';
          listSortState = [{ key, dir: nextDir }];
        }
        saveListPreferences();
        renderListView();
      });
    } else th.textContent = label;
    theadRow.appendChild(th);
  });

  tbody.innerHTML = '';
  visibleTasks.forEach(task => {
    const item = task._recurrenceParent || task;
    const row = document.createElement('tr');
    row.dataset.taskId = item.id;
    row.draggable = hasProjectEditAccess() && !activeListEditor;
    applyTaskFolderColor(row, item);
    const folderPath = getFolderPath(item.folder_id, folders);
    const taskIsGraded = isFolderGraded(item.folder_id);
    const statusOptions = Object.entries(projectStatusOptions()).flatMap(([group, labels]) => labels.map(label => [`${group}::${label}`, label]));
    const priorityOptions = [['none', 'None'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['urgent', 'Urgent']];
    const dependencyOptions = tasks.filter(other => other.id !== item.id)
      .map(other => [other.id, `${other.folder_id ? `${getFolderPath(other.folder_id, folders)} / ` : ''}${other.title}`]);
    const editOrText = (field, content) => isEditing(item.id, field) ? content : null;
    const earned = item.earned_points ?? '';
    const possible = item.max_points ?? '';
    const gradeOverride = item.grade ?? '';
    const earnedDisplay = earned === '' ? '-' : escapeHtml(earned);
    const possibleDisplay = possible === '' ? '-' : escapeHtml(possible);
    const calculatedGrade = Number(possible) > 0 && earned !== '' ? `${Math.round((Number(earned) / Number(possible)) * 100)}%` : '';
    const score = `<span data-list-edit-field="grade" title="Grade override">${item.grade !== null && item.grade !== undefined ? `${escapeHtml(item.grade)}% override` : 'Set override'}</span>
      <span class="list-score-points">(<span data-list-edit-field="earned_points" title="Earned points">${earnedDisplay}</span> / <span data-list-edit-field="max_points" title="Possible points">${possibleDisplay}</span>${calculatedGrade ? `, ${calculatedGrade}` : ''})</span>`;
    row.innerHTML = `
      <td><input type="checkbox" class="task-select-checkbox" aria-label="Select task" ${selectedTaskIds.has(item.id) ? 'checked' : ''} ${currentProjectAccess === 'none' ? 'disabled' : ''}></td>
      <td data-list-edit-field="status">${editOrText('status', listEditSelect('status', statusOptions, `${item.status}::${getTaskStatusLabel(item)}`, 'Status')) || `<span class="badge badge-${item.status}">${escapeHtml(getTaskStatusLabel(item))}</span>`}</td>
      <td data-list-edit-field="title" style="font-weight:600;">${editOrText('title', listEditInput('title', item.title, 'Task name', 'text', 'maxlength="200" required')) || `${escapeHtml(item.title)}${taskIsGraded && item.extra_credit ? ' <span class="badge badge-custom">Extra Credit</span>' : ''}${taskIsGraded && item.never_drop ? ' <span class="badge badge-custom">Never drop</span>' : ''}`}</td>
      <td data-list-edit-field="folder_id">${editOrText('folder_id', listEditSelect('folder_id', listFolderOptions(), item.folder_id || '', 'Folder path')) || `<span class="badge badge-course folder-path-badge">${escapeHtml(folderPath || '-')}</span>`}</td>
      <td data-list-edit-field="priority">${editOrText('priority', listEditSelect('priority', priorityOptions, item.priority, 'Priority')) || `<span class="badge badge-${item.priority}">${escapeHtml(item.priority)}</span>`}</td>
      <td data-list-edit-field="start_date">${editOrText('start_date', listEditInput('start_date', item.start_date, 'Start date', 'date')) || escapeHtml(formatTaskDateAndTime(task.start_date, task.start_time))}</td>
      <td data-list-edit-field="due_date">${editOrText('due_date', listEditInput('due_date', item.due_date, 'Due date', 'date')) || escapeHtml(formatTaskDateAndTime(task.due_date, task.due_time))}</td>
      ${hasGradedCategories() ? `<td><strong class="list-grade-value">${taskIsGraded
        ? (editOrText('earned_points', listEditInput('earned_points', earned, 'Earned points', 'number', 'step="any"'))
          || editOrText('max_points', listEditInput('max_points', possible, 'Possible points', 'number', 'step="any"'))
          || editOrText('grade', listEditInput('grade', gradeOverride, 'Grade override percent', 'number', 'step="any"'))
          || score)
        : '-'}</strong></td>` : ''}
      <td data-list-edit-field="dependencies">${editOrText('dependencies', listEditSelect('dependencies', dependencyOptions, item.dependencies || [], 'Dependencies', true)) || (item.dependencies?.length ? `${item.dependencies.length} dependencies` : '-')}</td>
      <td data-list-edit-field="progress">${editOrText('progress', listEditInput('progress', item.progress ?? 0, 'Completion percent', 'number', 'min="0" max="100" step="1"')) || `${item.progress}%`}</td>
      ${customFields.map(field => {
        const key = `custom:${field.id}`;
        const value = item.custom_values?.[field.id];
        const editor = isEditing(item.id, key) ? listCustomFieldEditor(item, field) : null;
        return `<td data-list-edit-field="${escapeHtml(key)}">${editor || escapeHtml(value !== null && value !== undefined && value !== '' ? formatCustomFieldValue(field, value) : '-')}</td>`;
      }).join('')}
      <td>${hasProjectEditAccess() ? `<button class="btn-secondary start-task-time" type="button" data-start-task-time="${escapeHtml(item.id)}">Track</button> ` + (activeListEditor?.taskId === item.id
        ? `<button class="btn-primary edit-required" type="button" title="Save this list edit" data-action="save-list-edit">Save</button>`
        : `<button class="btn-secondary edit-required" type="button" title="Edit task details" data-action="open-task-details">Details</button>`) : '-'}</td>
    `;
    row.querySelectorAll(':scope > td').forEach((cell, index) => { cell.hidden = hiddenColumns.has(columnKey(cols[index])); });
    row.addEventListener('keydown', event => handleListEditKeydown(event, item.id));
    row.querySelector('.task-select-checkbox').addEventListener('change', event => {
      if (event.target.checked) selectedTaskIds.add(item.id);
      else selectedTaskIds.delete(item.id);
      updateBulkDeleteControls();
    });
    tbody.appendChild(row);
  });
  updateBulkDeleteControls();
}

function updateBulkDeleteControls() {
  const count = selectedTaskIds.size;
  document.getElementById('selectedTaskCount').textContent = `${count} selected`;
  document.getElementById('folderSelectedTaskCount').textContent = `${count} selected`;
  document.getElementById('btnDeleteSelectedTasks').disabled = count === 0 || currentProjectAccess !== 'edit';
  document.getElementById('btnExportSelectedFolderTasks').disabled = count === 0 || currentProjectAccess === 'none';
  document.getElementById('btnExportSelectedListTasks').disabled = count === 0 || currentProjectAccess === 'none';
  const selectAll = document.querySelector('#listTableHeaders .task-select-all');
  if (selectAll) {
    const visibleTasks = sortedTasks();
    const selectedVisibleCount = visibleTasks.filter(task => selectedTaskIds.has(task.id)).length;
    selectAll.checked = visibleTasks.length > 0 && selectedVisibleCount === visibleTasks.length;
    selectAll.indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < visibleTasks.length;
  }
}

async function handleBulkDeleteTasks() {
  const selectedTasks = tasks.filter(task => selectedTaskIds.has(task.id));
  if (!selectedTasks.length || currentProjectAccess !== 'edit') return;
  const preview = selectedTasks.slice(0, 5).map(task => `â€¢ ${task.title}`).join('\n');
  const extra = selectedTasks.length > 5 ? `\nâ€¦and ${selectedTasks.length - 5} more` : '';
  if (!confirm(`Permanently delete ${pluralize(selectedTasks.length, 'selected task')}? This cannot be undone.\n\n${preview}${extra}`)) return;

  const button = document.getElementById('btnDeleteSelectedTasks');
  const originalText = button.textContent;
  const chunkSize = 50;
  let deletedCount = 0;
  let failure = null;
  button.disabled = true;
  try {
    for (let index = 0; index < selectedTasks.length; index += chunkSize) {
      const chunk = selectedTasks.slice(index, index + chunkSize);
      button.textContent = `Deleting ${deletedCount} of ${selectedTasks.length}...`;
      await api(`/api/projects/${currentProjectId}/tasks/bulk-delete`, {
        method: 'POST',
        body: JSON.stringify({ task_ids: chunk.map(task => task.id) })
      });
      chunk.forEach(task => selectedTaskIds.delete(task.id));
      deletedCount += chunk.length;
    }
  } catch (error) {
    failure = error;
  } finally {
    try { await loadTasks(); } catch { }
    button.textContent = originalText;
    updateBulkDeleteControls();
  }
  if (failure) alert(`Deleted ${pluralize(deletedCount, 'task')} of ${pluralize(selectedTasks.length, 'selected task')}. The remaining selections were kept. ${failure.message}`);
}

// ----------------- 4. Gantt Chart View -----------------
function localDateString(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function formatTaskDateAndTime(date, time) {
  return date ? `${date}${time ? ` ${time}` : ''}` : '-';
}

function getProjectCalendar() {
  const holidaysJson = currentProject?.holidays_json || '[]';
  const nonWorkingDaysJson = currentProject?.non_working_days_json || '[0,6]';
  if (projectCalendarCache?.projectId === currentProjectId
    && projectCalendarCache.holidaysJson === holidaysJson
    && projectCalendarCache.nonWorkingDaysJson === nonWorkingDaysJson) return projectCalendarCache;
  projectCalendarCache = {
    projectId: currentProjectId,
    holidaysJson,
    nonWorkingDaysJson,
    holidays: new Set(parseJsonArray(holidaysJson, [])),
    nonWorkingDays: new Set(parseJsonArray(nonWorkingDaysJson, [0, 6]).map(Number))
  };
  return projectCalendarCache;
}

function getProjectNextTaskOccurrence(task, fromDate) {
  const calendar = getProjectCalendar();
  return getNextTaskOccurrence(task, fromDate, calendar.holidays, calendar.nonWorkingDays);
}

function renderGanttView() {
  const sidebar = document.getElementById('ganttSidebarCol');
  const header = document.getElementById('ganttTimelineHeader');
  const barsContainer = document.getElementById('ganttBarsContainer');
  const svgLines = document.getElementById('ganttSvgLines');
  const viewport = document.getElementById('ganttViewport');
  const preferences = getGanttPreferences();
  const peopleSelect = document.getElementById('ganttTimePerson');
  const selectedPerson = peopleSelect.value;
  const people = [...new Map(timeEntries.map(entry => [entry.user_id, entry.user_name])).entries()];
  peopleSelect.innerHTML = '<option value="">All people</option>' + people.map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join('');
  peopleSelect.value = selectedPerson;
  const yScale = preferences.rowHeight / 42;
  viewport.style.setProperty('--gantt-y-scale', String(yScale));
  const projectCalendar = getProjectCalendar();
  const projectHolidays = projectCalendar.holidays;
  const projectNonWorkingDaySet = projectCalendar.nonWorkingDays;
  const baseGanttTasks = sortTasks(excludeDoneTasks(tasks, excludeDoneFromList), folders, listSortState, projectStatusOptions());
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayKey = localDateString(today);
  const timelineBasis = baseGanttTasks.map(task => task.repeat_frequency
    ? task.repeat_until && task.repeat_until < todayKey
      ? null
      : getNextTaskOccurrence(task, todayKey, projectHolidays, projectNonWorkingDaySet)
    : task).filter(Boolean);
  let minDate = new Date(today);
  let maxDate = new Date(today.getTime() + 30 * 86400000);
  for (const task of timelineBasis) {
    const { startDate, dueDate } = taskGanttDateRange(task, today);
    if (startDate < minDate) minDate = new Date(startDate);
    if (dueDate > maxDate) maxDate = new Date(dueDate);
  }

  const customRangeRequested = Boolean(preferences.rangeStart && preferences.rangeEnd && preferences.rangeEnd >= preferences.rangeStart);
  if (customRangeRequested) {
    minDate = new Date(`${preferences.rangeStart}T00:00:00`);
    maxDate = new Date(`${preferences.rangeEnd}T00:00:00`);
    maxDate.setDate(maxDate.getDate() + 1);
  } else {
    minDate.setHours(0, 0, 0, 0);
    maxDate.setHours(0, 0, 0, 0);
    minDate.setDate(minDate.getDate() - 3);
    maxDate.setDate(maxDate.getDate() + 8);
  }
  const projectStart = currentProject?.start_date ? new Date(`${currentProject.start_date}T00:00:00`) : null;
  const projectEndExclusive = currentProject?.end_date ? new Date(`${currentProject.end_date}T00:00:00`) : null;
  if (projectEndExclusive) projectEndExclusive.setDate(projectEndExclusive.getDate() + 1);
  if (projectStart && minDate < projectStart) minDate = new Date(projectStart);
  if (projectEndExclusive && maxDate > projectEndExclusive) maxDate = new Date(projectEndExclusive);
  if (maxDate <= minDate) {
    if (projectStart && projectEndExclusive) {
      minDate = new Date(projectStart);
      maxDate = new Date(projectEndExclusive);
    } else if (projectStart) {
      minDate = new Date(projectStart);
      maxDate = new Date(projectStart); maxDate.setDate(maxDate.getDate() + 30);
    } else if (projectEndExclusive) {
      maxDate = new Date(projectEndExclusive);
      minDate = new Date(projectEndExclusive); minDate.setDate(minDate.getDate() - 30);
    } else {
      maxDate = new Date(minDate); maxDate.setDate(maxDate.getDate() + 1);
    }
  }
  if (customRangeRequested) {
    const visibleEnd = new Date(maxDate); visibleEnd.setDate(visibleEnd.getDate() - 1);
    const boundedStart = localDateString(minDate), boundedEnd = localDateString(visibleEnd);
    if (preferences.rangeStart !== boundedStart || preferences.rangeEnd !== boundedEnd) {
      preferences.rangeStart = boundedStart;
      preferences.rangeEnd = boundedEnd;
      saveGanttPreferences(preferences);
    }
  }
  const lastVisibleDate = new Date(maxDate);
  lastVisibleDate.setDate(lastVisibleDate.getDate() - 1);
  // Only materialize repetitions intersecting the visible chart range; later dates are generated on range changes.
  const ganttTasks = expandRecurringTasks(baseGanttTasks, projectHolidays, projectNonWorkingDaySet, {
    start: localDateString(minDate),
    end: localDateString(lastVisibleDate)
  });
  const hasCustomRange = customRangeRequested;
  // A chosen date window controls which task rows exist in the chart, not only where their bars are clipped.
  const visibleGanttTasks = hasCustomRange
    ? ganttTasks.filter(task => {
      const { startDate, dueDate } = taskGanttDateRange(task, today);
      return startDate < maxDate && dueDate >= minDate;
    })
    : ganttTasks;
  const storedGanttRows = buildGanttRows(visibleGanttTasks, folders);
  const ganttRows = storedGanttRows;
  document.getElementById('excludeDoneTasksGantt').checked = excludeDoneFromList;

  sidebar.style.width = `${preferences.sidebarWidth}px`;
  viewport.classList.toggle('gantt-sidebar-hidden', preferences.sidebarHidden);
  document.getElementById('toggleGanttSidebar').textContent = preferences.sidebarHidden ? 'Show task names' : 'Hide task names';
  document.getElementById('ganttDayWidth').value = String(preferences.dayWidth);
  document.getElementById('ganttDayWidthValue').textContent = `${preferences.dayWidth} px`;
  document.getElementById('ganttRowHeight').value = String(preferences.rowHeight);
  document.getElementById('ganttRowHeightValue').textContent = `${preferences.rowHeight} px`;
  const rangeStartInput = document.getElementById('ganttRangeStart'), rangeEndInput = document.getElementById('ganttRangeEnd');
  rangeStartInput.min = currentProject?.start_date || '';
  rangeStartInput.max = currentProject?.end_date || '';
  rangeEndInput.min = currentProject?.start_date || '';
  rangeEndInput.max = currentProject?.end_date || '';
  rangeStartInput.value = customRangeRequested ? preferences.rangeStart : '';
  rangeEndInput.value = customRangeRequested ? preferences.rangeEnd : '';

  sidebar.innerHTML = '';
  header.innerHTML = '';
  barsContainer.innerHTML = '';
  svgLines.innerHTML = '';

  const taskDates = new Map();
  visibleGanttTasks.forEach(task => {
    const { startDate, dueDate } = taskGanttDateRange(task, today);
    taskDates.set(task.id, { startDate, dueDate });
  });

  const totalDays = Math.max(1, ganttCalendarDaysBetween(minDate, maxDate));
  const dayWidth = preferences.dayWidth;
  const weeklyHeader = dayWidth < 36;
  const chartWidth = totalDays * dayWidth;

  header.style.width = `${chartWidth}px`;
  barsContainer.style.width = `${chartWidth}px`;
  svgLines.style.width = `${chartWidth}px`;
  const rowHeight = entry => entry.type === 'folder'
    ? Math.max(1, Math.round(18 * yScale))
    : preferences.rowHeight;
  const chartHeight = ganttRows.reduce((height, entry) => height + rowHeight(entry), 0);
  barsContainer.style.height = `${chartHeight}px`;
  svgLines.style.height = `${chartHeight}px`;

  const nonWorkingDays = [...projectNonWorkingDaySet];
  const holidays = projectHolidays;
  for (let i = 0; i < totalDays; i++) {
    const curDate = new Date(minDate);
    curDate.setDate(curDate.getDate() + i);
    const cell = document.createElement('div');
    cell.className = 'gantt-time-cell';
    cell.style.width = `${dayWidth}px`;
    const isToday = curDate.toDateString() === today.toDateString();
    const holiday = holidays.has(localDateString(curDate));
    const nonWorking = holiday || nonWorkingDays.includes(curDate.getDay());
    if (nonWorking) cell.classList.add(holiday ? 'gantt-holiday' : 'gantt-non-working-day');
    if (isToday) cell.classList.add('gantt-today');
    cell.title = holiday ? 'Project holiday' : nonWorking ? 'Non-working day' : localDateString(curDate);
    cell.innerHTML = weeklyHeader ? '' : `<span>${curDate.getMonth() + 1}/${curDate.getDate()}</span>`;
    header.appendChild(cell);

    if (nonWorking) {
      const band = document.createElement('div');
      band.className = `gantt-calendar-band ${holiday ? 'holiday' : 'non-working'}`;
      band.style.left = `${i * dayWidth}px`;
      band.style.width = `${dayWidth}px`;
      band.style.height = `${chartHeight}px`;
      barsContainer.appendChild(band);
    }
  }

  const now = new Date();
  const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0);
  const nowX = ganttTimeOffset(todayStart, minDate) * dayWidth
    + (now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60) / 1440 * dayWidth;
  if (nowX >= 0 && nowX <= chartWidth) {
    const nowLine = document.createElement('div');
    nowLine.className = 'gantt-now-line';
    nowLine.style.left = `${nowX}px`;
    nowLine.style.height = `${chartHeight}px`;
    nowLine.style.setProperty('--now-color', currentProject?.color || '#38d8aa');
    nowLine.title = `Current time: ${now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    barsContainer.appendChild(nowLine);
  }

  if (weeklyHeader) {
    buildGanttWeekRanges(minDate, totalDays).forEach(week => {
      const label = document.createElement('div');
      label.className = 'gantt-week-range-cell';
      label.style.left = `${week.startIndex * dayWidth}px`;
      label.style.width = `${week.dayCount * dayWidth}px`;
      label.textContent = week.dayCount * dayWidth < 64 ? week.compactLabel : week.label;
      label.title = week.title;
      header.appendChild(label);
    });
  }

  let yTop = 0;
  for (const entry of ganttRows) {
    if (entry.type === 'folder') {
      const folder = entry.folder;
      const color = getFolderDisplayColor(folder);
      const sideCell = document.createElement('div');
      sideCell.className = 'gantt-folder-sidebar-cell';
      sideCell.dataset.folderId = folder.id;
      sideCell.style.paddingLeft = `${Math.max(1, (12 + entry.depth * 12) * yScale)}px`;
      sideCell.style.height = `${rowHeight(entry)}px`;
      sideCell.style.flexBasis = `${rowHeight(entry)}px`;
      sideCell.style.fontSize = `${Math.max(1, 9.28 * yScale)}px`;
      sideCell.style.setProperty('--folder-color', color);
      sideCell.textContent = entry.showLabel ? folder.name : '';
      sideCell.title = getFolderPath(folder.id, folders) || folder.name;
      sidebar.appendChild(sideCell);

      const row = document.createElement('div');
      row.className = 'gantt-folder-row';
      row.dataset.folderId = folder.id;
      row.style.height = `${rowHeight(entry)}px`;
      row.style.flex = `0 0 ${rowHeight(entry)}px`;
      const dates = entry.tasks.map(task => taskDates.get(task.id)).filter(Boolean);
      if (dates.length) {
        const firstDate = new Date(Math.min(...dates.map(date => date.startDate.getTime())));
        const lastDate = new Date(Math.max(...dates.map(date => date.dueDate.getTime())));
        const clippedStart = new Date(Math.max(firstDate.getTime(), minDate.getTime()));
        const clippedEnd = new Date(Math.min(lastDate.getTime(), maxDate.getTime()));
        const left = ganttTimeOffset(clippedStart, minDate) * dayWidth;
        const width = Math.max(2, (ganttTimeOffset(clippedEnd, minDate) - ganttTimeOffset(clippedStart, minDate)) * dayWidth);
        const span = document.createElement('div');
        span.className = 'gantt-folder-span';
        span.style.left = `${left}px`;
        span.style.width = `${width}px`;
        span.style.top = `${12 * yScale}px`;
        span.style.height = `${Math.max(1, 2 * yScale)}px`;
        span.style.setProperty('--folder-color', color);
        if (clippedEnd <= minDate || clippedStart >= maxDate || clippedEnd <= clippedStart) span.hidden = true;
        span.title = `${getFolderPath(folder.id, folders) || folder.name}: ${firstDate.toLocaleDateString()} – ${lastDate.toLocaleDateString()}`;
        if (entry.showLabel) {
          const label = document.createElement('span');
          label.className = 'gantt-folder-span-label';
          label.textContent = folder.name;
          label.style.fontSize = `${Math.max(1, 8.32 * yScale)}px`;
          label.style.lineHeight = `${Math.max(1, 10 * yScale)}px`;
          label.style.top = `${-Math.max(1, 11 * yScale)}px`;
          span.appendChild(label);
        }
        row.appendChild(span);
      }
      barsContainer.appendChild(row);
      yTop += rowHeight(entry);
      continue;
    }

    const task = entry.task;
    const sideCell = document.createElement('div');
    sideCell.className = 'gantt-sidebar-cell';
    sideCell.dataset.taskId = task.id;
      sideCell.draggable = hasProjectEditAccess() && !task.repeat_frequency;
    sideCell.style.paddingLeft = `${Math.max(1, (12 + entry.depth * 12) * yScale)}px`;
    sideCell.style.paddingRight = `${Math.max(1, 16 * yScale)}px`;
    sideCell.style.height = `${rowHeight(entry)}px`;
    sideCell.style.flexBasis = `${rowHeight(entry)}px`;
    sideCell.style.fontSize = `${Math.max(1, 13.6 * yScale)}px`;
    const trackedMs = ganttShowTrackedTime
      ? timeEntries.filter(entry => entry.task_id === task.id && (!selectedPerson || entry.user_id === selectedPerson)).reduce((sum, entry) => sum + entryDurationMs(entry), 0)
      : Number(task.actual_seconds || 0) * 1000;
    const trackedLabel = trackedMs > 0 && ganttShowTrackedTime ? `<small class="gantt-tracked-time">${formatElapsed(trackedMs)} / ${task.planned_minutes ? `${task.planned_minutes} min planned` : 'tracked'}</small>` : '';
    sideCell.innerHTML = `<span>${escapeHtml(task.title)}</span>${trackedLabel}`;
    sideCell.title = task.title;
    sideCell.addEventListener('click', () => {
      if (Date.now() - lastGanttDropAt >= 350) openTaskModal(task);
    });
    sideCell.addEventListener('dblclick', () => openTaskModal(task));
    sidebar.appendChild(sideCell);

    const row = document.createElement('div');
    row.className = 'gantt-row';
    row.dataset.taskId = task.id;
    row.style.height = `${rowHeight(entry)}px`;
    row.style.flex = `0 0 ${rowHeight(entry)}px`;
    barsContainer.appendChild(row);

    for (const occurrence of entry.occurrences || [task]) {
      const dates = taskDates.get(occurrence.id);
      if (!dates) continue;
      const { startDate, dueDate } = dates;
      const clippedStart = new Date(Math.max(startDate.getTime(), minDate.getTime()));
      const clippedEnd = new Date(Math.min(dueDate.getTime(), maxDate.getTime()));
      const left = ganttTimeOffset(clippedStart, minDate) * dayWidth;
      const width = Math.max(2, (ganttTimeOffset(clippedEnd, minDate) - ganttTimeOffset(clippedStart, minDate)) * dayWidth);

      const bar = document.createElement('div');
      bar.className = 'gantt-bar-item';
      bar.dataset.taskId = task.id;
      bar.dataset.occurrenceDate = occurrence._recurrenceDate || '';
      bar.draggable = hasProjectEditAccess() && !task.repeat_frequency;
      applyTaskFolderColor(bar, task);
      bar.style.color = readableTextColor(getTaskFolderColor(task) || getComputedStyle(document.documentElement).getPropertyValue('--accent-1').trim());
      bar.style.left = `${left}px`;
      bar.style.width = `${width}px`;
      bar.style.top = `${yTop + Math.max(0, (rowHeight(entry) - Math.max(1, 24 * yScale)) / 2)}px`;
      bar.style.height = `${Math.max(1, 24 * yScale)}px`;
      bar.style.fontSize = `${Math.max(1, 12 * yScale)}px`;
      bar.style.paddingInline = `${Math.max(0, 8 * yScale)}px`;
      bar.style.borderRadius = `${Math.max(0, 4 * yScale)}px`;
      if (clippedEnd <= minDate || clippedStart >= maxDate || clippedEnd <= clippedStart) bar.hidden = true;
      const occurrenceLabel = occurrence._recurrenceDate ? ` (${occurrence._recurrenceDate})` : '';
      bar.title = `${task.title}${occurrenceLabel}: ${startDate.toLocaleString()} - ${dueDate.toLocaleString()}`;
      bar.innerHTML = `
        <div class="gantt-bar-progress" style="width: ${task.progress}%"></div>
        <span style="position:relative; z-index:2; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(task.title)}</span>
        ${ganttShowTrackedTime && task.planned_minutes ? `<div class="gantt-time-progress" title="${formatElapsed(trackedMs)} tracked of ${task.planned_minutes} planned minutes" style="width:${Math.min(100, trackedMs / (task.planned_minutes * 60000) * 100)}%"></div>` : ''}
      `;

      bar.addEventListener('click', () => {
        if (Date.now() - lastGanttDropAt >= 350) openTaskModal(task);
      });
      bar.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        openTaskModal(task);
      });
      barsContainer.appendChild(bar);
    }
    yTop += rowHeight(entry);
  }

  const ganttTaskParents = storedGanttRows.filter(entry => entry.type === 'task').map(entry => entry.task);
  const dependencyEdges = buildGanttDependencyEdges(ganttTaskParents);
  if (dependencyEdges.length) {
    const namespace = 'http://www.w3.org/2000/svg';
    const defs = document.createElementNS(namespace, 'defs');
    const marker = document.createElementNS(namespace, 'marker');
    marker.setAttribute('id', 'gantt-dependency-arrowhead');
    marker.setAttribute('viewBox', '0 0 8 8');
    marker.setAttribute('refX', '7');
    marker.setAttribute('refY', '4');
    marker.setAttribute('markerWidth', '7');
    marker.setAttribute('markerHeight', '7');
    marker.setAttribute('orient', 'auto');
    const dependencyColor = getComputedStyle(document.documentElement).getPropertyValue('--accent-2').trim() || '#25c2fd';
    const arrowHead = document.createElementNS(namespace, 'path');
    arrowHead.setAttribute('d', 'M 0 0 L 8 4 L 0 8 z');
    arrowHead.setAttribute('fill', dependencyColor);
    marker.appendChild(arrowHead);
    defs.appendChild(marker);
    svgLines.appendChild(defs);

    const rowsByTaskId = new Map([...barsContainer.querySelectorAll('.gantt-row')].map(row => [row.dataset.taskId, row]));
    const barsByTaskId = new Map();
    for (const bar of barsContainer.querySelectorAll('.gantt-bar-item')) {
      const current = barsByTaskId.get(bar.dataset.taskId);
      if (!current || (current.hidden && !bar.hidden)) barsByTaskId.set(bar.dataset.taskId, bar);
    }
    for (const { from, to } of dependencyEdges) {
      const fromRow = rowsByTaskId.get(from);
      const toRow = rowsByTaskId.get(to);
      const fromBar = barsByTaskId.get(from);
      const toBar = barsByTaskId.get(to);
      if (!fromRow || !toRow || !fromBar || !toBar || fromBar.hidden || toBar.hidden) continue;

      const fromX = parseFloat(fromBar.style.left || '0') + parseFloat(fromBar.style.width || '0');
      const toX = parseFloat(toBar.style.left || '0');
      const fromY = fromRow.offsetTop + fromRow.offsetHeight / 2;
      const toY = toRow.offsetTop + toRow.offsetHeight / 2;
      const path = document.createElementNS(namespace, 'path');
      path.setAttribute('class', 'dep-line');
      path.setAttribute('d', ganttDependencyPath(fromX, fromY, toX, toY));
      path.setAttribute('marker-end', 'url(#gantt-dependency-arrowhead)');
      path.setAttribute('stroke', dependencyColor);
      path.setAttribute('stroke-width', '1.5');
      path.setAttribute('stroke-dasharray', '4 3');
      path.setAttribute('fill', 'none');
      path.setAttribute('opacity', '0.8');
      const title = document.createElementNS(namespace, 'title');
      title.textContent = `${tasks.find(task => task.id === to)?.title || 'Task'} depends on ${tasks.find(task => task.id === from)?.title || 'task'}`;
      path.appendChild(title);
      svgLines.appendChild(path);
    }
  }
}

function getFolderDisplayColor(folder) {
  if (typeof folder?.color === 'string' && /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(folder.color)) return folder.color;
  return currentProject?.color || '#38d8aa';
}

// ----------------- Task Modal Handlers -----------------
function populateTaskFolderDropdown(selectedFolderId = '') {
  const select = document.getElementById('taskFolder');
  select.innerHTML = '<option value="">-- General / No Folder --</option>';

  // Recursive helper: adds folder then all its descendants indented
  function addFolderOption(folder, depth) {
    const opt = document.createElement('option');
    opt.value = folder.id;
    const indent = '\u00a0\u00a0'.repeat(depth);
    const weightText = formatCustomFieldValue({ name: 'Grade Weight %' }, Number(folder.weight_percent) || 0);
    opt.textContent = `${indent}${folder.name}${folder.weight_percent > 0 ? ` (${weightText}%)` : ''}`;
    if (folder.id === selectedFolderId) opt.selected = true;
    select.appendChild(opt);

    folders.filter(f => f.parent_id === folder.id).forEach(child => addFolderOption(child, depth + 1));
  }

  folders.filter(f => !f.parent_id).forEach(root => addFolderOption(root, 0));
}

function isFolderGraded(folderId) {
  if (!currentProject?.graded) return false;
  const foldersById = new Map(folders.map(folder => [folder.id, folder]));
  const visited = new Set();
  let folder = foldersById.get(folderId);
  while (folder && !visited.has(folder.id)) {
    if (Boolean(folder.grade_enabled)) return true;
    visited.add(folder.id);
    folder = foldersById.get(folder.parent_id);
  }
  return false;
}

function hasGradedCategories() {
  return Boolean(currentProject?.graded) && folders.some(folder => Boolean(folder.grade_enabled));
}

function updateTaskGradeFieldVisibility() {
  const visible = isFolderGraded(document.getElementById('taskFolder').value);
  document.querySelectorAll('.task-grade-fields').forEach(field => field.classList.toggle('hidden', !visible));
}

function updateTaskTimeEstimate() {
  const wordCount = Number(document.getElementById('taskWordCount').value);
  const currentId = document.getElementById('taskId').value;
  const current = tasks.find(task => task.id === currentId);
  const candidates = tasks.filter(task => task.id !== currentId && Number(task.word_count_target) > 0 && Number(task.actual_seconds) > 0);
  const sameFolder = candidates.filter(task => (task.folder_id || '') === (current?.folder_id || document.getElementById('taskFolder').value || ''));
  const history = sameFolder.length ? sameFolder : candidates;
  const secondsPerWord = history.length
    ? history.reduce((sum, task) => sum + Number(task.actual_seconds), 0) / history.reduce((sum, task) => sum + Number(task.word_count_target), 0)
    : null;
  const planned = document.getElementById('taskPlannedMinutes').value;
  const prediction = wordCount > 0 && secondsPerWord ? `${formatElapsed(wordCount * secondsPerWord * 1000)} based on ${sameFolder.length ? 'this folder' : 'project'} history` : 'Not enough word-count and tracking history yet.';
  document.getElementById('taskPredictedTime').textContent = planned !== '' ? `${prediction} · planned ${planned} min` : prediction;
}

function openTaskModal(task = null, presetFolderId = '') {
  task = task?._recurrenceParent || task;
  document.getElementById('taskModalTitle').textContent = task ? 'Edit Task' : 'Create Task';
  const attribution = document.getElementById('taskLastEditedBy');
  attribution.textContent = task
    ? `Last edited by ${task.last_edited_by_name || task.last_edited_by_username || 'Not recorded'}`
    : '';
  attribution.classList.toggle('hidden', !task);
  document.getElementById('taskId').value = task ? task.id : '';
  document.getElementById('taskTitle').value = task ? task.title : '';
  document.getElementById('taskPlannedMinutes').value = task?.planned_minutes ?? '';
  document.getElementById('taskWordCount').value = task?.word_count_target ?? '';
  document.getElementById('taskActualTime').textContent = formatElapsed(task ? liveTaskActualSeconds(task) * 1000 : 0);
  updateTaskTimeEstimate();
  document.getElementById('taskDesc').value = task ? task.description : '';
  document.getElementById('taskStatus').value = task ? task.status : 'todo';
  populateTaskStatusOptions(task ? task.status : 'todo', task?.status_label || '');
  document.getElementById('taskPriority').value = task ? task.priority : 'medium';
  document.getElementById('taskStartDate').value = task?.start_date || '';
  document.getElementById('taskDueDate').value = task?.due_date || '';
  for (const inputId of ['taskStartDate', 'taskDueDate', 'taskRepeatUntil']) {
    const input = document.getElementById(inputId);
    if (currentProject?.start_date) input.min = currentProject.start_date; else input.removeAttribute('min');
    if (currentProject?.end_date) input.max = currentProject.end_date; else input.removeAttribute('max');
  }
  document.getElementById('taskStartTime').value = task?.start_time || '';
  document.getElementById('taskDueTime').value = task?.due_time || '';
  document.getElementById('taskOpenAt').value = task?.open_at || '';
  const openAt = document.getElementById('taskOpenAt');
  if (currentProject?.start_date) openAt.min = `${currentProject.start_date}T00:00`; else openAt.removeAttribute('min');
  if (currentProject?.end_date) openAt.max = `${currentProject.end_date}T23:59`; else openAt.removeAttribute('max');
  document.getElementById('taskProgress').value = task?.progress || 0;
  document.getElementById('progressLabel').textContent = task?.progress || 0;

  document.getElementById('taskEarnedPoints').value = (task?.earned_points !== null && task?.earned_points !== undefined) ? task.earned_points : '';
  document.getElementById('taskMaxPoints').value = task?.max_points || '';
  document.getElementById('taskGrade').value = (task?.grade !== null && task?.grade !== undefined) ? task.grade : '';
  document.getElementById('taskExtraCredit').checked = Boolean(task?.extra_credit);
  document.getElementById('taskNeverDrop').checked = Boolean(task?.never_drop);
  document.getElementById('taskRepeatEnabled').checked = Boolean(task?.repeat_frequency);
  document.getElementById('taskRepeatFrequency').value = task?.repeat_frequency || 'weekly';
  document.getElementById('taskRepeatInterval').value = task?.repeat_interval || 1;
  document.getElementById('taskRepeatUntil').value = task?.repeat_until || '';
  updateTaskRepeatVisibility();

  renderTaskCustomFields(task);

  populateTaskFolderDropdown(task?.folder_id || presetFolderId);
  updateTaskGradeFieldVisibility();

  const btnDelete = document.getElementById('btnDeleteTask');
  if (task && hasProjectEditAccess()) {
    btnDelete.classList.remove('hidden');
  } else {
    btnDelete.classList.add('hidden');
  }
  document.getElementById('btnTrackTaskTime').hidden = !task || !hasProjectEditAccess();

  // Populate dependencies
  const depSelect = document.getElementById('taskDependencies');
  depSelect.innerHTML = '';
  const folderRank = new Map();
  let nextFolderRank = 0;
  function rankFolders(parentId) {
    folders.filter(folder => (folder.parent_id || null) === parentId).forEach(folder => {
      folderRank.set(folder.id, nextFolderRank++);
      rankFolders(folder.id);
    });
  }
  rankFolders(null);
  const originalTaskOrder = new Map(tasks.map((item, index) => [item.id, index]));
  tasks.filter(t => !task || t.id !== task.id)
    .sort((a, b) => (folderRank.get(a.folder_id) ?? Number.MAX_SAFE_INTEGER)
      - (folderRank.get(b.folder_id) ?? Number.MAX_SAFE_INTEGER)
      || originalTaskOrder.get(a.id) - originalTaskOrder.get(b.id))
    .forEach(t => {
    const opt = document.createElement('option');
    opt.value = t.id;
    const folderPath = t.folder_id ? getFolderPath(t.folder_id, folders) : 'Unfiled';
    const indent = '\u00a0\u00a0'.repeat(getFolderDepth(t.folder_id));
    opt.textContent = `${indent}${folderPath ? `${folderPath} / ` : ''}${t.title}`;
    if (task && task.dependencies && task.dependencies.includes(t.id)) {
      opt.selected = true;
    }
    depSelect.appendChild(opt);
  });

  taskModal.classList.remove('hidden');
}

function updateTaskRepeatVisibility() {
  document.getElementById('taskRepeatFields').classList.toggle('hidden', !document.getElementById('taskRepeatEnabled').checked);
}

function renderTaskCustomFields(task) {
  const container = document.getElementById('dynamicCustomFieldsContainer');
  container.innerHTML = '';
  document.getElementById('taskCustomFieldsGroup').classList.toggle('hidden', customFields.length === 0);
  customFields.forEach(field => {
    const group = document.createElement('div');
    group.className = 'form-group';
    const value = task?.custom_values?.[field.id] ?? '';
    const inputId = `task-custom-${field.id}`;
    const label = document.createElement('label');
    label.htmlFor = inputId;
    label.textContent = field.name;
    let input;
    if (field.field_type === 'select') {
      input = document.createElement('select');
      const empty = document.createElement('option');
      empty.value = '';
      empty.textContent = '-- Select --';
      input.appendChild(empty);
      let options = [];
      try { options = JSON.parse(field.options_json || '[]'); } catch { }
      options.forEach(option => {
        const item = document.createElement('option');
        item.value = option;
        item.textContent = option;
        input.appendChild(item);
      });
    } else if (field.field_type === 'checkbox') {
      input = document.createElement('select');
      [['', '-- Select --'], ['Yes', 'Yes'], ['No', 'No']].forEach(([v, text]) => {
        const option = document.createElement('option');
        option.value = v;
        option.textContent = text;
        input.appendChild(option);
      });
    } else {
      input = document.createElement('input');
      input.type = ['text', 'number', 'date'].includes(field.field_type) ? field.field_type : 'text';
      if (input.type === 'number') input.step = /\bgrade\s*weight\b/i.test(field.name) ? 'any' : '0.01';
    }
    input.id = inputId;
    input.dataset.customFieldId = field.id;
    input.value = value;
    group.append(label, input);
    container.appendChild(group);
  });
}

window.openTaskModalById = (id) => {
  const task = tasks.find(t => t.id === id);
  if (task) openTaskModal(task);
};

async function handleSaveTask(e) {
  e.preventDefault();
  if (currentProjectAccess !== 'edit') {
    alert('You have read-only access on this project.');
    return;
  }

  const taskId = document.getElementById('taskId').value;
  const title = document.getElementById('taskTitle').value;
  const description = document.getElementById('taskDesc').value;
  const folder_id = document.getElementById('taskFolder').value;
  const [status = 'todo', ...statusLabelParts] = document.getElementById('taskStatusLabel').value.split('::');
  const status_label = statusLabelParts.join('::').trim();
  const priority = document.getElementById('taskPriority').value;
  const start_date = document.getElementById('taskStartDate').value;
  const due_date = document.getElementById('taskDueDate').value;
  const start_time = document.getElementById('taskStartTime').value;
  const due_time = document.getElementById('taskDueTime').value;
  const open_at = document.getElementById('taskOpenAt').value;
  const progress = parseInt(document.getElementById('taskProgress').value, 10);
  const earned_points = document.getElementById('taskEarnedPoints').value;
  const max_points = document.getElementById('taskMaxPoints').value;
  const gradeRaw = document.getElementById('taskGrade').value;
  const grade = gradeRaw !== '' ? parseFloat(gradeRaw) : null;
  const extra_credit = document.getElementById('taskExtraCredit').checked;
  const never_drop = document.getElementById('taskNeverDrop').checked;
  const repeats = document.getElementById('taskRepeatEnabled').checked;
  const repeat_frequency = repeats ? document.getElementById('taskRepeatFrequency').value : '';
  const repeat_interval = repeats ? Number(document.getElementById('taskRepeatInterval').value) : 1;
  const repeat_until = repeats ? document.getElementById('taskRepeatUntil').value : '';
  if (repeats && (!start_date && !due_date)) {
    alert('Add a start date or due date to anchor the repeating task.');
    return;
  }
  if (repeats && (!repeat_until || repeat_until < (start_date || due_date))) {
    alert('Choose a repeat end date on or after the task start date.');
    return;
  }
  if (repeats && (!Number.isInteger(repeat_interval) || repeat_interval < 1 || repeat_interval > 999)) {
    alert('Repeat interval must be a whole number from 1 to 999.');
    return;
  }

  const depSelect = document.getElementById('taskDependencies');
  const dependencies = Array.from(depSelect.selectedOptions).map(o => o.value);
  const custom_values = Object.fromEntries(
    Array.from(document.querySelectorAll('#dynamicCustomFieldsContainer [data-custom-field-id]'))
      .map(input => [input.dataset.customFieldId, input.value])
  );
  const gradeWeightField = customFields.find(field => /\bgrade\s*weight\b/i.test(field.name));
  const gradeWeightValue = gradeWeightField ? custom_values[gradeWeightField.id] : undefined;
  const weight_override = gradeWeightValue === undefined || gradeWeightValue === ''
    ? null
    : Number.isFinite(Number(gradeWeightValue)) ? Number(gradeWeightValue) : null;

  const payload = {
    title,
    description,
    folder_id,
    status,
    status_label,
    planned_minutes: document.getElementById('taskPlannedMinutes').value === '' ? null : Number(document.getElementById('taskPlannedMinutes').value),
    word_count_target: document.getElementById('taskWordCount').value === '' ? null : Number(document.getElementById('taskWordCount').value),
    priority,
    start_date,
    due_date,
    start_time,
    due_time,
    open_at,
    progress,
    earned_points,
    max_points,
    grade,
    ...(gradeWeightField ? { weight_override } : {}),
    extra_credit,
    never_drop,
    repeat_frequency,
    repeat_interval,
    repeat_until: repeat_until || null,
    dependencies,
    custom_values
  };

  try {
    if (taskId) {
      await api(`/api/tasks/${taskId}`, { method: 'PUT', body: JSON.stringify(payload) });
    } else {
      await api(`/api/projects/${currentProjectId}/tasks`, { method: 'POST', body: JSON.stringify(payload) });
    }
    taskModal.classList.add('hidden');
    await loadTasks();
  } catch (err) {
    alert('Failed to save task: ' + err.message);
  }
}

async function handleDeleteTask() {
  const taskId = document.getElementById('taskId').value;
  if (!taskId || !confirm('Are you sure you want to delete this task?')) return;

  try {
    await api(`/api/tasks/${taskId}`, { method: 'DELETE' });
    taskModal.classList.add('hidden');
    await loadTasks();
  } catch (err) {
    alert('Failed to delete task: ' + err.message);
  }
}

// ----------------- Folder & Subfolder Modal Handlers -----------------
function populateParentFolderDropdown(selectedParentId = '', excludeFolderId = '') {
  const select = document.getElementById('folderParent');
  select.innerHTML = '<option value="">-- None (Root Folder / Class) --</option>';

  // Collect all descendant IDs of the excluded folder to prevent circular nesting
  function getDescendantIds(folderId) {
    const ids = new Set([folderId]);
    folders.filter(f => f.parent_id === folderId).forEach(child => {
      getDescendantIds(child.id).forEach(id => ids.add(id));
    });
    return ids;
  }
  const excluded = excludeFolderId ? getDescendantIds(excludeFolderId) : new Set();

  // Recursive helper: add folder and its children as indented options
  function addParentOption(folder, depth) {
    if (excluded.has(folder.id)) return;
    const opt = document.createElement('option');
    opt.value = folder.id;
    const indent = '\u00a0\u00a0'.repeat(depth);
    opt.textContent = `${indent}${folder.name}`;
    if (folder.id === selectedParentId) opt.selected = true;
    select.appendChild(opt);

    folders.filter(f => f.parent_id === folder.id).forEach(child => addParentOption(child, depth + 1));
  }

  folders.filter(f => !f.parent_id).forEach(root => addParentOption(root, 0));
}

function openFolderModal(folderToEdit = null, presetParentId = '') {
  const projectAllowsGrades = Boolean(currentProject?.graded);
  document.getElementById('folderGradedSetting').classList.toggle('hidden', !projectAllowsGrades);
  document.getElementById('folderGradedHelp').classList.toggle('hidden', projectAllowsGrades);
  document.querySelectorAll('#folderModal .project-grade-controls').forEach(element => element.classList.toggle('hidden', !projectAllowsGrades));
  if (folderToEdit) {
    document.getElementById('folderModalTitle').textContent = 'Edit Folder / Subfolder';
    document.getElementById('folderId').value = folderToEdit.id;
    document.getElementById('folderName').value = folderToEdit.name;
    document.getElementById('folderDesc').value = folderToEdit.description || '';
    document.getElementById('folderWeight').value = folderToEdit.weight_percent ?? '';
    document.getElementById('folderDropLowest').value = Number(folderToEdit.drop_lowest_count) || 0;
    document.getElementById('folderDropHighest').value = Number(folderToEdit.drop_highest_count) || 0;
    document.getElementById('folderBonusCap').checked = Boolean(folderToEdit.bonus_cap_enabled);
    document.getElementById('folderGradeEnabled').checked = Boolean(folderToEdit.grade_enabled);
    document.getElementById('folderColor').value = folderToEdit.color || currentProject?.color || '#38d8aa';
    populateParentFolderDropdown(folderToEdit.parent_id, folderToEdit.id);
    document.getElementById('btnDeleteFolder').classList.remove('hidden');
    document.getElementById('btnTrackFolderTime').hidden = !hasProjectEditAccess();
  } else {
    document.getElementById('folderModalTitle').textContent = 'New Folder / Subfolder';
    document.getElementById('folderId').value = '';
    document.getElementById('folderName').value = '';
    document.getElementById('folderDesc').value = '';
    document.getElementById('folderWeight').value = '';
    document.getElementById('folderDropLowest').value = '0';
    document.getElementById('folderDropHighest').value = '0';
    document.getElementById('folderBonusCap').checked = false;
    document.getElementById('folderGradeEnabled').checked = Boolean(currentProject?.graded);
    document.getElementById('folderColor').value = currentProject?.color || '#38d8aa';
    populateParentFolderDropdown(presetParentId);
    document.getElementById('btnDeleteFolder').classList.add('hidden');
    document.getElementById('btnTrackFolderTime').hidden = true;
  }
  folderModal.classList.remove('hidden');
}

window.openFolderModalById = (id) => {
  const folder = folders.find(f => f.id === id);
  if (folder) openFolderModal(folder);
};

window.openFolderModal = openFolderModal;
window.openTaskModal = openTaskModal;

async function handleSaveFolder(e) {
  e.preventDefault();
  const folderId = document.getElementById('folderId').value;
  const name = document.getElementById('folderName').value.trim();
  const parent_id = document.getElementById('folderParent').value || null;
  const description = document.getElementById('folderDesc').value;
  const weight_percent = parseFloat(document.getElementById('folderWeight').value) || 0;
  const drop_lowest_count = Math.max(0, Math.floor(Number(document.getElementById('folderDropLowest').value) || 0));
  const drop_highest_count = Math.max(0, Math.floor(Number(document.getElementById('folderDropHighest').value) || 0));
  const bonus_cap_enabled = document.getElementById('folderBonusCap').checked;
  const grade_enabled = document.getElementById('folderGradeEnabled').checked;
  const color = document.getElementById('folderColor').value;

  const payload = { name, parent_id, description, weight_percent, drop_lowest_count, drop_highest_count, bonus_cap_enabled, grade_enabled, color };

  try {
    if (folderId) {
      await api(`/api/folders/${folderId}`, { method: 'PUT', body: JSON.stringify(payload) });
    } else {
      await api(`/api/projects/${currentProjectId}/folders`, { method: 'POST', body: JSON.stringify(payload) });
    }
    folderModal.classList.add('hidden');
    await loadProjectWorkspace();
  } catch (err) {
    alert('Failed to save folder: ' + err.message);
  }
}

async function handleDeleteFolder() {
  const folderId = document.getElementById('folderId').value;
  if (!folderId || !confirm('Are you sure you want to delete this folder and any nested subfolders?')) return;

  try {
    await api(`/api/folders/${folderId}`, { method: 'DELETE' });
    folderModal.classList.add('hidden');
    await loadProjectWorkspace();
  } catch (err) {
    alert('Failed to delete folder: ' + err.message);
  }
}

// ----------------- Project Members & Permissions Modal -----------------
async function openMembersModal(projectIdOverride = currentProjectId) {
  const isAdmin = currentUser?.systemRole === 'admin';
  const projectSelect = document.getElementById('membersProjectSelect');
  let allProjects;
  try {
    allProjects = await api('/api/permission-projects');
  } catch (err) {
    alert('Failed to load projects for access management: ' + err.message);
    return;
  }
  if (!isAdmin && !allProjects.length) {
    membersModal.classList.add('hidden');
    return;
  }
  projectSelect.innerHTML = (isAdmin ? '<option value="">-- Select a project --</option>' : '') + allProjects
    .map(project => `<option value="${escapeHtml(project.id)}">${escapeHtml(project.name)}</option>`).join('');
  const selectedProjectId = allProjects.some(project => project.id === projectIdOverride)
    ? projectIdOverride : isAdmin ? '' : allProjects[0].id;
  projectSelect.value = selectedProjectId;
  const selectedProject = allProjects.find(project => project.id === selectedProjectId);
  const hasProject = Boolean(selectedProject);
  const isCreator = !isAdmin && selectedProject?.user_access_level === 'creator';
  document.getElementById('membersModalHeading').textContent = hasProject
    ? (isAdmin ? 'Project Access Permissions' : isCreator ? 'Project Members' : 'Project Viewers') : 'User Accounts';
  document.getElementById('membersModalHelp').innerHTML = hasProject
    ? isAdmin
      ? 'Set each account’s access level. System administrators retain global edit access. Project: <strong id="membersProjectTitle"></strong>.'
      : 'Add viewers by username or remove existing viewer access. Accounts with no project access are not shown. Project: <strong id="membersProjectTitle"></strong>.'
    : 'Choose a project to manage its access, or add and manage user accounts.';
  if (isCreator) {
    document.getElementById('membersModalHelp').innerHTML = 'Add users and manage viewer or editor access. Only system administrators can change creator access. Project: <strong id="membersProjectTitle"></strong>.';
  }
  if (hasProject) document.getElementById('membersProjectTitle').textContent = selectedProject.name;
  document.querySelectorAll('.project-access-column').forEach(cell => cell.classList.toggle('hidden', !hasProject));
  document.querySelectorAll('.system-role-column, .account-column').forEach(cell => cell.classList.toggle('hidden', !isAdmin));
  document.getElementById('newUserForm').classList.toggle('hidden', !isAdmin);
  document.getElementById('addViewerForm').classList.toggle('hidden', isAdmin || !hasProject);
  document.getElementById('addMemberHeading').textContent = isCreator ? 'Add project member' : 'Add viewer';
  document.getElementById('addMemberAccessGroup').classList.toggle('hidden', !isCreator);
  document.getElementById('addMemberSubmit').textContent = isCreator ? 'Add member' : 'Grant view access';
  membersModal.classList.remove('hidden');

  try {
    const members = await api(hasProject ? `/api/projects/${selectedProjectId}/members` : '/api/admin/users');
    const tbody = document.getElementById('projectMembersTableBody');
    tbody.innerHTML = '';
    document.getElementById('newUserForm').reset();
    document.getElementById('addViewerUsername').value = '';

    members.forEach(m => {
      const tr = document.createElement('tr');
      const isSelf = currentUser && currentUser.id === m.userId;
      const systemRoleCell = isAdmin ? `
        <td class="system-role-column">
          <select class="system-role-select" data-user-id="${escapeHtml(m.userId)}">
            <option value="user" ${m.systemRole !== 'admin' ? 'selected' : ''}>User</option>
            <option value="admin" ${m.systemRole === 'admin' ? 'selected' : ''}>System administrator</option>
          </select>
        </td>
      ` : '<td class="system-role-column hidden"></td>';
      const canManageMember = isAdmin || (isCreator && m.systemRole !== 'admin' && m.accessLevel !== 'creator');
      const accessOptions = isAdmin ? `
        <option value="creator" ${m.accessLevel === 'creator' ? 'selected' : ''}>Creator</option>
        <option value="edit" ${m.accessLevel === 'edit' ? 'selected' : ''}>Edit (Full)</option>
        <option value="view" ${m.accessLevel === 'view' ? 'selected' : ''}>View (Read-only)</option>
        <option value="none" ${m.accessLevel === 'none' ? 'selected' : ''}>None (No access)</option>` : `
        <option value="edit" ${m.accessLevel === 'edit' ? 'selected' : ''}>Edit (Full)</option>
        <option value="view" ${m.accessLevel === 'view' ? 'selected' : ''}>View (Read-only)</option>
        <option value="none" ${m.accessLevel === 'none' ? 'selected' : ''}>None (No access)</option>`;
      const accessName = m.systemRole === 'admin' ? 'SYSTEM ADMIN' : (m.accessLevel || 'none').toUpperCase();
      const accessBadgeClass = m.accessLevel === 'creator' ? 'badge-custom'
        : m.accessLevel === 'edit' || m.systemRole === 'admin' ? 'badge-success'
          : m.accessLevel === 'view' ? 'badge-medium' : 'badge-urgent';
      const accessActionCell = canManageMember ? `
        <select class="member-role-select" data-user-id="${escapeHtml(m.userId)}">
          ${accessOptions}
        </select>`
        : m.accessLevel === 'creator' ? '<span class="form-hint">Only a system administrator can change creator access.</span>'
          : m.accessLevel === 'view' && m.systemRole !== 'admin'
            ? `<button class="btn-danger remove-viewer-button" type="button" data-user-id="${escapeHtml(m.userId)}">Remove viewer</button>`
            : m.systemRole === 'admin' ? '<span class="form-hint">System administrator</span>'
              : m.accessLevel === 'edit' ? '<span class="form-hint">Editor access</span>' : '<span class="form-hint">No project access</span>';
      const accessCell = hasProject ? `
        <td class="project-access-column">
          <span class="badge ${accessBadgeClass}">${accessName}</span>
        </td>
        <td class="project-access-column">
          ${accessActionCell}
        </td>
      ` : '<td class="project-access-column hidden"></td><td class="project-access-column hidden"></td>';
      const accountCell = isAdmin
        ? `<td class="account-column"><button class="btn-danger remove-user-button" type="button" data-user-id="${escapeHtml(m.userId)}" ${isSelf ? 'disabled title="You cannot remove your own account."' : ''}>Remove</button></td>`
        : '<td class="account-column hidden"></td>';
      tr.innerHTML = `
        <td><strong>${escapeHtml(m.username)}</strong> ${isSelf ? '<span class="badge badge-custom">You</span>' : ''}</td>
        <td>${escapeHtml(m.name || '-')}</td>
        ${systemRoleCell}
        ${accessCell}
        ${accountCell}
      `;

      const memberRoleSelect = tr.querySelector('.member-role-select');
      if (memberRoleSelect) memberRoleSelect.addEventListener('change', async (e) => {
        const newAccess = e.target.value;
        try {
          await api(`/api/projects/${selectedProjectId}/members/${encodeURIComponent(m.userId)}`, {
            method: 'PUT',
            body: JSON.stringify({ access_level: newAccess })
          });
          if (m.userId === currentUser.id) await loadProjects();
          await openMembersModal(selectedProjectId);
        } catch (err) {
          alert('Failed to update project member access: ' + err.message);
        }
      });

      const systemRoleSelect = tr.querySelector('.system-role-select');
      if (systemRoleSelect) systemRoleSelect.addEventListener('change', async (e) => {
        const systemRole = e.target.value;
        if (isSelf && systemRole === 'user' && !confirm('Remove system administrator privileges from your account? You may lose access to projects where you are not an editor.')) {
          e.target.value = 'admin';
          return;
        }
        try {
          await api(`/api/admin/users/${encodeURIComponent(m.userId)}/role`, {
            method: 'PUT',
            body: JSON.stringify({ system_role: systemRole })
          });
          if (isSelf) {
            const response = await api('/api/auth/me');
            currentUser = response.user;
            userDisplayName.textContent = currentUser.name;
            userRoleSubtext.textContent = currentUser.systemRole === 'admin' ? '(System Admin)' : '';
            syncAccountControls();
            await loadProjects();
            if (currentUser.systemRole === 'admin') await openMembersModal(selectedProjectId);
            else membersModal.classList.add('hidden');
          } else {
            openMembersModal(selectedProjectId);
          }
        } catch (err) {
          alert('Failed to update system role: ' + err.message);
          openMembersModal(selectedProjectId);
        }
      });

      const removeViewerButton = tr.querySelector('.remove-viewer-button');
      if (removeViewerButton) removeViewerButton.addEventListener('click', async () => {
        if (!confirm(`Remove viewer access for "${m.username}"?`)) return;
        try {
          await api(`/api/projects/${selectedProjectId}/members/${encodeURIComponent(m.userId)}`, {
            method: 'PUT', body: JSON.stringify({ access_level: 'none' })
          });
          await openMembersModal(selectedProjectId);
        } catch (err) {
          alert('Failed to remove viewer access: ' + err.message);
        }
      });

      const removeUserButton = tr.querySelector('.remove-user-button');
      if (removeUserButton) removeUserButton.addEventListener('click', async () => {
        if (isSelf || !confirm(`Remove the account "${m.username}"? Their active sessions and project access will be revoked.`)) return;
        try {
          await api(`/api/admin/users/${encodeURIComponent(m.userId)}`, { method: 'DELETE' });
          await openMembersModal(selectedProjectId);
        } catch (err) {
          alert('Failed to remove user: ' + err.message);
        }
      });

      tbody.appendChild(tr);
    });
  } catch (err) {
    alert('Failed to load project members: ' + err.message);
  }
}

async function handleCreateUser(event) {
  event.preventDefault();
  const username = document.getElementById('newUserUsername').value.trim();
  const name = document.getElementById('newUserName').value.trim();
  const password = document.getElementById('newUserPassword').value;
  const system_role = document.getElementById('newUserSystemRole').value;
  try {
    await api('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify({ username, name, password, system_role })
    });
    document.getElementById('newUserPassword').value = '';
    await openMembersModal(document.getElementById('membersProjectSelect').value || null);
  } catch (err) {
    alert('Failed to add user: ' + err.message);
  }
}

async function handleAddViewer(event) {
  event.preventDefault();
  const projectId = document.getElementById('membersProjectSelect').value;
  const username = document.getElementById('addViewerUsername').value.trim();
  if (!projectId || !username) return;
  const creatorAccess = !document.getElementById('addMemberAccessGroup').classList.contains('hidden');
  const accessLevel = creatorAccess ? document.getElementById('addMemberAccessLevel').value : 'view';
  try {
    await api(creatorAccess ? `/api/projects/${projectId}/members` : `/api/projects/${projectId}/viewers`, {
      method: 'POST', body: JSON.stringify({ username, access_level: accessLevel })
    });
    await openMembersModal(projectId);
  } catch (err) {
    alert('Failed to add project member: ' + err.message);
  }
}

// ----------------- Project Modal Handlers -----------------
function parseJsonArray(value, fallback = []) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function renderProjectHolidayList() {
  const list = document.getElementById('projectHolidayList');
  list.innerHTML = '';
  projectHolidayDraft.forEach((date, index) => {
    const row = document.createElement('div');
    row.className = 'project-holiday-row';
    const label = document.createElement('span');
    label.textContent = date;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn-secondary';
    remove.textContent = 'Remove';
    remove.addEventListener('click', () => {
      projectHolidayDraft.splice(index, 1);
      renderProjectHolidayList();
    });
    row.append(label, remove);
    list.appendChild(row);
  });
}

function addProjectHoliday() {
  const input = document.getElementById('projectHolidayDate');
  if (!input.value) return;
  if (!projectHolidayDraft.includes(input.value)) projectHolidayDraft.push(input.value);
  projectHolidayDraft.sort();
  input.value = '';
  renderProjectHolidayList();
}

function openProjectModal(projectToEdit = null) {
  const saveButton = projectForm.querySelector('button[type="submit"]');
  saveButton.disabled = projectToEdit ? !hasProjectEditAccess() : false;
  const nonWorkingDays = parseJsonArray(projectToEdit?.non_working_days_json, [0, 6]).map(Number);
  document.querySelectorAll('.project-day-checkbox').forEach(input => {
    input.checked = nonWorkingDays.includes(Number(input.value));
  });
  projectHolidayDraft = parseJsonArray(projectToEdit?.holidays_json, []).filter(date => typeof date === 'string');
  renderProjectHolidayList();

  if (projectToEdit) {
    document.getElementById('projectModalTitle').textContent = 'Project Settings & Default View';
    document.getElementById('editProjId').value = projectToEdit.id;
    document.getElementById('projName').value = projectToEdit.name;
    document.getElementById('projDesc').value = projectToEdit.description || '';
    document.getElementById('projStartDate').value = projectToEdit.start_date || '';
    document.getElementById('projEndDate').value = projectToEdit.end_date || '';
    document.getElementById('projColor').value = projectToEdit.color || '#38d8aa';
    document.getElementById('projUserDefaultView').value = projectToEdit.user_default_view || '';
    const projDefaultViewEl = document.getElementById('projDefaultView');
    projDefaultViewEl.value = projectToEdit.default_view || 'folder';
    projDefaultViewEl.disabled = currentUser?.systemRole !== 'admin' && currentProjectAccess !== 'creator';
    document.getElementById('projGraded').checked = Boolean(projectToEdit.graded);
    document.getElementById('projBillingEnabled').checked = Boolean(projectToEdit.billing_enabled);
    document.getElementById('projectStorageModeGroup').hidden = true;
    document.getElementById('projIsDefault').checked = localStorage.getItem(projectPreferenceKey('default')) === projectToEdit.id;
    document.getElementById('btnDeleteProject').classList.remove('hidden');
  } else {
    document.getElementById('projectModalTitle').textContent = 'New Project / Workflow';
    document.getElementById('editProjId').value = '';
    document.getElementById('projName').value = '';
    document.getElementById('projDesc').value = '';
    document.getElementById('projStartDate').value = '';
    document.getElementById('projEndDate').value = '';
    document.getElementById('projColor').value = '#38d8aa';
    document.getElementById('projUserDefaultView').value = '';
    const projDefaultViewEl = document.getElementById('projDefaultView');
    projDefaultViewEl.value = 'folder';
    projDefaultViewEl.disabled = false;
    document.getElementById('projGraded').checked = false;
    document.getElementById('projBillingEnabled').checked = false;
    document.getElementById('projectStorageModeGroup').hidden = false;
    document.getElementById('projectStorageMode').value = 'remote';
    document.getElementById('projIsDefault').checked = !localStorage.getItem(projectPreferenceKey('default'));
    document.getElementById('btnDeleteProject').classList.add('hidden');
  }
  let statusOptions = { todo: [], in_progress: [], done: [] };
  try {
    statusOptions = JSON.parse(projectToEdit?.status_options_json || '{}');
  } catch { }
  document.getElementById('statusOptionsTodo').value = (statusOptions.todo?.length ? statusOptions.todo : ['To do']).join('\n');
  document.getElementById('statusOptionsInProgress').value = (statusOptions.in_progress?.length ? statusOptions.in_progress : ['Doing']).join('\n');
  document.getElementById('statusOptionsDone').value = (statusOptions.done?.length ? statusOptions.done : ['Finished']).join('\n');
  projectModal.classList.remove('hidden');
}

async function handleSaveProject(e) {
  e.preventDefault();
  const id = document.getElementById('editProjId').value;
  const previousDefaultProjectId = localStorage.getItem(projectPreferenceKey('default')) || '';
  const makeDefault = document.getElementById('projIsDefault').checked;
  const name = document.getElementById('projName').value;
  const description = document.getElementById('projDesc').value;
  const color = document.getElementById('projColor').value;
  const user_default_view = document.getElementById('projUserDefaultView').value || null;
  const default_view = document.getElementById('projDefaultView').value;
  if (id) {
    await api(`/api/projects/${id}/default-view`, {
      method: 'PUT',
      body: JSON.stringify({ default_view: user_default_view })
    });
  }
  const graded = document.getElementById('projGraded').checked;
  const billing_enabled = document.getElementById('projBillingEnabled').checked;
  const start_date = document.getElementById('projStartDate').value || null;
  const end_date = document.getElementById('projEndDate').value || null;
  if (start_date && end_date && end_date < start_date) { alert('Project end date must be on or after its start date.'); return; }
  const non_working_days = Array.from(document.querySelectorAll('.project-day-checkbox:checked')).map(input => Number(input.value));
  const holidays = [...projectHolidayDraft];
  const status_options = {
    todo: document.getElementById('statusOptionsTodo').value.split(/\r?\n/).map(label => label.trim()).filter(Boolean),
    in_progress: document.getElementById('statusOptionsInProgress').value.split(/\r?\n/).map(label => label.trim()).filter(Boolean),
    done: document.getElementById('statusOptionsDone').value.split(/\r?\n/).map(label => label.trim()).filter(Boolean)
  };

  try {
    if (id) {
      await api(`/api/projects/${id}`, {
        method: 'PUT',
        body: JSON.stringify({ name, description, color, default_view, graded, billing_enabled, start_date, end_date, non_working_days, holidays, status_options })
      });
      if (makeDefault) await saveDefaultProjectPreference(id);
      else if (previousDefaultProjectId === id) await saveDefaultProjectPreference('');
      projectModal.classList.add('hidden');
      await loadProjects();
      selectProject(id);
    } else {
      const newProj = await api('/api/projects', {
        method: 'POST',
        body: JSON.stringify({ name, description, color, default_view, graded, billing_enabled, start_date, end_date, non_working_days, holidays, status_options, storage_mode: document.getElementById('projectStorageMode').value })
      });
      if (makeDefault) await saveDefaultProjectPreference(newProj.id);
      projectModal.classList.add('hidden');
      await loadProjects();
      selectProject(newProj.id);
    }
  } catch (err) {
    alert('Failed to save project: ' + err.message);
  }
}

async function saveDefaultProjectPreference(projectId) {
  const key = projectPreferenceKey('default');
  if (!String(projectId || '').startsWith('local-')) await api('/api/user/preferences/default_project', { method: 'PUT', body: JSON.stringify({ value: projectId }) });
  if (projectId) localStorage.setItem(key, projectId);
  else localStorage.removeItem(key);
}

async function handleDeleteProject() {
  const id = document.getElementById('editProjId').value;
  if (!id || !confirm('Permanently delete this project?')) return;

  try {
    await api(`/api/projects/${id}`, { method: 'DELETE' });
    projectModal.classList.add('hidden');
    currentProjectId = null;
    await loadProjects();
  } catch (err) {
    alert('Failed to delete project: ' + err.message);
  }
}

async function exportCurrentLocalProject() {
  if (!currentUser || !String(currentProjectId || '').startsWith('local-')) return;
  try {
    const record = await getLocalProject(currentUser.id, currentProjectId);
    if (!record) throw new Error('Local project not found.');
    const bundle = await exportLocalProject(record);
    const blob = new Blob([JSON.stringify(bundle)], { type: 'application/json' });
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = `${String(currentProject.name || 'project').replace(/[^a-z0-9-_]+/gi, '-').slice(0, 80)}.myplan-project.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
  } catch (error) { alert(`Could not export the local project: ${error.message}`); }
}

async function importLocalProjectFile(event) {
  const file = event.target.files?.[0]; event.target.value = '';
  if (!file || !currentUser) return;
  try {
    if (file.size > 50 * 1024 * 1024) throw new Error('Project export is larger than the 50 MB import limit.');
    const bundle = JSON.parse(await file.text());
    await verifyLocalProjectExport(bundle);
    const mode = prompt('Type COPY to create a separate local project, or MERGE to merge it into an existing local project.', 'COPY');
    if (!mode) return;
    if (mode.trim().toLowerCase() === 'copy') {
      const project = await importLocalProjectCopy(currentUser, bundle, `local-${crypto.randomUUID()}`);
      await loadProjects(); await selectProject(project.id);
      return;
    }
    if (mode.trim().toLowerCase() !== 'merge') throw new Error('Choose COPY or MERGE.');
    const localProjects = await listLocalProjects(currentUser.id);
    if (!localProjects.length) throw new Error('There is no local project to merge into. Choose COPY first.');
    let target = localProjects.find(project => project.id === currentProjectId);
    if (!target) {
      const names = localProjects.map(project => project.name).join(', ');
      const requestedName = prompt(`Enter the exact name of the local project to merge into: ${names}`, localProjects[0].name);
      target = localProjects.find(project => project.name === requestedName);
    }
    if (!target) throw new Error('Could not find that local project.');
    const record = await getLocalProject(currentUser.id, target.id);
    const decisions = {};
    for (const kind of ['folders', 'tasks']) {
      const current = new Map((record[kind] || []).map(item => [item.id, item]));
      for (const item of bundle.snapshot[kind] || []) {
        const previous = current.get(item.id);
        if (!previous || JSON.stringify(previous) === JSON.stringify(item)) continue;
        decisions[`${kind}:${item.id}`] = confirm(`Conflict in ${kind === 'tasks' ? 'task' : 'folder'} “${item.title || item.name || item.id}”. OK imports the shared version; Cancel keeps the existing version.`) ? 'import' : 'keep';
      }
    }
    await mergeLocalProjectExport(record, currentUser, bundle, decisions);
    await loadProjects(); await selectProject(target.id);
  } catch (error) { alert(`Could not import project: ${error.message}`); }
}

// ----------------- Custom Fields Modal Handlers -----------------
function openFieldsModal() {
  if (!currentProject) return;
  resetFieldForm();
  renderFieldsList();
  fieldsModal.classList.remove('hidden');
}

function resetFieldForm() {
  document.getElementById('editingFieldId').value = '';
  document.getElementById('fieldFormHeading').textContent = 'Add Custom Field';
  document.getElementById('btnSaveField').textContent = '+ Add Field';
  document.getElementById('btnCancelEditField').classList.add('hidden');
  document.getElementById('newFieldName').value = '';
  document.getElementById('newFieldType').value = 'text';
  document.getElementById('newFieldOptions').value = '';
  document.getElementById('selectOptionsGroup').style.display = 'none';
}

function renderFieldsList() {
  const list = document.getElementById('fieldsList');
  list.innerHTML = '';
  if (customFields.length === 0) {
    list.innerHTML = '<p class="form-hint">No custom fields defined yet.</p>';
    return;
  }

  customFields.forEach(f => {
    const item = document.createElement('div');
    item.className = 'field-item-row';
    item.innerHTML = `
      <div style="flex:1;">
        <strong>${escapeHtml(f.name)}</strong> 
        <span style="color:var(--text-muted); font-size:0.75rem;">(${f.field_type})</span>
        ${f.options && f.options.length > 0 ? `<div style="font-size: 0.75rem; color: #25c2fd;">Options: ${escapeHtml(f.options.join(', '))}</div>` : ''}
      </div>
      <div style="display:flex; gap:0.4rem;">
        <button class="btn-secondary edit-required" style="padding: 2px 8px; font-size: 0.75rem;" data-action="edit">Edit</button>
        <button class="btn-danger edit-required" style="padding: 2px 8px; font-size: 0.75rem;" data-action="delete">Delete</button>
      </div>
    `;
    // Wire via addEventListener (CSP blocks inline onclick)
    item.querySelector('[data-action="edit"]').addEventListener('click', () => window.startEditField(f.id));
    item.querySelector('[data-action="delete"]').addEventListener('click', () => window.handleDeleteField(f.id));
    list.appendChild(item);
  });
}

window.startEditField = (fieldId) => {
  const field = customFields.find(f => f.id === fieldId);
  if (!field) return;

  document.getElementById('editingFieldId').value = field.id;
  document.getElementById('fieldFormHeading').textContent = `Edit Field: "${field.name}"`;
  document.getElementById('btnSaveField').textContent = 'Save Changes';
  document.getElementById('btnCancelEditField').classList.remove('hidden');
  document.getElementById('newFieldName').value = field.name;
  document.getElementById('newFieldType').value = field.field_type;

  if (field.field_type === 'select') {
    document.getElementById('selectOptionsGroup').style.display = 'block';
    document.getElementById('newFieldOptions').value = (field.options || []).join(', ');
  } else {
    document.getElementById('selectOptionsGroup').style.display = 'none';
    document.getElementById('newFieldOptions').value = '';
  }
};

async function handleSaveField(e) {
  e.preventDefault();
  const editingId = document.getElementById('editingFieldId').value;
  const name = document.getElementById('newFieldName').value.trim();
  const field_type = document.getElementById('newFieldType').value;
  const optionsInput = document.getElementById('newFieldOptions').value.trim();

  let options = [];
  if (field_type === 'select' && optionsInput) {
    options = optionsInput.split(',').map(s => s.trim()).filter(Boolean);
  }

  try {
    if (editingId) {
      await api(`/api/fields/${editingId}`, {
        method: 'PUT',
        body: JSON.stringify({ name, field_type, options })
      });
    } else {
      await api(`/api/projects/${currentProjectId}/fields`, {
        method: 'POST',
        body: JSON.stringify({ name, field_type, options })
      });
    }

    resetFieldForm();
    await loadCustomFields();
    renderFieldsList();
    renderCurrentView();
  } catch (err) {
    alert('Failed to save field: ' + err.message);
  }
}

window.handleDeleteField = async (fieldId) => {
  if (!confirm('Are you sure you want to delete this custom field?')) return;
  try {
    await api(`/api/fields/${fieldId}`, { method: 'DELETE' });
    await loadProjectWorkspace();
    renderFieldsList();
  } catch (err) {
    alert('Failed to delete custom field: ' + err.message);
  }
};

// ----------------- Utility -----------------
function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${Number(count) === 1 ? singular : plural}`;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
