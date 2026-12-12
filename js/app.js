/* ==========================================================================
   RentBook — Main App Controller
   Matches Lovable Room Roots Manager UI/UX & Business Logic + Personal Gmail Sync
   ========================================================================== */

import {
  billBalance,
  billMessage,
  billMonthKey,
  billWithinBookingPeriod,
  bookingDeposits,
  bookingElectricity,
  bookingRent,
  buildingRecords,
  calcBill,
  dateLabel,
  firstMonthRent,
  homeSummary,
  inr,
  isPrimaryBilling,
  isRoomEmpty,
  meterReadingSheets,
  monthEnded,
  monthLabel,
  newestFirst,
  outstanding,
  paymentStatus,
  rentPeriodLabel,
  roomBookings,
  roomHistory,
  roomLedger,
  roomTenant1Name,
  roomTenants,
  round2,
  searchBookingsAcrossStatuses,
  sheetDate,
  shortDate,
  tenantBills,
  tenantNumberStart,
  vacancyBillCharge,
  vacancyFixedElectricity,
  whatsappLink
} from './billing.js';
import {
  DEFAULT_USERS,
  MONTHS,
  PAYMENT_MODES,
  ROOM_TYPES,
  createSampleDataset,
  emptyDataset,
  genId,
  generateDueBillsLocal,
  liveRows,
  loadLocalDataset,
  nextNumericReceiptNo,
  normalizeDataset,
  recalculateRoomStatus,
  recordStayPaymentLocal,
  saveLocalDataset,
  syncRoomChargesToOpenBills,
  vacateRoomWithFinalBillLocal
} from './db.js';
import {
  buildTeamInviteUrl,
  checkOAuthRedirectAndBridge,
  clearGoogleSession,
  consumeInviteQueryParams,
  extractSpreadsheetId,
  getClientId,
  getRedirectUri,
  getSpreadsheetId,
  getStoredGoogleUser,
  getStoredToken,
  setClientId,
  setSpreadsheetId,
  shareSpreadsheetWithTeammate,
  signInWithGoogle,
  syncWithGoogle
} from './google-sync.js';
import {
  canvasToPdfBlob,
  copyToClipboard,
  renderReceiptCanvas,
  shareReceiptFileOrText,
  triggerBlobDownload
} from './receipts.js';
import {
  ICONS,
  closeModal,
  compressImageFile,
  currentMonthKey,
  esc,
  getInitials,
  openConfirm,
  openModal,
  showToast,
  todayISO
} from './ui.js';

const SeedKey = 'rentbook_seeded_v2';
const LovableSeedKey = 'rb_lovable_seed_v3';

const state = {
  dataset: emptyDataset(),
  tab: 'home', // 'home' | 'buildings' | 'building-detail' | 'tenants' | 'bookings' | 'bills' | 'bill-detail'
  selectedBuildingId: '',
  activeBuildingId: null,
  activeBillId: null,
  tenantSearch: '',
  bookingSearch: '',
  bookingTab: 'Active', // 'Active' | 'Ended'
  billStatusFilter: '',
  expandedBillRooms: {},
  meterSentBills: {}, // roomId -> [MeterBillInfo]
  syncStatus: 'local', // 'local' | 'syncing' | 'synced' | 'error'
  syncMsg: 'Saved on this phone',
  syncDebounce: null
};

// ==========================================================================
// Helpers & Store Persistence
// ==========================================================================

function activeActor() {
  const users = state.dataset.settings?.users || DEFAULT_USERS;
  const activeId = state.dataset.settings?.activeUserSlotId || 'u1';
  const slot = users.find((u) => u.id === activeId) || users[0];
  const gUser = getStoredGoogleUser();
  return gUser ? `${slot.name} (${gUser.name?.split(' ')[0] || 'Gmail'})` : slot.name;
}

function getLive() {
  return {
    buildings: liveRows(state.dataset.buildings),
    rooms: liveRows(state.dataset.rooms),
    tenants: liveRows(state.dataset.tenants),
    bookings: liveRows(state.dataset.bookings),
    bookingDeposits: liveRows(state.dataset.bookingDeposits),
    meterReadings: liveRows(state.dataset.meterReadings),
    bills: liveRows(state.dataset.bills),
    payments: liveRows(state.dataset.payments)
  };
}

async function persistAndSync({ syncImmediately = false } = {}) {
  state.dataset = await saveLocalDataset(state.dataset);
  updateHeaderPill();
  if (getStoredToken()) {
    if (syncImmediately) {
      await runGoogleSync({ silent: true });
    } else {
      clearTimeout(state.syncDebounce);
      state.syncDebounce = setTimeout(() => runGoogleSync({ silent: true }), 1400);
    }
  }
}

async function runGoogleSync({ mode = 'merge', silent = false } = {}) {
  if (!getStoredToken()) return;
  state.syncStatus = 'syncing';
  state.syncMsg = mode === 'restore' ? 'Restoring from Drive…' : 'Syncing…';
  updateHeaderPill();

  try {
    const res = await syncWithGoogle(state.dataset, { mode });
    state.dataset = await saveLocalDataset(res.dataset);
    generateDueBillsLocal(state.dataset, activeActor());
    state.syncStatus = 'synced';
    const mail = getStoredGoogleUser()?.email || '';
    state.syncMsg = mail ? `Backed up to ${mail}` : 'Backed up';
    if (!silent) {
      if (mode === 'restore' || res.restoredFromBackup || res.recoveredExisting) {
        showToast('Restored records from your Personal Gmail Drive!');
      } else if (res.createdNew) {
        showToast('Created RentBook Data / RentBook Database in Drive!');
      } else {
        showToast('Synced with Personal Gmail Drive & Sheets!');
      }
    }
    render();
  } catch (err) {
    console.warn('Google Sync error:', err);
    state.syncStatus = 'error';
    state.syncMsg = err.message || 'Sync failed';
    updateHeaderPill();
    if (!silent) showToast(state.syncMsg, 'error');
  }
}

function statusBadgeHtml(status) {
  const tone =
    status === 'Available' || status === 'Paid'
      ? 'is-green'
      : status === 'Occupied' || status === 'Unpaid'
        ? 'is-red'
        : status === 'Partial'
          ? 'is-amber'
          : 'is-muted';
  return `<span class="status-badge ${tone}">${esc(status)}</span>`;
}

function avatarHtml(tenant, size = 48, zoomable = false) {
  const fontSize = Math.round(size * 0.34);
  if (tenant?.photoDataUrl) {
    const inner = `<div class="avatar-circle" style="width:${size}px;height:${size}px;"><img src="${esc(tenant.photoDataUrl)}" alt=""></div>`;
    if (zoomable) {
      return `<button type="button" class="photo-zoom-trigger" data-zoom-src="${esc(tenant.photoDataUrl)}" data-zoom-alt="${esc(`${tenant.fullName || 'Tenant'} photo`)}" aria-label="Open ${esc(`${tenant.fullName || 'Tenant'} photo`)}">${inner}</button>`;
    }
    return inner;
  }
  return `<div class="avatar-circle" style="width:${size}px;height:${size}px;font-size:${fontSize}px;">${esc(getInitials(tenant?.fullName || '?'))}</div>`;
}

function openPhotoViewer(src, alt = 'Photo') {
  const root = document.getElementById('photo-viewer-root');
  if (!root || !src) return;
  let zoomed = false;

  const paint = () => {
    root.innerHTML = `
      <div id="pv-backdrop" class="photo-viewer-backdrop" role="dialog" aria-modal="true" aria-label="${esc(alt)}">
        <div id="pv-stage" class="photo-viewer-stage${zoomed ? ' is-zoomed' : ''}">
          <img id="pv-img" class="photo-viewer-img" src="${esc(src)}" alt="${esc(alt)}">
        </div>
        <p class="photo-viewer-hint">Tap photo to zoom · tap outside to close</p>
        <button type="button" id="pv-close" class="photo-viewer-close" aria-label="Close photo">${ICONS.x}</button>
      </div>
    `;
    root.classList.remove('hidden');

    const close = () => {
      root.classList.add('hidden');
      root.innerHTML = '';
    };
    document.getElementById('pv-close')?.addEventListener('click', close);
    document.getElementById('pv-stage')?.addEventListener('click', close);
    document.getElementById('pv-img')?.addEventListener('click', (e) => {
      e.stopPropagation();
      zoomed = !zoomed;
      paint();
    });
  };
  paint();
}

function bindPhotoZoomTriggers(container = document) {
  container.querySelectorAll('[data-zoom-src]').forEach((el) => {
    el.addEventListener('click', () => {
      openPhotoViewer(el.dataset.zoomSrc, el.dataset.zoomAlt || 'Photo');
    });
  });
}

function renderEmpty(text) {
  return `<div class="empty-box">${esc(text)}</div>`;
}

function renderPageHeader(title, subtitle = '', actionHtml = '') {
  return `
    <div class="page-header">
      <div style="min-width:0;">
        <h1 class="page-title">${esc(title)}</h1>
        ${subtitle ? `<p class="page-sub">${esc(subtitle)}</p>` : ''}
      </div>
      ${actionHtml ? `<div style="flex-shrink:0;">${actionHtml}</div>` : ''}
    </div>
  `;
}

// ==========================================================================
// Bootstrap & Router
// ==========================================================================

async function bootstrap() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  const invite = consumeInviteQueryParams();
  let ds = await loadLocalDataset();

  const isLegacyDummyOnly =
    !localStorage.getItem(LovableSeedKey) &&
    ds.buildings.length === 2 &&
    ds.buildings.every((b) => b.name === 'Sunrise Residency' || b.name === 'Green View Annex') &&
    ds.tenants.length <= 2 &&
    ds.tenants.every((t) => t.fullName === 'Rahul Sharma' || t.fullName === 'Vikram Patel');

  const isUntouchedPriorLovable =
    !localStorage.getItem(LovableSeedKey) &&
    !getStoredToken() &&
    ds.buildings.some((b) => b.id === 'a6ca2481-3c37-4e0f-bf55-b3d84b0a5d91') &&
    ds.payments.length <= 16 &&
    ds.bookings.length <= 71 &&
    ds.tenants.length <= 38;

  if (
    ((!ds.buildings.length && !ds.rooms.length && !ds.tenants.length && !localStorage.getItem(SeedKey)) ||
      isLegacyDummyOnly ||
      isUntouchedPriorLovable) &&
    !invite.joined
  ) {
    ds = createSampleDataset();
    await saveLocalDataset(ds);
    localStorage.setItem(SeedKey, '1');
    localStorage.setItem(LovableSeedKey, '1');
  }

  state.dataset = ds;
  if (generateDueBillsLocal(state.dataset, activeActor())) {
    state.dataset = await saveLocalDataset(state.dataset);
  }

  // Handle OAuth redirect or Cache bridge
  const hasGoogle = await checkOAuthRedirectAndBridge();
  if (hasGoogle) {
    state.syncStatus = 'synced';
    const mail = getStoredGoogleUser()?.email || '';
    state.syncMsg = mail ? `Backed up to ${mail}` : 'Linked Gmail';
  }

  bindGlobalEvents();
  handleHashRoute();
  render();

  if (hasGoogle) {
    await runGoogleSync({ mode: invite.joined ? 'restore' : 'merge', silent: true });
  } else if (invite.joined) {
    showToast('Joined team link! Tap Backup -> Sign in with Personal Gmail.', 'info');
    setTimeout(() => openAccountSyncModal(), 300);
  }
}

function navigate(tab, params = {}) {
  state.tab = tab;
  if (tab === 'building-detail' && params.buildingId) {
    state.activeBuildingId = params.buildingId;
    state.selectedBuildingId = params.buildingId;
  }
  if (tab === 'bill-detail' && params.billId) {
    state.activeBillId = params.billId;
  }
  if (generateDueBillsLocal(state.dataset, activeActor())) {
    saveLocalDataset(state.dataset).then((saved) => { state.dataset = saved; });
  }
  closeModal();
  updateNavHighlight();
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function handleHashRoute() {
  const h = (window.location.hash || '').replace(/^#\/?/, '').split('/')[0];
  if (['home', 'buildings', 'tenants', 'bookings', 'bills'].includes(h)) {
    state.tab = h;
  }
}

function updateNavHighlight() {
  const rootTab =
    state.tab === 'building-detail'
      ? 'buildings'
      : state.tab === 'bill-detail'
        ? 'bills'
        : state.tab;
  document.querySelectorAll('[data-nav]').forEach((el) => {
    el.classList.toggle('is-active', el.dataset.nav === rootTab);
  });
}

function updateHeaderPill() {
  const dot = document.getElementById('hdr-sync-dot');
  const label = document.getElementById('hdr-user-label');
  const gUser = getStoredGoogleUser();

  if (label) {
    label.textContent = gUser ? 'Gmail Sync' : 'Backup';
  }
  if (dot) {
    dot.className = `sync-dot ${
      state.syncStatus === 'synced'
        ? 'is-synced'
        : state.syncStatus === 'syncing'
          ? 'is-syncing'
          : state.syncStatus === 'error'
            ? 'is-error'
            : 'is-local'
    }`;
  }
}

function bindGlobalEvents() {
  document.getElementById('brand-home-btn')?.addEventListener('click', () => navigate('home'));
  document.getElementById('account-sync-pill')?.addEventListener('click', openAccountSyncModal);

  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.nav));
  });
}

function render() {
  updateNavHighlight();
  updateHeaderPill();
  const main = document.getElementById('app-main');
  if (!main) return;

  switch (state.tab) {
    case 'home':
      renderHomePage(main);
      break;
    case 'buildings':
      renderBuildingsList(main);
      break;
    case 'building-detail':
      renderBuildingDetail(main);
      break;
    case 'tenants':
      renderTenantsPage(main);
      break;
    case 'bookings':
      renderBookingsPage(main);
      break;
    case 'bills':
      renderBillsPage(main);
      break;
    case 'bill-detail':
      renderBillDetailPage(main);
      break;
    default:
      renderHomePage(main);
  }
}

// ==========================================================================
// 0. HOME KPI DASHBOARD (/home)
// ==========================================================================

function renderHomePage(main) {
  const { buildings, rooms, bookings, bills } = getLive();
  const s = homeSummary({ buildings, rooms, bookings, bills });
  const doorSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 4h3a2 2 0 0 1 2 2v14"/><path d="M2 20h3"/><path d="M13 20h9"/><path d="M10 12v.01"/><path d="M13 4.562v16.157a1 1 0 0 1-1.242.97L5 20V5.562a2 2 0 0 1 1.515-1.94l4-1A2 2 0 0 1 13 4.561Z"/></svg>`;
  const rupeeSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12"/><path d="M6 8h12"/><path d="m6 13 8.5 8"/><path d="M6 13h3"/><path d="M9 13c6.667 0 6.667-10 0-10"/></svg>`;

  const cards = [
    { tab: 'buildings', title: 'Buildings', icon: ICONS.building, val: String(s.buildings), sub: 'Active properties' },
    { tab: 'buildings', title: 'Available rooms', icon: doorSvg, val: `${s.available}/${s.rooms}`, sub: 'Available / total rooms' },
    { tab: 'tenants', title: 'Tenants', icon: ICONS.users, val: String(s.tenants), sub: 'Currently staying' },
    { tab: 'bills', title: 'Total dues', icon: rupeeSvg, val: inr(s.totalDue), sub: 'Unpaid balance' }
  ];

  main.innerHTML = `
    ${renderPageHeader('Home', 'Overview across all buildings')}
    <div class="kpi-grid">
      ${cards.map((c) => `
        <button type="button" class="kpi-card" data-kpi-nav="${esc(c.tab)}">
          <div class="kpi-top">
            <span class="kpi-title">${esc(c.title)}</span>
            <span class="kpi-icon">${c.icon}</span>
          </div>
          <div>
            <div class="kpi-val">${esc(c.val)}</div>
            <div class="kpi-sub">${esc(c.sub)}</div>
          </div>
        </button>
      `).join('')}
    </div>
  `;

  main.querySelectorAll('[data-kpi-nav]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.kpiNav));
  });
}

// ==========================================================================
// 1. BUILDINGS LIST (/buildings)
// ==========================================================================

