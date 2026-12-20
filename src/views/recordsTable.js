// Pure rendering: data + permissions in, an HTML string out. No DOM
// queries, no event listeners, no fetching — mainView.js owns all of that
// and just calls renderSystemsHTML() to get the markup for its records
// container. Split out because mainView.js was doing both jobs at once and
// had grown past the point that was easy to scan.
//
// Maintenance records only — operation events get their own equivalent
// table, operationEventsTable.js, shown instead of this one when
// mainView.js's Maintenance/Operations toggle is set to Operations.
// lib/combinedTimeline.js merges both into one chronological list for a
// different target (docx/pdf export), not this one.
import { escapeHTML } from '../lib/html.js'
import { ICONS } from '../lib/icons.js'
import { formatDateDMY } from '../lib/dateFormat.js'
import { staleDays } from '../lib/staleness.js'
import { renderBulletList } from '../lib/bullets.js'

export function renderSystemsHTML(systems, records, permissions, equipmentStatuses, hasSearch = false) {
  const sections = systems
    .map((system) => renderSystemSection(system, records, permissions, equipmentStatuses))
    .filter(Boolean)

  if (sections.length === 0) {
    return hasSearch
      ? '<p class="empty">No maintenance records match your search in this date range.</p>'
      : '<p class="empty">No maintenance records in this date range.</p>'
  }
  return sections.join('\n')
}

function renderSystemSection(system, records, permissions, equipmentStatuses) {
  const systemRecords = records.filter((r) => r.system_id === system.id)

  let equipmentList = system.equipment
  if (system.hide_when_empty) {
    // Workshop / Others / Scarab GTG: hide any equipment (and the whole
    // system, if that empties the list) with zero records in range.
    equipmentList = equipmentList.filter((eq) =>
      systemRecords.some((r) => r.equipment_id === eq.id)
    )
    if (equipmentList.length === 0) return null
  }

  // Operation tracking applies only to these systems, and never to their
  // Generic equipment entry (SPEC.md) — checked here once per equipment
  // rather than re-derived in renderEquipmentSection.
  const equipmentSections = equipmentList
    .map((eq) =>
      renderEquipmentSection(
        eq,
        systemRecords,
        permissions,
        system.operation_tracked && !eq.is_generic,
        equipmentStatuses
      )
    )
    .join('\n')

  return `
    <section class="system-section" data-collapse-id="${system.id}">
      <h2 class="system-banner">
        <button type="button" class="collapse-toggle" aria-label="Expand/collapse" aria-expanded="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg></button>
        ${escapeHTML(system.name)}
      </h2>
      ${equipmentSections}
    </section>
  `
}

function renderEquipmentSection(equipment, systemRecords, permissions, isTracked, equipmentStatuses) {
  const records = systemRecords
    .filter((r) => r.equipment_id === equipment.id)
    .sort((a, b) => (a.start_date < b.start_date ? 1 : -1))

  const rows = records.length
    ? records.map((r) => renderRecordRow(r, permissions)).join('\n')
    : '<tr><td colspan="4" class="no-records">No records in range</td></tr>'

  // Just the Running tag now — the History button that used to sit here
  // too was removed once the Operations view (operationEventsTable.js)
  // became the only, sufficient place to see this equipment's operation
  // events (SPEC.md "remove the History button").
  const trackingHTML =
    isTracked && equipmentStatuses.get(equipment.id) === 'Running' ? '<span class="running">(Running)</span>' : ''

  return `
    <div class="equipment-block">
    <div class="equipment-block" data-collapse-id="${equipment.id}">
      <h3 class="equipment-header">
        <button type="button" class="collapse-toggle" aria-label="Expand/collapse" aria-expanded="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg></button>
        ${escapeHTML(equipment.name)}
        ${trackingHTML}
      </h3>
      <table class="records-table equipment-records-table">
        <colgroup>
          <col class="col-start-date" />
          <col class="col-scope" />
          <col class="col-status" />
          <col class="col-actions" />
        </colgroup>
        <thead>
          <tr><th>Start date</th><th>Scope</th><th>Status</th><th></th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `
}

