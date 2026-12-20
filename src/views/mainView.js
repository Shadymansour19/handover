import { fetchSystemsWithEquipment } from '../data/systemsEquipment.js'
import {
  fetchMaintenanceRecords,
  softDeleteMaintenanceRecord,
  restoreMaintenanceRecord,
  hardDeleteMaintenanceRecord,
} from '../data/maintenanceRecords.js'
import {
  fetchEquipmentStatuses,
  fetchOperationEvents,
  softDeleteOperationEvent,
  restoreOperationEvent,
  hardDeleteOperationEvent,
} from '../data/operationEvents.js'
import { fetchOwnProfile, fetchProfileNames, fetchGrantableUsers } from '../data/profiles.js'
import { fetchMyRecordAccessIds } from '../data/recordAccess.js'
import { getDefaultRange } from '../lib/dateRange.js'
import { loadSavedFilter, saveFilter } from '../lib/filterPersistence.js'
import { escapeHTML } from '../lib/html.js'
import { openMaintenanceRecordModal } from './recordModal.js'
import { openOperationEventModal } from './operationEventModal.js'
import { openNewRecordModal } from './newRecordModal.js'
import { openViewRecordModal } from './viewRecordModal.js'
import { openViewOperationEventModal, operationActionDescription } from './operationEventDisplay.js'
import { openManageUsersModal } from './manageUsersModal.js'
import { openManageRecordAccessModal } from './manageRecordAccessModal.js'
import { openChangePasswordModal } from './changePasswordModal.js'
import { openFilterModal } from './filterModal.js'
import { renderSystemsHTML } from './recordsTable.js'
import { renderOperationSystemsHTML } from './operationEventsTable.js'
import { ICONS } from '../lib/icons.js'
import { downloadBlob } from '../lib/downloadBlob.js'
import { subscribeToChanges } from '../lib/realtime.js'
import { positionDropdownToFit } from '../lib/dropdownPosition.js'
import { showUndoToast } from '../lib/undoToast.js'
import { staleDays } from '../lib/staleness.js'
import { openStaleRecordsModal } from './staleRecordsModal.js'