function renderBuildingsList(main) {
  const { buildings, rooms } = getLive();

  main.innerHTML = `
    ${renderPageHeader(
      'Buildings',
      "Each building's records are kept separate",
      `<button type="button" id="add-building-btn" class="btn btn-primary">${ICONS.plus} Add</button>`
    )}
    ${buildings.length === 0
      ? renderEmpty('No buildings yet. Add your first building.')
      : `<div class="card-grid-2">
          ${buildings.map((b) => {
            const bRooms = rooms.filter((r) => r.buildingId === b.id);
            const occ = bRooms.filter((r) => r.status === 'Occupied').length;
            return `
              <button type="button" class="building-row-card" data-open-bldg="${esc(b.id)}">
                <div class="icon-tile">${ICONS.building}</div>
                <div style="flex:1; min-width:0;">
                  <div style="font-weight:700; font-size:15.5px; color:var(--foreground); letter-spacing:-0.01em;">${esc(b.name)}</div>
                  ${b.address ? `<div style="font-size:12px; color:var(--muted-foreground); margin-top:1px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(b.address)}</div>` : ''}
                  <div style="font-size:12px; color:var(--muted-foreground); margin-top:3px; font-weight:500;">
                    ${bRooms.length} rooms · ${occ} occupied · ${bRooms.length - occ} available
                  </div>
                </div>
                <span class="building-chevron">${ICONS.chevronRight}</span>
              </button>
            `;
          }).join('')}
        </div>`
    }
  `;

  document.getElementById('add-building-btn')?.addEventListener('click', () => openBuildingDialog(null));
  main.querySelectorAll('[data-open-bldg]').forEach((btn) => {
    btn.addEventListener('click', () => navigate('building-detail', { buildingId: btn.dataset.openBldg }));
  });
}

function openBuildingDialog(bldg = null) {
  openModal(
    bldg ? 'Edit building' : 'Add building',
    `
      <form id="building-form" class="stack-md">
        <label class="field">
          <span class="field-label">Building name</span>
          <input class="input" name="name" required value="${esc(bldg?.name || '')}" placeholder="e.g. Yadav palace 1">
        </label>
        <label class="field">
          <span class="field-label">Address (optional)</span>
          <input class="input" name="address" value="${esc(bldg?.address || '')}" placeholder="Street / area">
        </label>
        <button type="submit" class="btn btn-primary btn-full">Save</button>
      </form>
    `
  );

  document.getElementById('building-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const name = String(fd.get('name') || '').trim();
    const address = String(fd.get('address') || '').trim();
    if (!name) return;

    const now = Date.now();
    if (bldg) {
      bldg.name = name;
      bldg.address = address;
      bldg.updatedAt = now;
      showToast('Building updated');
    } else {
      state.dataset.buildings.push({
        id: genId('bld'),
        name,
        address,
        defaultElecRate: state.dataset.settings?.defaultElecRate || 8,
        defaultMaintenance: 0,
        createdBy: activeActor(),
        createdAt: now,
        updatedAt: now,
        deletedAt: ''
      });
      showToast('Building added');
    }
    closeModal();
    render();
    await persistAndSync();
  });
}

// ==========================================================================
// 2. BUILDING DETAIL & ROOM BOX GRID (/buildings/:buildingId)
// ==========================================================================

function renderBuildingDetail(main) {
  const { buildings, rooms } = getLive();
  const b = buildings.find((x) => x.id === state.activeBuildingId) || buildings[0];
  if (!b) {
    navigate('buildings');
    return;
  }
  state.activeBuildingId = b.id;
  state.selectedBuildingId = b.id;

  const bRooms = rooms.filter((r) => r.buildingId === b.id);
  const occCount = bRooms.filter((r) => r.status === 'Occupied').length;

  main.innerHTML = `
    <button type="button" id="back-buildings-btn" class="back-link">${ICONS.arrowLeft} All buildings</button>
    ${renderPageHeader(
      b.name,
      `${b.address ? `${b.address} · ` : ''}${bRooms.length} rooms · ${occCount} occupied`,
      `<div style="display:flex; gap:6px; align-items:center;">
        <button type="button" id="edit-bldg-btn" class="btn-icon" aria-label="Edit building">${ICONS.edit}</button>
        <button type="button" id="del-bldg-btn" class="btn-icon" style="color:var(--destructive);" aria-label="Delete ${esc(b.name)}">${ICONS.trash}</button>
      </div>`
    )}

    <div class="section-header-row">
      <h2 class="section-heading">Rooms</h2>
      <button type="button" id="add-room-btn" class="btn btn-primary btn-sm">${ICONS.plus} Add room</button>
    </div>

    ${bRooms.length === 0
      ? renderEmpty('No rooms yet. Add room numbers manually.')
      : `
        <div class="room-legend">
          <span class="legend-item"><span class="legend-swatch is-occupied"></span> Occupied</span>
          <span class="legend-item"><span class="legend-swatch"></span> Available</span>
        </div>
        <div class="room-box-grid">
          ${bRooms.map((r) => `
            <button
              type="button"
              class="room-box ${r.status === 'Occupied' ? 'is-occupied' : ''}"
              data-open-room="${esc(r.id)}"
              aria-label="Room ${esc(r.roomNumber)} — ${esc(r.status)}. Open actions"
            >${esc(r.roomNumber)}</button>
          `).join('')}
        </div>
      `
    }

    <div style="margin-top:20px;">
      <button type="button" id="open-meter-readings-btn" class="btn btn-outline">${ICONS.gauge} Meter readings</button>
    </div>
  `;

  document.getElementById('back-buildings-btn')?.addEventListener('click', () => navigate('buildings'));
  document.getElementById('edit-bldg-btn')?.addEventListener('click', () => openBuildingDialog(b));
  document.getElementById('del-bldg-btn')?.addEventListener('click', () => confirmDeleteBuilding(b));
  document.getElementById('add-room-btn')?.addEventListener('click', () => openRoomDialog(b.id, null));
  document.getElementById('open-meter-readings-btn')?.addEventListener('click', () => openMeterReadingsModal(b.id));
  main.querySelectorAll('[data-open-room]').forEach((btn) => {
    btn.addEventListener('click', () => openRoomActionsModal(btn.dataset.openRoom, b.name));
  });
}

function confirmDeleteBuilding(bldg) {
  openConfirm({
    title: `Delete ${bldg.name}?`,
    message: 'This permanently deletes this building and its rooms, bookings, bills, payments and meter readings. This cannot be undone.',
    confirmText: 'Delete building',
    danger: true,
    onConfirm: async () => {
      const now = Date.now();
      bldg.deletedAt = now;
      bldg.updatedAt = now;
      const deletedBookingIds = new Set(
        state.dataset.bookings.filter((bk) => bk.buildingId === bldg.id).map((bk) => bk.id)
      );
      for (const tbl of ['rooms', 'bookings', 'bills', 'payments', 'meterReadings']) {
        for (const item of state.dataset[tbl]) {
          if (item.buildingId === bldg.id && !item.deletedAt) {
            item.deletedAt = now;
            item.updatedAt = now;
          }
        }
      }
      for (const dp of state.dataset.bookingDeposits || []) {
        if (deletedBookingIds.has(dp.bookingId) && !dp.deletedAt) {
          dp.deletedAt = now;
          dp.updatedAt = now;
        }
      }
      if (state.selectedBuildingId === bldg.id) state.selectedBuildingId = '';
      state.activeBuildingId = null;
      showToast('Building deleted');
      navigate('buildings');
      await persistAndSync();
    }
  });
}

// ==========================================================================
// 2A. ROOM ACTIONS, ROOM DETAILS, ROOM HISTORY, VACANT ROOM & ADD/EDIT ROOM
// ==========================================================================

function openRoomActionsModal(roomId, buildingName) {
  const { rooms, bookings, tenants, meterReadings } = getLive();
  const room = rooms.find((r) => r.id === roomId);
  if (!room) return;

  const active = roomTenants(bookings, room.id);
  const firstNumber = tenantNumberStart(active);
  const billable = active.some(isPrimaryBilling);
  const empty = isRoomEmpty(room, bookings);

  openModal(
    `Room ${room.roomNumber}`,
    `
      <div class="stack-sm">
        ${empty ? `<button type="button" id="ra-book-btn" class="btn-action-row">${ICONS.doorOpen}<span>Book room</span></button>` : ''}
        <button type="button" id="ra-add-tenant-btn" class="btn-action-row">${ICONS.userPlus}<span>Add tenant</span></button>
        <button type="button" id="ra-all-readings-btn" class="btn-action-row">${ICONS.notebookText}<span>All month readings</span></button>
        <button type="button" id="ra-gen-bill-btn" class="btn-action-row" ${billable ? '' : 'disabled'}>${ICONS.filePlus}<span>Generate bill</span></button>
        <button type="button" id="ra-vacant-btn" class="btn-action-row" ${active.length === 0 ? 'disabled' : ''}>${ICONS.logOut}<span>Vacant room</span></button>
        <button type="button" id="ra-details-btn" class="btn-action-row">${ICONS.info}<span>Room details</span></button>
      </div>
    `,
    { subtitle: buildingName }
  );

  document.getElementById('ra-book-btn')?.addEventListener('click', () => {
    openBookingDialog({ buildingId: room.buildingId, buildingName, roomId: room.id });
  });
  document.getElementById('ra-add-tenant-btn')?.addEventListener('click', () => {
    openBookingDialog({ buildingId: room.buildingId, buildingName, roomId: room.id });
  });
  document.getElementById('ra-all-readings-btn')?.addEventListener('click', () => {
    openRoomReadingsHistoryModal(room, buildingName, meterReadings);
  });
  document.getElementById('ra-gen-bill-btn')?.addEventListener('click', () => {
    openBillDialog({ scopedBuildingId: room.buildingId, scopedRoomId: room.id });
  });
  document.getElementById('ra-vacant-btn')?.addEventListener('click', () => {
    confirmVacantRoom(room, active);
  });
  document.getElementById('ra-details-btn')?.addEventListener('click', () => {
    openRoomDetailsModal(room.id, buildingName);
  });
  void firstNumber;
  void tenants;
}

function openRoomReadingsHistoryModal(room, buildingName, allReadings) {
  let monthFilter = 'all';
  const roomReadings = allReadings.filter((r) => r.roomId === room.id);

  const paint = () => {
    const sheets = meterReadingSheets([room], roomReadings, room.buildingId);
    const months = [...new Set(sheets.map((s) => s.month))];
    const visible = sheets.filter((s) => monthFilter === 'all' || s.month === monthFilter);

    openModal(
      `All month readings · Room ${room.roomNumber}`,
      `
        <div class="stack-md">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
            <button type="button" id="rr-back-btn" class="btn btn-ghost btn-sm">${ICONS.arrowLeft} Back</button>
            <select class="select" id="rr-month-sel" style="max-width:190px;">
              <option value="all" ${monthFilter === 'all' ? 'selected' : ''}>All months</option>
              ${months.map((m) => `<option value="${esc(m)}" ${monthFilter === m ? 'selected' : ''}>${esc(monthLabel(m))}</option>`).join('')}
            </select>
          </div>
          ${visible.length === 0
            ? `<p style="font-size:14px; color:var(--muted-foreground);">No saved readings yet.</p>`
            : `<div class="table-scroll">
                <table class="meter-sheet-table">
                  <thead>
                    <tr>
                      <th class="sticky-col">Room no.</th>
                      ${[...visible].reverse().map((s) => `<th>${esc(sheetDate(s.date))}</th>`).join('')}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <th scope="row" class="sticky-col">${esc(room.roomNumber)}</th>
                      ${[...visible].reverse().map((s) => {
                        const val = s.rooms.find((x) => x.roomId === room.id)?.reading;
                        return `<td>${val == null ? '—' : Number(val).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</td>`;
                      }).join('')}
                    </tr>
                  </tbody>
                </table>
              </div>`
          }
        </div>
      `,
      { wide: true, subtitle: buildingName }
    );

    document.getElementById('rr-back-btn')?.addEventListener('click', () => openRoomActionsModal(room.id, buildingName));
    document.getElementById('rr-month-sel')?.addEventListener('change', (e) => {
      monthFilter = e.target.value;
      paint();
    });
  };
  paint();
}

function openRoomTenantsListModal(room, buildingName, active, firstNumber, tenants, bookings) {
  openModal(
    `Tenants · Room ${room.roomNumber}`,
    `
      <div class="stack-md">
        ${active.length === 0
          ? `<p style="margin:0; font-size:14px; color:var(--muted-foreground);">No current tenants.</p>`
          : active.map((bk, i) => {
              const t = tenants.find((x) => x.id === bk.tenantId);
              if (!t) return '';
              return `
                <div style="display:flex; align-items:center; gap:8px;">
                  <button type="button" class="btn-action-row" data-room-ten="${esc(t.id)}" style="flex:1; padding:10px 14px; height:auto;">
                    <div style="min-width:0; text-align:left;">
                      <div style="font-size:12px; color:var(--muted-foreground);">Tenant ${firstNumber + i}</div>
                      <div style="font-weight:600; color:var(--foreground);">${esc(t.fullName)}</div>
                      <div style="font-size:12px; color:var(--muted-foreground);">Since ${esc(dateLabel(bk.startDate))}</div>
                    </div>
                  </button>
                  <button type="button" class="btn-icon-ghost" data-remove-bk="${esc(bk.id)}" data-num="${firstNumber + i}" style="color:var(--destructive);" aria-label="Remove Tenant ${firstNumber + i}: ${esc(t.fullName)}">
                    ${ICONS.x}
                  </button>
                </div>
              `;
            }).join('')
        }
        <div>
          <button type="button" id="rt-back-btn" class="btn btn-ghost btn-sm">Back</button>
        </div>
      </div>
    `,
    { subtitle: buildingName }
  );

  document.getElementById('rt-back-btn')?.addEventListener('click', () => openRoomActionsModal(room.id, buildingName));
  document.querySelectorAll('[data-room-ten]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = getLive().tenants.find((x) => x.id === btn.dataset.roomTen);
      if (t) openTenantDetailsModal(t);
    });
  });
  document.querySelectorAll('[data-remove-bk]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bk = getLive().bookings.find((x) => x.id === btn.dataset.removeBk);
      if (bk) confirmRemoveRoomTenant(bk, Number(btn.dataset.num), room, buildingName);
    });
  });
}

function confirmRemoveRoomTenant(booking, num, room, buildingName) {
  const tenant = getLive().tenants.find((t) => t.id === booking.tenantId);
  const name = tenant?.fullName || `Tenant ${num}`;
  const isPrim = booking.tenantRole === 'primary';
  openConfirm({
    title: `Remove ${name} from this room?`,
    message: `This tenant's stay ends today. Other tenants, saved bills, payments and tenant details stay unchanged.${isPrim ? " This tenant receives the room's bills; removing them does not transfer that responsibility to another tenant." : ''}`,
    confirmText: 'Remove tenant',
    danger: true,
    onConfirm: async () => {
      booking.status = 'Ended';
      booking.moveOutDate = todayISO();
      booking.vacatedBy = activeActor();
      booking.updatedAt = Date.now();
      recalculateRoomStatus(state.dataset, booking.roomId);
      showToast('Tenant removed from room');
      closeModal();
      render();
      await persistAndSync();
      // Re-open room tenant list cleanly if user wants
      void buildingName;
      void room;
    }
  });
}

function confirmVacantRoom(room, activeBookings) {
  const { tenants } = getLive();
  const names = activeBookings
    .map((b) => tenants.find((t) => t.id === b.tenantId)?.fullName)
    .filter(Boolean);
  const primary = activeBookings.find(isPrimaryBilling);
  const today = todayISO();

  let period = '';
  let reading = '';
  let errText = '';

  const renderVacate = () => {
    const primTenant = primary ? tenants.find((t) => t.id === primary.tenantId) : null;
    const preview = primary && period
      ? vacancyBillCharge(room.rent, primary.startDate, primary.prorateFirstMonth, today, period)
      : null;
    const fixed = primary?.electricityMode === 'fixed' && period
      ? vacancyFixedElectricity(primary.fixedElectricityAmount, primary.startDate, today, period)
      : null;
    const numReading = reading.trim() === '' ? NaN : Number(reading);
    const validReading = Number.isFinite(numReading) && numReading >= 0;

    openModal(
      `Mark room ${room.roomNumber} vacant?`,
      `
        <form id="vacant-room-form" class="stack-md">
          <p style="margin:0; font-size:13.5px; color:var(--muted-foreground); line-height:1.45;">
            ${names.length > 0 ? `${esc(names.join(', '))} ${names.length === 1 ? 'stops' : 'stop'} staying in room ${esc(room.roomNumber)} from today` : 'The tenants stop staying in this room from today'}. Earlier bills and payments remain unchanged.
          </p>

          <label class="field">
            <span class="field-label">Do you want the bill till today or till the end of the month?</span>
            <select class="select" id="vr-period" required>
              <option value="" ${!period ? 'selected' : ''} disabled>Choose bill period</option>
              <option value="today" ${period === 'today' ? 'selected' : ''}>Till today</option>
              <option value="month_end" ${period === 'month_end' ? 'selected' : ''}>Till end of the month</option>
            </select>
          </label>

          <label class="field">
            <span class="field-label">Current meter reading</span>
            <input class="input" id="vr-reading" type="number" min="0" step="0.01" required placeholder="Enter reading" value="${esc(reading)}">
          </label>

          ${preview ? `
            <div class="stack-sm" style="font-size:13.5px; background:var(--secondary); padding:12px; border-radius:10px;">
              <div style="color:var(--muted-foreground);">Final bill for ${esc(primTenant?.fullName || 'Tenant')} · Till ${esc(dateLabel(preview.through))}</div>
              <div class="dl-row"><dt>Rent</dt><dd>${esc(inr(preview.amount))}</dd></div>
              ${fixed ? `<div class="dl-row"><dt>Fixed electricity</dt><dd>${esc(inr(fixed.amount))}</dd></div>` : ''}
            </div>
          ` : ''}

          ${!primary ? `<p style="margin:0; font-size:13px; color:var(--muted-foreground);">There is no current billing tenant. Only the reading and departure will be saved.</p>` : ''}
          ${errText ? `<p role="alert" style="margin:0; font-size:13px; color:var(--destructive);">${esc(errText)}</p>` : ''}

          <div style="display:flex; gap:8px; justify-content:flex-end;">
            <button type="button" id="vr-cancel-btn" class="btn btn-outline">Cancel</button>
            <button type="submit" class="btn btn-destructive" ${!period || !validReading ? 'disabled' : ''}>Mark vacant</button>
          </div>
        </form>
      `
    );

    document.getElementById('vr-cancel-btn')?.addEventListener('click', closeModal);
    document.getElementById('vr-period')?.addEventListener('change', (e) => {
      period = e.target.value;
      errText = '';
      renderVacate();
    });
    document.getElementById('vr-reading')?.addEventListener('input', (e) => {
      reading = e.target.value;
      errText = '';
      const subBtn = document.querySelector('#vacant-room-form button[type="submit"]');
      const nVal = reading.trim() === '' ? NaN : Number(reading);
      if (subBtn) subBtn.disabled = !period || !Number.isFinite(nVal) || nVal < 0;
    });

    document.getElementById('vacant-room-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!period || reading.trim() === '' || !Number.isFinite(Number(reading)) || Number(reading) < 0) {
        errText = 'Choose a bill period and enter the current meter reading.';
        renderVacate();
        return;
      }
      try {
        const res = vacateRoomWithFinalBillLocal(state.dataset, {
          roomId: room.id,
          period,
          currentReading: Number(reading),
          todayIso: today,
          actor: activeActor()
        });
        closeModal();
        showToast(res.billId ? `Final bill saved. Room ${room.roomNumber} is now vacant` : `Reading saved. Room ${room.roomNumber} is now vacant`);
        render();
        await persistAndSync();
      } catch (err) {
        errText = err?.message || 'Could not mark the room vacant. Please try again.';
        renderVacate();
      }
    });
  };

  renderVacate();
}