function renderRecordRow(record, permissions) {
  const status =
    record.work_status === 'Other' && record.work_status_other
      ? record.work_status_other
      : record.work_status

  const isDeleted = Boolean(record.deleted_at)
  // Only meaningful for an active record — a deleted one isn't "stuck",
  // it's gone.
  const stale = isDeleted ? null : staleDays(record)
  const isOwnRecord = record.created_by === permissions.userId
  const canEdit = permissions.isAdmin || isOwnRecord || Boolean(permissions.grantedRecordIds?.has(record.id))
  // "Manage Access" itself is narrower than canEdit — the creator or an
  // admin can grant/revoke OTHER people's access, but someone who merely
  // has granted access can't then re-grant it to a third person.
  const canManageAccess = permissions.isAdmin || isOwnRecord

  // Deleted records only ever reach here for an admin (RLS hides them from
  // everyone else) — but permissions.isAdmin is still checked explicitly
  // rather than assumed, matching how every other action here is gated.
  // "Manage Access" (active records only — granting access to an
  // already-deleted record makes no sense) is what grants the third
  // canEdit condition above, for someone other than the creator/an admin.
  const menuItems = isDeleted
    ? [
        { action: 'view', icon: ICONS.view, label: 'View' },
        permissions.isAdmin
          ? { action: 'restore', icon: ICONS.restore, label: 'Restore' }
          : null,
        permissions.isAdmin
          ? { action: 'hard-delete', icon: ICONS.delete, label: 'Delete forever' }
          : null,
      ].filter(Boolean)
    : [
        { action: 'view', icon: ICONS.view, label: 'View' },
        {
          action: 'edit',
          icon: ICONS.edit,
          label: 'Edit',
          disabled: !canEdit,
          reason: 'Only the creator, an admin, or someone granted access can edit this',
        },
        {
          action: 'delete',
          icon: ICONS.delete,
          label: 'Delete',
          disabled: !canEdit,
          reason: 'Only the creator, an admin, or someone granted access can delete this',
        },
        canManageAccess
          ? { action: 'manage-access', icon: ICONS.share, label: 'Manage Access' }
          : null,
      ].filter(Boolean)

  const menuHTML = menuItems
    .map((item) => {
      const attrs = item.disabled ? `disabled title="${escapeHTML(item.reason)}"` : ''
      return `<button data-action="${item.action}" data-record-id="${record.id}" ${attrs}>${item.icon} ${item.label}</button>`
    })
    .join('')

  const detailItems = []
  const addDetail = (label, value) => {
    const list = renderBulletList(value)
    if (list && list.trim()) {
      detailItems.push(`<div class="record-detail__item"><strong>${label}:</strong>${list}</div>`)
    }
  }
  if (record.detailed_steps) {
    addDetail('Work done', record.detailed_steps)
  }
  if (record.comment) {
    addDetail('Comment', record.comment)
  }
  if (record.pending) {
    addDetail('Pending', record.pending)
  }

  const detailRow = detailItems.length
    ? `<tr class="record-detail-row ${isDeleted ? 'row-deleted' : ''}"><td colspan="4" class="record-detail-cell">${detailItems.join('')}</td></tr>`
    : ''

  return `
    <tr class="${isDeleted ? 'row-deleted' : ''}">
      <td>${escapeHTML(formatDateDMY(record.start_date))}</td>
      <td>${escapeHTML(record.work_scope)}${isDeleted ? ' <span class="deleted-tag">(Deleted)</span>' : ''}</td>
      <td>${escapeHTML(status)}${
        stale !== null
          ? ` <span class="stale-tag" title="No update in ${stale} day${stale === 1 ? '' : 's'}">⚠ Stale</span>`
          : ''
      }</td>
      <td class="actions">
        <div class="row-menu">
          <button type="button" class="row-menu__trigger" data-action="toggle-menu"
                  data-record-id="${record.id}" aria-label="Actions" aria-haspopup="true">⋮</button>
          <div class="row-menu__dropdown" hidden>${menuHTML}</div>
        </div>
      </td>
    </tr>
    ${detailRow}
  `
}