// Phase 2 (Maintenance CRUD) + Phase 3 (operation tracking) + Phase 5
// (.docx export) slice (see PLAN.md).
export async function renderMainView(container, { session, onSignOut }) {
  const range = getDefaultRange()

  // Loaded data the delegated click handler below needs access to —
  // refreshed on every reload() call so handlers always see current state.
  const state = {
    systems: [],
    records: [],
    operationEvents: [],
    profile: null,
    equipmentStatuses: new Map(),
    profileNames: new Map(),
    // Which maintenance records / operation events the CURRENT user has
    // been granted access to beyond their own — only ever populated for a
    // non-admin session (an admin already has full access to everything,
    // see reload()).
    grantedRecordIds: new Set(),
    grantedEventIds: new Set(),
  }

  container.innerHTML = `
    <header class="app-header">
      <h1>Handover</h1>
      <div class="app-header__user">
        <span id="current-user">${escapeHTML(session.user.email)}</span>
        <div class="row-menu">
          <button id="user-menu-trigger" type="button" class="row-menu__trigger"
                  aria-label="Menu" aria-haspopup="true" aria-expanded="false" title="Menu">${ICONS.menu}</button>
          <div id="user-menu-dropdown" class="row-menu__dropdown" hidden>
            <button id="manage-users" type="button" hidden>${ICONS.users} Manage Users</button>
            <button id="change-password" type="button">${ICONS.lock} Change Password</button>
            <button id="sign-out" type="button">${ICONS.signout} Sign out</button>
          </div>
        </div>
      </div>
    </header>
    <div class="fab-cluster" id="fab-cluster">
      <button type="button" class="fab fab--main" id="fab-toggle"
              title="Actions" aria-label="Actions" aria-haspopup="true" aria-expanded="false">${ICONS.dots}</button>
      <div class="fab-actions" id="fab-actions" hidden>
        <button type="button" class="fab fab--sub" id="fab-view" title="Switch view" aria-label="Switch view"></button>
        <button type="button" class="fab fab--sub" id="fab-detail" title="Toggle details" aria-label="Toggle details"></button>
        <button type="button" class="fab fab--sub" id="fab-export-pdf" title="Export PDF (P)" aria-label="Export PDF">${ICONS.pdf}</button>
        <button type="button" class="fab fab--sub" id="fab-export" title="Export Word (O)" aria-label="Export Word">${ICONS.export}</button>
        <button type="button" class="fab fab--sub" id="fab-filter" title="Filter records (F)" aria-label="Filter records">${ICONS.filter}</button>
        <button type="button" class="fab fab--sub" id="fab-new-record" title="Add record (N)" aria-label="Add record">${ICONS.plus}</button>
      </div>
    </div>
    <div id="records-container" class="records-container">
      <p class="loading">Loading…</p>
    </div>
  `

  // Live sync: someone else creating/editing a record or operation event
  // refreshes this view automatically instead of needing a manual reload —
  // see SPEC.md "live sync between users". `reload` is a function
  // declaration further down (hoisted), safe to reference here.
  // main.js MUST call the returned unsubscribe before mounting a fresh
  // view (a real sign-in/out), or this keeps calling reload() against a
  // recordsContainer that's no longer even on the page — the exact same
  // leak class as the stale-UI-after-tab-refocus bug fixed 2026-09-23,
  // just via a different trigger (a DB change instead of a spurious auth
  // event).
  // maintenance_record_access / operation_event_access are what make a
  // just-granted user's Edit/Delete light up live instead of needing an
  // unrelated change elsewhere to trigger the next reload() — both are
  // needed now that this view renders operation events' own Edit/Delete
  // too (the Maintenance/Operations toggle, SPEC.md), not just
  // maintenance records'.
  const unsubscribeFromChanges = subscribeToChanges(
    [
      'maintenance_records',
      'operation_events',
      'maintenance_record_access',
      'operation_event_access',
    ],
    reload
  )

  container.querySelector('#sign-out').addEventListener('click', onSignOut)

  container.querySelector('#manage-users').addEventListener('click', () => {
    openManageUsersModal({ currentUserId: session.user.id })
  })

  container.querySelector('#change-password').addEventListener('click', () => {
    openChangePasswordModal({ email: session.user.email })
  })

  // Drives both the header's hamburger dropdown and the FAB cluster's
  // expand/collapse: click the trigger to toggle, click any button inside
  // the dropdown to close it again, click anywhere else outside it to close
  // it too. mainView.js only renders once per signed-in session (not
  // repeatedly opened/closed like a modal), so — same as the row-menu
  // dropdowns' own document-level listener further below — registering one
  // document click listener per toggle here doesn't leak.
    function setupToggle(trigger, dropdown, { animated = false } = {}) {
    let closeTimer = null

    function setOpen(open) {
      clearTimeout(closeTimer)
      if (open) {
        dropdown.classList.remove('is-closing')
        dropdown.hidden = false
      } else if (animated && !dropdown.hidden) {
        dropdown.classList.add('is-closing')
        closeTimer = setTimeout(() => {
          dropdown.hidden = true
          dropdown.classList.remove('is-closing')
        }, 250)
      } else {
        dropdown.hidden = true
      }
      trigger.setAttribute('aria-expanded', String(open))
    }

    trigger.addEventListener('click', (event) => {
      event.stopPropagation()
      setOpen(dropdown.hidden || dropdown.classList.contains('is-closing'))
    })
    dropdown.addEventListener('click', (event) => {
      if (event.target.closest('button')) setOpen(false)
    })
    document.addEventListener('click', (event) => {
      if (!dropdown.hidden && !dropdown.contains(event.target) && event.target !== trigger) {
        setOpen(false)
      }
    })
  }

  setupToggle(container.querySelector('#user-menu-trigger'), container.querySelector('#user-menu-dropdown'))
  setupToggle(container.querySelector('#fab-toggle'), container.querySelector('#fab-actions'), { animated: true })

  // Restores the date range/search/"show deleted"/view from the last time
  // this browser touched the filter (lib/filterPersistence.js, SPEC.md
  // "filter persists across refresh") — falls back to the normal defaults
  // below for a first-ever visit, private browsing, or anything saved by
  // a since-changed shape of this data.
  const savedFilter = loadSavedFilter()

  let currentRange = savedFilter ? { from: savedFilter.from, to: savedFilter.to } : range
  let includeDeleted = savedFilter?.includeDeleted ?? false
  // Case-insensitive substring match against work_scope/detailed_steps/
  // comment (see fetchMaintenanceRecords) — main-view-only, deliberately
  // not threaded into fetchExportData()'s own fetches below: an export is
  // meant to be the complete official record for the date range, not
  // whatever the admin happened to be searching for on screen at the time.
  let currentSearch = savedFilter?.search ?? ''
  // Stale-records popup (staleRecordsModal.js) is a one-time-per-session
  // nudge, not something to re-show on every reload() — and reload() now
  // fires constantly (live sync, every own action), not just at mount.
  let staleCheckDone = false

  // Maintenance/Operations toggle (SPEC.md) — both datasets are fetched by
  // every reload() regardless of which is on screen (see reload() below),
  // so switching views just re-renders from already-loaded state rather
  // than triggering a fresh fetch.
  let currentView = savedFilter?.view ?? 'maintenance'

  function persistCurrentFilter() {
    saveFilter({
      from: currentRange.from,
      to: currentRange.to,
      search: currentSearch,
      includeDeleted,
      view: currentView,
    })
  }

  const svg = (inner) =>
    `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const VIEW_ICONS = {
    // wrench
    maintenance: svg('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>'),
    // activity pulse
    operation: svg('<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>'),
  }
  const VIEW_LABELS = { maintenance: 'Maintenance', operation: 'Operations' }
  const viewButton = container.querySelector('#fab-view')

  function syncViewToggleButtons() {
    viewButton.innerHTML = VIEW_ICONS[currentView]
    viewButton.title = `${VIEW_LABELS[currentView]} view (click to switch)`
    viewButton.setAttribute('aria-label', `${VIEW_LABELS[currentView]} view. Switch view`)
  }

  // The toggle's markup above always renders with "Maintenance" marked
  // active — this corrects it immediately if a saved filter restored a
  // different view, before the first reload() ever paints anything.
  syncViewToggleButtons()

  viewButton.addEventListener('click', () => {
    currentView = currentView === 'maintenance' ? 'operation' : 'maintenance'
    syncViewToggleButtons()
    persistCurrentFilter()
    renderRecordsContainer()
  })

  // Full = detail row under each record; Headline = main row only.
  // Class on #records-container, so it survives every reload() re-render.
  const DETAIL_ICONS = {
    full: svg('<line x1="17" y1="10" x2="3" y2="10"/><line x1="21" y1="6" x2="3" y2="6"/><line x1="21" y1="14" x2="3" y2="14"/><line x1="17" y1="18" x2="3" y2="18"/>'),
    headline: svg('<line x1="21" y1="12" x2="3" y2="12"/>'),
  }
  let showDetails = true
  try {
    showDetails = localStorage.getItem('handover.showDetails') !== '0'
  } catch {}

  const detailButton = container.querySelector('#fab-detail')

  function syncDetailButton() {
    detailButton.innerHTML = showDetails ? DETAIL_ICONS.full : DETAIL_ICONS.headline
    detailButton.title = showDetails ? 'Full view (click for headlines only)' : 'Headlines only (click for full view)'
    detailButton.setAttribute('aria-label', showDetails ? 'Full view. Show headlines only' : 'Headlines only. Show full view')
    recordsContainer.classList.toggle('records-container--headline', !showDetails)
  }

  detailButton.addEventListener('click', () => {
    showDetails = !showDetails
    try {
      localStorage.setItem('handover.showDetails', showDetails ? '1' : '0')
    } catch {}
    syncDetailButton()
  })

  container.querySelector('#fab-new-record').addEventListener('click', () => {
    openNewRecordModal({
      systems: state.systems,
      equipmentStatuses: state.equipmentStatuses,
      // Opens on whichever tab matches the view currently on screen — the
      // modal still lets you switch tabs either way, this just saves the
      // extra click for the common case.
      initialTab: currentView,
      onSaved: reload,
    })
  })

  container.querySelector('#fab-filter').addEventListener('click', () => {
    openFilterModal({
      from: currentRange.from,
      to: currentRange.to,
      search: currentSearch,
      includeDeleted,
      isAdmin: state.profile?.role === 'admin',
      onApply: (next) => {
        currentRange = { from: next.from, to: next.to }
        currentSearch = next.search
        includeDeleted = next.includeDeleted
        persistCurrentFilter()
        reload()
      },
    })
  })

  container.querySelector('#fab-export').addEventListener('click', () => handleExport('docx'))
  container.querySelector('#fab-export-pdf').addEventListener('click', () => handleExport('pdf'))

  // Single-letter shortcuts for the four actions above — bare keypresses
  // only, so Ctrl/Cmd/Alt combos (e.g. the browser's own Ctrl+F) pass
  // through untouched, and only while focus isn't in a text field and no
  // modal is open (modal.js's overlay is the one place .modal-overlay
  // exists), so typing elsewhere in the app is never hijacked. Hints live
  // in each button's title (set above) rather than a separate help UI.
  //
  // Keyed by event.code (the physical key position), not event.key (the
  // character that key produces) — event.key is keyboard-layout-dependent,
  // e.g. AZERTY swaps the W/Z keys relative to QWERTY, so a user on a
  // mismatched OS-layout/physical-keyboard combo could press the key
  // labeled "W" and have it report a completely different character,
  // silently breaking just that one shortcut while the others (whose
  // letters happen not to move between layouts) kept working. event.code
  // always names the same physical key regardless of layout.
  //
  // Export Word uses O (second letter of "wOrd"), not W or D — both tried
  // and both failed for one user, who confirmed pressing W/A/S/D anywhere
  // (not just this app) pops up an on-screen counter that increments/
  // decrements/toggles, i.e. their OS has something globally bound to that
  // whole WASD cluster that swallows the keypress before it ever reaches
  // the browser. No code change here can work around an OS-level
  // interception, so this just picks a letter outside that cluster
  // instead of chasing it further.
  const SHORTCUT_KEYS = {
    KeyN: '#fab-new-record',
    KeyF: '#fab-filter',
    KeyO: '#fab-export',
    KeyP: '#fab-export-pdf',
  }

  function isTypingTarget(el) {
    if (!el) return false
    const tag = el.tagName
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
  }

  function handleShortcutKeydown(event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    if (isTypingTarget(event.target)) return
    if (document.querySelector('.modal-overlay')) return

    const selector = SHORTCUT_KEYS[event.code]
    if (!selector) return

    const button = container.querySelector(selector)
    if (!button || button.disabled) return

    event.preventDefault()
    button.click()
  }

  // mainView.js only mounts once per signed-in session, but main.js must
  // still tear this down before a fresh view mounts (a real sign-in/out)
  // — same leak class as the realtime subscription above, just for a
  // document-level listener instead of a Supabase channel. Bundled into
  // the same returned cleanup function below.
  document.addEventListener('keydown', handleShortcutKeydown)

  // Shared by both export formats — always the current filter range's
  // non-deleted data, fetched fresh rather than reused from state.records
  // (which may itself include deleted rows for an admin with "show
  // deleted" on, and never includes operation events at all).
  async function fetchExportData() {
    const [records, operationEvents] = await Promise.all([
      fetchMaintenanceRecords({ ...currentRange, includeDeleted: false }),
      fetchOperationEvents({ ...currentRange, includeDeleted: false }),
    ])
    return { records, operationEvents }
  }

  async function handleExport(format) {
    const button = container.querySelector(format === 'pdf' ? '#fab-export-pdf' : '#fab-export')
    button.disabled = true
    try {
      const exporterName = state.profileNames.get(session.user.id) ?? session.user.email
      const filenameBase = `Handover_${currentRange.from}_to_${currentRange.to}`

      if (format === 'pdf') {
        // Lazy-loaded: pdfmake (with its bundled font set) is large and
        // only needed once someone actually clicks Export PDF, so this
        // keeps it out of the main bundle every other page load pays for
        // — same reasoning as docx below, kept as two independent chunks
        // rather than one "exports" bundle so picking one format doesn't
        // pull in the other's library too.
        const [{ exportRangeToPdf }, { records, operationEvents }] = await Promise.all([
          import('../lib/pdfExport.js'),
          fetchExportData(),
        ])
        const blob = await exportRangeToPdf({
          systems: state.systems,
          records,
          operationEvents,
          equipmentStatuses: state.equipmentStatuses,
          range: currentRange,
          exporterName,
        })
        downloadBlob(blob, `${filenameBase}.pdf`)
      } else {
        // Lazy-loaded: the docx library is large (~350KB) and only needed
        // once someone actually clicks Export, so this keeps it out of the
        // main bundle every other page load pays for.
        const [{ exportRangeToDocx }, { records, operationEvents }] = await Promise.all([
          import('../lib/docxExport.js'),
          fetchExportData(),
        ])
        const blob = await exportRangeToDocx({
          systems: state.systems,
          records,
          operationEvents,
          equipmentStatuses: state.equipmentStatuses,
          range: currentRange,
          exporterName,
        })
        downloadBlob(blob, `${filenameBase}.docx`)
      }
    } catch (err) {
      window.alert(err.message || 'Failed to generate export.')
    } finally {
      button.disabled = false
    }
  }

  // Event delegation: rows are re-rendered wholesale on every reload, so one
  // listener on the container outlives any individual row's buttons.
  const recordsContainer = container.querySelector('#records-container')
  syncDetailButton()

  function closeAllMenus() {
    recordsContainer.querySelectorAll('.row-menu__dropdown').forEach((el) => {
      el.hidden = true
    })
  }
  
  // Collapsed systems/equipment (ids), persisted across refreshes.
  let collapsed = new Set()
  try {
    collapsed = new Set(JSON.parse(localStorage.getItem('handover.collapsed') || '[]'))
  } catch {}

  function applyCollapsed() {
    recordsContainer.querySelectorAll('[data-collapse-id]').forEach((el) => {
      const isCollapsed = collapsed.has(el.dataset.collapseId)
      el.classList.toggle('is-collapsed', isCollapsed)
      el.querySelector('.collapse-toggle')?.setAttribute('aria-expanded', String(!isCollapsed))
    })
  }

  function toggleCollapse(id) {
    if (!collapsed.delete(id)) collapsed.add(id)
    try {
      localStorage.setItem('handover.collapsed', JSON.stringify([...collapsed]))
    } catch {}
    applyCollapsed()
  }

  // Click anywhere outside an open menu closes it. Fires after the
  // container's own listener below (event bubbles up), so a click that
  // just opened a menu doesn't immediately close it again.
  document.addEventListener('click', (event) => {
    if (!recordsContainer.contains(event.target)) closeAllMenus()
  })

  recordsContainer.addEventListener('click', (event) => {
    // Clicking anywhere on a system banner / equipment header toggles it.
    const collapseHeader = event.target.closest('.system-banner, .equipment-header')
    if (collapseHeader) {
      toggleCollapse(collapseHeader.closest('[data-collapse-id]').dataset.collapseId)
      return
    }
    const trigger = event.target.closest('button[data-action="toggle-menu"]')
    if (trigger) {
      const dropdown = trigger.nextElementSibling
      const wasOpen = !dropdown.hidden
      closeAllMenus()
      dropdown.hidden = wasOpen
      if (!dropdown.hidden) positionDropdownToFit(trigger, dropdown)
      return
    }

    // Any other click within the container closes an open menu — this must
    // run before the `!button` early-return below, otherwise a click on a
    // non-button part of the table (a cell, the equipment name, empty row
    // space) leaves the menu open since neither this handler nor the
    // document-level "outside click" one below would ever touch it.
    closeAllMenus()

    const button = event.target.closest('button[data-action]')
    if (!button) return

    // Operation-event rows (operationEventsTable.js) carry data-record-type
    // so they route here instead of falling through to the maintenance
    // handling below — the two share action names (view/edit/delete/...)
    // but not data shape, and a maintenance row never sets this attribute
    // at all, so that path is completely unaffected.
    if (button.dataset.recordType === 'operation') {
      const operationEvent = state.operationEvents.find((e) => e.id === button.dataset.eventId)
      if (!operationEvent) return
      handleOperationEventAction(button.dataset.action, operationEvent)
      return
    }

    const record = state.records.find((r) => r.id === button.dataset.recordId)
    if (!record) return

    if (button.dataset.action === 'view') {
      openViewRecordModal(record, {
        systemName: state.systems.find((s) => s.id === record.system_id)?.name ?? '—',
        equipmentName:
          state.systems
            .flatMap((s) => s.equipment)
            .find((e) => e.id === record.equipment_id)?.name ?? '—',
        createdByName: state.profileNames.get(record.created_by),
      })
    } else if (button.dataset.action === 'edit') {
      openMaintenanceRecordModal({
        mode: 'edit',
        record,
        systems: state.systems,
        onSaved: reload,
      })
    } else if (button.dataset.action === 'delete') {
      handleDelete(record)
    } else if (button.dataset.action === 'restore') {
      handleRestore(record)
    } else if (button.dataset.action === 'hard-delete') {
      handleHardDelete(record)
    } else if (button.dataset.action === 'manage-access') {
      handleManageAccess(record)
    }
  })

  async function handleManageAccess(record) {
    try {
      // Fetched fresh at click time rather than kept in state — infrequent,
      // and avoids every reload() paying for a user list that's irrelevant
      // to most records (only a record's own creator or an admin ever
      // sees this action at all).
      const users = await fetchGrantableUsers()
      openManageRecordAccessModal({
        recordType: 'maintenance',
        recordId: record.id,
        creatorId: record.created_by,
        users,
        onSaved: reload,
      })
    } catch (err) {
      window.alert(err.message || 'Failed to load users.')
    }
  }

  async function handleRestore(record) {
    if (!window.confirm(`Restore the "${record.work_scope}" record?`)) return
    try {
      await restoreMaintenanceRecord(record.id)
      reload()
    } catch (err) {
      window.alert(err.message || 'Failed to restore record.')
    }
  }

  async function handleHardDelete(record) {
    if (
      !window.confirm(
        `Permanently delete the "${record.work_scope}" record? This cannot be undone — there is no restore after this.`
      )
    ) {
      return
    }
    try {
      await hardDeleteMaintenanceRecord(record.id)
      reload()
    } catch (err) {
      window.alert(err.message || 'Failed to permanently delete record.')
    }
  }

  async function handleDelete(record) {
    if (
      !window.confirm(
        `Delete the "${record.work_scope}" record? You can undo this for a few seconds right after; after that, only an admin can restore it.`
      )
    ) {
      return
    }
    try {
      await softDeleteMaintenanceRecord(record.id)
      reload()

      // Only shown when restoreMaintenanceRecord() will actually succeed
      // for THIS user — an admin, or the record's own creator (who gets a
      // brief self-undo window baked into the RPC itself, see
      // 20261015000000_self_undo_delete.sql). Someone who merely has
      // granted edit access isn't either of those, so they just don't get
      // the toast rather than one that fails if clicked.
      const canUndo = state.profile?.role === 'admin' || record.created_by === session.user.id
      if (canUndo) {
        showUndoToast({
          message: `Deleted "${record.work_scope}".`,
          onUndo: async () => {
            try {
              await restoreMaintenanceRecord(record.id)
              reload()
            } catch (err) {
              window.alert(err.message || 'Failed to undo — ask an admin to restore it.')
            }
          },
        })
      }
    } catch (err) {
      window.alert(err.message || 'Failed to delete record.')
    }
  }

  // Mirrors the maintenance-record handlers above, one level up: those
  // dispatch from a record's own row-menu click; this dispatches from an
  // operation-event row's (operationEventsTable.js), which spans every
  // tracked equipment at once rather than being scoped to a single unit.
  function allEquipmentList() {
    return state.systems.flatMap((s) => s.equipment)
  }

  function handleOperationEventAction(action, operationEvent) {
    if (action === 'view') {
      const nameOf = (id) => allEquipmentList().find((e) => e.id === id)?.name ?? '—'
      openViewOperationEventModal({
        event: operationEvent,
        actionLabel: operationActionDescription(operationEvent, operationEvent.equipment_id, nameOf),
        createdByName: state.profileNames.get(operationEvent.created_by) ?? '—',
      })
    } else if (action === 'edit') {
      openOperationEventModal({
        mode: 'edit',
        record: operationEvent,
        systems: state.systems,
        equipmentStatuses: state.equipmentStatuses,
        onSaved: reload,
      })
    } else if (action === 'delete') {
      handleOperationDelete(operationEvent)
    } else if (action === 'restore') {
      handleOperationRestore(operationEvent)
    } else if (action === 'hard-delete') {
      handleOperationHardDelete(operationEvent)
    } else if (action === 'manage-access') {
      handleOperationManageAccess(operationEvent)
    }
  }

  async function handleOperationManageAccess(operationEvent) {
    try {
      const users = await fetchGrantableUsers()
      openManageRecordAccessModal({
        recordType: 'operation',
        recordId: operationEvent.id,
        creatorId: operationEvent.created_by,
        users,
        onSaved: reload,
      })
    } catch (err) {
      window.alert(err.message || 'Failed to load users.')
    }
  }

  async function handleOperationRestore(operationEvent) {
    if (!window.confirm('Restore this operation event?')) return
    try {
      await restoreOperationEvent(operationEvent.id)
      reload()
    } catch (err) {
      window.alert(err.message || 'Failed to restore event.')
    }
  }

  async function handleOperationHardDelete(operationEvent) {
    if (
      !window.confirm(
        'Permanently delete this operation event? This cannot be undone — there is no restore after this.'
      )
    ) {
      return
    }
    try {
      await hardDeleteOperationEvent(operationEvent.id)
      reload()
    } catch (err) {
      window.alert(err.message || 'Failed to permanently delete event.')
    }
  }

  async function handleOperationDelete(operationEvent) {
    if (
      !window.confirm(
        'Delete this operation event? You can undo this for a few seconds right after; after that, only an admin can restore it.'
      )
    ) {
      return
    }
    try {
      await softDeleteOperationEvent(operationEvent.id)
      reload()

      const canUndo = state.profile?.role === 'admin' || operationEvent.created_by === session.user.id
      if (canUndo) {
        showUndoToast({
          message: 'Deleted operation event.',
          onUndo: async () => {
            try {
              await restoreOperationEvent(operationEvent.id)
              reload()
            } catch (err) {
              window.alert(err.message || 'Failed to undo — ask an admin to restore it.')
            }
          },
        })
      }
    } catch (err) {
      window.alert(err.message || 'Failed to delete event.')
    }
  }

  // Proactively surfaces stale records (lib/staleness.js) to whoever can
  // act on them — admin sees every stale record, a regular user only the
  // ones they could actually edit (their own, or one they've been granted
  // access to). Called once per session by reload() above, not on every
  // refresh.
  function showStaleRecordsIfAny({ systems, records, isAdmin, grantedRecordIds }) {
    const equipmentById = new Map(
      systems.flatMap((s) => s.equipment.map((eq) => [eq.id, { equipmentName: eq.name, systemName: s.name }]))
    )

    const staleRecords = records
      .filter((record) => !record.deleted_at)
      .filter((record) => isAdmin || record.created_by === session.user.id || grantedRecordIds.has(record.id))
      .map((record) => {
        const days = staleDays(record)
        if (days === null) return null
        const info = equipmentById.get(record.equipment_id)
        return { record, days, systemName: info?.systemName ?? '—', equipmentName: info?.equipmentName ?? '—' }
      })
      .filter(Boolean)

    if (staleRecords.length === 0) return

    openStaleRecordsModal({
      staleRecords,
      onEdit: (record) => {
        openMaintenanceRecordModal({ mode: 'edit', record, systems: state.systems, onSaved: reload })
      },
    })
  }

  // Renders whichever of the two datasets matches currentView from
  // already-loaded state — called both at the end of reload() and by the
  // view-toggle click handler above, which only ever switches what's
  // displayed, never re-fetches.
  function renderRecordsContainer() {
    const isAdmin = state.profile?.role === 'admin'
    if (currentView === 'operation') {
      recordsContainer.innerHTML = renderOperationSystemsHTML(
        state.systems,
        state.operationEvents,
        { userId: session.user.id, isAdmin, grantedEventIds: state.grantedEventIds },
        state.equipmentStatuses,
        state.profileNames
      )
    } else {
      recordsContainer.innerHTML = renderSystemsHTML(
        state.systems,
        state.records,
        { userId: session.user.id, isAdmin, grantedRecordIds: state.grantedRecordIds },
        state.equipmentStatuses,
        Boolean(currentSearch.trim())
      )
    }
    applyCollapsed()
  }

  async function reload() {
    recordsContainer.innerHTML = '<p class="loading">Loading…</p>'
    try {
      const profile = state.profile ?? (await fetchOwnProfile(session.user.id))
      const isAdmin = profile.role === 'admin'

      const [systems, records, operationEvents, equipmentStatuses, profileNames, grantedRecordIds, grantedEventIds] =
        await Promise.all([
          fetchSystemsWithEquipment(),
          fetchMaintenanceRecords({ ...currentRange, includeDeleted: isAdmin && includeDeleted, search: currentSearch }),
          // Same includeDeleted toggle as maintenance records (Filter
          // dialog) — one "show deleted" setting governs both views
          // rather than each needing its own.
          fetchOperationEvents({ ...currentRange, includeDeleted: isAdmin && includeDeleted }),
          fetchEquipmentStatuses(),
          fetchProfileNames(),
          // An admin already has full access to everything — only worth
          // fetching (and worth granting in the first place) for a regular
          // user's own canEdit check.
          isAdmin ? Promise.resolve(new Set()) : fetchMyRecordAccessIds('maintenance'),
          isAdmin ? Promise.resolve(new Set()) : fetchMyRecordAccessIds('operation'),
        ])
      state.systems = systems
      state.records = records
      state.operationEvents = operationEvents
      state.profile = profile
      state.equipmentStatuses = equipmentStatuses
      state.profileNames = profileNames
      state.grantedRecordIds = grantedRecordIds
      state.grantedEventIds = grantedEventIds

      const currentUserEl = container.querySelector('#current-user')
      if (currentUserEl) {
        currentUserEl.textContent = `${profile.username}${isAdmin ? ' (admin)' : ''}`
      }

      container.querySelector('#manage-users').hidden = !isAdmin

      renderRecordsContainer()

      if (!staleCheckDone) {
        staleCheckDone = true
        showStaleRecordsIfAny({ systems, records, isAdmin, grantedRecordIds })
      }
    } catch (err) {
      recordsContainer.innerHTML = `<p class="error">Failed to load records: ${escapeHTML(
        err.message || String(err)
      )}</p>`
    }
  }

  await reload()

  return () => {
    unsubscribeFromChanges()
    document.removeEventListener('keydown', handleShortcutKeydown)
  }
}