function openRoomDetailsModal(roomId, buildingName) {
  const { rooms, bookings, tenants, bookingDeposits: allDeposits } = getLive();
  const room = rooms.find((r) => r.id === roomId);
  if (!room) return;
  const active = bookings.filter((x) => x.roomId === room.id && x.status === 'Active');
  const billingBooking = active.find(isPrimaryBilling);
  const billingTenant = billingBooking ? tenants.find((c) => c.id === billingBooking.tenantId) : null;
  const extraDeposits = billingBooking ? allDeposits.filter((d) => d.bookingId === billingBooking.id) : [];
  const depositsSummary = billingBooking ? bookingDeposits(billingBooking, extraDeposits) : null;

  openModal(
    `Room ${room.roomNumber}`,
    `
      <div class="stack-md">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
          ${statusBadgeHtml(room.status)}
          <div style="display:flex; align-items:center; gap:8px;">
            <span style="font-size:13.5px; color:var(--muted-foreground);">${esc(room.type)}</span>
            <button type="button" id="rd-edit-room-btn" class="btn btn-outline btn-sm">${ICONS.edit} Edit</button>
          </div>
        </div>

        ${billingBooking && depositsSummary ? `
          <div class="deposit-summary-box stack-sm">
            <div style="display:flex; flex-wrap:wrap; align-items:baseline; gap:4px;">
              <span style="color:var(--muted-foreground);">Starting date-</span>
              <span>${esc(dateLabel(billingBooking.startDate))}</span>
              <span>By ${esc(billingTenant?.fullName || '—')}</span>
            </div>
            <div>
              <div style="display:flex; flex-wrap:wrap; align-items:baseline; gap:6px;">
                <span style="color:var(--muted-foreground);">Paid deposit-</span>
                <button type="button" id="rd-view-deposits-btn" class="deposit-link-btn tabular-nums" aria-label="View paid deposit ${esc(inr(depositsSummary.total))}">
                  ${esc(inr(depositsSummary.total))}
                </button>
              </div>
              <button type="button" id="rd-add-deposit-btn" class="btn btn-ghost btn-sm" style="padding-left:0; margin-top:2px;">
                ${ICONS.plus} Add deposit
              </button>
            </div>
          </div>
        ` : ''}

        <div>
          <div class="field-label">Current tenants</div>
          ${active.length === 0
            ? `<p style="margin:4px 0 0; font-size:14px; color:var(--muted-foreground);">No one staying right now.</p>`
            : `<ul style="list-style:none; padding:0; margin:6px 0 0;" class="stack-sm">
                ${active.map((x) => {
                  const t = tenants.find((c) => c.id === x.tenantId);
                  return `<li style="display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:14px;">
                    ${t
                      ? `<button type="button" class="deposit-link-btn" style="text-align:left; font-weight:500;" data-rd-open-ten="${esc(t.id)}">${esc(t.fullName)}</button>`
                      : `<span style="font-weight:500;">Tenant</span>`
                    }
                    <span style="font-size:12px; color:var(--muted-foreground);">since ${esc(dateLabel(x.startDate))}</span>
                  </li>`;
                }).join('')}
              </ul>`
          }
        </div>

        <div style="display:flex; align-items:center; gap:8px; border-top:1px solid var(--border); padding-top:12px;">
          ${billingBooking
            ? `<button type="button" id="rd-edit-elec-btn" class="btn btn-outline btn-sm" style="flex:1; min-width:0;">${ICONS.edit} Electricity bill type</button>`
            : ''
          }
          <button type="button" id="rd-history-btn" class="btn btn-outline btn-sm">${ICONS.history} History</button>
          <button type="button" id="rd-delete-room-btn" class="btn-icon-ghost" style="color:var(--destructive);" aria-label="Delete room" title="Delete room">${ICONS.trash}</button>
        </div>
      </div>
    `,
    { subtitle: buildingName }
  );

  document.querySelectorAll('[data-rd-open-ten]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = getLive().tenants.find((c) => c.id === btn.dataset.rdOpenTen);
      if (t) openTenantDetailsModal(t, { onBack: () => openRoomDetailsModal(roomId, buildingName) });
    });
  });

  document.getElementById('rd-view-deposits-btn')?.addEventListener('click', () => {
    if (depositsSummary) openDepositBreakdownModal(roomId, buildingName, depositsSummary);
  });
  document.getElementById('rd-add-deposit-btn')?.addEventListener('click', () => {
    if (billingBooking) openAddDepositModal(billingBooking, roomId, buildingName);
  });
  document.getElementById('rd-edit-elec-btn')?.addEventListener('click', () => {
    openEditElectricityModal(billingBooking, room.id, buildingName);
  });
  document.getElementById('rd-edit-room-btn')?.addEventListener('click', () => {
    openRoomDialog(room.buildingId, room, buildingName);
  });
  document.getElementById('rd-history-btn')?.addEventListener('click', () => {
    openRoomHistoryModal(room, buildingName);
  });
  document.getElementById('rd-delete-room-btn')?.addEventListener('click', () => {
    openConfirm({
      title: `Delete room ${room.roomNumber}?`,
      message: 'This removes the room and its history from this building.',
      confirmText: 'Delete',
      danger: true,
      onConfirm: async () => {
        const now = Date.now();
        room.deletedAt = now;
        room.updatedAt = now;
        closeModal();
        showToast('Room deleted');
        render();
        await persistAndSync();
      }
    });
  });
}

function openDepositBreakdownModal(roomId, buildingName, summary) {
  openModal(
    'Paid deposit',
    `
      <div class="stack-md" style="font-size:14px;">
        ${summary.entries.length === 0
          ? `<p style="margin:0; color:var(--muted-foreground);">No deposits paid.</p>`
          : summary.entries.map((entry) => `
              <div style="display:flex; justify-content:space-between; gap:12px;">
                <span style="font-weight:500;" class="tabular-nums">${esc(inr(entry.amount))}</span>
                <span style="color:var(--muted-foreground);">(${esc(entry.method || 'Cash')} · ${esc(dateLabel(entry.paidOn))})</span>
              </div>
            `).join('')
        }
        <div style="display:flex; justify-content:space-between; gap:12px; border-top:1px solid var(--border); padding-top:10px; font-weight:600;">
          <span>Total</span>
          <span class="tabular-nums">${esc(inr(summary.total))}</span>
        </div>
        <div>
          <button type="button" id="dp-back-btn" class="btn btn-ghost btn-sm">${ICONS.arrowLeft} Back</button>
        </div>
      </div>
    `
  );
  document.getElementById('dp-back-btn')?.addEventListener('click', () => openRoomDetailsModal(roomId, buildingName));
}

function openAddDepositModal(booking, roomId, buildingName) {
  const today = todayISO();
  openModal(
    'Add deposit',
    `
      <form id="add-deposit-form" class="stack-md">
        <label class="field">
          <span class="field-label">Paid deposit ₹</span>
          <input class="input" id="ad-amount" type="number" min="0.01" step="0.01" required placeholder="Enter amount">
        </label>
        <label class="field">
          <span class="field-label">Date</span>
          <input class="input" id="ad-date" type="date" min="${esc(booking.startDate)}" max="${esc(today)}" required value="${esc(today)}">
        </label>
        <label class="field">
          <span class="field-label">Mode</span>
          <select class="select" id="ad-mode">
            <option value="Cash">Cash</option>
            <option value="Online">Online</option>
          </select>
        </label>
        <div style="display:flex; gap:8px;">
          <button type="button" id="ad-back-btn" class="btn btn-outline">Cancel</button>
          <button type="submit" class="btn btn-primary" style="flex:1;">Save deposit</button>
        </div>
      </form>
    `
  );

  document.getElementById('ad-back-btn')?.addEventListener('click', () => openRoomDetailsModal(roomId, buildingName));
  document.getElementById('add-deposit-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const amt = Number(document.getElementById('ad-amount')?.value || 0);
    const paidOn = document.getElementById('ad-date')?.value || today;
    const method = document.getElementById('ad-mode')?.value || 'Cash';
    if (!Number.isFinite(amt) || amt <= 0) {
      showToast('Enter a valid deposit amount', 'error');
      return;
    }
    if (!paidOn || paidOn < booking.startDate || paidOn > today) {
      showToast('Choose a deposit date between the starting date and today', 'error');
      return;
    }
    const now = Date.now();
    if (!Array.isArray(state.dataset.bookingDeposits)) state.dataset.bookingDeposits = [];
    state.dataset.bookingDeposits.unshift({
      id: genId('dep'),
      bookingId: booking.id,
      amount: round2(amt),
      paidOn,
      method,
      createdAt: now,
      updatedAt: now,
      deletedAt: ''
    });
    showToast('Deposit saved');
    render();
    await persistAndSync();
    openRoomDetailsModal(roomId, buildingName);
  });
}

function openRoomDialog(buildingId, room = null, buildingName = '') {
  openModal(
    room ? 'Edit room' : 'Add room',
    `
      <form id="room-form" class="stack-md">
        <div class="form-grid-2">
          <label class="field">
            <span class="field-label">Room number</span>
            <input class="input" name="roomNumber" required value="${esc(room?.roomNumber || '')}">
          </label>
          <label class="field">
            <span class="field-label">Monthly rent ₹</span>
            <input class="input" name="rent" type="number" min="0" step="0.01" required value="${room ? esc(String(room.rent)) : ''}">
          </label>
        </div>
        <label class="field">
          <span class="field-label">Advance deposit ₹</span>
          <input class="input" name="advanceDeposit" type="number" min="0" step="0.01" required value="${room ? esc(String(room.advanceDeposit ?? 0)) : '0'}">
        </label>
        <div class="form-grid-2">
          <label class="field">
            <span class="field-label">Unit charges ₹/unit</span>
            <input class="input" name="electricityRate" type="number" min="0" step="0.01" required value="${room ? esc(String(room.electricityRate ?? 8)) : '8'}">
          </label>
          <label class="field">
            <span class="field-label">Monthly meter fee ₹</span>
            <input class="input" name="meterCharge" type="number" min="0" step="0.01" required value="${room ? esc(String(room.meterCharge ?? 0)) : '0'}">
          </label>
        </div>
        <label class="field">
          <span class="field-label">Room type</span>
          <select class="select" name="type">
            ${ROOM_TYPES.map((t) => `<option value="${esc(t)}" ${(room?.type || 'Single') === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
          </select>
        </label>
        <label class="field">
          <span class="field-label">Status</span>
          <select class="select" name="status">
            <option value="Available" ${(room?.status || 'Available') === 'Available' ? 'selected' : ''}>Available</option>
            <option value="Occupied" ${room?.status === 'Occupied' ? 'selected' : ''}>Occupied</option>
          </select>
        </label>
        <button type="submit" class="btn btn-primary btn-full">Save room</button>
      </form>
    `,
    { subtitle: buildingName }
  );

  document.getElementById('room-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const roomNumber = String(fd.get('roomNumber') || '').trim();
    if (!roomNumber) return;

    const dup = getLive().rooms.some(
      (r) => r.buildingId === buildingId && r.roomNumber.toLowerCase() === roomNumber.toLowerCase() && r.id !== room?.id
    );
    if (dup) {
      showToast('This room number already exists', 'error');
      return;
    }

    const now = Date.now();
    const row = {
      roomNumber,
      rent: Number(fd.get('rent') || 0),
      advanceDeposit: Number(fd.get('advanceDeposit') || 0),
      electricityRate: Number(fd.get('electricityRate') || 0),
      meterCharge: Number(fd.get('meterCharge') || 0),
      type: String(fd.get('type') || 'Single'),
      status: String(fd.get('status') || 'Available')
    };

    if (room) {
      Object.assign(room, row, { updatedAt: now });
      syncRoomChargesToOpenBills(state.dataset, room.id, activeActor());
    } else {
      state.dataset.rooms.push({
        id: genId('rm'),
        buildingId,
        ...row,
        lastMeterReading: 0,
        createdAt: now,
        updatedAt: now,
        deletedAt: ''
      });
    }

    closeModal();
    showToast('Room saved');
    render();
    await persistAndSync();
  });
}

function openEditElectricityModal(booking, roomId, buildingName) {
  let mode = booking.electricityMode || 'meter';
  let amount = mode === 'fixed' ? String(booking.fixedElectricityAmount ?? 0) : '';

  const renderForm = () => {
    openModal(
      'Electricity bill type',
      `
        <form id="edit-elec-form" class="stack-md">
          <div class="elec-box">
            <label class="field">
              <span class="field-label">Electricity bill type</span>
              <select class="select" id="ee-mode">
                <option value="meter" ${mode === 'meter' ? 'selected' : ''}>Meter reading</option>
                <option value="fixed" ${mode === 'fixed' ? 'selected' : ''}>Fixed light bill</option>
              </select>
            </label>
            ${mode === 'fixed' ? `
              <label class="field">
                <span class="field-label">Fixed light bill ₹ / month</span>
                <input class="input" id="ee-amount" type="number" min="0" step="0.01" required value="${esc(amount)}" placeholder="Enter monthly amount">
              </label>
            ` : ''}
          </div>
          <button type="submit" class="btn btn-primary btn-full">Save changes</button>
        </form>
      `
    );

    document.getElementById('ee-mode')?.addEventListener('change', (ev) => {
      mode = ev.target.value;
      if (mode !== 'fixed') amount = '';
      renderForm();
    });
    document.getElementById('ee-amount')?.addEventListener('input', (ev) => {
      amount = ev.target.value;
    });

    document.getElementById('edit-elec-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      booking.electricityMode = mode;
      booking.fixedElectricityAmount = mode === 'fixed' ? Number(amount || 0) : 0;
      booking.updatedAt = Date.now();
      generateDueBillsLocal(state.dataset, activeActor());
      showToast('Booking updated');
      render();
      await persistAndSync();
      openRoomDetailsModal(roomId, buildingName);
    });
  };

  renderForm();
}

function openRoomHistoryModal(room, buildingName) {
  const { bookings, bills, payments, tenants } = getLive();
  const stays = roomHistory(bookings, room.id);

  const html = stays.length === 0
    ? `<p style="padding:24px 0; text-align:center; color:var(--muted-foreground); font-size:14px;">No tenant history for this room yet.</p>`
    : `<div class="stack-md">
        ${stays.map(({ booking, residents }) => {
          const primaryName = tenants.find((t) => t.id === booking.tenantId)?.fullName || 'Tenant';
          const coNames = residents.map((r) => tenants.find((t) => t.id === r.tenantId)?.fullName || 'Tenant');
          const rows = roomLedger(room.id, bills, payments, booking.id);
          return `
            <section class="stack-sm">
              <div>
                <h3 style="margin:0; font-size:15.5px; font-weight:600;">
                  ${esc(primaryName)}
                  ${coNames.length > 0 ? `<span style="font-size:12px; font-weight:400; color:var(--muted-foreground);"> (${esc(coNames.join(', '))})</span>` : ''}
                </h3>
                <p style="margin:2px 0 0; font-size:12px; color:var(--muted-foreground);">
                  ${esc(dateLabel(booking.startDate))} — ${booking.moveOutDate ? esc(dateLabel(booking.moveOutDate)) : (booking.status === 'Active' ? 'Present' : esc(booking.status))}
                </p>
              </div>
              ${rows.length === 0
                ? `<p style="margin:0; font-size:13.5px; color:var(--muted-foreground);">No saved bills.</p>`
                : `<div class="table-scroll">
                    <table class="ledger-table">
                      <thead>
                        <tr>
                          <th>Light bill</th>
                          <th>Rent</th>
                          <th>Last due</th>
                          <th>Paid amount</th>
                          <th>Current due</th>
                          <th>Month</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${rows.map((entry) => `
                          <tr>
                            <td class="tabular-nums">${esc(inr(round2(entry.light + entry.meterCharge)))}</td>
                            <td class="tabular-nums">
                              ${esc(inr(entry.rent))}
                              ${entry.maintenance > 0 ? `<span style="display:block; font-size:11.5px; color:var(--muted-foreground);">Maintenance ${esc(inr(entry.maintenance))}</span>` : ''}
                            </td>
                            <td class="tabular-nums" style="color:${Number(entry.lastDue ?? 0) < 0 ? 'var(--green-ink)' : 'var(--destructive)'}; font-weight:500;">${esc(inr(entry.lastDue ?? 0))}</td>
                            <td>
                              <div class="tabular-nums" style="font-weight:500;">${esc(inr(entry.paid))}</div>
                              ${entry.payments.map((p) => `<div style="margin-top:3px; font-size:11.5px; color:var(--muted-foreground); white-space:nowrap;">${esc(inr(p.amountReceived))} · ${esc(dateLabel(p.paymentDate))}</div>`).join('')}
                            </td>
                            <td class="tabular-nums" style="color:${Number(entry.runningDue ?? entry.due) < 0 ? 'var(--green-ink)' : 'var(--destructive)'}; font-weight:500;">${esc(inr(entry.runningDue ?? entry.due))}</td>
                            <td style="white-space:nowrap;">${esc(monthLabel(entry.month))}</td>
                          </tr>
                        `).join('')}
                      </tbody>
                    </table>
                  </div>`
              }
            </section>
          `;
        }).join('')}
      </div>`;

  openModal(`Room ${room.roomNumber} · History`, html, { wide: true, subtitle: buildingName });
}

// ==========================================================================
// 2B. METER READINGS MODAL & ALL MONTH READINGS TABLE
// ==========================================================================

function openMeterReadingsModal(scopedBuildingId = '') {
  let bldId = scopedBuildingId || state.selectedBuildingId || '';
  let showHistory = false;
  let historyMonthFilter = 'all';
  let roomSearch = '';
  const draftInputs = {};

  const renderModal = () => {
    const { buildings, rooms, meterReadings, bookings, bills, tenants } = getLive();
    const building = buildings.find((b) => b.id === bldId);
    const bRooms = rooms.filter((r) => r.buildingId === bldId);
    const q = roomSearch.trim().toLowerCase();
    const visibleRooms = q ? bRooms.filter((r) => String(r.roomNumber || '').toLowerCase().includes(q)) : bRooms;
    const mk = currentMonthKey();
    const today = todayISO();

    let body = '';

    if (!showHistory && bRooms.length > 0) {
      body += `
        <label class="field" style="margin-bottom:12px;">
          <span class="field-label">Search room</span>
          <input class="input" id="mr-room-search" type="search" placeholder="Room number" value="${esc(roomSearch)}">
        </label>
      `;
    }

    if (!scopedBuildingId) {
      body += `
        <label class="field" style="margin-bottom:14px;">
          <span class="field-label">Select building</span>
          <select class="select" id="mr-bldg-select">
            <option value="" ${!bldId ? 'selected' : ''} disabled>Select building</option>
            ${buildings.map((b) => `<option value="${esc(b.id)}" ${b.id === bldId ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
          </select>
        </label>
      `;
    } else if (building) {
      body += `<div style="font-weight:600; margin-bottom:12px;">${esc(building.name)}</div>`;
    }

    if (showHistory) {
      const sheets = meterReadingSheets(rooms, meterReadings, bldId);
      const months = [...new Set(sheets.map((s) => s.month))];
      const visible = sheets.filter((s) => historyMonthFilter === 'all' || s.month === historyMonthFilter);

      body += `
        <div class="stack-md">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
            <button type="button" id="mrh-back-btn" class="btn btn-ghost btn-sm">${ICONS.arrowLeft} Back</button>
            <select class="select" id="mrh-month-sel" style="max-width:190px;">
              <option value="all" ${historyMonthFilter === 'all' ? 'selected' : ''}>All months</option>
              ${months.map((m) => `<option value="${esc(m)}" ${historyMonthFilter === m ? 'selected' : ''}>${esc(monthLabel(m))}</option>`).join('')}
            </select>
          </div>
          ${!bldId
            ? `<p style="font-size:14px; color:var(--muted-foreground);">Select a building.</p>`
            : visible.length === 0
              ? `<p style="font-size:14px; color:var(--muted-foreground);">No saved readings yet.</p>`
              : `<div class="table-scroll">
                  <table class="meter-sheet-table">
                    <thead>
                      <tr>
                        <th class="sticky-col">Room no.</th>
                        ${[...visible].reverse().map((s) => `<th>${esc(sheetDate(s.date))}</th>`).join('')}
                      </tr>
                    </thead>
                    <tbody>
                      ${bRooms.map((rm) => `
                        <tr>
                          <th scope="row" class="sticky-col">${esc(rm.roomNumber)}</th>
                          ${[...visible].reverse().map((s) => {
                            const val = s.rooms.find((x) => x.roomId === rm.id)?.reading;
                            return `<td>${val == null ? '—' : Number(val).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</td>`;
                          }).join('')}
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>`
          }
        </div>
      `;
    } else if (bldId) {
      body += bRooms.length === 0
        ? renderEmpty('No rooms in this building.')
        : visibleRooms.length === 0
          ? renderEmpty(`No room matches "${roomSearch.trim()}".`)
          : `<div class="card-grid-2">
            ${visibleRooms.map((room) => {
              const primary = bookings.find((b) => b.roomId === room.id && isPrimaryBilling(b));
              const roomRds = meterReadings.filter((r) => r.roomId === room.id);
              const currRd = roomRds.find((r) => r.monthKey === mk);
              const prevRd = roomRds
                .filter((r) => r.monthKey < mk)
                .sort((a, b) => b.monthKey.localeCompare(a.monthKey) || Number(b.createdAt || 0) - Number(a.createdAt || 0))[0];
              const previous = Number(prevRd?.currReading ?? 0);
              const val = draftInputs[room.id] !== undefined ? draftInputs[room.id] : (currRd ? String(currRd.currReading) : '');
              const numVal = val === '' ? null : Number(val);
              const invalid = numVal !== null && (!Number.isFinite(numVal) || numVal < previous);
              const sentList = primary ? (state.meterSentBills[room.id] || []) : [];

              return `
                <div class="card card-pad">
                  <div style="font-weight:600; font-size:15.5px;">Room ${esc(room.roomNumber)}</div>
                  <div style="font-size:11.5px; color:var(--muted-foreground); margin-top:2px;">
                    ${currRd ? `Written on ${esc(dateLabel(currRd.readingDate))}` : 'Not saved yet'}
                  </div>
                  <label class="field" style="margin-top:12px;">
                    <span class="field-label">Current meter reading</span>
                    <input
                      class="input"
                      type="number"
                      step="0.01"
                      min="${previous}"
                      placeholder="Enter reading"
                      data-mr-input="${esc(room.id)}"
                      value="${esc(val)}"
                    >
                  </label>
                  <div style="margin-top:10px; display:flex; justify-content:flex-end;">
                    <button type="button" class="btn btn-primary btn-sm" data-mr-save="${esc(room.id)}" ${val === '' || invalid ? 'disabled' : ''}>Save</button>
                  </div>
                  ${sentList.map((mb) => `
                    <a href="${esc(whatsappLink(mb.phone, billMessage(mb)))}" target="_blank" rel="noreferrer" class="btn btn-primary btn-sm btn-full" style="margin-top:8px;">
                      Send bill to ${esc(mb.tenant)} on WhatsApp
                    </a>
                  `).join('')}
                  ${invalid ? `<div style="margin-top:6px; font-size:12px; color:var(--destructive);">Reading must be ${previous} or more</div>` : ''}
                </div>
              `;
            }).join('')}
          </div>`;
    }

    const headerExtra = !showHistory
      ? `<div style="display:flex; justify-content:flex-end; margin-bottom:12px;">
          <button type="button" id="mr-all-months-btn" class="btn btn-outline btn-sm">${ICONS.notebookText} All month readings</button>
        </div>`
      : '';

    openModal(showHistory ? 'All month readings' : 'Meter readings', headerExtra + body, { wide: true });

    document.getElementById('mr-room-search')?.addEventListener('input', (e) => {
      roomSearch = e.target.value;
      const pos = e.target.selectionStart;
      renderModal();
      const inp = document.getElementById('mr-room-search');
      if (inp) { inp.focus(); inp.setSelectionRange(pos, pos); }
    });
    document.getElementById('mr-bldg-select')?.addEventListener('change', (e) => {
      bldId = e.target.value;
      renderModal();
    });
    document.getElementById('mr-all-months-btn')?.addEventListener('click', () => {
      showHistory = true;
      renderModal();
    });
    document.getElementById('mrh-back-btn')?.addEventListener('click', () => {
      showHistory = false;
      renderModal();
    });
    document.getElementById('mrh-month-sel')?.addEventListener('change', (e) => {
      historyMonthFilter = e.target.value;
      renderModal();
    });

    document.querySelectorAll('[data-mr-input]').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        draftInputs[inp.dataset.mrInput] = e.target.value;
        const saveBtn = document.querySelector(`[data-mr-save="${inp.dataset.mrInput}"]`);
        const minVal = Number(inp.getAttribute('min') || 0);
        const v = e.target.value;
        const n = Number(v);
        if (saveBtn) saveBtn.disabled = v === '' || !Number.isFinite(n) || n < minVal;
      });
    });

    document.querySelectorAll('[data-mr-save]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const roomId = btn.dataset.mrSave;
        const room = rooms.find((r) => r.id === roomId);
        if (!room) return;
        const raw = draftInputs[roomId] ?? (document.querySelector(`[data-mr-input="${roomId}"]`)?.value || '');
        const current = Number(raw);
        const prevRd = meterReadings
          .filter((r) => r.roomId === roomId && r.monthKey < mk)
          .sort((a, b) => b.monthKey.localeCompare(a.monthKey))[0];
        const previous = Number(prevRd?.currReading ?? 0);

        if (raw.trim() === '' || !Number.isFinite(current) || current < 0) {
          showToast('Enter a valid current meter reading', 'error');
          return;
        }
        if (current < previous) {
          showToast(`Current reading cannot be less than previous reading (${previous})`, 'error');
          return;
        }

        const now = Date.now();
        const existingRd = state.dataset.meterReadings.find(
          (r) => !r.deletedAt && r.roomId === roomId && r.monthKey === mk
        );
        if (existingRd) {
          existingRd.prevReading = previous;
          existingRd.currReading = current;
          existingRd.unitsUsed = Math.max(0, current - previous);
          existingRd.readingDate = today;
          existingRd.savedBy = activeActor();
          existingRd.updatedAt = now;
        } else {
          state.dataset.meterReadings.push({
            id: genId('mr'),
            buildingId: room.buildingId,
            roomId,
            monthKey: mk,
            readingDate: today,
            prevReading: previous,
            currReading: current,
            unitsUsed: Math.max(0, current - previous),
            savedBy: activeActor(),
            createdAt: now,
            updatedAt: now,
            deletedAt: ''
          });
        }
        room.lastMeterReading = current;
        room.updatedAt = now;

        // Also generate or update current-month bill for active primary booking (subject to monthEnded & booking start guards)
        const dNow = new Date();
        const yearNum = dNow.getFullYear();
        const monthZero = dNow.getMonth();
        const primaryBookings = bookings.filter((b) => b.roomId === roomId && isPrimaryBilling(b));
        const outMessages = [];
        let skippedReason = '';

        if (!primaryBookings.length) {
          showToast('Reading saved. This room has no active billing booking, so no bill was generated.', 'info');
        } else {
          for (const bk of primaryBookings) {
            if (!billWithinBookingPeriod(`${mk}-01`, bk.startDate, today)) {
              skippedReason = 'Reading saved. No bill was made because this tenant was not staying in the room yet.';
              continue;
            }
            let targetBill = state.dataset.bills.find(
              (bl) => !bl.deletedAt && bl.bookingId === bk.id && bl.month === monthZero && bl.year === yearNum
            );
            if (!targetBill && !monthEnded(mk, today)) {
              skippedReason = `Reading saved. The ${monthLabel(`${mk}-01`)} bill can be made only when the month ends.`;
              continue;
            }
            const isFixed = bk.electricityMode === 'fixed';
            const fixedAmt = bookingElectricity(bk.fixedElectricityAmount, bk, mk);
            const rentAmt = bookingRent(room.rent, bk, mk);
            const maintAmt = Number(building?.defaultMaintenance || 0);
            const meterFee = isFixed ? 0 : Number(room.meterCharge || 0);
            const rate = isFixed ? fixedAmt : Number(room.electricityRate || 0);
            const calc = calcBill({
              rent: rentAmt,
              prevReading: isFixed ? 0 : previous,
              currReading: isFixed ? 1 : current,
              unitRate: rate,
              maintenance: maintAmt,
              meterCharge: meterFee,
              ...(isFixed ? { fixedElectricity: fixedAmt } : {})
            });

            if (targetBill) {
              if (isFixed) {
                targetBill.meterCharge = 0;
              } else {
                targetBill.prevMeter = previous;
                targetBill.currMeter = current;
                targetBill.unitsConsumed = calc.units;
                targetBill.ratePerUnit = rate;
                targetBill.elecCharge = calc.electricity;
                targetBill.fixedElectricityAmount = null;
              }
              targetBill.totalPayable = round2(
                Number(targetBill.rentAmount || 0) +
                Number(targetBill.elecCharge || 0) +
                Number(targetBill.maintenanceCharge || 0) +
                Number(targetBill.meterCharge || 0) -
                Number(targetBill.discount || 0)
              );
              targetBill.balanceDue = outstanding(targetBill.totalPayable, targetBill.amountPaid);
              targetBill.status = paymentStatus(targetBill.totalPayable, targetBill.amountPaid);
              targetBill.updatedBy = activeActor();
              targetBill.updatedAt = now;
            } else {
              targetBill = {
                id: genId('bil'),
                buildingId: bk.buildingId,
                roomId,
                bookingId: bk.id,
                tenantId: bk.tenantId,
                month: monthZero,
                year: yearNum,
                rentAmount: rentAmt,
                prevMeter: isFixed ? 0 : previous,
                currMeter: isFixed ? 1 : current,
                unitsConsumed: calc.units,
                ratePerUnit: rate,
                elecCharge: calc.electricity,
                fixedElectricityAmount: isFixed ? fixedAmt : null,
                maintenanceCharge: maintAmt,
                meterCharge: meterFee,
                discount: 0,
                totalPayable: calc.total,
                amountPaid: 0,
                balanceDue: calc.total,
                status: 'Unpaid',
                finalBillThrough: '',
                createdBy: activeActor(),
                updatedBy: activeActor(),
                createdAt: now,
                updatedAt: now,
                deletedAt: ''
              };
              state.dataset.bills.unshift(targetBill);
            }

            const tenant = tenants.find((t) => t.id === bk.tenantId);
            const liveBills = liveRows(state.dataset.bills);
            const bal = billBalance(targetBill, liveBills);
            outMessages.push({
              tenant: tenant?.fullName || 'Tenant',
              phone: tenant?.contactNumber || '',
              building: building?.name || '',
              room: room.roomNumber,
              month: `${mk}-01`,
              rent: targetBill.rentAmount,
              prev: previous,
              curr: current,
              rate: targetBill.ratePerUnit,
              maintenance: targetBill.maintenanceCharge,
              meterCharge: targetBill.meterCharge,
              savedTotal: targetBill.totalPayable,
              previousDue: bal.previousDue,
              ...(isFixed ? { fixedElectricity: targetBill.fixedElectricityAmount } : {})
            });
          }
          if (outMessages.length > 0) {
            showToast(`Room ${room.roomNumber}: reading saved and ${outMessages.length} bill(s) made`);
          } else if (skippedReason) {
            showToast(skippedReason, 'info');
          } else {
            showToast(`Room ${room.roomNumber} meter reading saved`);
          }
        }

        state.meterSentBills[roomId] = outMessages;
        await persistAndSync();
        renderModal();
      });
    });
  };

  renderModal();
}

// ==========================================================================
// 3. TENANTS PAGE (/tenants)
// ==========================================================================

function renderTenantsPage(main) {
  const { tenants, bookings, rooms, buildings } = getLive();
  const q = state.tenantSearch.toLowerCase();
  const sorted = [...tenants].sort((a, b) => a.fullName.localeCompare(b.fullName));
  const list = sorted.filter((c) => `${c.fullName} ${c.contactNumber}`.toLowerCase().includes(q));

  main.innerHTML = `
    ${renderPageHeader(
      'Tenants',
      'Registered customers',
      `<button type="button" id="add-tenant-btn" class="btn btn-primary">${ICONS.plus} Add</button>`
    )}
    <div style="margin-bottom:16px;">
      <input class="input" id="tenant-search-input" placeholder="Search name or phone…" value="${esc(state.tenantSearch)}">
    </div>
    ${list.length === 0
      ? renderEmpty('No tenants yet.')
      : `<div class="card-grid-2">
          ${list.map((c) => {
            const active = bookings.find((b) => b.tenantId === c.id && b.status === 'Active');
            const bld = active ? buildings.find((x) => x.id === active.buildingId) : null;
            const rm = active ? rooms.find((x) => x.id === active.roomId) : null;
            const staying = active ? `${bld?.name || 'Building'} · Room ${rm?.roomNumber || '—'}` : 'Not currently staying';
            return `
              <div class="tenant-card">
                <button type="button" class="tenant-card-btn" data-open-tenant="${esc(c.id)}">
                  ${avatarHtml(c, 48)}
                  <div style="min-width:0;">
                    <div style="font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(c.fullName)}</div>
                    <div style="font-size:12px; color:var(--muted-foreground); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(staying)}</div>
                  </div>
                </button>
                <button type="button" class="btn-icon-ghost" data-edit-tenant="${esc(c.id)}" aria-label="Edit tenant">${ICONS.edit}</button>
              </div>
            `;
          }).join('')}
        </div>`
    }
  `;

  document.getElementById('add-tenant-btn')?.addEventListener('click', () => openTenantDialog(null));
  document.getElementById('tenant-search-input')?.addEventListener('input', (e) => {
    state.tenantSearch = e.target.value;
    const pos = e.target.selectionStart;
    renderTenantsPage(main);
    const inp = document.getElementById('tenant-search-input');
    if (inp) { inp.focus(); inp.setSelectionRange(pos, pos); }
  });
  main.querySelectorAll('[data-open-tenant]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const c = getLive().tenants.find((x) => x.id === btn.dataset.openTenant);
      if (c) openTenantDetailsModal(c);
    });
  });
  main.querySelectorAll('[data-edit-tenant]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const c = getLive().tenants.find((x) => x.id === btn.dataset.editTenant);
      if (c) openTenantDialog(c);
    });
  });
}

function openTenantDetailsModal(c, { onBack = null } = {}) {
  const { bookings, buildings, rooms } = getLive();
  const active = bookings.find((b) => b.tenantId === c.id && b.status === 'Active');
  const bld = active ? buildings.find((x) => x.id === active.buildingId) : null;
  const rm = active ? rooms.find((x) => x.id === active.roomId) : null;
  const staying = active ? `Staying: ${bld?.name || 'Building'} · Room ${rm?.roomNumber || '—'}` : 'Not currently staying';
  const count = bookings.filter((b) => b.tenantId === c.id).length;

  openModal(
    c.fullName,
    `
      <div class="stack-md">
        ${onBack ? `<div><button type="button" id="td-back-btn" class="btn btn-ghost btn-sm">${ICONS.arrowLeft} Back</button></div>` : ''}
        <div style="display:flex; align-items:center; gap:14px;">
          ${avatarHtml(c, 72, true)}
          <div class="stack-sm" style="gap:3px; font-size:14px;">
            <a href="tel:${esc(c.contactNumber)}" style="display:inline-flex; align-items:center; gap:5px; color:var(--primary); font-weight:500;">${ICONS.phone} ${esc(c.contactNumber)}</a>
            ${c.alternatePhone ? `<a href="tel:${esc(c.alternatePhone)}" style="display:inline-flex; align-items:center; gap:5px; color:var(--primary); font-weight:500;">${ICONS.phone} Alternate: ${esc(c.alternatePhone)}</a>` : ''}
            ${c.job ? `<div style="color:var(--muted-foreground);">Job: ${esc(c.job)}</div>` : ''}
            <div style="color:var(--muted-foreground);">${esc(staying)}</div>
            <div style="color:var(--muted-foreground);">${count} booking(s)</div>
          </div>
        </div>

        <div>
          <div style="font-size:13.5px; font-weight:500; margin-bottom:4px;">Govt. ID (Front)</div>
          ${c.aadhaarImgDataUrl
            ? `<button type="button" class="photo-zoom-trigger" style="width:100%;" data-zoom-src="${esc(c.aadhaarImgDataUrl)}" data-zoom-alt="Govt. ID front" aria-label="Open Govt. ID front">
                <img src="${esc(c.aadhaarImgDataUrl)}" alt="Govt. ID front" style="width:100%; border-radius:8px; border:1px solid var(--border);">
              </button>`
            : `<div style="font-size:13.5px; color:var(--muted-foreground);">${c.aadhaarNumber ? `Number: ${esc(c.aadhaarNumber)}` : 'Not uploaded'}</div>`
          }
        </div>

        <div>
          <div style="font-size:13.5px; font-weight:500; margin-bottom:4px;">Govt. ID (Back)</div>
          ${c.aadhaarBackDataUrl
            ? `<button type="button" class="photo-zoom-trigger" style="width:100%;" data-zoom-src="${esc(c.aadhaarBackDataUrl)}" data-zoom-alt="Govt. ID back" aria-label="Open Govt. ID back">
                <img src="${esc(c.aadhaarBackDataUrl)}" alt="Govt. ID back" style="width:100%; border-radius:8px; border:1px solid var(--border);">
              </button>`
            : `<div style="font-size:13.5px; color:var(--muted-foreground);">Not uploaded</div>`
          }
        </div>

        <div style="display:flex; gap:8px;">
          <button type="button" id="td-edit-btn" class="btn btn-outline" style="flex:1;">${ICONS.edit} Edit</button>
          <button type="button" id="td-del-btn" class="btn btn-outline">${ICONS.trash} Delete</button>
        </div>
      </div>
    `
  );

  bindPhotoZoomTriggers(document.getElementById('modal-root'));
  if (onBack) document.getElementById('td-back-btn')?.addEventListener('click', onBack);
  document.getElementById('td-edit-btn')?.addEventListener('click', () => openTenantDialog(c));
  document.getElementById('td-del-btn')?.addEventListener('click', () => {
    const hasHistory = getLive().bookings.some((b) => b.tenantId === c.id);
    if (hasHistory) {
      showToast("This tenant has booking history and can't be deleted.", 'error');
      return;
    }
    openConfirm({
      title: `Delete ${c.fullName}?`,
      message: 'This removes the tenant profile from this device and Drive backup.',
      confirmText: 'Delete',
      danger: true,
      onConfirm: async () => {
        c.deletedAt = Date.now();
        c.updatedAt = Date.now();
        closeModal();
        showToast('Tenant deleted');
        render();
        await persistAndSync();
      }
    });
  });
}

function openTenantDialog(customer = null) {
  let photoUrl = customer?.photoDataUrl || '';
  let frontUrl = customer?.aadhaarImgDataUrl || '';
  let backUrl = customer?.aadhaarBackDataUrl || '';

  openModal(
    customer ? 'Edit tenant' : 'Add tenant',
    `
      <form id="tenant-form" class="stack-md">
        <label class="field">
          <span class="field-label">Full name</span>
          <input class="input" name="fullName" required value="${esc(customer?.fullName || '')}">
        </label>
        <label class="field">
          <span class="field-label">Contact number</span>
          <input class="input" name="phone" type="tel" required pattern="[0-9+ ]{10,15}" value="${esc(customer?.contactNumber || '')}">
        </label>
        <label class="field">
          <span class="field-label">Alternate contact number</span>
          <input class="input" name="alternatePhone" type="tel" pattern="[0-9+ ]{10,15}" value="${esc(customer?.alternatePhone || '')}">
        </label>
        <label class="field">
          <span class="field-label">Job</span>
          <input class="input" name="job" placeholder="e.g. Shopkeeper, Driver, Student" value="${esc(customer?.job || '')}">
        </label>
        <label class="field">
          <span class="field-label">Photograph</span>
          <input class="input input-file" id="tf-photo" type="file" accept="image/*">
        </label>
        <label class="field">
          <span class="field-label">${frontUrl ? 'Govt. ID (Front) — uploaded, choose to replace' : 'Govt. ID (Front) (optional offline)'}</span>
          <input class="input input-file" id="tf-front" type="file" accept="image/*">
        </label>
        <label class="field">
          <span class="field-label">${backUrl ? 'Govt. ID (Back) — uploaded, choose to replace' : 'Govt. ID (Back)'}</span>
          <input class="input input-file" id="tf-back" type="file" accept="image/*">
        </label>
        <button type="submit" id="tf-submit" class="btn btn-primary btn-full">Save tenant</button>
      </form>
    `
  );

  document.getElementById('tf-photo')?.addEventListener('change', async (e) => {
    const fl = e.target.files?.[0];
    if (fl) photoUrl = await compressImageFile(fl, { maxDim: 520, maxChars: 60000 });
  });
  document.getElementById('tf-front')?.addEventListener('change', async (e) => {
    const fl = e.target.files?.[0];
    if (fl) frontUrl = await compressImageFile(fl, { maxDim: 960, maxChars: 80000 });
  });
  document.getElementById('tf-back')?.addEventListener('change', async (e) => {
    const fl = e.target.files?.[0];
    if (fl) backUrl = await compressImageFile(fl, { maxDim: 960, maxChars: 80000 });
  });

  document.getElementById('tenant-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const fullName = String(fd.get('fullName') || '').trim();
    const phone = String(fd.get('phone') || '').trim();
    const alternatePhone = String(fd.get('alternatePhone') || '').trim();
    const job = String(fd.get('job') || '').trim();
    if (!fullName || !phone) return;

    const now = Date.now();
    if (customer) {
      customer.fullName = fullName;
      customer.contactNumber = phone;
      customer.alternatePhone = alternatePhone;
      customer.job = job;
      customer.photoDataUrl = photoUrl;
      customer.aadhaarImgDataUrl = frontUrl;
      customer.aadhaarBackDataUrl = backUrl;
      customer.updatedAt = now;
    } else {
      state.dataset.tenants.push({
        id: genId('ten'),
        buildingId: state.selectedBuildingId || '',
        fullName,
        contactNumber: phone,
        alternatePhone,
        job,
        aadhaarNumber: '',
        photoDataUrl: photoUrl,
        aadhaarImgDataUrl: frontUrl,
        aadhaarBackDataUrl: backUrl,
        createdBy: activeActor(),
        createdAt: now,
        updatedAt: now,
        deletedAt: ''
      });
    }

    closeModal();
    showToast('Tenant saved');
    render();
    await persistAndSync();
  });
}

// ==========================================================================
// 4. BOOKINGS PAGE (/bookings) & BOOK A ROOM / ADD TENANT DIALOG
// ==========================================================================

function renderBookingsPage(main) {
  const { buildings, bookings, rooms, tenants } = getLive();
  const bldId = state.selectedBuildingId;
  const building = buildings.find((b) => b.id === bldId);
  const scoped = roomBookings(buildingRecords(bookings, bldId));
  const searching = state.bookingSearch.trim().length > 0;
  const tenantsById = new Map(tenants.map((t) => [t.id, t]));
  const roomsById = new Map(rooms.map((r) => [r.id, r]));
  const list = searching
    ? searchBookingsAcrossStatuses(scoped, state.bookingSearch, tenantsById, roomsById)
    : scoped.filter((b) => (state.bookingTab === 'Active' ? b.status === 'Active' : b.status !== 'Active'));

  main.innerHTML = `
    ${renderPageHeader(
      'Bookings',
      building ? building.name : 'Select building',
      building ? `<button type="button" id="add-booking-btn" class="btn btn-primary">${ICONS.plus} Book</button>` : ''
    )}
    <label class="field" style="margin-bottom:16px;">
      <span class="field-label">Select building</span>
      <select class="select" id="bookings-building-sel">
        <option value="" ${!bldId ? 'selected' : ''} disabled>Select building</option>
        ${buildings.map((b) => `<option value="${esc(b.id)}" ${b.id === bldId ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
      </select>
    </label>

    ${building ? `
      <div style="margin-bottom:14px;">
        <label class="field">
          <span class="field-label">Search tenant or room</span>
          <input class="input" id="bookings-search-input" type="search" placeholder="Tenant name or room number" value="${esc(state.bookingSearch)}">
        </label>
        ${searching ? `<p style="margin:6px 0 0; font-size:12px; color:var(--muted-foreground);">Showing current and past tenants for this search.</p>` : ''}
      </div>

      <div style="margin-bottom:16px;">
        <div class="seg-tabs" role="tablist">
          <button type="button" class="seg-tab ${state.bookingTab === 'Active' ? 'is-active' : ''}" data-bktab="Active">Current</button>
          <button type="button" class="seg-tab ${state.bookingTab === 'Ended' ? 'is-active' : ''}" data-bktab="Ended">Past tenants</button>
        </div>
      </div>

      ${list.length === 0
        ? renderEmpty(searching ? `No current or past tenant matches "${state.bookingSearch.trim()}".` : (state.bookingTab === 'Active' ? 'No current bookings.' : 'No past tenants yet.'))
        : `<div class="card-grid-2">
            ${list.map((b) => {
              const rm = roomsById.get(b.roomId);
              const t = tenantsById.get(b.tenantId);
              const isAct = b.status === 'Active';
              return `
                <div class="card card-pad" style="font-size:14px;">
                  ${searching ? `
                    <span class="status-badge ${isAct ? 'is-paid' : 'is-muted'}" style="margin-bottom:8px;">
                      ${isAct ? 'Current tenant' : 'Past tenant'}
                    </span>
                  ` : ''}
                  <div>
                    <span style="font-weight:600;">Room ${esc(rm?.roomNumber || '—')}</span> booked on
                    <span style="font-weight:600;">${esc(dateLabel(b.startDate))}</span> by
                    <span style="font-weight:600;">${esc(t?.fullName || 'Tenant')}</span>${!isAct ? ` and vacant on <span style="font-weight:600;">${esc(b.moveOutDate ? dateLabel(b.moveOutDate) : '—')}</span>` : ''}
                  </div>
                </div>
              `;
            }).join('')}
          </div>`
      }
    ` : ''}
  `;

  document.getElementById('bookings-building-sel')?.addEventListener('change', (e) => {
    state.selectedBuildingId = e.target.value;
    render();
  });
  document.getElementById('bookings-search-input')?.addEventListener('input', (e) => {
    state.bookingSearch = e.target.value;
    const pos = e.target.selectionStart;
    renderBookingsPage(main);
    const inp = document.getElementById('bookings-search-input');
    if (inp) { inp.focus(); inp.setSelectionRange(pos, pos); }
  });
  document.getElementById('add-booking-btn')?.addEventListener('click', () => {
    if (building) openBookingDialog({ buildingId: building.id, buildingName: building.name });
  });
  main.querySelectorAll('[data-bktab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.bookingTab = btn.dataset.bktab;
      render();
    });
  });
}

function openBookingDialog({ buildingId, buildingName, roomId = '' }) {
  const f = {
    buildingId,
    roomId,
    tenantId: '',
    startDate: todayISO(),
    advanceDeposit: '',
    electricityMode: 'meter',
    fixedElectricityAmount: '',
    refName: '',
    refContact: ''
  };
  let extras = [];

  const renderDialog = () => {
    const { rooms, tenants, bookings } = getLive();
    const selRoom = rooms.find((r) => r.id === f.roomId);
    const residents = f.roomId ? roomTenants(bookings, f.roomId) : [];
    const firstNum = tenantNumberStart(residents);
    const roomBooked = residents.length > 0;
    const nextNum = residents.length + firstNum;
    const activeCount = (id) => bookings.filter((b) => b.roomId === id && b.status === 'Active').length;

    const avail = buildingRecords(rooms, buildingId).filter((r) =>
      roomId ? r.id === roomId : isRoomEmpty(r, bookings)
    );
    const busySet = new Set(bookings.filter((b) => b.status === 'Active').map((b) => b.tenantId));
    const tenantChoices = newestFirst(tenants).filter((c) => !busySet.has(c.id));

    const joiningRent = selRoom && !roomBooked ? firstMonthRent(selRoom.rent, f.startDate) : null;
    const joiningElec =
      !roomBooked && f.electricityMode === 'fixed' && f.fixedElectricityAmount !== ''
        ? firstMonthRent(Number(f.fixedElectricityAmount), f.startDate)
        : null;

    openModal(
      roomBooked ? 'Add tenant' : 'Book a room',
      `
        <form id="booking-form" class="stack-md">
          <div class="field">
            <span class="field-label">Building</span>
            <div style="font-size:14px; font-weight:500;">${esc(buildingName)}</div>
          </div>

          <label class="field">
            <span class="field-label">${roomBooked ? 'Room' : 'Available room'}</span>
            <select class="select" id="bk-room-sel" ${roomId ? 'disabled' : ''} required>
              <option value="">${avail.length === 0 ? 'No available rooms' : 'Select room'}</option>
              ${avail.map((r) => `
                <option value="${esc(r.id)}" ${r.id === f.roomId ? 'selected' : ''}>
                  Room ${esc(r.roomNumber)} · ${esc(r.type)} · ${esc(inr(r.rent))}${activeCount(r.id) > 0 ? ` · ${activeCount(r.id)} staying` : ''}
                </option>
              `).join('')}
            </select>
          </label>

          ${residents.map((bk, i) => {
            const cust = tenants.find((c) => c.id === bk.tenantId);
            return `
              <div class="field">
                <span class="field-label">Tenant ${firstNum + i}</span>
                <div style="font-size:14px; font-weight:500;">${esc(cust?.fullName || '—')}</div>
              </div>
            `;
          }).join('')}

          <label class="field">
            <span class="field-label">Tenant ${nextNum}</span>
            <select class="select" id="bk-tenant-sel" required>
              <option value="">${tenantChoices.length ? 'Select tenant' : (tenants.length ? 'No available tenants' : 'Add a tenant first')}</option>
              ${tenantChoices.filter((c) => !extras.includes(c.id)).map((c) => `
                <option value="${esc(c.id)}" ${c.id === f.tenantId ? 'selected' : ''}>${esc(c.fullName)} · ${esc(c.contactNumber)}</option>
              `).join('')}
            </select>
          </label>

          ${extras.map((exId, idx) => `
            <div class="field">
              <span class="field-label">Tenant ${nextNum + idx + 1}</span>
              <div style="display:flex; gap:8px;">
                <select class="select" data-extra-sel="${idx}" style="flex:1;">
                  <option value="">Select tenant</option>
                  ${tenantChoices
                    .filter((c) => c.id !== f.tenantId && !extras.some((other, j) => j !== idx && other === c.id))
                    .map((c) => `<option value="${esc(c.id)}" ${c.id === exId ? 'selected' : ''}>${esc(c.fullName)} · ${esc(c.contactNumber)}</option>`)
                    .join('')}
                </select>
                <button type="button" class="btn btn-ghost btn-sm" data-extra-rem="${idx}">Remove</button>
              </div>
            </div>
          `).join('')}

          ${f.roomId && extras.length + 1 < tenantChoices.length
            ? `<div><button type="button" id="bk-add-extra-btn" class="btn btn-outline btn-sm">${ICONS.plus} Add another tenant</button></div>`
            : ''
          }

          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">Start date</span>
              <input class="input" id="bk-start-date" type="date" required value="${esc(f.startDate)}">
            </label>
            ${!roomBooked ? `
              <label class="field">
                <span class="field-label">Paid deposit ₹</span>
                <input class="input" id="bk-deposit" type="number" min="0" step="0.01" value="${esc(f.advanceDeposit)}">
              </label>
            ` : '<div></div>'}
          </div>

          ${joiningRent && selRoom ? `
            <dl class="proration-box">
              <div class="dl-row"><dt>Per-day rent</dt><dd>${esc(inr(joiningRent.dailyRent))}</dd></div>
              <div class="dl-row"><dt>First-month days</dt><dd>${joiningRent.days}</dd></div>
              <div class="dl-row" style="font-weight:600; color:var(--foreground);"><dt style="color:inherit;">First-month payable rent</dt><dd>${esc(inr(joiningRent.rent))}</dd></div>
              <div class="dl-row"><dt>Rent from next month</dt><dd style="color:var(--muted-foreground);">${esc(inr(selRoom.rent))}</dd></div>
            </dl>
          ` : ''}

          ${!roomBooked ? `
            <div class="elec-box">
              <label class="field">
                <span class="field-label">Electricity billing</span>
                <select class="select" id="bk-elec-mode">
                  <option value="meter" ${f.electricityMode === 'meter' ? 'selected' : ''}>Generate through meter reading</option>
                  <option value="fixed" ${f.electricityMode === 'fixed' ? 'selected' : ''}>Fixed light bill every month</option>
                </select>
              </label>
              ${f.electricityMode === 'fixed' ? `
                <label class="field">
                  <span class="field-label">Fixed light bill ₹ / month</span>
                  <input class="input" id="bk-fixed-amt" type="number" min="0" step="0.01" required value="${esc(f.fixedElectricityAmount)}" placeholder="Enter monthly amount">
                </label>
              ` : ''}
            </div>
          ` : ''}

          ${joiningElec ? `
            <dl id="bk-fixed-prorate-box" class="proration-box">
              ${joiningElec.days < 28 ? `<div class="dl-row"><dt>Per-day fixed electricity</dt><dd>${esc(inr(joiningElec.dailyRent))}</dd></div>` : ''}
              <div class="dl-row" style="font-weight:600;"><dt style="color:inherit;">${joiningElec.days < 28 ? 'First-month fixed electricity' : 'Monthly fixed electricity'}</dt><dd>${esc(inr(bookingElectricity(Number(f.fixedElectricityAmount), { startDate: f.startDate, prorateFirstMonth: true }, f.startDate.slice(0, 7))))}</dd></div>
              <div class="dl-row"><dt>Electricity from next month</dt><dd style="color:var(--muted-foreground);">${esc(inr(f.fixedElectricityAmount))}</dd></div>
            </dl>
          ` : '<dl id="bk-fixed-prorate-box" class="proration-box hidden"></dl>'}

          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">Reference name</span>
              <input class="input" id="bk-ref-name" value="${esc(f.refName)}">
            </label>
            <label class="field">
              <span class="field-label">Reference contact</span>
              <input class="input" id="bk-ref-phone" type="tel" value="${esc(f.refContact)}">
            </label>
          </div>

          <button type="submit" class="btn btn-primary btn-full">${roomBooked ? 'Save changes' : 'Confirm booking'}</button>
        </form>
      `
    );

    document.getElementById('bk-room-sel')?.addEventListener('change', (e) => {
      f.roomId = e.target.value;
      f.electricityMode = 'meter';
      f.fixedElectricityAmount = '';
      renderDialog();
    });
    document.getElementById('bk-tenant-sel')?.addEventListener('change', (e) => {
      f.tenantId = e.target.value;
      renderDialog();
    });
    document.querySelectorAll('[data-extra-sel]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const idx = Number(sel.dataset.extraSel);
        extras[idx] = sel.value;
        renderDialog();
      });
    });
    document.querySelectorAll('[data-extra-rem]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.extraRem);
        extras.splice(idx, 1);
        renderDialog();
      });
    });
    document.getElementById('bk-add-extra-btn')?.addEventListener('click', () => {
      extras.push('');
      renderDialog();
    });
    document.getElementById('bk-start-date')?.addEventListener('change', (e) => {
      f.startDate = e.target.value;
      renderDialog();
    });
    document.getElementById('bk-deposit')?.addEventListener('input', (e) => { f.advanceDeposit = e.target.value; });
    document.getElementById('bk-elec-mode')?.addEventListener('change', (e) => {
      f.electricityMode = e.target.value;
      if (f.electricityMode !== 'fixed') f.fixedElectricityAmount = '';
      renderDialog();
    });
    document.getElementById('bk-fixed-amt')?.addEventListener('input', (e) => {
      f.fixedElectricityAmount = e.target.value;
      const box = document.getElementById('bk-fixed-prorate-box');
      if (!box) return;
      const je = !roomBooked && f.electricityMode === 'fixed' && f.fixedElectricityAmount !== ''
        ? firstMonthRent(Number(f.fixedElectricityAmount), f.startDate)
        : null;
      if (je) {
        const firstFixed = bookingElectricity(Number(f.fixedElectricityAmount), { startDate: f.startDate, prorateFirstMonth: true }, f.startDate.slice(0, 7));
        box.classList.remove('hidden');
        box.innerHTML = `
          ${je.days < 28 ? `<div class="dl-row"><dt>Per-day fixed electricity</dt><dd>${esc(inr(je.dailyRent))}</dd></div>` : ''}
          <div class="dl-row" style="font-weight:600;"><dt style="color:inherit;">${je.days < 28 ? 'First-month fixed electricity' : 'Monthly fixed electricity'}</dt><dd>${esc(inr(firstFixed))}</dd></div>
          <div class="dl-row"><dt>Electricity from next month</dt><dd style="color:var(--muted-foreground);">${esc(inr(f.fixedElectricityAmount))}</dd></div>
        `;
      } else {
        box.classList.add('hidden');
        box.innerHTML = '';
      }
    });
    document.getElementById('bk-ref-name')?.addEventListener('input', (e) => { f.refName = e.target.value; });
    document.getElementById('bk-ref-phone')?.addEventListener('input', (e) => { f.refContact = e.target.value; });

    document.getElementById('booking-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!f.roomId || !f.tenantId) {
        showToast('Select a room and a tenant', 'error');
        return;
      }
      if (!avail.some((r) => r.id === f.roomId)) {
        showToast('This room is full.', 'error');
        return;
      }
      const others = extras.filter(Boolean);
      const picked = [f.tenantId, ...others];
      if (picked.some((id) => busySet.has(id))) {
        showToast('This tenant is already staying in a room. End their current stay before adding them again.', 'error');
        return;
      }
      if (new Set(picked).size !== picked.length) {
        showToast('Each tenant can be added only once', 'error');
        return;
      }

      const now = Date.now();
      const firstIsFixed = !roomBooked && f.electricityMode === 'fixed';
      state.dataset.bookings.unshift({
        id: genId('bk'),
        buildingId: f.buildingId,
        roomId: f.roomId,
        tenantId: f.tenantId,
        startDate: f.startDate,
        advanceDeposit: roomBooked ? 0 : Number(f.advanceDeposit || 0),
        tenantRole: roomBooked ? 'roommate' : 'primary',
        electricityMode: roomBooked ? 'meter' : f.electricityMode,
        fixedElectricityAmount: firstIsFixed ? Number(f.fixedElectricityAmount || 0) : 0,
        prorateFirstMonth: true,
        refName: f.refName || '',
        refContact: f.refContact || '',
        notes: '',
        status: 'Active',
        moveOutDate: '',
        vacateNotes: '',
        createdBy: activeActor(),
        vacatedBy: '',
        createdAt: now,
        updatedAt: now,
        deletedAt: ''
      });

      others.forEach((cid, i) => {
        state.dataset.bookings.unshift({
          id: genId('bk'),
          buildingId: f.buildingId,
          roomId: f.roomId,
          tenantId: cid,
          startDate: f.startDate,
          advanceDeposit: 0,
          tenantRole: 'roommate',
          electricityMode: 'meter',
          fixedElectricityAmount: 0,
          prorateFirstMonth: true,
          refName: '',
          refContact: '',
          notes: '',
          status: 'Active',
          moveOutDate: '',
          vacateNotes: '',
          createdBy: activeActor(),
          vacatedBy: '',
          createdAt: now + i + 1,
          updatedAt: now + i + 1,
          deletedAt: ''
        });
      });

      recalculateRoomStatus(state.dataset, f.roomId);
      generateDueBillsLocal(state.dataset, activeActor());
      closeModal();
      showToast(roomBooked ? 'Changes saved' : 'Room booked');
      render();
      await persistAndSync();
    });
  };

  renderDialog();
}

// ==========================================================================
// 5. BILLS PAGE (Room-wise Accordion) & BILL DETAIL (/bills, /bills/:billId)
// ==========================================================================

function renderBillsPage(main) {
  const { buildings, rooms, bills, bookings, tenants, payments } = getLive();
  const bldId = state.selectedBuildingId;
  const building = buildings.find((b) => b.id === bldId);
  const bRooms = rooms.filter((r) => r.buildingId === bldId);
  const bookingsById = new Map(bookings.map((bk) => [bk.id, bk]));
  const tenantsById = new Map(tenants.map((t) => [t.id, t]));
  const scopedBookings = buildingRecords(bookings, bldId);
  const { current: scopedBills, pastTenants, pastDue } = tenantBills(bills, bookingsById, bldId);

  const roomRows = bRooms
    .map((room) => {
      const rb = scopedBills
        .filter((b) => b.roomId === room.id)
        .sort((a, b) => billMonthKey(b).localeCompare(billMonthKey(a)));
      const rbIds = new Set(rb.map((x) => x.id));
      const roomPayDates = payments
        .filter((p) => rbIds.has(p.billId) && p.paymentDate)
        .map((p) => p.paymentDate)
        .sort();
      const lastPaidOn = roomPayDates[roomPayDates.length - 1] || '';
      const total = rb.reduce((s, x) => s + Number(x.totalPayable || 0), 0);
      const paid = rb.reduce((s, x) => s + Number(x.amountPaid || 0), 0);
      const due = round2(rb.reduce((s, x) => s + outstanding(x.totalPayable, x.amountPaid), 0));
      const status = rb.length ? paymentStatus(total, paid) : '';
      const tenant1 = roomTenant1Name(scopedBookings, room.id, tenantsById) || (rb[0] ? tenantsById.get(rb[0].tenantId)?.fullName || '' : '');
      return { room, bills: rb, paid, due, status, tenant1, lastPaidOn };
    })
    .filter((row) => !state.billStatusFilter || row.status === state.billStatusFilter);

  main.innerHTML = `
    ${renderPageHeader(
      'Monthly bills',
      building ? building.name : 'Select building',
      building ? `<button type="button" id="gen-bill-btn" class="btn btn-primary">${ICONS.plus} Generate</button>` : ''
    )}

    <label class="field" style="margin-bottom:14px;">
      <span class="field-label">Select building</span>
      <select class="select" id="bills-building-sel">
        <option value="" ${!bldId ? 'selected' : ''} disabled>Select building</option>
        ${buildings.map((b) => `<option value="${esc(b.id)}" ${b.id === bldId ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
      </select>
    </label>

    ${building ? `
      <div style="margin-bottom:14px;">
        <select class="select" id="bills-status-sel" aria-label="Payment status">
          <option value="" ${!state.billStatusFilter ? 'selected' : ''}>All status</option>
          <option value="Unpaid" ${state.billStatusFilter === 'Unpaid' ? 'selected' : ''}>Unpaid</option>
          <option value="Partial" ${state.billStatusFilter === 'Partial' ? 'selected' : ''}>Partial</option>
          <option value="Paid" ${state.billStatusFilter === 'Paid' ? 'selected' : ''}>Paid</option>
        </select>
      </div>

      <button type="button" id="past-tenant-dues-btn" class="btn-past-due">
        <span style="font-weight:500;">Past tenant due</span>
        <span class="tabular-nums" style="font-weight:700; color:${pastDue < 0 ? 'var(--green-ink)' : 'var(--destructive)'};">${esc(inr(pastDue))}</span>
      </button>

      ${roomRows.length === 0
        ? renderEmpty('No rooms to show.')
        : `<div class="stack-sm">
            ${roomRows.map(({ room, bills: rb, paid, due, status, tenant1, lastPaidOn }) => {
              const isOpen = Boolean(state.expandedBillRooms[room.id]);
              return `
                <div class="bill-room-group">
                  <button type="button" class="bill-room-trigger" data-toggle-bill-room="${esc(room.id)}">
                    <div style="min-width:0;">
                      <div style="font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">Room ${esc(room.roomNumber)}${tenant1 ? ` <span style="font-weight:400;">(${esc(tenant1)})</span>` : ''}</div>
                      <div style="font-size:12px; color:var(--muted-foreground);">
                        ${rb.length === 0 ? 'No bills yet' : `Paid ${esc(inr(paid))}${lastPaidOn ? ` on ${esc(shortDate(lastPaidOn))}` : ''}`}
                      </div>
                    </div>
                    <div style="display:flex; align-items:center; gap:8px;">
                      ${rb.length > 0 ? (due !== 0 ? `<span class="tabular-nums" style="font-size:14px; font-weight:600; color:${due < 0 ? 'var(--green-ink)' : 'var(--destructive)'};">Due ${esc(inr(due))}</span>` : statusBadgeHtml(status)) : ''}
                      <span style="display:grid; place-items:center; transition:transform 0.15s; transform:rotate(${isOpen ? 180 : 0}deg);">${ICONS.chevronDown}</span>
                    </div>
                  </button>
                  ${isOpen && rb.length > 0 ? `
                    <div class="bill-room-children">
                      ${rb.map((b) => {
                        const cust = tenants.find((c) => c.id === b.tenantId);
                        const bal = billBalance(b, bills);
                        const bDue = outstanding(b.totalPayable, b.amountPaid);
                        return `
                          <button type="button" class="bill-child-row" data-open-bill="${esc(b.id)}">
                            <div style="min-width:0;">
                              <div style="font-size:14px; font-weight:500;">${esc(monthLabel(billMonthKey(b)))}</div>
                              <div style="font-size:12px; color:var(--muted-foreground); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                                ${esc(cust?.fullName || 'Tenant')} · ${esc(inr(bal.totalPayable))}
                              </div>
                            </div>
                            <div style="display:flex; align-items:center; gap:6px; font-size:12px;">
                              ${bDue !== 0 ? `<span class="tabular-nums" style="color:${bDue < 0 ? 'var(--green-ink)' : 'var(--destructive)'}; font-weight:500;">Due ${esc(inr(bDue))}</span>` : ''}
                              ${statusBadgeHtml(paymentStatus(b.totalPayable, b.amountPaid))}
                            </div>
                          </button>
                        `;
                      }).join('')}
                    </div>
                  ` : ''}
                </div>
              `;
            }).join('')}
          </div>`
      }
    ` : ''}
  `;

  document.getElementById('bills-building-sel')?.addEventListener('change', (e) => {
    state.selectedBuildingId = e.target.value;
    render();
  });
  document.getElementById('bills-status-sel')?.addEventListener('change', (e) => {
    state.billStatusFilter = e.target.value;
    render();
  });
  document.getElementById('gen-bill-btn')?.addEventListener('click', () => {
    if (building) openBillDialog({ scopedBuildingId: building.id });
  });
  document.getElementById('past-tenant-dues-btn')?.addEventListener('click', () => {
    if (building) openPastTenantDuesModal(building.id, building.name);
  });
  main.querySelectorAll('[data-toggle-bill-room]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleBillRoom;
      state.expandedBillRooms[id] = !state.expandedBillRooms[id];
      render();
    });
  });
  main.querySelectorAll('[data-open-bill]').forEach((btn) => {
    btn.addEventListener('click', () => navigate('bill-detail', { billId: btn.dataset.openBill }));
  });
}

function openPastTenantDuesModal(buildingId, buildingName) {
  let paymentBookingId = null;

  const paint = () => {
    const { bills, bookings, rooms, tenants } = getLive();
    const bookingsById = new Map(bookings.map((bk) => [bk.id, bk]));
    const roomsById = new Map(rooms.map((r) => [r.id, r]));
    const tenantsById = new Map(tenants.map((t) => [t.id, t]));
    const { pastTenants, pastDue } = tenantBills(bills, bookingsById, buildingId);
    const paymentEntry = pastTenants.find((x) => x.booking.id === paymentBookingId);

    if (paymentEntry) {
      const rm = roomsById.get(paymentEntry.booking.roomId);
      const cust = tenantsById.get(paymentEntry.booking.tenantId);
      const due = paymentEntry.due;

      openModal(
        'Past tenant due',
        `
          <div class="stack-md">
            <div>
              <button type="button" id="ptd-back-btn" class="btn btn-ghost btn-sm">${ICONS.arrowLeft} Back</button>
              <h3 style="margin:8px 0 0; font-size:16px; font-weight:600;">
                Room ${esc(rm?.roomNumber || '—')} · ${cust
                  ? `<button type="button" id="ptd-open-tenant-pay" class="deposit-link-btn" style="text-decoration:none;">${esc(cust.fullName)}</button>`
                  : 'Tenant'}
              </h3>
            </div>
            <form id="stay-payment-form" class="card card-pad stack-md">
              <div class="form-grid-2">
                <label class="field">
                  <span class="field-label">Amount received ₹</span>
                  <input class="input" id="sp-amount" type="number" min="0.01" step="0.01" required placeholder="${esc(String(due))}">
                </label>
                <label class="field">
                  <span class="field-label">Discount ₹</span>
                  <input class="input" id="sp-discount" type="number" min="0" max="${esc(String(due))}" step="0.01" placeholder="0">
                </label>
                <label class="field">
                  <span class="field-label">Date</span>
                  <input class="input" id="sp-date" type="date" max="${esc(todayISO())}" required value="${esc(todayISO())}">
                </label>
                <label class="field">
                  <span class="field-label">Mode</span>
                  <select class="select" id="sp-mode">
                    ${PAYMENT_MODES.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}
                  </select>
                </label>
                <label class="field" style="grid-column:span 2;">
                  <span class="field-label">Note (optional)</span>
                  <input class="input" id="sp-note">
                </label>
              </div>
              <div id="sp-after-discount-row" class="hidden" style="display:flex; justify-content:space-between; font-size:13.5px;">
                <span style="color:var(--muted-foreground);">Due after discount</span>
                <span id="sp-after-discount-val" style="font-weight:600;"></span>
              </div>
              <div style="display:flex; flex-wrap:wrap; gap:8px;">
                <button type="submit" class="btn btn-primary" style="flex:1;">Save payment</button>
                ${due > 0 ? `<button type="button" id="sp-full-btn" class="btn btn-outline">Full ${esc(inr(due))}</button>` : ''}
              </div>
            </form>
          </div>
        `,
        { wide: true, subtitle: buildingName }
      );

      document.getElementById('ptd-back-btn')?.addEventListener('click', () => {
        paymentBookingId = null;
        paint();
      });
      document.getElementById('ptd-open-tenant-pay')?.addEventListener('click', () => {
        if (cust) openTenantDetailsModal(cust, { onBack: paint });
      });

      const discInput = document.getElementById('sp-discount');
      const amtInput = document.getElementById('sp-amount');
      const fullBtn = document.getElementById('sp-full-btn');
      const afterRow = document.getElementById('sp-after-discount-row');
      const afterVal = document.getElementById('sp-after-discount-val');
      const syncStayDiscount = () => {
        const d = Number(discInput?.value || 0);
        const adj = outstanding(due, d);
        if (d > 0 && afterRow && afterVal) {
          afterRow.classList.remove('hidden');
          afterVal.textContent = inr(adj);
          afterVal.style.color = adj < 0 ? 'var(--green-ink)' : '';
        } else if (afterRow) {
          afterRow.classList.add('hidden');
        }
        if (amtInput) amtInput.placeholder = String(adj);
        if (fullBtn) fullBtn.textContent = `Full ${inr(adj)}`;
      };
      discInput?.addEventListener('input', syncStayDiscount);
      fullBtn?.addEventListener('click', () => {
        const d = Number(discInput?.value || 0);
        if (amtInput) amtInput.value = String(outstanding(due, d));
      });

      document.getElementById('stay-payment-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const received = Number(amtInput?.value || 0);
        const disc = Number(discInput?.value || 0);
        const paidOn = document.getElementById('sp-date')?.value || todayISO();
        const method = document.getElementById('sp-mode')?.value || 'Cash';
        const note = document.getElementById('sp-note')?.value?.trim() || '';
        if (paidOn > todayISO()) {
          showToast('Payment date cannot be in the future', 'error');
          return;
        }
        if (!Number.isFinite(received) || received <= 0) {
          showToast('Enter a valid amount', 'error');
          return;
        }
        if (!Number.isFinite(disc) || disc < 0 || disc > Math.max(0, due)) {
          showToast('Discount must be between zero and the total due', 'error');
          return;
        }
        try {
          const count = recordStayPaymentLocal(state.dataset, {
            bookingId: paymentEntry.booking.id,
            amount: received,
            discount: disc,
            paidOn,
            method,
            note,
            actor: activeActor()
          });
          showToast(`Payment saved · ${count} receipt${count === 1 ? '' : 's'}`);
          paymentBookingId = null;
          render();
          await persistAndSync();
          paint();
        } catch (err) {
          showToast(err?.message || 'Payment could not be saved', 'error');
        }
      });
      return;
    }

    openModal(
      'Past tenant due',
      pastTenants.length === 0
        ? `<p style="padding:16px 0; margin:0; font-size:14px; color:var(--muted-foreground);">No past tenant dues.</p>`
        : `
          <div class="stack-md">
            <div style="display:flex; justify-content:space-between; border-bottom:1px solid var(--border); padding-bottom:10px; font-weight:600;">
              <span>Total due</span>
              <span class="tabular-nums" style="color:${pastDue < 0 ? 'var(--green-ink)' : 'var(--destructive)'};">${esc(inr(pastDue))}</span>
            </div>
            <div class="table-scroll">
              <table class="ledger-table">
                <thead>
                  <tr>
                    <th>Room</th>
                    <th>Tenant</th>
                    <th>Stay dates</th>
                    <th style="text-align:right;">Due</th>
                    <th>Payment</th>
                  </tr>
                </thead>
                <tbody>
                  ${pastTenants.map(({ booking, due }) => {
                    const rm = roomsById.get(booking.roomId);
                    const cust = tenantsById.get(booking.tenantId);
                    return `
                      <tr>
                        <td style="font-weight:600;">${esc(rm?.roomNumber || '—')}</td>
                        <td style="font-weight:500;">
                          ${cust
                            ? `<button type="button" class="deposit-link-btn" style="text-align:left; text-decoration:none;" data-ptd-ten="${esc(cust.id)}">${esc(cust.fullName)}</button>`
                            : 'Tenant'}
                        </td>
                        <td style="white-space:nowrap; font-size:12px;">${esc(dateLabel(booking.startDate))}<br>to ${esc(booking.moveOutDate ? dateLabel(booking.moveOutDate) : '—')}</td>
                        <td class="tabular-nums" style="text-align:right; font-weight:600; color:var(--destructive); white-space:nowrap;">${esc(inr(due))}</td>
                        <td><button type="button" class="btn btn-outline btn-sm" data-ptd-pay="${esc(booking.id)}">Save payment</button></td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        `,
      { wide: true, subtitle: buildingName }
    );

    document.querySelectorAll('[data-ptd-ten]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cust = tenantsById.get(btn.dataset.ptdTen);
        if (cust) openTenantDetailsModal(cust, { onBack: paint });
      });
    });
    document.querySelectorAll('[data-ptd-pay]').forEach((btn) => {
      btn.addEventListener('click', () => {
        paymentBookingId = btn.dataset.ptdPay;
        paint();
      });
    });
  };

  paint();
}

function renderBillDetailPage(main) {
  const { bills, buildings, rooms, tenants, bookings, payments } = getLive();
  const bill = bills.find((b) => b.id === state.activeBillId);
  if (!bill) {
    navigate('bills');
    return;
  }

  const bk = bookings.find((b) => b.id === bill.bookingId);
  const bldg = buildings.find((b) => b.id === bill.buildingId);
  const rm = rooms.find((r) => r.id === bill.roomId);
  const cust = tenants.find((t) => t.id === bill.tenantId);

  const total = Number(bill.totalPayable || 0);
  const paid = Number(bill.amountPaid || 0);
  const balance = billBalance(bill, bills);
  const due = balance.balanceDue;
  const maxDisc = Math.max(0, due);
  const mk = billMonthKey(bill);
  const periodLabel = rentPeriodLabel(bill, bk);
  const isFixed = bill.fixedElectricityAmount !== null && bill.fixedElectricityAmount !== undefined;
  const billPayments = payments
    .filter((p) => p.billId === bill.id)
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

  const chrono = [...billPayments].sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
  const cumMap = new Map();
  let run = 0;
  for (const p of chrono) {
    run += Number(p.amountReceived || 0);
    cumMap.set(p.id, run);
  }

  main.innerHTML = `
    <button type="button" id="bd-back-btn" class="back-link">${ICONS.arrowLeft} All bills</button>

    <div class="bill-hero">
      <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:12px;">
        <div>
          <div style="font-size:13.5px; opacity:0.82;">${esc(bldg?.name || 'Building')} · Room ${esc(rm?.roomNumber || '—')}</div>
          <h1 style="margin:2px 0; font-size:24px; font-weight:600; color:#fff;">${esc(cust?.fullName || 'Tenant')}</h1>
          <div style="font-size:13.5px; opacity:0.82;">${esc(monthLabel(mk))}</div>
          ${bill.finalBillThrough ? `<div style="font-size:12px; opacity:0.75;">Final bill · Till ${esc(dateLabel(bill.finalBillThrough))}</div>` : ''}
        </div>
        ${statusBadgeHtml(paymentStatus(total, paid))}
      </div>
    </div>

    <div class="card card-pad" style="margin-top:16px;">
      <div class="section-header-row" style="margin-bottom:10px;">
        <h2 style="margin:0; font-size:16px; font-weight:600;">Bill breakdown</h2>
        <div style="display:flex; gap:4px;">
          <button type="button" id="bd-edit-btn" class="btn btn-outline btn-sm">${ICONS.edit} Edit</button>
          ${billPayments.length === 0 ? `<button type="button" id="bd-del-btn" class="btn-icon-ghost" aria-label="Delete bill">${ICONS.trash}</button>` : ''}
        </div>
      </div>

      <dl class="stack-sm" style="margin:0;">
        <div class="dl-row">
          <dt>Monthly room rent${periodLabel ? `<span style="display:block; font-size:12px; color:var(--muted-foreground);">${esc(periodLabel)}</span>` : ''}</dt>
          <dd>${esc(inr(bill.rentAmount))}</dd>
        </div>
        ${isFixed
          ? `<div class="dl-row"><dt>Fixed light bill</dt><dd>${esc(inr(bill.fixedElectricityAmount))}</dd></div>`
          : `
            <div class="dl-row"><dt>Previous meter reading</dt><dd>${esc(String(bill.prevMeter))}</dd></div>
            <div class="dl-row"><dt>Current meter reading</dt><dd>${esc(String(bill.currMeter))}</dd></div>
            <div class="dl-row"><dt>Units consumed</dt><dd>${esc(String(bill.unitsConsumed))}</dd></div>
            <div class="dl-row"><dt>Electricity charges (@ ${esc(inr(bill.ratePerUnit))}/unit)</dt><dd>${esc(inr(bill.elecCharge))}</dd></div>
          `
        }
        <div class="dl-row"><dt>Maintenance charges</dt><dd>${esc(inr(bill.maintenanceCharge))}</dd></div>
        ${Number(bill.meterCharge) > 0 ? `<div class="dl-row"><dt>Monthly meter fee</dt><dd>${esc(inr(bill.meterCharge))}</dd></div>` : ''}
        ${Number(bill.discount) > 0 ? `<div class="dl-row"><dt>Discount</dt><dd>− ${esc(inr(bill.discount))}</dd></div>` : ''}
        <div class="dl-row"><dt>This month’s charges</dt><dd>${esc(inr(total))}</dd></div>
        ${Math.abs(balance.previousDue) > 0.005 ? `<div class="dl-row"><dt>${balance.previousDue < 0 ? 'Previous credit' : 'Previous unpaid dues'}</dt><dd style="color:${balance.previousDue < 0 ? 'var(--green-ink)' : 'var(--destructive)'};">${esc(inr(balance.previousDue))}</dd></div>` : ''}
        <div style="display:flex; justify-content:space-between; border-top:1px solid var(--border); padding-top:8px; margin-top:4px; font-size:16px; font-weight:600;">
          <span>Total payable</span>
          <span class="tabular-nums" style="color:${balance.totalPayable < 0 ? 'var(--green-ink)' : 'inherit'};">${esc(inr(balance.totalPayable))}</span>
        </div>
        ${(paid > 0 || balance.balanceDue < 0) ? `<div class="dl-row"><dt>Balance due</dt><dd class="tabular-nums" style="color:${balance.balanceDue < 0 ? 'var(--green-ink)' : (balance.balanceDue > 0 ? 'var(--destructive)' : 'inherit')}; font-weight:600;">${esc(inr(balance.balanceDue))}</dd></div>` : ''}
      </dl>
    </div>

    <form id="record-payment-form" class="card card-pad no-print stack-md" style="margin-top:16px;">
      <div style="display:flex; align-items:baseline; justify-content:space-between; gap:8px;">
        <h2 style="margin:0; font-size:16px; font-weight:600;">Record payment · ${esc(monthLabel(mk))}</h2>
      </div>
      <div style="display:flex; align-items:center; justify-content:space-between; font-size:14px;">
        <span style="color:var(--muted-foreground);">Total due</span>
        <span class="tabular-nums" style="font-size:20px; font-weight:700; color:${due < 0 ? 'var(--green-ink)' : (due > 0 ? 'var(--destructive)' : 'var(--foreground)')};">${esc(inr(due))}</span>
      </div>
      <div class="form-grid-2">
        <label class="field">
          <span class="field-label">Amount received ₹</span>
          <input class="input" id="rp-amount" type="number" min="0.01" step="0.01" required placeholder="${esc(String(Math.max(0, due)))}">
        </label>
        <label class="field">
          <span class="field-label">Discount ₹</span>
          <input class="input" id="rp-discount" type="number" min="0" max="${esc(String(maxDisc))}" step="0.01" placeholder="0">
        </label>
        <label class="field">
          <span class="field-label">Date</span>
          <input class="input" id="rp-date" type="date" max="${esc(todayISO())}" required value="${esc(todayISO())}">
        </label>
        <label class="field">
          <span class="field-label">Mode</span>
          <select class="select" id="rp-mode">
            ${PAYMENT_MODES.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}
          </select>
        </label>
        <label class="field" style="grid-column:span 2;">
          <span class="field-label">Note (optional)</span>
          <input class="input" id="rp-note">
        </label>
      </div>
      <div id="rp-after-discount-row" class="hidden" style="display:flex; justify-content:space-between; font-size:13.5px;">
        <span style="color:var(--muted-foreground);">Due after discount</span>
        <span id="rp-after-discount-val" class="tabular-nums" style="font-weight:600;"></span>
      </div>
      <div style="display:flex; flex-wrap:wrap; gap:8px;">
        <button type="submit" class="btn btn-primary" style="flex:1;">Save payment</button>
        ${due > 0 ? `<button type="button" id="rp-full-btn" class="btn btn-outline">Full ${esc(inr(due))}</button>` : ''}
      </div>
    </form>

    ${balance.priorBills.length > 0 ? `
      <section class="stack-sm" style="margin-top:16px;">
        <h2 style="margin:0; font-size:16px; font-weight:600;">Previous bills</h2>
        ${balance.priorBills.map((prior) => {
          const pDue = outstanding(prior.totalPayable, prior.amountPaid);
          return `
            <button type="button" class="btn btn-outline btn-full" style="justify-content:space-between;" data-open-prior="${esc(prior.id)}">
              <span>${esc(monthLabel(billMonthKey(prior)))}</span>
              <span class="tabular-nums" style="color:${pDue < 0 ? 'var(--green-ink)' : 'var(--destructive)'};">${esc(inr(pDue))}</span>
            </button>
          `;
        }).join('')}
      </section>
    ` : ''}

    <h2 style="margin:24px 0 10px; font-size:16px; font-weight:600;">Payments & receipts</h2>
    ${billPayments.length === 0
      ? `<p style="margin:0; font-size:14px; color:var(--muted-foreground);">No payments yet.</p>`
      : `<div class="stack-sm">
          ${billPayments.map((p) => `
            <div class="card card-pad" style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
              <div>
                <div style="font-weight:600;">${esc(inr(p.amountReceived))} <span style="font-size:12px; font-weight:400; color:var(--muted-foreground);">· ${esc(p.paymentMethod)}</span></div>
                <div style="font-size:12px; color:var(--muted-foreground);">Receipt #${esc(p.receiptNo)} · ${esc(dateLabel(p.paymentDate))}</div>
              </div>
              <div style="display:flex; gap:6px;">
                <button type="button" class="btn-icon" data-dl-pay="${esc(p.id)}" aria-label="Download receipt">${ICONS.download}</button>
                ${isPrimaryBilling(bk) ? `<button type="button" class="btn-icon" data-share-pay="${esc(p.id)}" aria-label="Share receipt">${ICONS.share}</button>` : ''}
              </div>
            </div>
          `).join('')}
        </div>`
    }
  `;

  document.getElementById('bd-back-btn')?.addEventListener('click', () => navigate('bills'));
  document.getElementById('bd-edit-btn')?.addEventListener('click', () => openBillDialog({ bill }));
  document.getElementById('bd-del-btn')?.addEventListener('click', () => {
    openConfirm({
      title: 'Delete this bill and its payments?',
      message: 'All recorded receipts attached to this monthly bill will also be removed.',
      confirmText: 'Delete bill',
      danger: true,
      onConfirm: async () => {
        const now = Date.now();
        bill.deletedAt = now;
        bill.updatedAt = now;
        for (const p of state.dataset.payments) {
          if (p.billId === bill.id && !p.deletedAt) {
            p.deletedAt = now;
            p.updatedAt = now;
          }
        }
        showToast('Bill deleted');
        navigate('bills');
        await persistAndSync();
      }
    });
  });

  // Payment discount preview
  const discInput = document.getElementById('rp-discount');
  const amtInput = document.getElementById('rp-amount');
  const fullBtn = document.getElementById('rp-full-btn');
  const afterRow = document.getElementById('rp-after-discount-row');
  const afterVal = document.getElementById('rp-after-discount-val');

  const syncDiscountUI = () => {
    const disc = Number(discInput?.value || 0);
    const adj = outstanding(due, disc);
    if (disc > 0 && afterRow && afterVal) {
      afterRow.classList.remove('hidden');
      afterVal.textContent = inr(adj);
      afterVal.style.color = adj < 0 ? 'var(--green-ink)' : '';
    } else if (afterRow) {
      afterRow.classList.add('hidden');
    }
    if (amtInput) amtInput.placeholder = String(Math.max(0, adj));
    if (fullBtn) fullBtn.textContent = `Full ${inr(adj)}`;
  };
  discInput?.addEventListener('input', syncDiscountUI);
  fullBtn?.addEventListener('click', () => {
    const disc = Number(discInput?.value || 0);
    if (amtInput) amtInput.value = String(outstanding(due, disc));
  });

  document.getElementById('record-payment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const received = Number(amtInput?.value || 0);
    const disc = Number(discInput?.value || 0);
    const paidOn = document.getElementById('rp-date')?.value || todayISO();
    const method = document.getElementById('rp-mode')?.value || 'Cash';
    const note = document.getElementById('rp-note')?.value?.trim() || '';

    if (paidOn > todayISO()) {
      showToast('Payment date cannot be in the future', 'error');
      return;
    }
    if (!Number.isFinite(received) || received <= 0) {
      showToast('Enter a valid amount', 'error');
      return;
    }
    if (!Number.isFinite(disc) || disc < 0 || disc > Math.max(0, due)) {
      showToast('Discount must be between zero and the total due', 'error');
      return;
    }

    const applyPayment = async () => {
      try {
        if (balance.previousDue > 0) {
          recordStayPaymentLocal(state.dataset, {
            bookingId: bill.bookingId,
            amount: received,
            discount: disc,
            paidOn,
            method,
            note,
            actor: activeActor()
          });
          showToast('Payment recorded against the total due');
          render();
          await persistAndSync();
          return;
        }

        const now = Date.now();
        const newDiscount = round2(Number(bill.discount || 0) + disc);
        const calc = calcBill({
          rent: bill.rentAmount,
          prevReading: bill.prevMeter,
          currReading: bill.currMeter,
          unitRate: bill.ratePerUnit,
          maintenance: bill.maintenanceCharge,
          meterCharge: bill.meterCharge,
          discount: newDiscount,
          ...(isFixed ? { fixedElectricity: bill.fixedElectricityAmount } : {})
        });
        const newPaid = round2(Number(bill.amountPaid || 0) + received);
        const newDue = outstanding(calc.total, newPaid);
        const rNo = nextNumericReceiptNo(state.dataset);

        bill.discount = newDiscount;
        bill.totalPayable = calc.total;
        bill.amountPaid = newPaid;
        bill.balanceDue = newDue;
        bill.status = paymentStatus(calc.total, newPaid);
        bill.updatedBy = activeActor();
        bill.updatedAt = now;

        state.dataset.payments.unshift({
          id: genId('pay'),
          receiptNo: rNo,
          billId: bill.id,
          buildingId: bill.buildingId,
          roomId: bill.roomId,
          tenantId: bill.tenantId,
          amountReceived: received,
          paymentDate: paidOn,
          paymentMethod: method,
          notes: note,
          recordedBy: activeActor(),
          balanceAfterPayment: newDue,
          totalPaidAfterPayment: newPaid,
          createdAt: now,
          updatedAt: now,
          deletedAt: ''
        });

        showToast(`Payment recorded · Receipt #${rNo}`);
        render();
        await persistAndSync();
      } catch (err) {
        showToast(err?.message || 'Payment could not be saved', 'error');
      }
    };

    await applyPayment();
  });

  main.querySelectorAll('[data-open-prior]').forEach((btn) => {
    btn.addEventListener('click', () => navigate('bill-detail', { billId: btn.dataset.openPrior }));
  });

  main.querySelectorAll('[data-dl-pay]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = billPayments.find((x) => x.id === btn.dataset.dlPay);
      if (!p) return;
      const canvas = renderReceiptCanvas(p, bill, bldg, rm, cust, state.dataset.settings, cumMap.get(p.id) ?? paid);
      const pdf = canvasToPdfBlob(canvas);
      triggerBlobDownload(pdf, `receipt-${p.receiptNo}.pdf`);
      showToast('Downloaded receipt PDF');
    });
  });

  main.querySelectorAll('[data-share-pay]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const p = billPayments.find((x) => x.id === btn.dataset.sharePay);
      if (!p) return;
      const res = await shareReceiptFileOrText(p, bill, bldg, rm, cust, state.dataset.settings, cumMap.get(p.id) ?? paid);
      if (res === 'copied') showToast('Receipt text copied!', 'info');
    });
  });
}

function openBillDialog({ bill = null, scopedBuildingId = undefined, scopedRoomId = '' } = {}) {
  const { bookings, bills, buildings, rooms, tenants } = getLive();
  const activeList = (scopedBuildingId === undefined ? bookings : buildingRecords(bookings, scopedBuildingId))
    .filter((b) => isPrimaryBilling(b) && (!scopedRoomId || b.roomId === scopedRoomId));

  const today = todayISO();
  const thisMonth = currentMonthKey();
  const lastBillable = () => {
    if (monthEnded(thisMonth, today)) return thisMonth;
    const d = new Date(`${thisMonth}-01T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - 1);
    return d.toISOString().slice(0, 7);
  };
  const billableCap = lastBillable();

  const init = () => ({
    bookingId: bill?.bookingId || '',
    month: bill ? billMonthKey(bill) : billableCap,
    rent: bill ? String(bill.rentAmount) : '',
    prev: bill ? String(bill.prevMeter) : '',
    curr: bill ? String(bill.currMeter) : '',
    rate: bill ? String(bill.ratePerUnit) : '',
    maint: bill ? String(bill.maintenanceCharge) : '',
    meter: bill ? String(bill.meterCharge ?? 0) : '',
    discount: bill ? String(bill.discount ?? 0) : '',
    fixed: bill && bill.fixedElectricityAmount !== null && bill.fixedElectricityAmount !== undefined
      ? String(bill.fixedElectricityAmount)
      : ''
  });

  let f = init();

  const applyBookingPick = (id) => {
    const bk = activeList.find((b) => b.id === id);
    const nextMonth = bk && f.month < String(bk.startDate || '').slice(0, 7) ? String(bk.startDate).slice(0, 7) : f.month;
    const room = bk ? rooms.find((r) => r.id === bk.roomId) : null;
    const bld = bk ? buildings.find((b) => b.id === bk.buildingId) : null;
    const lastForBk = bills.filter((x) => x.bookingId === id).sort((a, b) => billMonthKey(b).localeCompare(billMonthKey(a)))[0];
    const lastForRoom = !lastForBk && bk ? bills.filter((x) => x.roomId === bk.roomId).sort((a, b) => billMonthKey(b).localeCompare(billMonthKey(a)))[0] : null;

    const isFixed = bk?.electricityMode === 'fixed';
    const fixedAmt = bk ? String(bookingElectricity(bk.fixedElectricityAmount, bk, nextMonth)) : '';
    f = {
      ...f,
      bookingId: id,
      month: nextMonth,
      rent: bk && room ? String(bookingRent(room.rent, bk, nextMonth)) : '',
      rate: isFixed ? fixedAmt : String(room?.electricityRate ?? ''),
      maint: String(bld?.defaultMaintenance ?? 0),
      meter: isFixed ? '0' : String(room?.meterCharge ?? 0),
      prev: isFixed ? '0' : String(lastForBk?.currMeter ?? lastForRoom?.currMeter ?? (room?.lastMeterReading ?? '')),
      curr: isFixed ? '1' : '',
      fixed: isFixed ? fixedAmt : ''
    };
  };

  if (!bill && scopedRoomId && activeList[0]) {
    applyBookingPick(activeList[0].id);
  }

  const updateSummaryDOM = () => {
    const isFixed = f.fixed !== '';
    const n = (v) => Number(v || 0);
    const calc = calcBill({
      rent: n(f.rent),
      prevReading: n(f.prev),
      currReading: n(f.curr),
      unitRate: n(f.rate),
      maintenance: n(f.maint),
      meterCharge: n(f.meter),
      discount: n(f.discount),
      ...(isFixed ? { fixedElectricity: n(f.fixed) } : {})
    });
    const [yrStr, moStr] = (f.month || currentMonthKey()).split('-');
    const bal = billBalance(
      { id: bill?.id || '', bookingId: f.bookingId, year: Number(yrStr), month: Number(moStr) - 1, totalPayable: calc.total, amountPaid: bill?.amountPaid || 0 },
      bills
    );
    const box = document.getElementById('bill-dialog-summary');
    if (box) {
      box.innerHTML = `
        ${!isFixed ? `<div class="summary-row"><span>Units consumed</span><span>${calc.units}</span></div>` : ''}
        <div class="summary-row"><span>Electricity charges${isFixed ? ' (fixed)' : ''}</span><span>${esc(inr(calc.electricity))}</span></div>
        ${!isFixed && n(f.meter) > 0 ? `<div class="summary-row"><span>Monthly meter fee</span><span>${esc(inr(n(f.meter)))}</span></div>` : ''}
        ${n(f.discount) > 0 ? `<div class="summary-row"><span>Discount</span><span>− ${esc(inr(n(f.discount)))}</span></div>` : ''}
        <div class="summary-row"><span>This month’s charges</span><span>${esc(inr(calc.total))}</span></div>
        ${bal.previousDue > 0 ? `<div class="summary-row"><span>Previous unpaid dues</span><span>${esc(inr(bal.previousDue))}</span></div>` : ''}
        <div class="summary-row summary-total"><span>Total payable</span><span>${esc(inr(bal.totalPayable))}</span></div>
        ${(!isFixed && f.curr !== '' && n(f.curr) < n(f.prev)) ? `<div style="color:var(--destructive); font-size:12.5px;">Current reading is lower than previous.</div>` : ''}
      `;
    }
  };

  const renderModal = () => {
    const isFixed = f.fixed !== '';
    const selBk = (bill ? bookings : activeList).find((b) => b.id === f.bookingId);
    const joiningMonth = selBk?.startDate ? selBk.startDate.slice(0, 7) : '';
    const firstAllowedMonth = bill && joiningMonth && billMonthKey(bill) < joiningMonth ? billMonthKey(bill) : joiningMonth;
    const maxMonth = bill && billMonthKey(bill) > billableCap ? billMonthKey(bill) : billableCap;
    const noCompletedMonth = !bill && Boolean(joiningMonth) && joiningMonth > billableCap;
    const outsideStay = !bill && Boolean(selBk) && !billWithinBookingPeriod(f.month, selBk.startDate, today);
    const firstMonth = !bill && selBk?.prorateFirstMonth && selBk.startDate?.slice(0, 7) === f.month;
    const pickerList = bill ? bookings : activeList;

    openModal(
      bill ? 'Edit bill' : 'Generate monthly bill',
      `
        <form id="bill-dialog-form" class="stack-md">
          <label class="field">
            <span class="field-label">Tenant / room</span>
            <select class="select" id="bd-booking-sel" required ${bill || scopedRoomId ? 'disabled' : ''}>
              <option value="">${activeList.length ? 'Select occupied room' : 'No active bookings'}</option>
              ${pickerList.map((bk) => {
                const bld = buildings.find((x) => x.id === bk.buildingId);
                const rm = rooms.find((x) => x.id === bk.roomId);
                const cust = tenants.find((x) => x.id === bk.tenantId);
                return `<option value="${esc(bk.id)}" ${bk.id === f.bookingId ? 'selected' : ''}>${esc(bld?.name || '')} · Room ${esc(rm?.roomNumber || '')} · ${esc(cust?.fullName || '')}</option>`;
              }).join('')}
            </select>
          </label>

          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">Bill month</span>
              <input class="input" id="bd-month" type="month" required ${firstAllowedMonth ? `min="${esc(firstAllowedMonth)}"` : ''} max="${esc(maxMonth)}" ${bill?.finalBillThrough ? 'readonly' : ''} value="${esc(f.month)}">
            </label>
            <label class="field">
              <span class="field-label">${firstMonth ? 'First-month rent ₹' : 'Room rent ₹'}</span>
              <input class="input" id="bd-rent" type="number" min="0" step="0.01" required ${firstMonth ? 'readonly' : ''} value="${esc(f.rent)}">
            </label>

            ${isFixed ? `
              <label class="field">
                <span class="field-label">Fixed light bill ₹</span>
                <input class="input" id="bd-fixed" type="number" min="0" step="0.01" required value="${esc(f.fixed)}">
              </label>
            ` : `
              <label class="field">
                <span class="field-label">Previous meter reading</span>
                <input class="input" id="bd-prev" type="number" min="0" step="0.01" required value="${esc(f.prev)}">
              </label>
              <label class="field">
                <span class="field-label">Current meter reading</span>
                <input class="input" id="bd-curr" type="number" min="0" step="0.01" required value="${esc(f.curr)}">
              </label>
              <label class="field">
                <span class="field-label">Rate ₹/unit</span>
                <input class="input" id="bd-rate" type="number" min="0" step="0.01" required value="${esc(f.rate)}">
              </label>
            `}

            <label class="field">
              <span class="field-label">Maintenance ₹</span>
              <input class="input" id="bd-maint" type="number" min="0" step="0.01" required value="${esc(f.maint)}">
            </label>
            ${!isFixed ? `
              <label class="field">
                <span class="field-label">Monthly meter fee ₹</span>
                <input class="input" id="bd-meter" type="number" min="0" step="0.01" required value="${esc(f.meter)}">
              </label>
            ` : ''}
            <label class="field">
              <span class="field-label">Discount ₹</span>
              <input class="input" id="bd-discount" type="number" min="0" step="0.01" value="${esc(f.discount)}" placeholder="0">
            </label>
          </div>

          <div id="bill-dialog-summary" class="summary-box"></div>
          ${noCompletedMonth ? `<p style="margin:0; font-size:13px; color:var(--muted-foreground);">This tenant joined in ${esc(joiningMonth)}. Their first bill can be made when that month ends.</p>` : ''}
          <button type="submit" class="btn btn-primary btn-full" ${noCompletedMonth || outsideStay ? 'disabled' : ''}>${bill ? 'Save bill' : 'Generate bill'}</button>
        </form>
      `
    );

    updateSummaryDOM();

    document.getElementById('bd-booking-sel')?.addEventListener('change', (e) => {
      applyBookingPick(e.target.value);
      renderModal();
    });
    document.getElementById('bd-month')?.addEventListener('change', (e) => {
      f.month = e.target.value;
      if (!bill && selBk) {
        const rm = rooms.find((r) => r.id === selBk.roomId);
        if (rm) f.rent = String(bookingRent(rm.rent, selBk, f.month));
        if (selBk.electricityMode === 'fixed') {
          const fixedAmt = String(bookingElectricity(selBk.fixedElectricityAmount, selBk, f.month));
          f.fixed = fixedAmt;
          f.rate = fixedAmt;
          f.meter = '0';
        }
      }
      renderModal();
    });

    const wireField = (id, key) => {
      document.getElementById(id)?.addEventListener('input', (e) => {
        f[key] = e.target.value;
        if (key === 'fixed') f.rate = e.target.value;
        updateSummaryDOM();
      });
    };
    wireField('bd-rent', 'rent');
    wireField('bd-fixed', 'fixed');
    wireField('bd-prev', 'prev');
    wireField('bd-curr', 'curr');
    wireField('bd-rate', 'rate');
    wireField('bd-maint', 'maint');
    wireField('bd-meter', 'meter');
    wireField('bd-discount', 'discount');

    document.getElementById('bill-dialog-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const n = (v) => Number(v || 0);
      if (f.month > billableCap && (!bill || f.month !== billMonthKey(bill))) {
        showToast("A month's bill can be made only after that month ends. Choose a past month.", 'error');
        return;
      }
      if (!isFixed && f.curr !== '' && n(f.curr) < n(f.prev)) {
        showToast("Current reading can't be less than previous reading", 'error');
        return;
      }
      const bk = (bill ? bookings : activeList).find((b) => b.id === f.bookingId);
      if (!bk || (!bill && !isPrimaryBilling(bk))) {
        showToast('Select an occupied room eligible for billing', 'error');
        return;
      }

      const [yrStr, moStr] = f.month.split('-');
      const yearNum = Number(yrStr);
      const monthZero = Number(moStr) - 1;
      const unchangedPeriod = bill && bill.bookingId === bk.id && billMonthKey(bill) === f.month;
      if (!unchangedPeriod && !billWithinBookingPeriod(f.month, bk.startDate, today)) {
        showToast('Bills cannot be made for months before the tenant joined the room.', 'error');
        return;
      }
      if (bill?.finalBillThrough && f.month !== billMonthKey(bill)) {
        showToast('The final bill month must stay linked to the departure date.', 'error');
        return;
      }
      if (!bill && bills.some((x) => x.bookingId === f.bookingId && x.year === yearNum && x.month === monthZero)) {
        showToast('A bill for this month already exists', 'error');
        return;
      }

      const calc = calcBill({
        rent: n(f.rent),
        prevReading: isFixed ? 0 : n(f.prev),
        currReading: isFixed ? 1 : n(f.curr),
        unitRate: isFixed ? n(f.fixed) : n(f.rate),
        maintenance: n(f.maint),
        meterCharge: isFixed ? 0 : n(f.meter),
        discount: n(f.discount),
        ...(isFixed ? { fixedElectricity: n(f.fixed) } : {})
      });

      const now = Date.now();
      const payload = {
        bookingId: f.bookingId,
        buildingId: bk.buildingId,
        roomId: bk.roomId,
        tenantId: bk.tenantId,
        month: monthZero,
        year: yearNum,
        rentAmount: n(f.rent),
        prevMeter: isFixed ? 0 : n(f.prev),
        currMeter: isFixed ? 1 : n(f.curr),
        unitsConsumed: calc.units,
        ratePerUnit: isFixed ? n(f.fixed) : n(f.rate),
        elecCharge: calc.electricity,
        fixedElectricityAmount: isFixed ? n(f.fixed) : null,
        maintenanceCharge: n(f.maint),
        meterCharge: isFixed ? 0 : n(f.meter),
        discount: n(f.discount),
        totalPayable: calc.total
      };

      if (bill) {
        Object.assign(bill, payload, {
          balanceDue: outstanding(calc.total, bill.amountPaid),
          status: paymentStatus(calc.total, bill.amountPaid),
          updatedBy: activeActor(),
          updatedAt: now
        });
      } else {
        state.dataset.bills.unshift({
          id: genId('bil'),
          ...payload,
          amountPaid: 0,
          balanceDue: calc.total,
          status: 'Unpaid',
          finalBillThrough: '',
          createdBy: activeActor(),
          updatedBy: activeActor(),
          createdAt: now,
          updatedAt: now,
          deletedAt: ''
        });
      }

      closeModal();
      showToast(bill ? 'Bill updated' : 'Bill generated');
      render();
      await persistAndSync();
    });
  };

  renderModal();
}

// ==========================================================================
// 6. PERSONAL GMAIL DRIVE BACKUP & 3-USER TEAM SYNC MODAL
// ==========================================================================

function openAccountSyncModal() {
  const settings = state.dataset.settings;
  const users = settings.users || DEFAULT_USERS;
  const gUser = getStoredGoogleUser();
  const isLinked = Boolean(getStoredToken() && gUser);
  const clientId = getClientId();
  const sheetId = getSpreadsheetId();
  const redirectUri = getRedirectUri();
  const originUri = window.location.origin;

  openModal(
    'Personal Gmail Backup & Team (3 Users)',
    `
      <div class="stack-md">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px; border-radius:10px; background:var(--muted);">
          <div style="min-width:0;">
            <div style="font-weight:600;">${isLinked ? esc(gUser.email) : 'Personal Gmail Not Linked'}</div>
            <div style="font-size:12px; color:var(--muted-foreground);">
              ${isLinked ? esc(state.syncMsg) : 'Saved on this phone until you link Personal Gmail Drive'}
            </div>
          </div>
          ${statusBadgeHtml(isLinked ? 'Linked' : 'Local')}
        </div>

        <div style="padding:12px; border-radius:10px; background:var(--secondary); font-size:13px; color:var(--secondary-foreground);">
          <b>100% Free with Personal @gmail.com</b> — Backed up inside your Google Drive (<i>RentBook Data / RentBook Database</i>), never inside Gmail messages.
        </div>

        ${isLinked
          ? `<div class="form-grid-2">
              <button type="button" id="sync-now-btn" class="btn btn-primary btn-sm">Sync Now</button>
              <button type="button" id="restore-btn" class="btn btn-outline btn-sm">Restore Drive</button>
              <button type="button" id="open-sheet-btn" class="btn btn-outline btn-sm" ${sheetId ? '' : 'disabled'}>Open Sheet</button>
              <button type="button" id="unlink-btn" class="btn btn-ghost btn-sm" style="color:var(--destructive);">Unlink</button>
            </div>`
          : `<button type="button" id="google-signin-btn" class="btn btn-primary btn-full">Sign in with Personal Gmail</button>`
        }

        <div class="card card-pad stack-sm">
          <div style="font-weight:600; font-size:14px;">3 Users on This Account</div>
          ${users.map((u) => `
            <button type="button" class="btn-action-row" data-switch-user="${esc(u.id)}" style="${settings.activeUserSlotId === u.id ? 'border-color:var(--primary); background:var(--secondary);' : ''}">
              <span style="flex:1;"><b>${esc(u.name)}</b> <span style="font-size:12px; color:var(--muted-foreground);">· ${esc(u.role)}</span></span>
              ${settings.activeUserSlotId === u.id ? statusBadgeHtml('Active') : ''}
            </button>
          `).join('')}
        </div>

        ${isLinked ? `
          <form id="invite-form" class="card card-pad stack-sm">
            <div style="font-weight:600; font-size:14px;">Invite User 2 / User 3 (Share Drive Sheet)</div>
            <div style="display:flex; gap:8px;">
              <input class="input" id="invite-email" type="email" placeholder="partner@gmail.com" style="flex:1;">
              <button type="submit" class="btn btn-primary btn-sm">Invite</button>
            </div>
            <button type="button" id="copy-invite-link" class="btn btn-outline btn-sm">Copy Team Join Link</button>
          </form>
        ` : ''}

        <details class="card card-pad">
          <summary style="font-weight:600; font-size:13.5px; cursor:pointer; color:var(--primary);">1-Time Free Gmail App Key Setup</summary>
          <div class="stack-sm" style="margin-top:10px; font-size:12.5px; color:var(--muted-foreground);">
            <label class="field">
              <span class="field-label">Public OAuth Client ID (NOT a password)</span>
              <div style="display:flex; gap:6px;">
                <input class="input" id="oauth-client-id" value="${esc(clientId)}" placeholder="xxxx-yyyy.apps.googleusercontent.com" style="flex:1;">
                <button type="button" id="save-cid-btn" class="btn btn-outline btn-sm">Save</button>
              </div>
            </label>
            <div>Origin: <code>${esc(originUri)}</code> · Redirect: <code>${esc(redirectUri)}</code></div>
            <label class="field">
              <span class="field-label">Joining Partner's Sheet? Paste Link or ID</span>
              <div style="display:flex; gap:6px;">
                <input class="input" id="join-sheet-id" value="${esc(sheetId)}" placeholder="Spreadsheet ID or URL" style="flex:1;">
                <button type="button" id="save-sid-btn" class="btn btn-outline btn-sm">Save</button>
              </div>
            </label>
          </div>
        </details>

        <div class="form-grid-2">
          <button type="button" id="export-json-btn" class="btn btn-outline btn-sm">Export JSON</button>
          <button type="button" id="import-json-btn" class="btn btn-outline btn-sm">Import JSON</button>
          <button type="button" id="load-sample-btn" class="btn btn-outline btn-sm">Load Lovable Data</button>
          <button type="button" id="clear-data-btn" class="btn btn-ghost btn-sm" style="color:var(--destructive);">Clear Local Data</button>
        </div>
        <input id="import-file-input" type="file" accept="application/json" class="hidden">
      </div>
    `
  );

  document.getElementById('save-cid-btn')?.addEventListener('click', () => {
    setClientId(document.getElementById('oauth-client-id')?.value || '');
    showToast('Saved Gmail OAuth Client ID');
  });
  document.getElementById('save-sid-btn')?.addEventListener('click', () => {
    setSpreadsheetId(extractSpreadsheetId(document.getElementById('join-sheet-id')?.value || ''));
    showToast('Saved shared Spreadsheet ID');
  });
  document.getElementById('google-signin-btn')?.addEventListener('click', async () => {
    const inputCid = document.getElementById('oauth-client-id')?.value?.trim();
    if (inputCid) setClientId(inputCid);
    try {
      const res = await signInWithGoogle({ forceConsent: true });
      if (!res?.redirected) {
        closeModal();
        await runGoogleSync({ mode: 'merge', silent: false });
      }
    } catch (err) {
      showToast(err.message || 'Sign-in failed', 'error');
    }
  });
  document.getElementById('sync-now-btn')?.addEventListener('click', async () => {
    await runGoogleSync({ mode: 'merge', silent: false });
    openAccountSyncModal();
  });
  document.getElementById('restore-btn')?.addEventListener('click', async () => {
    await runGoogleSync({ mode: 'restore', silent: false });
    openAccountSyncModal();
  });
  document.getElementById('open-sheet-btn')?.addEventListener('click', () => {
    if (sheetId) window.open(`https://docs.google.com/spreadsheets/d/${sheetId}`, '_blank', 'noreferrer');
  });
  document.getElementById('unlink-btn')?.addEventListener('click', async () => {
    await clearGoogleSession({ disconnectSheet: false });
    state.syncStatus = 'local';
    state.syncMsg = 'Unlinked';
    showToast('Unlinked Personal Gmail');
    openAccountSyncModal();
  });
  document.querySelectorAll('[data-switch-user]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.dataset.settings.activeUserSlotId = btn.dataset.switchUser;
      state.dataset.settings.updatedAt = Date.now();
      await persistAndSync();
      openAccountSyncModal();
    });
  });
  document.getElementById('invite-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { inviteUrl } = await shareSpreadsheetWithTeammate(document.getElementById('invite-email')?.value || '');
      copyToClipboard(inviteUrl);
      showToast('Shared Sheet & copied join link!');
    } catch (err) {
      showToast(err.message || 'Could not share', 'error');
    }
  });
  document.getElementById('copy-invite-link')?.addEventListener('click', () => {
    copyToClipboard(buildTeamInviteUrl());
    showToast('Team join link copied!');
  });
  document.getElementById('export-json-btn')?.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.dataset, null, 2)], { type: 'application/json' });
    triggerBlobDownload(blob, `rentbook-backup-${todayISO()}.json`);
  });
  document.getElementById('import-json-btn')?.addEventListener('click', () => {
    document.getElementById('import-file-input')?.click();
  });
  document.getElementById('import-file-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = normalizeDataset(JSON.parse(await file.text()));
      state.dataset = await saveLocalDataset(parsed);
      closeModal();
      showToast('Imported JSON backup');
      render();
    } catch {
      showToast('Invalid JSON backup file', 'error');
    }
  });
  document.getElementById('load-sample-btn')?.addEventListener('click', async () => {
    state.dataset = createSampleDataset();
    localStorage.setItem(SeedKey, '1');
    localStorage.setItem(LovableSeedKey, '1');
    closeModal();
    showToast('Loaded Yadav Palace data from Lovable');
    render();
    await persistAndSync();
  });
  document.getElementById('clear-data-btn')?.addEventListener('click', () => {
    openConfirm({
      title: 'Clear all local records?',
      message: 'This clears buildings, rooms, tenants, bookings, bills, and payments on this phone.',
      confirmText: 'Clear data',
      danger: true,
      onConfirm: async () => {
        state.dataset = emptyDataset();
        localStorage.setItem(SeedKey, '1');
        localStorage.setItem(LovableSeedKey, '1');
        closeModal();
        showToast('Local data cleared');
        navigate('buildings');
        await persistAndSync();
      }
    });
  });
}

bootstrap();
