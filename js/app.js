/* ==========================================================================
   RentBook — Main iOS Application Controller & Views
   ========================================================================== */

import {
  MONTHS,
  ROOM_TYPES,
  PAYMENT_MODES,
  DEFAULT_USERS,
  emptyDataset,
  loadLocalDataset,
  saveLocalDataset,
  genId,
  liveRows,
  recalculateRoomStatus,
  createSampleDataset
} from './db.js';

import {
  getClientId,
  setClientId,
  getSpreadsheetId,
  setSpreadsheetId,
  extractSpreadsheetId,
  buildTeamInviteUrl,
  consumeInviteQueryParams,
  getStoredToken,
  getStoredGoogleUser,
  isIosStandalone,
  getRedirectUri,
  checkOAuthRedirectAndBridge,
  signInWithGoogle,
  clearGoogleSession,
  syncWithGoogle,
  shareSpreadsheetWithTeammate
} from './google-sync.js';

import {
  formatINR,
  formatDate,
  buildReceiptText,
  renderReceiptCanvas,
  canvasToPdfBlob,
  triggerBlobDownload,
  copyToClipboard,
  shareReceiptFileOrText
} from './receipts.js';

import {
  esc,
  todayISO,
  currentMonthKey,
  getInitials,
  compressImageFile,
  showToast,
  openModal,
  closeModal,
  openConfirm,
  ICONS
} from './ui.js';

// ==========================================================================
// Application State
// ==========================================================================
const state = {
  dataset: emptyDataset(),
  route: 'home', // home | buildings | building-detail | tenants | bookings | bills | bill-detail
  selectedBuildingId: null,
  selectedBillId: null,

  // View Filters
  homeBuildingFilter: 'ALL',
  meterMonthKey: currentMonthKey(),
  roomSearch: '',
  roomStatusFilter: 'ALL',
  tenantSearch: '',
  tenantBuildingFilter: 'ALL',
  bookingSubTab: 'Current', // Current | Past
  bookingBuildingFilter: 'ALL',
  billBuildingFilter: 'ALL',
  billMonthFilter: 'ALL',
  billStatusFilter: 'ALL',

  // Google Sync UI Status
  syncStatus: 'local', // local | syncing | synced | error | needs-auth
  syncMessage: 'Saved on iPhone',
  lastSyncedAt: 0,
  accountModalTab: 'cloud' // cloud | users | iphone
};

let syncDebounceTimer = null;
let syncInFlight = false;

// ==========================================================================
// Core Data Helpers & Persistence
// ==========================================================================

function getActiveUser() {
  const users = state.dataset.settings?.users || DEFAULT_USERS;
  const activeId = state.dataset.settings?.activeUserSlotId || 'u1';
  return users.find((u) => u.id === activeId) || users[0] || DEFAULT_USERS[0];
}

function getActorLabel() {
  const gUser = getStoredGoogleUser();
  const slot = getActiveUser();
  if (gUser?.name && slot) {
    return `${slot.name} (${gUser.name.split(' ')[0]})`;
  }
  return slot?.name || 'Owner';
}

const getBuildings = () => liveRows(state.dataset.buildings).sort((a, b) => a.name.localeCompare(b.name));
const getRooms = () => liveRows(state.dataset.rooms);
const getTenants = () => liveRows(state.dataset.tenants).sort((a, b) => a.fullName.localeCompare(b.fullName));
const getBookings = () => liveRows(state.dataset.bookings);
const getMeterReadings = () => liveRows(state.dataset.meterReadings);
const getBills = () => liveRows(state.dataset.bills);
const getPayments = () => liveRows(state.dataset.payments);

const findBuilding = (id) => getBuildings().find((b) => b.id === id);
const findRoom = (id) => getRooms().find((r) => r.id === id);
const findTenant = (id) => getTenants().find((t) => t.id === id);
const findBooking = (id) => getBookings().find((bk) => bk.id === id);
const findBill = (id) => getBills().find((b) => b.id === id);
const findPayment = (id) => getPayments().find((p) => p.id === id);

function getActiveBookingsForRoom(roomId) {
  return getBookings().filter((bk) => bk.roomId === roomId && bk.status === 'Active');
}

function getActiveBookingsForTenant(tenantId) {
  return getBookings().filter((bk) => bk.tenantId === tenantId && bk.status === 'Active');
}

function defaultCapacityForType(type) {
  if (type === 'Double') return 2;
  if (type === 'Triple') return 3;
  if (type === 'PG Bed') return 4;
  return 1;
}

async function commitDataset({ skipSync = false } = {}) {
  state.dataset = await saveLocalDataset(state.dataset);
  renderAll();
  if (!skipSync && getStoredToken()) {
    scheduleCloudSync();
  }
}

function scheduleCloudSync() {
  clearTimeout(syncDebounceTimer);
  syncDebounceTimer = setTimeout(() => {
    runCloudSync({ mode: 'merge', silent: true });
  }, 1100);
}

async function runCloudSync({ mode = 'merge', silent = false } = {}) {
  if (syncInFlight) return;
  if (!getStoredToken()) {
    state.syncStatus = getClientId() ? 'needs-auth' : 'local';
    state.syncMessage = getClientId() ? 'Sign in to Google to sync' : 'Saved on iPhone';
    renderHeader();
    return;
  }

  syncInFlight = true;
  state.syncStatus = 'syncing';
  state.syncMessage = mode === 'restore' ? 'Restoring from Gmail Drive…' : 'Backing up to your Gmail Drive…';
  renderHeader();

  try {
    const res = await syncWithGoogle(state.dataset, { mode });
    state.dataset = await saveLocalDataset(res.dataset);
    state.syncStatus = 'synced';
    state.lastSyncedAt = Date.now();
    state.syncMessage = 'Backed up to Personal Gmail Drive';
    if (!silent) {
      if (res.recoveredExisting || mode === 'restore') {
        showToast('All data restored from your Personal Gmail Drive!');
      } else if (res.createdNew) {
        showToast('Created RentBook Database in your Gmail Drive!');
      } else {
        showToast('Backed up to your Personal Gmail Drive');
      }
    }
    renderAll();
  } catch (err) {
    console.error('Google sync error:', err);
    if (err.code === 'AUTH_EXPIRED') {
      state.syncStatus = 'needs-auth';
      state.syncMessage = 'Google session expired';
    } else {
      state.syncStatus = 'error';
      state.syncMessage = err.message || 'Sync error';
    }
    renderHeader();
    if (!silent) showToast(err.message || 'Sync failed', 'error');
  } finally {
    syncInFlight = false;
  }
}

// ==========================================================================
// CRUD Operations
// ==========================================================================

async function saveBuilding(data, editId = null) {
  const now = Date.now();
  const payload = {
    name: data.name.trim(),
    address: (data.address || '').trim(),
    defaultElecRate: Number(data.defaultElecRate) || 8,
    defaultMaintenance: Number(data.defaultMaintenance) || 0,
    updatedAt: now
  };
  if (editId) {
    const existing = state.dataset.buildings.find((b) => b.id === editId);
    if (existing) Object.assign(existing, payload);
    showToast('Building updated');
  } else {
    const bId = genId('bld');
    state.dataset.buildings.push({
      id: bId,
      ...payload,
      createdBy: getActorLabel(),
      createdAt: now,
      deletedAt: ''
    });
    showToast('Building added');
  }
  closeModal();
  await commitDataset();
}

function deleteBuilding(buildingId) {
  const b = findBuilding(buildingId);
  if (!b) return;
  const bRooms = getRooms().filter((r) => r.buildingId === buildingId);
  const occupiedCount = bRooms.filter((r) => r.status === 'Occupied').length;
  if (occupiedCount > 0) {
    showToast(`End stay in ${occupiedCount} occupied room(s) before deleting.`, 'error');
    return;
  }
  openConfirm({
    title: `Delete "${b.name}"?`,
    message: `Removes this building and its ${bRooms.length} room(s). Past bills and receipts remain safely archived.`,
    confirmText: 'Delete',
    danger: true,
    onConfirm: async () => {
      const now = Date.now();
      for (const r of bRooms) {
        r.deletedAt = now;
        r.updatedAt = now;
      }
      b.deletedAt = now;
      b.updatedAt = now;
      if (state.selectedBuildingId === buildingId) {
        state.selectedBuildingId = null;
        state.route = 'buildings';
      }
      for (const t of getTenants()) {
        if (t.buildingId === buildingId) {
          t.buildingId = '';
          t.updatedAt = now;
        }
      }
      if (state.homeBuildingFilter === buildingId) state.homeBuildingFilter = 'ALL';
      if (state.tenantBuildingFilter === buildingId) state.tenantBuildingFilter = 'ALL';
      showToast('Building deleted');
      await commitDataset();
    }
  });
}

async function saveRoom(data, editId = null) {
  const now = Date.now();
  const type = data.type || 'Single';
  const capacity = Math.max(1, Number(data.capacity) || defaultCapacityForType(type));
  const payload = {
    buildingId: data.buildingId,
    roomNumber: String(data.roomNumber || '').trim(),
    rent: Number(data.rent) || 0,
    type,
    capacity,
    status: data.status || 'Available',
    updatedAt: now
  };
  if (editId) {
    const existing = state.dataset.rooms.find((r) => r.id === editId);
    if (existing) {
      Object.assign(existing, payload);
      if (getActiveBookingsForRoom(editId).length > 0) {
        existing.status = 'Occupied';
      }
    }
    showToast(`Room ${payload.roomNumber} updated`);
  } else {
    state.dataset.rooms.push({
      id: genId('rm'),
      ...payload,
      lastMeterReading: Number(data.lastMeterReading) || 0,
      createdAt: now,
      deletedAt: ''
    });
    showToast(`Room ${payload.roomNumber} added`);
  }
  closeModal();
  await commitDataset();
}

function deleteRoom(roomId) {
  const r = findRoom(roomId);
  if (!r) return;
  if (r.status === 'Occupied' || getActiveBookingsForRoom(roomId).length > 0) {
    showToast('Vacate active tenant(s) before deleting this room.', 'error');
    return;
  }
  openConfirm({
    title: `Delete Room ${r.roomNumber}?`,
    message: 'This room will be removed. Historical bills and receipts stay archived.',
    confirmText: 'Delete',
    danger: true,
    onConfirm: async () => {
      const now = Date.now();
      r.deletedAt = now;
      r.updatedAt = now;
      showToast('Room deleted');
      await commitDataset();
    }
  });
}

async function saveTenant(data, editId = null) {
  const now = Date.now();
  const payload = {
    buildingId: (data.buildingId || '').trim(),
    fullName: data.fullName.trim(),
    contactNumber: (data.contactNumber || '').trim(),
    aadhaarNumber: (data.aadhaarNumber || '').trim(),
    photoDataUrl: data.photoDataUrl || '',
    aadhaarImgDataUrl: data.aadhaarImgDataUrl || '',
    updatedAt: now
  };
  if (editId) {
    const existing = state.dataset.tenants.find((t) => t.id === editId);
    if (existing) Object.assign(existing, payload);
    showToast('Tenant updated');
  } else {
    state.dataset.tenants.push({
      id: genId('ten'),
      ...payload,
      createdBy: getActorLabel(),
      createdAt: now,
      deletedAt: ''
    });
    showToast('Tenant added');
  }
  closeModal();
  await commitDataset();
}

function deleteTenant(tenantId) {
  const t = findTenant(tenantId);
  if (!t) return;
  if (getActiveBookingsForTenant(tenantId).length > 0) {
    showToast('End this tenant’s active room stay before deleting.', 'error');
    return;
  }
  openConfirm({
    title: `Delete ${t.fullName}?`,
    message: 'Removes this customer from directory. Past bills and receipts remain archived.',
    confirmText: 'Delete',
    danger: true,
    onConfirm: async () => {
      const now = Date.now();
      t.deletedAt = now;
      t.updatedAt = now;
      closeModal();
      showToast('Tenant deleted');
      await commitDataset();
    }
  });
}

async function saveBooking(data, editId = null) {
  const now = Date.now();
  if (editId) {
    const existing = state.dataset.bookings.find((bk) => bk.id === editId);
    if (existing) {
      existing.startDate = data.startDate;
      existing.advanceDeposit = Number(data.advanceDeposit) || 0;
      existing.refName = (data.refName || '').trim();
      existing.refContact = (data.refContact || '').trim();
      existing.notes = (data.notes || '').trim();
      existing.updatedAt = now;
    }
    showToast('Booking updated');
    closeModal();
    await commitDataset();
    return;
  }

  const room = findRoom(data.roomId);
  if (!room) {
    showToast('Please select a room.', 'error');
    return;
  }
  const activeInRoom = getActiveBookingsForRoom(room.id);
  const cap = Math.max(1, Number(room.capacity) || 1);
  if (activeInRoom.length >= cap && room.status === 'Occupied' && cap === 1) {
    showToast('This room is already occupied.', 'error');
    return;
  }

  state.dataset.bookings.push({
    id: genId('bk'),
    buildingId: data.buildingId,
    roomId: data.roomId,
    tenantId: data.tenantId,
    startDate: data.startDate || todayISO(),
    advanceDeposit: Number(data.advanceDeposit) || 0,
    refName: (data.refName || '').trim(),
    refContact: (data.refContact || '').trim(),
    notes: (data.notes || '').trim(),
    status: 'Active',
    moveOutDate: '',
    vacateNotes: '',
    createdBy: getActorLabel(),
    vacatedBy: '',
    createdAt: now,
    updatedAt: now,
    deletedAt: ''
  });

  const bookedTenant = state.dataset.tenants.find((t) => t.id === data.tenantId && !t.deletedAt);
  if (bookedTenant && data.buildingId) {
    bookedTenant.buildingId = data.buildingId;
    bookedTenant.updatedAt = now;
  }

  recalculateRoomStatus(state.dataset, data.roomId);
  showToast(`Room ${room.roomNumber} booked & marked Occupied`);
  closeModal();
  await commitDataset();
}

async function vacateBooking(bookingId, moveOutDate, vacateNotes) {
  const bk = state.dataset.bookings.find((b) => b.id === bookingId && !b.deletedAt);
  if (!bk) return;
  const now = Date.now();
  bk.status = 'Vacated';
  bk.moveOutDate = moveOutDate || todayISO();
  bk.vacateNotes = (vacateNotes || '').trim();
  bk.vacatedBy = getActorLabel();
  bk.updatedAt = now;

  recalculateRoomStatus(state.dataset, bk.roomId);
  showToast('Stay ended & saved in Past Tenants');
  closeModal();
  await commitDataset();
}

async function saveMeterReading(roomId, monthKey, currReadingVal) {
  const room = findRoom(roomId);
  if (!room) return;
  const curr = Number(currReadingVal);
  if (!Number.isFinite(curr) || curr < 0) {
    showToast('Enter a valid meter reading.', 'error');
    return;
  }
  const now = Date.now();
  const existing = getMeterReadings().find((m) => m.roomId === roomId && m.monthKey === monthKey);
  const prev = existing ? Number(existing.prevReading) : (Number(room.lastMeterReading) || 0);
  if (curr < prev) {
    showToast(`Reading cannot be below previous reading (${prev}).`, 'error');
    return;
  }
  const unitsUsed = Number((curr - prev).toFixed(2));
  if (existing) {
    existing.currReading = curr;
    existing.unitsUsed = unitsUsed;
    existing.savedBy = getActorLabel();
    existing.updatedAt = now;
  } else {
    state.dataset.meterReadings.push({
      id: genId('mr'),
      buildingId: room.buildingId,
      roomId: room.id,
      monthKey,
      prevReading: prev,
      currReading: curr,
      unitsUsed,
      savedBy: getActorLabel(),
      createdAt: now,
      updatedAt: now,
      deletedAt: ''
    });
  }
  room.lastMeterReading = curr;
  room.updatedAt = now;
  showToast(`Saved ${unitsUsed} units for Room ${room.roomNumber}`);
  await commitDataset();
}

async function saveBill(data, editId = null) {
  const prevMeter = Number(data.prevMeter) || 0;
  const currMeter = Number(data.currMeter) || 0;
  if (currMeter < prevMeter) {
    showToast('Current meter reading cannot be less than previous reading.', 'error');
    return;
  }

  const now = Date.now();
  const unitsConsumed = Number((currMeter - prevMeter).toFixed(2));
  const ratePerUnit = Number(data.ratePerUnit) || 0;
  const rentAmount = Number(data.rentAmount) || 0;
  const elecCharge = Number(data.elecCharge) || 0;
  const maintenanceCharge = Number(data.maintenanceCharge) || 0;
  const totalPayable = Number((rentAmount + elecCharge + maintenanceCharge).toFixed(2));

  if (editId) {
    const existing = state.dataset.bills.find((b) => b.id === editId);
    if (!existing) return;
    const paid = Number(existing.amountPaid) || 0;
    const balanceDue = Math.max(0, Number((totalPayable - paid).toFixed(2)));
    const status = balanceDue <= 0 ? 'Paid' : (paid > 0 ? 'Partial' : 'Unpaid');

    Object.assign(existing, {
      month: Number(data.month),
      year: Number(data.year),
      rentAmount,
      prevMeter,
      currMeter,
      unitsConsumed,
      ratePerUnit,
      elecCharge,
      maintenanceCharge,
      totalPayable,
      balanceDue,
      status,
      updatedBy: getActorLabel(),
      updatedAt: now
    });

    const room = state.dataset.rooms.find((r) => r.id === existing.roomId);
    if (room && currMeter > (Number(room.lastMeterReading) || 0)) {
      room.lastMeterReading = currMeter;
      room.updatedAt = now;
    }
    showToast('Bill updated');
  } else {
    const newBillId = genId('bil');
    state.dataset.bills.push({
      id: newBillId,
      buildingId: data.buildingId,
      roomId: data.roomId,
      bookingId: data.bookingId || '',
      tenantId: data.tenantId,
      month: Number(data.month),
      year: Number(data.year),
      rentAmount,
      prevMeter,
      currMeter,
      unitsConsumed,
      ratePerUnit,
      elecCharge,
      maintenanceCharge,
      totalPayable,
      amountPaid: 0,
      balanceDue: totalPayable,
      status: totalPayable <= 0 ? 'Paid' : 'Unpaid',
      createdBy: getActorLabel(),
      updatedBy: getActorLabel(),
      createdAt: now,
      updatedAt: now,
      deletedAt: ''
    });

    const room = state.dataset.rooms.find((r) => r.id === data.roomId);
    if (room) {
      room.lastMeterReading = currMeter;
      room.updatedAt = now;
    }
    state.selectedBillId = newBillId;
    state.route = 'bill-detail';
    showToast('Monthly bill generated');
  }

  closeModal();
  await commitDataset();
}

function deleteBill(billId) {
  const bill = findBill(billId);
  if (!bill) return;
  const linked = getPayments().filter((p) => p.billId === billId);
  if (linked.length > 0) {
    showToast('Delete linked payments before deleting this bill.', 'error');
    return;
  }
  openConfirm({
    title: 'Delete Bill?',
    message: 'This monthly bill will be permanently removed.',
    confirmText: 'Delete',
    danger: true,
    onConfirm: async () => {
      const now = Date.now();
      bill.deletedAt = now;
      bill.updatedAt = now;
      if (state.selectedBillId === billId) {
        state.selectedBillId = null;
        state.route = 'bills';
      }
      showToast('Bill deleted');
      await commitDataset();
    }
  });
}

async function recordPayment(billId, data) {
  const bill = state.dataset.bills.find((b) => b.id === billId && !b.deletedAt);
  if (!bill) return;
  const amt = Number(data.amountReceived) || 0;
  if (amt <= 0) {
    showToast('Enter an amount greater than ₹0.', 'error');
    return;
  }

  const now = Date.now();
  const prefix = state.dataset.settings?.receiptPrefix || 'RB';
  const seq = Number(state.dataset.settings?.nextReceiptSeq || 1001);
  const receiptNo = `${prefix}-${seq}`;
  state.dataset.settings.nextReceiptSeq = seq + 1;
  state.dataset.settings.updatedAt = now;

  const prevPaid = Number(bill.amountPaid) || 0;
  const newPaid = Number((prevPaid + amt).toFixed(2));
  const newDue = Math.max(0, Number((bill.totalPayable - newPaid).toFixed(2)));
  const newStatus = newDue <= 0 ? 'Paid' : (newPaid > 0 ? 'Partial' : 'Unpaid');

  const payment = {
    id: genId('pay'),
    receiptNo,
    billId: bill.id,
    buildingId: bill.buildingId,
    roomId: bill.roomId,
    tenantId: bill.tenantId,
    amountReceived: amt,
    paymentDate: data.paymentDate || todayISO(),
    paymentMethod: data.paymentMethod || 'UPI',
    notes: (data.notes || '').trim(),
    recordedBy: getActorLabel(),
    balanceAfterPayment: newDue,
    totalPaidAfterPayment: newPaid,
    createdAt: now,
    updatedAt: now,
    deletedAt: ''
  };

  state.dataset.payments.push(payment);
  bill.amountPaid = newPaid;
  bill.balanceDue = newDue;
  bill.status = newStatus;
  bill.updatedBy = getActorLabel();
  bill.updatedAt = now;

  showToast(`Recorded ${formatINR(amt)} • ${receiptNo}`);
  await commitDataset();
  openReceiptModal(payment.id);
}

function deletePayment(paymentId) {
  const p = findPayment(paymentId);
  if (!p) return;
  openConfirm({
    title: `Delete ${p.receiptNo}?`,
    message: `Removes payment of ${formatINR(p.amountReceived)} and recalculates remaining dues.`,
    confirmText: 'Delete',
    danger: true,
    onConfirm: async () => {
      const now = Date.now();
      p.deletedAt = now;
      p.updatedAt = now;
      const bill = state.dataset.bills.find((b) => b.id === p.billId && !b.deletedAt);
      if (bill) {
        const remaining = getPayments().filter((x) => x.billId === bill.id);
        const newPaid = remaining.reduce((s, x) => s + (Number(x.amountReceived) || 0), 0);
        const newDue = Math.max(0, Number((bill.totalPayable - newPaid).toFixed(2)));
        bill.amountPaid = Number(newPaid.toFixed(2));
        bill.balanceDue = newDue;
        bill.status = newDue <= 0 ? 'Paid' : (newPaid > 0 ? 'Partial' : 'Unpaid');
        bill.updatedAt = now;
      }
      showToast('Payment deleted & dues updated');
      await commitDataset();
    }
  });
}

// ==========================================================================
// Rendering Shell
// ==========================================================================

function activeTabKey() {
  if (state.route === 'building-detail') return 'buildings';
  if (state.route === 'bill-detail') return 'bills';
  return state.route;
}

function renderHeader() {
  const activeKey = activeTabKey();
  document.querySelectorAll('[data-nav]').forEach((el) => {
    el.classList.toggle('is-active', el.dataset.nav === activeKey);
  });

  const user = getActiveUser();
  const gUser = getStoredGoogleUser();
  const avatarEl = document.getElementById('hdr-avatar');
  const labelEl = document.getElementById('hdr-user-label');
  const dotEl = document.getElementById('hdr-sync-dot');

  if (avatarEl) {
    if (gUser?.picture) {
      avatarEl.innerHTML = `<img src="${esc(gUser.picture)}" alt="">`;
    } else {
      avatarEl.textContent = getInitials(user.name);
      avatarEl.style.background = `${user.color || '#007AFF'}1F`;
      avatarEl.style.color = user.color || '#007AFF';
    }
  }
  if (labelEl) {
    labelEl.textContent = gUser?.name ? gUser.name.split(' ')[0] : user.name.split(' ')[0];
  }
  if (dotEl) {
    dotEl.className = `sync-dot is-${state.syncStatus}`;
    dotEl.title = state.syncMessage;
  }
}

function renderAll() {
  renderHeader();
  renderMain();
}

function renderMain() {
  const main = document.getElementById('app-main');
  if (!main) return;

  switch (state.route) {
    case 'home': renderHome(main); break;
    case 'buildings': renderBuildings(main); break;
    case 'building-detail': renderBuildingDetail(main); break;
    case 'tenants': renderTenants(main); break;
    case 'bookings': renderBookings(main); break;
    case 'bills': renderBills(main); break;
    case 'bill-detail': renderBillDetail(main); break;
    default: renderHome(main);
  }
}

function navigateTo(route, extra = {}) {
  Object.assign(state, extra, { route });
  window.scrollTo({ top: 0, behavior: 'smooth' });
  renderAll();
}

// ==========================================================================
// 1. HOME / DASHBOARD
// ==========================================================================

function renderHome(container) {
  const buildings = getBuildings();
  const scopeId = state.homeBuildingFilter;
  const scopedBuildings = scopeId === 'ALL' ? buildings : buildings.filter((b) => b.id === scopeId);
  const scopedRooms = getRooms().filter((r) => scopeId === 'ALL' || r.buildingId === scopeId);
  const occupiedRooms = scopedRooms.filter((r) => r.status === 'Occupied');
  const scopedBookings = getBookings().filter((bk) => bk.status === 'Active' && (scopeId === 'ALL' || bk.buildingId === scopeId));
  const scopedTenantsCount = scopeId === 'ALL'
    ? getTenants().length
    : new Set(scopedBookings.map((bk) => bk.tenantId)).size;
  const scopedBills = getBills().filter((b) => scopeId === 'ALL' || b.buildingId === scopeId);
  const pendingBills = scopedBills
    .filter((b) => (Number(b.balanceDue) || 0) > 0)
    .sort((a, b) => (b.year - a.year) || (b.month - a.month) || (b.createdAt - a.createdAt));
  const totalDues = pendingBills.reduce((s, b) => s + (Number(b.balanceDue) || 0), 0);

  if (buildings.length === 0) {
    container.innerHTML = `
      <div class="page-head">
        <div>
          <h1 class="page-title">Welcome to RentBook</h1>
          <p class="page-sub">Free rent register backed up inside your personal @gmail.com</p>
        </div>
      </div>

      <div class="card card-pad" style="padding:24px; text-align:center; margin-bottom:16px;">
        <div class="icon-box" style="width:56px; height:56px; margin:0 auto 14px; border-radius:16px; font-family:var(--font-display); font-size:26px; font-weight:800;">₹</div>
        <h2 style="margin:0 0 8px; font-family:var(--font-display); font-size:20px;">Start Managing Your Properties</h2>
        <p style="margin:0 0 18px; color:var(--muted); font-size:14px; line-height:1.5; max-width:440px; margin-left:auto; margin-right:auto;">
          Keep each building separate, track room rents &amp; meter readings in ₹, share PDF/PNG receipts, and link your personal Gmail so your data &amp; photos are backed up free in your Drive.
        </p>
        <div style="display:flex; flex-wrap:wrap; gap:10px; justify-content:center;">
          <button type="button" id="empty-add-bldg" class="btn btn-primary">+ Add First Building</button>
          <button type="button" id="empty-google-sync" class="btn btn-mint">Link Personal Gmail</button>
          <button type="button" id="empty-load-sample" class="btn btn-stone">Load Demo Data</button>
        </div>
      </div>

      <div class="card card-pad">
        <h3 style="margin:0 0 12px; font-family:var(--font-display); font-size:15px;">100% Free Storage in Your Personal Gmail</h3>
        <div style="display:grid; gap:10px; font-size:13.5px; color:var(--ink-soft);">
          <div><strong>1. Saved offline on iPhone:</strong> Permanent database works instantly even without signal.</div>
          <div><strong>2. Backed up in your Gmail Drive &amp; Sheet:</strong> No paid hosting &amp; no Google Workspace needed. Uses your normal free <code>@gmail.com</code> (creates <em>RentBook Data / RentBook Database</em> in your Drive — never touches your email inbox).</div>
          <div><strong>3. Lost Phone Auto-Restore:</strong> Reinstall on a new phone, link the same <code>@gmail.com</code>, and everything loads right back.</div>
        </div>
      </div>
    `;
    document.getElementById('empty-add-bldg')?.addEventListener('click', () => openBuildingModal());
    document.getElementById('empty-google-sync')?.addEventListener('click', () => openAccountSyncModal('cloud'));
    document.getElementById('empty-load-sample')?.addEventListener('click', async () => {
      state.dataset = createSampleDataset();
      showToast('Loaded sample building & rooms');
      await commitDataset();
    });
    return;
  }

  // Occupied rooms for Room-wise meter readings
  const meterRooms = occupiedRooms
    .slice()
    .sort((a, b) => String(a.roomNumber).localeCompare(String(b.roomNumber), undefined, { numeric: true }));

  const [mY, mM] = state.meterMonthKey.split('-').map(Number);
  const meterMonthLabel = mY && mM ? `${MONTHS[mM - 1]} ${mY}` : state.meterMonthKey;

  const linkedGmail = getStoredToken() ? getStoredGoogleUser()?.email : '';

  container.innerHTML = `
    <div class="page-head" style="margin-bottom:12px;">
      <div>
        <h1 class="page-title">Dashboard</h1>
        <p class="page-sub">Everything at a glance</p>
      </div>
      <button type="button" id="home-sync-btn" class="btn btn-stone" style="font-size:12.5px;">
        <span class="sync-dot is-${state.syncStatus}"></span>
        <span>${getStoredToken() ? 'Synced' : 'Link Gmail'}</span>
      </button>
    </div>

    ${!linkedGmail ? `
      <div class="card" style="padding:12px 14px; margin-bottom:14px; display:flex; align-items:center; justify-content:space-between; gap:10px; background:var(--mint); border-color:rgba(0,122,255,0.18);">
        <div style="min-width:0;">
          <div style="font-weight:700; font-size:13.5px; color:var(--emerald-dark);">Link Personal Gmail for Auto-Backup</div>
          <div style="font-size:12px; color:var(--ink-soft);">Free backup in your own Drive &amp; Sheet — recover anytime on a lost phone.</div>
        </div>
        <button type="button" id="home-link-gmail" class="btn btn-primary" style="padding:8px 13px; font-size:12.5px; flex-shrink:0;">Link Gmail</button>
      </div>
    ` : ''}

    ${buildings.length > 1 ? `
      <div class="chip-row" style="margin-bottom:14px;">
        <button type="button" class="chip ${scopeId === 'ALL' ? 'is-active' : ''}" data-home-bldg="ALL">All Buildings (${buildings.length})</button>
        ${buildings.map((b) => `
          <button type="button" class="chip ${scopeId === b.id ? 'is-active' : ''}" data-home-bldg="${esc(b.id)}">${esc(b.name)}</button>
        `).join('')}
      </div>
    ` : ''}

    <!-- 4 Clean KPI Cards -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-icon">${ICONS.building}</div>
        <div class="kpi-val tabular">${scopedBuildings.length}</div>
        <div class="kpi-label">Buildings</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-icon">${ICONS.door}</div>
        <div class="kpi-val tabular">${occupiedRooms.length}/${scopedRooms.length}</div>
        <div class="kpi-label">Rooms occupied</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-icon">${ICONS.users}</div>
        <div class="kpi-val tabular">${scopedTenantsCount}</div>
        <div class="kpi-label">Tenants</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-icon">${ICONS.rupee}</div>
        <div class="kpi-val tabular" style="color:${totalDues > 0 ? 'var(--red-ink)' : 'var(--emerald)'};">${formatINR(totalDues)}</div>
        <div class="kpi-label">Total dues</div>
      </div>
    </div>

    <!-- Clean 4-Button Quick Actions -->
    <div class="quick-actions">
      <button type="button" class="qa-btn" id="qa-bldg"><span class="qa-icon">${ICONS.plus}</span><span>Building</span></button>
      <button type="button" class="qa-btn" id="qa-tenant"><span class="qa-icon">${ICONS.users}</span><span>Tenant</span></button>
      <button type="button" class="qa-btn" id="qa-book"><span class="qa-icon">${ICONS.door}</span><span>Book Room</span></button>
      <button type="button" class="qa-btn" id="qa-bill"><span class="qa-icon">${ICONS.rupee}</span><span>New Bill</span></button>
    </div>

    <!-- Room-Wise Meter Readings (directly feeds Monthly Billing!) -->
    <div class="section-head">
      <h2 class="section-title">${ICONS.gauge}<span>Room-wise meter readings</span></h2>
      <input type="month" id="home-meter-month" value="${esc(state.meterMonthKey)}" class="input" style="width:auto; padding:6px 10px; font-size:13.5px; border-radius:10px;">
    </div>
    <p style="margin:-4px 0 10px; font-size:12.5px; color:var(--muted);">
      Reading for <strong>${esc(meterMonthLabel)}</strong> — save reading and tap <strong>Bill →</strong> anytime.
    </p>

    ${meterRooms.length === 0 ? `
      <div class="card card-pad" style="font-size:13.5px; color:var(--muted);">
        No occupied rooms yet. Book a room to log monthly electricity meter readings here.
      </div>
    ` : `
      <div class="grid-2">
        ${meterRooms.map((rm) => {
          const bldg = findBuilding(rm.buildingId);
          const bks = getActiveBookingsForRoom(rm.id);
          const tenantNames = bks.map((bk) => findTenant(bk.tenantId)?.fullName).filter(Boolean).join(', ') || 'Occupied';
          const savedMr = getMeterReadings().find((m) => m.roomId === rm.id && m.monthKey === state.meterMonthKey);
          const prevVal = savedMr ? savedMr.prevReading : (rm.lastMeterReading || 0);
          const currVal = savedMr ? savedMr.currReading : (rm.lastMeterReading || 0);
          const units = Math.max(0, Number((currVal - prevVal).toFixed(2)));
          return `
            <div class="card card-pad">
              <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; margin-bottom:10px;">
                <div>
                  <div style="font-weight:700; font-size:14.5px;">${esc(bldg?.name || '')} · Room ${esc(rm.roomNumber)}</div>
                  <div style="font-size:12.5px; color:var(--muted);">${esc(tenantNames)}</div>
                </div>
                <div style="text-align:right; flex-shrink:0;">
                  <div style="font-size:11px; color:var(--muted);">Previous</div>
                  <div class="tabular" style="font-weight:700; font-size:15px;">${prevVal}</div>
                </div>
              </div>
              <div style="display:flex; gap:8px; align-items:center;">
                <input type="number" step="0.1" min="0" data-mr-input="${esc(rm.id)}" value="${currVal}" placeholder="Current reading" class="input tabular" style="padding:9px 11px;">
                <button type="button" data-mr-save="${esc(rm.id)}" class="btn btn-primary" style="border-radius:12px; padding:10px 14px;">Save</button>
              </div>
              <div style="display:flex; align-items:center; justify-content:space-between; margin-top:9px; font-size:12.5px;">
                <span style="color:var(--muted);">Units used: <strong class="tabular" style="color:var(--ink);">${units}</strong></span>
                <button type="button" data-mr-bill="${esc(rm.id)}" class="btn btn-mint" style="padding:5px 11px; font-size:12px;">Make Bill →</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `}

    <!-- Pending Dues -->
    <div class="section-head">
      <h2 class="section-title">Pending dues</h2>
      ${pendingBills.length > 0 ? `<button type="button" id="home-all-bills" style="border:none; background:none; color:var(--emerald); font-weight:600; font-size:13px; cursor:pointer;">See all bills</button>` : ''}
    </div>

    ${pendingBills.length === 0 ? `
      <div class="card card-pad" style="font-size:14px; color:var(--muted); text-align:center;">
        No pending dues. All bills settled!
      </div>
    ` : `
      <div style="display:grid; gap:10px;">
        ${pendingBills.slice(0, 8).map((bill) => {
          const bldg = findBuilding(bill.buildingId);
          const rm = findRoom(bill.roomId);
          const ten = findTenant(bill.tenantId);
          return `
            <div class="card card-pad card-click" data-open-bill="${esc(bill.id)}" style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
              <div style="min-width:0;">
                <div style="font-weight:700; font-size:15px;">${esc(ten?.fullName || 'Tenant')}</div>
                <div style="font-size:12.5px; color:var(--muted);">${esc(bldg?.name || '')} · Room ${esc(rm?.roomNumber || '—')} · ${MONTHS[bill.month]} ${bill.year}</div>
              </div>
              <div style="text-align:right; flex-shrink:0;">
                <div class="tabular" style="font-family:var(--font-display); font-weight:700; font-size:16px; color:var(--red-ink);">${formatINR(bill.balanceDue)}</div>
                <span class="badge ${bill.status === 'Partial' ? 'badge-partial' : 'badge-unpaid'}" style="margin-top:3px;">${esc(bill.status)}</span>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('home-sync-btn')?.addEventListener('click', () => {
    if (getStoredToken()) runCloudSync({ mode: 'merge' });
    else openAccountSyncModal('cloud');
  });
  document.getElementById('home-link-gmail')?.addEventListener('click', () => openAccountSyncModal('cloud'));
  container.querySelectorAll('[data-home-bldg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.homeBuildingFilter = btn.dataset.homeBldg;
      renderMain();
    });
  });

  document.getElementById('qa-bldg')?.addEventListener('click', () => openBuildingModal());
  document.getElementById('qa-tenant')?.addEventListener('click', () => openTenantModal());
  document.getElementById('qa-book')?.addEventListener('click', () => openBookingModal());
  document.getElementById('qa-bill')?.addEventListener('click', () => openBillModal());
  document.getElementById('home-all-bills')?.addEventListener('click', () => navigateTo('bills'));

  document.getElementById('home-meter-month')?.addEventListener('change', (e) => {
    state.meterMonthKey = e.target.value || currentMonthKey();
    renderMain();
  });

  container.querySelectorAll('[data-mr-save]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const rmId = btn.dataset.mrSave;
      const input = container.querySelector(`[data-mr-input="${rmId}"]`);
      if (input) await saveMeterReading(rmId, state.meterMonthKey, input.value);
    });
  });

  container.querySelectorAll('[data-mr-bill]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rmId = btn.dataset.mrBill;
      const input = container.querySelector(`[data-mr-input="${rmId}"]`);
      const [yy, mm] = state.meterMonthKey.split('-').map(Number);
      openBillModal(null, {
        preRoomId: rmId,
        preCurrMeter: input ? Number(input.value) : null,
        preMonth: mm ? mm - 1 : null,
        preYear: yy || null
      });
    });
  });

  container.querySelectorAll('[data-open-bill]').forEach((card) => {
    card.addEventListener('click', () => {
      navigateTo('bill-detail', { selectedBillId: card.dataset.openBill });
    });
  });
}

// ==========================================================================
// 2. BUILDINGS & BUILDING DETAIL (ISOLATED PER BUILDING)
// ==========================================================================

function renderBuildings(container) {
  const buildings = getBuildings();

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Buildings</h1>
        <p class="page-sub">Each building's records are kept separate</p>
      </div>
      <button type="button" id="btn-add-bldg" class="btn btn-primary">${ICONS.plus}<span>Add</span></button>
    </div>

    ${buildings.length === 0 ? `
      <div class="card card-pad" style="text-align:center; padding:36px 20px;">
        <p style="font-weight:700; font-size:16px; margin:0 0 6px;">No buildings added yet</p>
        <p style="color:var(--muted); font-size:13.5px; margin:0 0 16px;">Add a building first so you can manage its rooms and tenants separately.</p>
        <button type="button" id="btn-empty-bldg" class="btn btn-primary">+ Add Building</button>
      </div>
    ` : `
      <div class="grid-2">
        ${buildings.map((b) => {
          const bRooms = getRooms().filter((r) => r.buildingId === b.id);
          const occ = bRooms.filter((r) => r.status === 'Occupied').length;
          const avail = bRooms.length - occ;
          const bDue = getBills().filter((bl) => bl.buildingId === b.id).reduce((s, bl) => s + (Number(bl.balanceDue) || 0), 0);
          return `
            <div class="card building-card card-click" data-open-bldg="${esc(b.id)}">
              <div style="display:flex; align-items:center; gap:13px; min-width:0;">
                <div class="icon-box">${ICONS.building}</div>
                <div style="min-width:0;">
                  <div style="font-family:var(--font-display); font-weight:700; font-size:16.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(b.name)}</div>
                  <div style="font-size:12.5px; color:var(--muted); margin-top:2px;">
                    ${bRooms.length} rooms · ${occ} occupied · ${avail} available
                  </div>
                  ${bDue > 0 ? `<div class="tabular" style="font-size:12px; font-weight:700; color:var(--red-ink); margin-top:2px;">Due ${formatINR(bDue)}</div>` : ''}
                </div>
              </div>
              <span style="color:var(--muted); flex-shrink:0;">${ICONS.chevronRight}</span>
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('btn-add-bldg')?.addEventListener('click', () => openBuildingModal());
  document.getElementById('btn-empty-bldg')?.addEventListener('click', () => openBuildingModal());
  container.querySelectorAll('[data-open-bldg]').forEach((card) => {
    card.addEventListener('click', () => {
      state.roomSearch = '';
      state.roomStatusFilter = 'ALL';
      navigateTo('building-detail', { selectedBuildingId: card.dataset.openBldg });
    });
  });
}

function renderBuildingDetail(container) {
  const bldg = findBuilding(state.selectedBuildingId);
  if (!bldg) {
    navigateTo('buildings');
    return;
  }

  let rooms = getRooms()
    .filter((r) => r.buildingId === bldg.id)
    .sort((a, b) => String(a.roomNumber).localeCompare(String(b.roomNumber), undefined, { numeric: true }));

  const totalCount = rooms.length;
  const occCount = rooms.filter((r) => r.status === 'Occupied').length;
  const availCount = totalCount - occCount;

  if (state.roomStatusFilter !== 'ALL') {
    rooms = rooms.filter((r) => r.status === state.roomStatusFilter);
  }
  const q = state.roomSearch.trim().toLowerCase();
  if (q) {
    rooms = rooms.filter((r) => {
      const bks = getActiveBookingsForRoom(r.id);
      const tNames = bks.map((bk) => findTenant(bk.tenantId)?.fullName || '').join(' ').toLowerCase();
      return String(r.roomNumber).toLowerCase().includes(q) ||
        String(r.type).toLowerCase().includes(q) ||
        tNames.includes(q);
    });
  }

  container.innerHTML = `
    <button type="button" id="back-to-buildings" class="back-link">${ICONS.arrowLeft}<span>All buildings</span></button>

    <div class="page-head" style="margin-bottom:14px;">
      <div style="min-width:0;">
        <h1 class="page-title">${esc(bldg.name)}</h1>
        <p class="page-sub">
          ${bldg.address ? `${esc(bldg.address)} · ` : ''}Electricity ₹${bldg.defaultElecRate}/unit · Maintenance ${formatINR(bldg.defaultMaintenance || 0)}
        </p>
      </div>
      <div style="display:flex; gap:6px; flex-shrink:0;">
        <button type="button" id="bd-edit-bldg" class="btn-icon" title="Edit building" aria-label="Edit building">${ICONS.edit}</button>
        <button type="button" id="bd-del-bldg" class="btn-icon is-danger" title="Delete building" aria-label="Delete building">${ICONS.trash}</button>
      </div>
    </div>

    <div class="section-head" style="margin-top:8px;">
      <h2 class="section-title">Rooms <span style="font-weight:500; font-size:13.5px; color:var(--muted);">(${occCount} occupied · ${availCount} available)</span></h2>
      <button type="button" id="bd-add-room" class="btn btn-primary">${ICONS.plus}<span>Add room</span></button>
    </div>

    ${totalCount > 5 ? `
      <div class="search-wrap" style="margin-bottom:10px;">
        ${ICONS.search}
        <input type="search" id="bd-room-search" value="${esc(state.roomSearch)}" placeholder="Search room number, type or tenant…" class="input">
      </div>
    ` : ''}

    <div class="chip-row" style="margin-bottom:14px;">
      ${['ALL', 'Available', 'Occupied'].map((st) => `
        <button type="button" data-rm-filter="${st}" class="chip ${state.roomStatusFilter === st ? 'is-active' : ''}">
          ${st === 'ALL' ? `All (${totalCount})` : st === 'Available' ? `Available (${availCount})` : `Occupied (${occCount})`}
        </button>
      `).join('')}
    </div>

    ${rooms.length === 0 ? `
      <div class="card card-pad" style="text-align:center; padding:32px 18px;">
        <p style="font-weight:700; margin:0 0 6px;">No matching rooms</p>
        <p style="color:var(--muted); font-size:13.5px; margin:0 0 14px;">Add rooms manually with room number, monthly rent &amp; room type.</p>
        <button type="button" id="bd-empty-add-room" class="btn btn-primary">+ Add Room</button>
      </div>
    ` : `
      <div class="grid-3">
        ${rooms.map((rm) => {
          const activeBks = getActiveBookingsForRoom(rm.id);
          const isOcc = rm.status === 'Occupied';
          const cap = Math.max(1, Number(rm.capacity) || 1);
          const hasFreeSpace = activeBks.length < cap;
          const tenantNames = activeBks.map((bk) => findTenant(bk.tenantId)?.fullName).filter(Boolean);

          return `
            <div class="card card-pad" style="display:flex; flex-direction:column; justify-content:space-between; gap:12px;">
              <div>
                <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:8px;">
                  <div>
                    <div style="font-size:11.5px; color:var(--muted); font-weight:600;">Room</div>
                    <div style="font-family:var(--font-display); font-size:21px; font-weight:700; line-height:1.1;">${esc(rm.roomNumber)}</div>
                  </div>
                  <span class="badge ${isOcc ? 'badge-occupied' : 'badge-available'}">${esc(rm.status)}</span>
                </div>
                <div class="tabular" style="font-size:13.5px; color:var(--ink-soft); margin-top:6px;">
                  ${esc(rm.type)}${cap > 1 ? ` (${activeBks.length}/${cap})` : ''} · <strong style="color:var(--ink);">${formatINR(rm.rent)}</strong>/mo
                </div>
                ${tenantNames.length > 0 ? `
                  <div style="margin-top:8px; padding:7px 10px; border-radius:10px; background:var(--bg); font-size:12.5px; font-weight:600; color:var(--emerald-dark);">
                    Tenant: ${esc(tenantNames.join(', '))}
                  </div>
                ` : ''}
              </div>

              <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; padding-top:10px; border-top:1px solid var(--border);">
                <div style="display:flex; gap:4px;">
                  <button type="button" data-edit-rm="${esc(rm.id)}" class="btn btn-stone" style="padding:7px 10px; font-size:12px;">${ICONS.edit}<span>Edit</span></button>
                  <button type="button" data-del-rm="${esc(rm.id)}" class="btn-icon is-danger" aria-label="Delete room ${esc(rm.roomNumber)}" title="Delete room">${ICONS.trash}</button>
                </div>
                <div style="display:flex; gap:5px;">
                  ${(!isOcc || hasFreeSpace) ? `<button type="button" data-book-rm="${esc(rm.id)}" class="btn btn-primary" style="padding:7px 12px; border-radius:10px; font-size:12px;">Book</button>` : ''}
                  ${activeBks.length > 0 ? `<button type="button" data-bill-rm="${esc(rm.id)}" class="btn btn-mint" style="padding:7px 11px; font-size:12px;">Bill</button>` : ''}
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('back-to-buildings')?.addEventListener('click', () => navigateTo('buildings'));
  document.getElementById('bd-edit-bldg')?.addEventListener('click', () => openBuildingModal(bldg));
  document.getElementById('bd-del-bldg')?.addEventListener('click', () => deleteBuilding(bldg.id));
  document.getElementById('bd-add-room')?.addEventListener('click', () => openRoomModal(null, bldg.id));
  document.getElementById('bd-empty-add-room')?.addEventListener('click', () => openRoomModal(null, bldg.id));

  const searchInput = document.getElementById('bd-room-search');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.roomSearch = e.target.value;
      renderMain();
      const el = document.getElementById('bd-room-search');
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
  }

  container.querySelectorAll('[data-rm-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.roomStatusFilter = btn.dataset.rmFilter;
      renderMain();
    });
  });
  container.querySelectorAll('[data-edit-rm]').forEach((btn) => {
    btn.addEventListener('click', () => openRoomModal(findRoom(btn.dataset.editRm)));
  });
  container.querySelectorAll('[data-del-rm]').forEach((btn) => {
    btn.addEventListener('click', () => deleteRoom(btn.dataset.delRm));
  });
  container.querySelectorAll('[data-book-rm]').forEach((btn) => {
    btn.addEventListener('click', () => openBookingModal(null, { preRoomId: btn.dataset.bookRm }));
  });
  container.querySelectorAll('[data-bill-rm]').forEach((btn) => {
    btn.addEventListener('click', () => openBillModal(null, { preRoomId: btn.dataset.billRm }));
  });
}

// ==========================================================================
// 3. TENANTS / CUSTOMERS
// ==========================================================================

function getTenantBuildingScope(tenant) {
  const activeBks = getActiveBookingsForTenant(tenant.id);
  const activeBldgIds = activeBks.map((bk) => bk.buildingId).filter(Boolean);
  if (activeBldgIds.length > 0) {
    return { activeBks, buildingIds: activeBldgIds };
  }
  return {
    activeBks: [],
    buildingIds: tenant.buildingId ? [tenant.buildingId] : []
  };
}

function renderTenants(container) {
  const buildings = getBuildings();
  const allTenants = getTenants();
  const q = state.tenantSearch.trim().toLowerCase();
  const bFilter = state.tenantBuildingFilter || 'ALL';

  const countForScope = (bId) => allTenants.filter((t) => {
    const { activeBks, buildingIds } = getTenantBuildingScope(t);
    if (bId === 'UNASSIGNED') return activeBks.length === 0 && !t.buildingId;
    return buildingIds.includes(bId);
  }).length;

  let tenants = allTenants.filter((t) => {
    if (bFilter === 'ALL') return true;
    const { activeBks, buildingIds } = getTenantBuildingScope(t);
    if (bFilter === 'UNASSIGNED') return activeBks.length === 0 && !t.buildingId;
    return buildingIds.includes(bFilter);
  });

  if (q) {
    tenants = tenants.filter((t) =>
      (t.fullName || '').toLowerCase().includes(q) ||
      (t.contactNumber || '').toLowerCase().includes(q) ||
      (t.aadhaarNumber || '').toLowerCase().includes(q)
    );
  }

  const unassignedCount = countForScope('UNASSIGNED');
  const subLabel = bFilter === 'ALL'
    ? `Registered customers (${allTenants.length})`
    : `Showing ${tenants.length} of ${allTenants.length} customer(s)`;

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Tenants</h1>
        <p class="page-sub">${esc(subLabel)}</p>
      </div>
      <button type="button" id="btn-add-tenant" class="btn btn-primary">${ICONS.plus}<span>Add</span></button>
    </div>

    <div class="tenant-toolbar ${buildings.length > 0 ? 'has-buildings' : ''}">
      ${buildings.length > 0 ? `
        <select id="tenant-bldg-filter" class="select" aria-label="Filter tenants by building" style="font-size:14.5px; font-weight:600; padding:10px 32px 10px 12px;">
          <option value="ALL" ${bFilter === 'ALL' ? 'selected' : ''}>All Buildings (${allTenants.length})</option>
          ${buildings.map((b) => `<option value="${esc(b.id)}" ${bFilter === b.id ? 'selected' : ''}>${esc(b.name)} (${countForScope(b.id)})</option>`).join('')}
          <option value="UNASSIGNED" ${bFilter === 'UNASSIGNED' ? 'selected' : ''}>Not Assigned (${unassignedCount})</option>
        </select>
      ` : ''}
      <div class="search-wrap" style="margin-bottom:0;">
        ${ICONS.search}
        <input type="search" id="tenant-search" value="${esc(state.tenantSearch)}" placeholder="Search name, phone or Aadhaar…" class="input">
      </div>
    </div>

    ${tenants.length === 0 ? `
      <div class="card card-pad" style="text-align:center; padding:34px 18px;">
        <p style="font-weight:700; margin:0 0 6px;">No tenants found</p>
        <p style="color:var(--muted); font-size:13.5px; margin:0 0 14px;">Save tenant name, phone, building, Aadhaar number, photo &amp; Aadhaar card image.</p>
        <button type="button" id="empty-add-tenant" class="btn btn-primary">+ Add Tenant</button>
      </div>
    ` : `
      <div class="grid-2">
        ${tenants.map((t) => {
          const activeBks = getActiveBookingsForTenant(t.id);
          const prefBldg = t.buildingId ? findBuilding(t.buildingId) : null;
          const due = getBills().filter((b) => b.tenantId === t.id).reduce((s, b) => s + (Number(b.balanceDue) || 0), 0);

          let statusPill = `<span class="badge badge-neutral">Not Assigned</span>`;
          if (activeBks.length > 0) {
            const stayText = activeBks.map((bk) => `${findBuilding(bk.buildingId)?.name || ''} · Room ${findRoom(bk.roomId)?.roomNumber || '—'}`).join(', ');
            statusPill = `<span class="badge badge-available" style="max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(stayText)}</span>`;
          } else if (prefBldg) {
            statusPill = `<span class="badge" style="background:var(--mint); color:var(--emerald-dark);">${esc(prefBldg.name)} · No room yet</span>`;
          }

          return `
            <div class="card card-pad" style="display:flex; align-items:center; justify-content:space-between; gap:10px;">
              <button type="button" data-open-tenant="${esc(t.id)}" style="display:flex; align-items:center; gap:12px; min-width:0; flex:1; background:none; border:none; padding:0; text-align:left; cursor:pointer; color:inherit;">
                <div class="avatar">
                  ${t.photoDataUrl ? `<img src="${t.photoDataUrl}" alt="${esc(t.fullName)}">` : esc(getInitials(t.fullName))}
                </div>
                <div style="min-width:0;">
                  <div style="font-family:var(--font-display); font-weight:700; font-size:15.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(t.fullName)}</div>
                  <div style="font-size:12.5px; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(t.contactNumber || 'No phone')}</div>
                  <div style="display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:5px;">
                    ${statusPill}
                    ${due > 0 ? `<span class="badge badge-unpaid tabular">Due ${formatINR(due)}</span>` : ''}
                  </div>
                </div>
              </button>
              <button type="button" data-edit-tenant="${esc(t.id)}" class="btn-icon" aria-label="Edit tenant" title="Edit tenant">${ICONS.edit}</button>
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('btn-add-tenant')?.addEventListener('click', () => openTenantModal());
  document.getElementById('empty-add-tenant')?.addEventListener('click', () => openTenantModal());
  document.getElementById('tenant-bldg-filter')?.addEventListener('change', (e) => {
    state.tenantBuildingFilter = e.target.value;
    renderMain();
  });

  const sInput = document.getElementById('tenant-search');
  if (sInput) {
    sInput.addEventListener('input', (e) => {
      state.tenantSearch = e.target.value;
      renderMain();
      const next = document.getElementById('tenant-search');
      if (next) {
        next.focus();
        next.setSelectionRange(next.value.length, next.value.length);
      }
    });
  }

  container.querySelectorAll('[data-open-tenant]').forEach((btn) => {
    btn.addEventListener('click', () => openTenantDetailModal(btn.dataset.openTenant));
  });
  container.querySelectorAll('[data-edit-tenant]').forEach((btn) => {
    btn.addEventListener('click', () => openTenantModal(findTenant(btn.dataset.editTenant)));
  });
}

// ==========================================================================
// 4. BOOKINGS (CURRENT & PAST TENANTS HISTORY)
// ==========================================================================

function renderBookings(container) {
  const buildings = getBuildings();
  let list = getBookings()
    .filter((bk) => state.bookingSubTab === 'Current' ? bk.status === 'Active' : bk.status === 'Vacated')
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  if (state.bookingBuildingFilter !== 'ALL') {
    list = list.filter((bk) => bk.buildingId === state.bookingBuildingFilter);
  }

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Bookings</h1>
        <p class="page-sub">Room assignments and tenant history</p>
      </div>
      <button type="button" id="btn-new-booking" class="btn btn-primary">${ICONS.plus}<span>Book</span></button>
    </div>

    <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; margin-bottom:14px;">
      <div class="segmented" role="tablist">
        <button type="button" data-bk-tab="Current" class="seg-btn ${state.bookingSubTab === 'Current' ? 'is-active' : ''}">Current</button>
        <button type="button" data-bk-tab="Past" class="seg-btn ${state.bookingSubTab === 'Past' ? 'is-active' : ''}">Past tenants</button>
      </div>
      <select id="bk-bldg-filter" class="select" style="width:auto; min-width:165px; padding:9px 34px 9px 12px; font-size:14px;">
        <option value="ALL">All buildings</option>
        ${buildings.map((b) => `<option value="${esc(b.id)}" ${state.bookingBuildingFilter === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
      </select>
    </div>

    ${list.length === 0 ? `
      <div class="card card-pad" style="text-align:center; padding:34px 18px;">
        <p style="font-weight:700; margin:0 0 6px;">${state.bookingSubTab === 'Current' ? 'No active bookings yet' : 'No past tenants yet'}</p>
        <p style="color:var(--muted); font-size:13.5px; margin:0 0 14px;">
          ${state.bookingSubTab === 'Current' ? 'Assign a registered customer to any available room.' : 'Ended stays and move-out settlement notes are kept here.'}
        </p>
        ${state.bookingSubTab === 'Current' ? `<button type="button" id="empty-bk-btn" class="btn btn-primary">+ Book a Room</button>` : ''}
      </div>
    ` : `
      <div class="grid-2">
        ${list.map((bk) => {
          const t = findTenant(bk.tenantId);
          const rm = findRoom(bk.roomId);
          const bldg = findBuilding(bk.buildingId);
          const isCur = bk.status === 'Active';
          return `
            <div class="card card-pad">
              <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:10px;">
                <div style="display:flex; align-items:center; gap:11px; min-width:0;">
                  <div class="avatar">
                    ${t?.photoDataUrl ? `<img src="${t.photoDataUrl}" alt="">` : esc(getInitials(t?.fullName || 'T'))}
                  </div>
                  <div style="min-width:0;">
                    <div style="font-family:var(--font-display); font-weight:700; font-size:15.5px;">${esc(t?.fullName || 'Tenant')}</div>
                    <div style="font-size:12.5px; color:var(--muted);">${esc(bldg?.name || '')} · Room ${esc(rm?.roomNumber || '—')}</div>
                  </div>
                </div>
                <span class="badge ${isCur ? 'badge-neutral' : 'badge-paid'}">${isCur ? 'Active' : 'Vacated'}</span>
              </div>

              <div class="tabular" style="font-size:12.5px; color:var(--ink-soft); margin-top:10px;">
                ${isCur
                  ? `From <strong>${formatDate(bk.startDate)}</strong> · Advance <strong>${formatINR(bk.advanceDeposit)}</strong>`
                  : `${formatDate(bk.startDate)} → <strong>${formatDate(bk.moveOutDate)}</strong> · Advance <strong>${formatINR(bk.advanceDeposit)}</strong>`}
              </div>
              ${bk.refName ? `<div style="font-size:12px; color:var(--muted); margin-top:3px;">Ref: ${esc(bk.refName)}${bk.refContact ? ` (${esc(bk.refContact)})` : ''}</div>` : ''}
              ${bk.vacateNotes ? `<div style="font-size:12px; color:var(--muted); margin-top:3px;">Settlement: ${esc(bk.vacateNotes)}</div>` : ''}

              ${isCur ? `
                <div style="display:flex; gap:8px; margin-top:12px;">
                  <button type="button" data-edit-bk="${esc(bk.id)}" class="btn btn-stone" style="font-size:12.5px;">Edit</button>
                  <button type="button" data-end-bk="${esc(bk.id)}" class="btn btn-stone" style="font-size:12.5px;">End stay</button>
                </div>
              ` : ''}
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('btn-new-booking')?.addEventListener('click', () => openBookingModal());
  document.getElementById('empty-bk-btn')?.addEventListener('click', () => openBookingModal());
  container.querySelectorAll('[data-bk-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.bookingSubTab = btn.dataset.bkTab;
      renderMain();
    });
  });
  document.getElementById('bk-bldg-filter')?.addEventListener('change', (e) => {
    state.bookingBuildingFilter = e.target.value;
    renderMain();
  });
  container.querySelectorAll('[data-edit-bk]').forEach((btn) => {
    btn.addEventListener('click', () => openBookingModal(findBooking(btn.dataset.editBk)));
  });
  container.querySelectorAll('[data-end-bk]').forEach((btn) => {
    btn.addEventListener('click', () => openVacateModal(btn.dataset.endBk));
  });
}

// ==========================================================================
// 5. MONTHLY BILLS & BILL DETAIL + RECORD PAYMENT + RECEIPTS
// ==========================================================================

function renderBills(container) {
  const buildings = getBuildings();
  let bills = getBills().sort((a, b) => (b.year - a.year) || (b.month - a.month) || (b.createdAt - a.createdAt));

  if (state.billBuildingFilter !== 'ALL') {
    bills = bills.filter((b) => b.buildingId === state.billBuildingFilter);
  }
  if (state.billMonthFilter !== 'ALL') {
    const [yy, mm] = state.billMonthFilter.split('-').map(Number);
    bills = bills.filter((b) => Number(b.year) === yy && Number(b.month) === mm - 1);
  }
  if (state.billStatusFilter !== 'ALL') {
    bills = bills.filter((b) => b.status === state.billStatusFilter);
  }

  const totalDue = bills.reduce((s, b) => s + (Number(b.balanceDue) || 0), 0);
  const totalBilled = bills.reduce((s, b) => s + (Number(b.totalPayable) || 0), 0);

  // Unique month keys across bills
  const monthKeys = Array.from(new Set(getBills().map((b) => `${b.year}-${String(Number(b.month) + 1).padStart(2, '0')}`)))
    .sort((a, b) => b.localeCompare(a));

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h1 class="page-title">Monthly bills</h1>
        <p class="page-sub">Rent + electricity + maintenance</p>
      </div>
      <button type="button" id="btn-gen-bill" class="btn btn-primary">${ICONS.plus}<span>Generate</span></button>
    </div>

    <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:10px;">
      <select id="bill-bldg-filter" class="select" style="font-size:14px; padding:9px 32px 9px 11px;">
        <option value="ALL">All buildings</option>
        ${buildings.map((b) => `<option value="${esc(b.id)}" ${state.billBuildingFilter === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
      </select>
      <select id="bill-month-filter" class="select" style="font-size:14px; padding:9px 32px 9px 11px;">
        <option value="ALL">All months</option>
        ${monthKeys.map((mk) => {
          const [yy, mm] = mk.split('-').map(Number);
          return `<option value="${mk}" ${state.billMonthFilter === mk ? 'selected' : ''}>${MONTHS[mm - 1]} ${yy}</option>`;
        }).join('')}
      </select>
    </div>

    <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:14px; flex-wrap:wrap;">
      <div class="chip-row">
        ${['ALL', 'Unpaid', 'Partial', 'Paid'].map((st) => `
          <button type="button" data-bill-st="${st}" class="chip ${state.billStatusFilter === st ? 'is-active' : ''}">${st === 'ALL' ? 'All' : st}</button>
        `).join('')}
      </div>
      <div class="tabular" style="font-size:12.5px; color:var(--muted);">
        Billed: <strong style="color:var(--ink);">${formatINR(totalBilled)}</strong> · Due: <strong style="color:${totalDue > 0 ? 'var(--red-ink)' : 'var(--emerald)'};">${formatINR(totalDue)}</strong>
      </div>
    </div>

    ${bills.length === 0 ? `
      <div class="card card-pad" style="text-align:center; padding:34px 18px;">
        <p style="font-weight:700; margin:0 0 6px;">No bills yet</p>
        <p style="color:var(--muted); font-size:13.5px; margin:0 0 14px;">Generate a monthly bill for any occupied room to calculate rent &amp; electricity.</p>
        <button type="button" id="empty-gen-bill" class="btn btn-primary">+ Generate Bill</button>
      </div>
    ` : `
      <div style="display:grid; gap:10px;">
        ${bills.map((bill) => {
          const bldg = findBuilding(bill.buildingId);
          const rm = findRoom(bill.roomId);
          const ten = findTenant(bill.tenantId);
          const badgeCls = bill.status === 'Paid' ? 'badge-paid' : bill.status === 'Partial' ? 'badge-partial' : 'badge-unpaid';
          return `
            <div class="card card-pad card-click" data-open-bill="${esc(bill.id)}" style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
              <div style="min-width:0;">
                <div style="font-family:var(--font-display); font-weight:700; font-size:15.5px;">${esc(ten?.fullName || 'Tenant')}</div>
                <div style="font-size:12.5px; color:var(--muted);">${esc(bldg?.name || '')} · Room ${esc(rm?.roomNumber || '—')} · ${MONTHS[bill.month]} ${bill.year}</div>
              </div>
              <div style="text-align:right; flex-shrink:0;">
                <div class="tabular" style="font-family:var(--font-display); font-weight:700; font-size:16px;">${formatINR(bill.totalPayable)}</div>
                <div style="display:flex; align-items:center; justify-content:flex-end; gap:6px; margin-top:3px;">
                  ${bill.balanceDue > 0 ? `<span class="tabular" style="font-size:12px; font-weight:700; color:var(--red-ink);">Due ${formatINR(bill.balanceDue)}</span>` : ''}
                  <span class="badge ${badgeCls}">${esc(bill.status)}</span>
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('btn-gen-bill')?.addEventListener('click', () => openBillModal());
  document.getElementById('empty-gen-bill')?.addEventListener('click', () => openBillModal());
  document.getElementById('bill-bldg-filter')?.addEventListener('change', (e) => {
    state.billBuildingFilter = e.target.value;
    renderMain();
  });
  document.getElementById('bill-month-filter')?.addEventListener('change', (e) => {
    state.billMonthFilter = e.target.value;
    renderMain();
  });
  container.querySelectorAll('[data-bill-st]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.billStatusFilter = btn.dataset.billSt;
      renderMain();
    });
  });
  container.querySelectorAll('[data-open-bill]').forEach((card) => {
    card.addEventListener('click', () => {
      navigateTo('bill-detail', { selectedBillId: card.dataset.openBill });
    });
  });
}

function renderBillDetail(container) {
  const bill = findBill(state.selectedBillId);
  if (!bill) {
    navigateTo('bills');
    return;
  }

  const bldg = findBuilding(bill.buildingId);
  const rm = findRoom(bill.roomId);
  const ten = findTenant(bill.tenantId);
  const payments = getPayments()
    .filter((p) => p.billId === bill.id)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  const statusPillBg = bill.status === 'Paid'
    ? 'background:rgba(255,255,255,0.2); color:#FFFFFF;'
    : bill.status === 'Partial'
      ? 'background:#FEF4E2; color:#8A4B04;'
      : 'background:#FDECEB; color:#B42323;';

  container.innerHTML = `
    <button type="button" id="back-to-bills" class="back-link">${ICONS.arrowLeft}<span>All bills</span></button>

    <!-- Emerald Hero Summary Card -->
    <div class="bill-hero">
      <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:10px;">
        <div>
          <div style="font-size:12.5px; opacity:0.82;">${esc(bldg?.name || 'Building')} · Room ${esc(rm?.roomNumber || '—')}</div>
          <h1 style="margin:3px 0 2px; font-family:var(--font-display); font-size:24px; font-weight:700;">${esc(ten?.fullName || 'Tenant')}</h1>
          <div style="font-size:13px; opacity:0.82;">${MONTHS[bill.month]} ${bill.year}</div>
        </div>
        <span class="badge" style="${statusPillBg}">${esc(bill.status)}</span>
      </div>

      <div class="bill-hero-grid">
        <div>
          <div class="bill-hero-label">Total</div>
          <div class="bill-hero-val tabular">${formatINR(bill.totalPayable)}</div>
        </div>
        <div>
          <div class="bill-hero-label">Paid</div>
          <div class="bill-hero-val tabular">${formatINR(bill.amountPaid)}</div>
        </div>
        <div>
          <div class="bill-hero-label">Due</div>
          <div class="bill-hero-val tabular" style="color:${bill.balanceDue > 0 ? '#FFD166' : '#A8F0C6'};">${formatINR(bill.balanceDue)}</div>
        </div>
      </div>
    </div>

    <!-- Bill Breakdown Card -->
    <div class="card card-pad" style="margin-bottom:14px;">
      <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
        <h2 style="margin:0; font-family:var(--font-display); font-size:17px;">Bill breakdown</h2>
        <div style="display:flex; gap:6px;">
          <button type="button" id="bd-edit-bill" class="btn btn-stone" style="padding:7px 11px; font-size:12.5px;">${ICONS.edit}<span>Edit</span></button>
          ${payments.length === 0 ? `<button type="button" id="bd-del-bill" class="btn-icon is-danger" aria-label="Delete bill" title="Delete bill">${ICONS.trash}</button>` : ''}
        </div>
      </div>

      <div class="breakdown-row"><span style="color:var(--muted);">Monthly room rent</span><span class="tabular" style="font-weight:600;">${formatINR(bill.rentAmount)}</span></div>
      <div class="breakdown-row"><span style="color:var(--muted);">Previous meter reading</span><span class="tabular" style="font-weight:600;">${bill.prevMeter}</span></div>
      <div class="breakdown-row"><span style="color:var(--muted);">Current meter reading</span><span class="tabular" style="font-weight:600;">${bill.currMeter}</span></div>
      <div class="breakdown-row"><span style="color:var(--muted);">Units consumed</span><span class="tabular" style="font-weight:600;">${bill.unitsConsumed}</span></div>
      <div class="breakdown-row"><span style="color:var(--muted);">Electricity charges (@ ₹${bill.ratePerUnit}/unit)</span><span class="tabular" style="font-weight:600;">${formatINR(bill.elecCharge)}</span></div>
      <div class="breakdown-row"><span style="color:var(--muted);">Maintenance charges</span><span class="tabular" style="font-weight:600;">${formatINR(bill.maintenanceCharge)}</span></div>
      <div class="breakdown-row is-total"><span>Total payable</span><span class="tabular">${formatINR(bill.totalPayable)}</span></div>
    </div>

    <!-- Inline Record Payment Card -->
    ${bill.balanceDue > 0 ? `
      <form id="inline-payment-form" class="card card-pad" style="margin-bottom:14px;">
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:12px;">
          <h2 style="margin:0; font-family:var(--font-display); font-size:17px;">Record payment</h2>
          <span style="font-size:12px; color:var(--muted);">By ${esc(getActiveUser().name)}</span>
        </div>

        <div class="field-row-2">
          <div class="field">
            <label>Amount received ₹</label>
            <input type="number" step="0.01" min="0.01" id="ip-amt" name="amountReceived" required value="${bill.balanceDue}" class="input tabular" style="font-weight:700;">
          </div>
          <div class="field">
            <label>Date</label>
            <input type="date" name="paymentDate" required value="${todayISO()}" class="input">
          </div>
        </div>

        <div class="field-row-2">
          <div class="field">
            <label>Mode</label>
            <select name="paymentMethod" class="select">
              ${PAYMENT_MODES.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Note (optional)</label>
            <input type="text" name="notes" placeholder="UPI ref / cash" class="input">
          </div>
        </div>

        <p id="ip-rem-preview" class="tabular" style="margin:0 0 12px; font-size:12.5px; font-weight:600; color:var(--emerald);"></p>

        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="submit" class="btn btn-primary" style="flex:1; border-radius:12px; padding:12px 16px; font-size:14.5px;">Save payment</button>
          <button type="button" id="ip-half-btn" class="btn btn-stone" style="font-size:13px;">50%</button>
          <button type="button" id="ip-full-btn" class="btn btn-stone" style="font-size:13px;">Full ${formatINR(bill.balanceDue)}</button>
        </div>
      </form>
    ` : ''}

    <!-- Payments & Receipts Section -->
    <div class="section-head">
      <h2 class="section-title">Payments &amp; receipts</h2>
      <span style="font-size:12.5px; color:var(--muted);">${payments.length} receipt(s)</span>
    </div>

    ${payments.length === 0 ? `
      <div class="card card-pad" style="font-size:13.5px; color:var(--muted);">
        No payments recorded on this bill yet.
      </div>
    ` : `
      <div style="display:grid; gap:10px;">
        ${payments.map((p) => `
          <div class="card card-pad" style="display:flex; align-items:center; justify-content:space-between; gap:10px;">
            <button type="button" data-view-rcpt="${esc(p.id)}" style="background:none; border:none; padding:0; text-align:left; cursor:pointer; color:inherit; min-width:0; flex:1;">
              <div class="tabular" style="font-family:var(--font-display); font-weight:700; font-size:16px;">${formatINR(p.amountReceived)} · <span style="font-weight:500; font-size:14px; color:var(--ink-soft);">${esc(p.paymentMethod)}</span></div>
              <div style="font-size:12.5px; color:var(--muted); margin-top:2px;">Receipt #${esc(p.receiptNo)} · ${formatDate(p.paymentDate)}</div>
              <div style="font-size:11.5px; color:var(--muted);">By ${esc(p.recordedBy || 'Owner')}</div>
            </button>
            <div style="display:flex; gap:6px; flex-shrink:0;">
              <button type="button" data-dl-pdf="${esc(p.id)}" class="btn-icon" title="Download PDF receipt" aria-label="Download PDF receipt">${ICONS.download}</button>
              <button type="button" data-share-rcpt="${esc(p.id)}" class="btn-icon" title="Share receipt" aria-label="Share receipt">${ICONS.share}</button>
              <button type="button" data-del-pay="${esc(p.id)}" class="btn-icon is-danger" title="Delete payment" aria-label="Delete payment">${ICONS.trash}</button>
            </div>
          </div>
        `).join('')}
      </div>
    `}
  `;

  document.getElementById('back-to-bills')?.addEventListener('click', () => navigateTo('bills'));
  document.getElementById('bd-edit-bill')?.addEventListener('click', () => openBillModal(bill));
  document.getElementById('bd-del-bill')?.addEventListener('click', () => deleteBill(bill.id));

  const amtEl = document.getElementById('ip-amt');
  const remEl = document.getElementById('ip-rem-preview');
  const updateRemPreview = () => {
    if (!amtEl || !remEl) return;
    const v = Number(amtEl.value) || 0;
    const rem = Math.max(0, Number((bill.balanceDue - v).toFixed(2)));
    if (v >= bill.balanceDue) {
      remEl.textContent = 'Full payment — Remaining due will be ₹0';
      remEl.style.color = 'var(--green-ink)';
    } else {
      remEl.textContent = `Partial payment — Remaining outstanding due: ${formatINR(rem)}`;
      remEl.style.color = 'var(--amber-ink)';
    }
  };
  if (amtEl) {
    updateRemPreview();
    amtEl.addEventListener('input', updateRemPreview);
  }
  document.getElementById('ip-full-btn')?.addEventListener('click', () => {
    if (amtEl) { amtEl.value = bill.balanceDue; updateRemPreview(); }
  });
  document.getElementById('ip-half-btn')?.addEventListener('click', () => {
    if (amtEl) { amtEl.value = Math.round(bill.balanceDue / 2); updateRemPreview(); }
  });

  document.getElementById('inline-payment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await recordPayment(bill.id, {
      amountReceived: fd.get('amountReceived'),
      paymentDate: fd.get('paymentDate'),
      paymentMethod: fd.get('paymentMethod'),
      notes: fd.get('notes')
    });
  });

  container.querySelectorAll('[data-view-rcpt]').forEach((btn) => {
    btn.addEventListener('click', () => openReceiptModal(btn.dataset.viewRcpt));
  });
  container.querySelectorAll('[data-dl-pdf]').forEach((btn) => {
    btn.addEventListener('click', () => downloadReceiptFile(btn.dataset.dlPdf, 'pdf'));
  });
  container.querySelectorAll('[data-share-rcpt]').forEach((btn) => {
    btn.addEventListener('click', () => handleShareReceipt(btn.dataset.shareRcpt));
  });
  container.querySelectorAll('[data-del-pay]').forEach((btn) => {
    btn.addEventListener('click', () => deletePayment(btn.dataset.delPay));
  });
}

// ==========================================================================
// Modals: Building, Room, Tenant, Booking, Vacate, Bill, Receipt
// ==========================================================================

function openBuildingModal(editBldg = null) {
  openModal(editBldg ? 'Edit building' : 'Add building', `
    <form id="building-form">
      <div class="field">
        <label>Building name *</label>
        <input type="text" name="name" required value="${esc(editBldg?.name || '')}" placeholder="e.g. Yadav Palace 1" class="input">
      </div>
      <div class="field">
        <label>Address (optional)</label>
        <input type="text" name="address" value="${esc(editBldg?.address || '')}" placeholder="e.g. Ring Road, Surat" class="input">
      </div>
      <div class="field-row-2">
        <div class="field">
          <label>Electricity ₹/unit *</label>
          <input type="number" step="0.01" min="0" name="defaultElecRate" required value="${esc(editBldg?.defaultElecRate ?? state.dataset.settings?.defaultElecRate ?? 8)}" class="input tabular">
        </div>
        <div class="field">
          <label>Default maintenance ₹</label>
          <input type="number" step="1" min="0" name="defaultMaintenance" value="${esc(editBldg?.defaultMaintenance ?? 0)}" class="input tabular">
        </div>
      </div>
      <button type="submit" class="btn btn-primary btn-block">${editBldg ? 'Save changes' : 'Save building'}</button>
    </form>
  `);

  document.getElementById('building-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await saveBuilding({
      name: fd.get('name'),
      address: fd.get('address'),
      defaultElecRate: fd.get('defaultElecRate'),
      defaultMaintenance: fd.get('defaultMaintenance')
    }, editBldg?.id || null);
  });
}

function openRoomModal(editRoom = null, preBuildingId = null) {
  const buildings = getBuildings();
  if (buildings.length === 0) {
    showToast('Add a building first.', 'info');
    openBuildingModal();
    return;
  }
  const defaultBldgId = editRoom?.buildingId || preBuildingId || state.selectedBuildingId || buildings[0].id;
  const initType = editRoom?.type || 'Single';
  const initCap = editRoom?.capacity || defaultCapacityForType(initType);

  openModal(editRoom ? `Edit Room ${editRoom.roomNumber}` : 'Add room', `
    <form id="room-form">
      <div class="field">
        <label>Building *</label>
        <select name="buildingId" required class="select">
          ${buildings.map((b) => `<option value="${esc(b.id)}" ${b.id === defaultBldgId ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
        </select>
      </div>
      <div class="field-row-2">
        <div class="field">
          <label>Room number *</label>
          <input type="text" name="roomNumber" required value="${esc(editRoom?.roomNumber || '')}" placeholder="e.g. 101" class="input">
        </div>
        <div class="field">
          <label>Monthly rent ₹ *</label>
          <input type="number" step="1" min="0" name="rent" required value="${esc(editRoom?.rent ?? '')}" placeholder="e.g. 2500" class="input tabular">
        </div>
      </div>
      <div class="field-row-2">
        <div class="field">
          <label>Room type</label>
          <select id="rm-type-sel" name="type" class="select">
            ${ROOM_TYPES.map((rt) => `<option value="${esc(rt)}" ${initType === rt ? 'selected' : ''}>${esc(rt)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Capacity (tenants)</label>
          <input type="number" min="1" max="20" id="rm-cap-inp" name="capacity" value="${initCap}" class="input tabular">
        </div>
      </div>
      <div class="field-row-2">
        <div class="field">
          <label>Status</label>
          <select name="status" class="select">
            <option value="Available" ${(editRoom?.status || 'Available') === 'Available' ? 'selected' : ''}>Available</option>
            <option value="Occupied" ${editRoom?.status === 'Occupied' ? 'selected' : ''}>Occupied</option>
          </select>
        </div>
        ${!editRoom ? `
          <div class="field">
            <label>Initial meter reading</label>
            <input type="number" step="0.1" min="0" name="lastMeterReading" value="0" class="input tabular">
          </div>
        ` : '<div></div>'}
      </div>
      <button type="submit" class="btn btn-primary btn-block">${editRoom ? 'Save room' : 'Add room'}</button>
    </form>
  `);

  const typeSel = document.getElementById('rm-type-sel');
  const capInp = document.getElementById('rm-cap-inp');
  if (!editRoom && typeSel && capInp) {
    typeSel.addEventListener('change', () => {
      capInp.value = defaultCapacityForType(typeSel.value);
    });
  }

  document.getElementById('room-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await saveRoom({
      buildingId: fd.get('buildingId'),
      roomNumber: fd.get('roomNumber'),
      rent: fd.get('rent'),
      type: fd.get('type'),
      capacity: fd.get('capacity'),
      status: fd.get('status'),
      lastMeterReading: fd.get('lastMeterReading')
    }, editRoom?.id || null);
  });
}

function openTenantModal(editTenant = null) {
  let photoUrl = editTenant?.photoDataUrl || '';
  let aadhaarUrl = editTenant?.aadhaarImgDataUrl || '';
  const buildings = getBuildings();
  const activeBks = editTenant ? getActiveBookingsForTenant(editTenant.id) : [];
  const defaultBldgId = editTenant?.buildingId
    || activeBks[0]?.buildingId
    || (state.tenantBuildingFilter !== 'ALL' && state.tenantBuildingFilter !== 'UNASSIGNED' ? state.tenantBuildingFilter : '');

  openModal(editTenant ? 'Edit tenant' : 'Add tenant', `
    <form id="tenant-form">
      <div class="field-row-2" style="margin-bottom:14px;">
        <div style="background:var(--bg); border:1px solid var(--border); border-radius:14px; padding:12px; text-align:center;">
          <div id="t-photo-box" style="width:56px; height:56px; margin:0 auto 8px; border-radius:50%; background:var(--surface); border:1px solid var(--border); overflow:hidden; display:flex; align-items:center; justify-content:center; color:var(--muted);">
            ${photoUrl ? `<img src="${photoUrl}" style="width:100%; height:100%; object-fit:cover;">` : ICONS.users}
          </div>
          <label class="btn btn-stone" style="font-size:12px; padding:6px 10px; cursor:pointer;">
            <span>${photoUrl ? 'Change Photo' : 'Customer Photo'}</span>
            <input type="file" id="t-photo-input" accept="image/*" class="hidden">
          </label>
          <button type="button" id="t-photo-clear" class="${photoUrl ? '' : 'hidden'}" style="display:block; margin:6px auto 0; background:none; border:none; color:var(--red-ink); font-size:11.5px; font-weight:600; cursor:pointer;">Remove</button>
        </div>

        <div style="background:var(--bg); border:1px solid var(--border); border-radius:14px; padding:12px; text-align:center;">
          <div id="t-aadhaar-box" style="width:76px; height:56px; margin:0 auto 8px; border-radius:10px; background:var(--surface); border:1px solid var(--border); overflow:hidden; display:flex; align-items:center; justify-content:center; color:var(--muted); font-size:11px; font-weight:600;">
            ${aadhaarUrl ? `<img src="${aadhaarUrl}" style="width:100%; height:100%; object-fit:cover;">` : 'ID Card'}
          </div>
          <label class="btn btn-stone" style="font-size:12px; padding:6px 10px; cursor:pointer;">
            <span>${aadhaarUrl ? 'Replace ID' : 'Aadhaar Photo'}</span>
            <input type="file" id="t-aadhaar-input" accept="image/*" class="hidden">
          </label>
          <button type="button" id="t-aadhaar-clear" class="${aadhaarUrl ? '' : 'hidden'}" style="display:block; margin:6px auto 0; background:none; border:none; color:var(--red-ink); font-size:11.5px; font-weight:600; cursor:pointer;">Remove</button>
        </div>
      </div>

      ${buildings.length > 0 ? `
        <div class="field">
          <label>Building (optional)</label>
          <select id="tf-bldg-sel" name="buildingId" class="select">
            <option value="">Not assigned to a building yet</option>
            ${buildings.map((b) => `<option value="${esc(b.id)}" ${defaultBldgId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
          </select>
        </div>
      ` : ''}

      <div class="field">
        <label>Full name *</label>
        <input type="text" name="fullName" required value="${esc(editTenant?.fullName || '')}" placeholder="Enter full name" class="input">
      </div>
      <div class="field">
        <label>Contact number *</label>
        <input type="tel" name="contactNumber" required value="${esc(editTenant?.contactNumber || '')}" placeholder="10-digit mobile number" class="input">
      </div>
      <div class="field">
        <label>Aadhaar number</label>
        <input type="text" name="aadhaarNumber" value="${esc(editTenant?.aadhaarNumber || '')}" placeholder="12-digit Aadhaar number" class="input tabular">
      </div>

      <button type="submit" class="btn btn-primary btn-block">${editTenant ? 'Save changes' : 'Save tenant'}</button>
    </form>
  `);

  document.getElementById('t-photo-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      photoUrl = await compressImageFile(file, { maxDim: 320, maxChars: 38000 });
      document.getElementById('t-photo-box').innerHTML = `<img src="${photoUrl}" style="width:100%; height:100%; object-fit:cover;">`;
      document.getElementById('t-photo-clear').classList.remove('hidden');
      showToast('Photo compressed & ready', 'info');
    } catch (err) {
      showToast('Could not read photo', 'error');
    }
  });

  document.getElementById('t-photo-clear')?.addEventListener('click', () => {
    photoUrl = '';
    document.getElementById('t-photo-box').innerHTML = ICONS.users;
    document.getElementById('t-photo-clear').classList.add('hidden');
  });

  document.getElementById('t-aadhaar-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      aadhaarUrl = await compressImageFile(file, { maxDim: 680, maxChars: 78000 });
      document.getElementById('t-aadhaar-box').innerHTML = `<img src="${aadhaarUrl}" style="width:100%; height:100%; object-fit:cover;">`;
      document.getElementById('t-aadhaar-clear').classList.remove('hidden');
      showToast('Aadhaar image compressed & ready', 'info');
    } catch (err) {
      showToast('Could not read Aadhaar image', 'error');
    }
  });

  document.getElementById('t-aadhaar-clear')?.addEventListener('click', () => {
    aadhaarUrl = '';
    document.getElementById('t-aadhaar-box').innerHTML = 'ID Card';
    document.getElementById('t-aadhaar-clear').classList.add('hidden');
  });

  document.getElementById('tenant-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await saveTenant({
      buildingId: fd.get('buildingId') || '',
      fullName: fd.get('fullName'),
      contactNumber: fd.get('contactNumber'),
      aadhaarNumber: fd.get('aadhaarNumber'),
      photoDataUrl: photoUrl,
      aadhaarImgDataUrl: aadhaarUrl
    }, editTenant?.id || null);
  });
}

function openTenantDetailModal(tenantId) {
  const t = findTenant(tenantId);
  if (!t) return;
  const activeBks = getActiveBookingsForTenant(tenantId);
  const pastBks = getBookings().filter((b) => b.tenantId === tenantId && b.status === 'Vacated');
  const payments = getPayments().filter((p) => p.tenantId === tenantId).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const totalDue = getBills().filter((b) => b.tenantId === tenantId).reduce((s, b) => s + (Number(b.balanceDue) || 0), 0);
  const prefBldg = t.buildingId ? findBuilding(t.buildingId) : null;
  const waDigits = (t.contactNumber || '').replace(/\D/g, '');
  const waPhone = waDigits.length === 10 ? `91${waDigits}` : waDigits;

  openModal(t.fullName, `
    <div style="display:flex; align-items:center; gap:14px; margin-bottom:14px;">
      <div class="avatar" style="width:62px; height:62px; font-size:20px;">
        ${t.photoDataUrl ? `<img src="${t.photoDataUrl}" alt="">` : esc(getInitials(t.fullName))}
      </div>
      <div style="min-width:0; flex:1;">
        <div style="font-family:var(--font-display); font-weight:700; font-size:19px;">${esc(t.fullName)}</div>
        <div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:4px; align-items:center;">
          <a href="tel:${esc(t.contactNumber)}" style="color:var(--emerald); font-weight:700; font-size:14px;">${esc(t.contactNumber || 'No phone')}</a>
          ${waPhone ? `<a href="https://wa.me/${esc(waPhone)}" target="_blank" rel="noopener" class="badge badge-available">WhatsApp</a>` : ''}
        </div>
        <div style="font-size:12.5px; color:var(--muted); margin-top:3px;">Aadhaar: <strong style="color:var(--ink);">${esc(t.aadhaarNumber || 'Not entered')}</strong></div>
      </div>
    </div>

    <div style="display:grid; grid-template-columns:repeat(3,1fr); gap:8px; margin-bottom:16px;">
      <button type="button" id="td-edit" class="btn btn-stone">Edit</button>
      <button type="button" id="td-book" class="btn btn-primary" style="border-radius:12px;">Book Room</button>
      <button type="button" id="td-del" class="btn btn-danger-soft">Delete</button>
    </div>

    ${t.aadhaarImgDataUrl ? `
      <div style="margin-bottom:16px;">
        <div style="font-size:12px; font-weight:700; color:var(--muted); text-transform:uppercase; margin-bottom:6px;">Aadhaar Card Image</div>
        <img src="${t.aadhaarImgDataUrl}" alt="Aadhaar card" style="width:100%; max-height:210px; object-fit:contain; border-radius:12px; border:1px solid var(--border); background:var(--bg);">
      </div>
    ` : ''}

    <div style="background:var(--bg); border-radius:14px; padding:13px; margin-bottom:14px;">
      <div style="display:flex; justify-content:space-between; margin-bottom:6px;">
        <span style="font-size:12px; font-weight:700; color:var(--muted); text-transform:uppercase;">Active Stay</span>
        <span class="tabular" style="font-size:12.5px; font-weight:700; color:${totalDue > 0 ? 'var(--red-ink)' : 'var(--green-ink)'};">${totalDue > 0 ? `Due ${formatINR(totalDue)}` : 'No dues'}</span>
      </div>
      ${activeBks.length === 0 ? `<p style="margin:0; font-size:13px; color:var(--muted);">${prefBldg ? `Building: <strong>${esc(prefBldg.name)}</strong> · Not assigned to a room yet.` : 'Not currently assigned to a room.'}</p>` : activeBks.map((bk) => `
        <div style="padding-top:6px;">
          <div style="font-weight:700; font-size:14.5px;">${esc(findBuilding(bk.buildingId)?.name || '')} · Room ${esc(findRoom(bk.roomId)?.roomNumber || '—')}</div>
          <div style="font-size:12.5px; color:var(--muted);">Since ${formatDate(bk.startDate)} · Advance ${formatINR(bk.advanceDeposit)}</div>
          ${bk.refName ? `<div style="font-size:12px; color:var(--muted);">Ref: ${esc(bk.refName)} (${esc(bk.refContact || '—')})</div>` : ''}
          <div style="display:flex; gap:8px; margin-top:8px;">
            <button type="button" data-td-bill="${esc(bk.roomId)}" class="btn btn-mint" style="font-size:12px;">New Bill</button>
            <button type="button" data-td-end="${esc(bk.id)}" class="btn btn-stone" style="font-size:12px;">End stay</button>
          </div>
        </div>
      `).join('')}
    </div>

    <div>
      <div style="font-size:12px; font-weight:700; color:var(--muted); text-transform:uppercase; margin-bottom:8px;">Payment History (${payments.length})</div>
      ${payments.length === 0 ? `<p style="margin:0; font-size:13px; color:var(--muted);">No payments recorded yet.</p>` : `
        <div style="display:grid; gap:7px;">
          ${payments.map((p) => `
            <button type="button" data-td-rcpt="${esc(p.id)}" class="card card-pad" style="width:100%; text-align:left; cursor:pointer; display:flex; justify-content:space-between; align-items:center;">
              <div>
                <div style="font-weight:700; font-size:13.5px;">${esc(p.receiptNo)} · ${esc(p.paymentMethod)}</div>
                <div style="font-size:12px; color:var(--muted);">${formatDate(p.paymentDate)} · By ${esc(p.recordedBy || 'Owner')}</div>
              </div>
              <strong class="tabular" style="color:var(--green-ink);">${formatINR(p.amountReceived)}</strong>
            </button>
          `).join('')}
        </div>
      `}
    </div>

    ${pastBks.length > 0 ? `
      <div style="margin-top:16px;">
        <div style="font-size:12px; font-weight:700; color:var(--muted); text-transform:uppercase; margin-bottom:8px;">Past Stays (${pastBks.length})</div>
        ${pastBks.map((bk) => `
          <div style="background:var(--bg); border-radius:12px; padding:10px; margin-bottom:6px; font-size:12.5px;">
            <strong>${esc(findBuilding(bk.buildingId)?.name || '')} · Room ${esc(findRoom(bk.roomId)?.roomNumber || '—')}</strong>
            <div style="color:var(--muted);">${formatDate(bk.startDate)} → ${formatDate(bk.moveOutDate)} · Advance ${formatINR(bk.advanceDeposit)}</div>
          </div>
        `).join('')}
      </div>
    ` : ''}
  `);

  document.getElementById('td-edit')?.addEventListener('click', () => openTenantModal(t));
  document.getElementById('td-del')?.addEventListener('click', () => deleteTenant(t.id));
  document.getElementById('td-book')?.addEventListener('click', () => openBookingModal(null, { preTenantId: t.id, preBuildingId: activeBks[0]?.buildingId || t.buildingId || null }));
  document.querySelectorAll('[data-td-bill]').forEach((b) => b.addEventListener('click', () => openBillModal(null, { preRoomId: b.dataset.tdBill })));
  document.querySelectorAll('[data-td-end]').forEach((b) => b.addEventListener('click', () => openVacateModal(b.dataset.tdEnd)));
  document.querySelectorAll('[data-td-rcpt]').forEach((b) => b.addEventListener('click', () => openReceiptModal(b.dataset.tdRcpt)));
}

function openBookingModal(editBooking = null, { preRoomId = null, preTenantId = null, preBuildingId = null } = {}) {
  const buildings = getBuildings();
  const tenants = getTenants();

  if (!editBooking) {
    if (buildings.length === 0) {
      showToast('Add a building and room first.', 'info');
      openBuildingModal();
      return;
    }
    if (tenants.length === 0) {
      showToast('Add a tenant first.', 'info');
      openTenantModal();
      return;
    }
  }

  const preRoom = preRoomId ? findRoom(preRoomId) : null;
  const defaultBldgId = editBooking?.buildingId || preRoom?.buildingId || preBuildingId || state.selectedBuildingId || buildings[0]?.id;

  openModal(editBooking ? 'Edit booking' : 'Book a room', `
    <form id="booking-form">
      ${editBooking ? `
        <div style="background:var(--bg); border-radius:12px; padding:11px 13px; margin-bottom:14px; font-size:13.5px;">
          <strong>${esc(findBuilding(editBooking.buildingId)?.name || '')} · Room ${esc(findRoom(editBooking.roomId)?.roomNumber || '')}</strong>
          <div style="color:var(--muted);">Tenant: ${esc(findTenant(editBooking.tenantId)?.fullName || '')}</div>
        </div>
      ` : `
        <div class="field">
          <label>Building *</label>
          <select id="bk-bldg-sel" name="buildingId" required class="select">
            ${buildings.map((b) => `<option value="${esc(b.id)}" ${b.id === defaultBldgId ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Room (with free space) *</label>
          <select id="bk-room-sel" name="roomId" required class="select"></select>
        </div>
        <div class="field">
          <label>Customer / Tenant *</label>
          <select name="tenantId" required class="select">
            ${tenants.map((t) => {
              const staying = getActiveBookingsForTenant(t.id).length > 0;
              return `<option value="${esc(t.id)}" ${t.id === preTenantId ? 'selected' : ''}>${esc(t.fullName)}${t.contactNumber ? ` · ${esc(t.contactNumber)}` : ''}${staying ? ' (already staying)' : ''}</option>`;
            }).join('')}
          </select>
        </div>
      `}

      <div class="field-row-2">
        <div class="field">
          <label>Starting date *</label>
          <input type="date" name="startDate" required value="${esc(editBooking?.startDate || todayISO())}" class="input">
        </div>
        <div class="field">
          <label>Advance deposit ₹</label>
          <input type="number" step="1" min="0" name="advanceDeposit" value="${esc(editBooking?.advanceDeposit ?? 0)}" class="input tabular">
        </div>
      </div>

      <div class="field-row-2">
        <div class="field">
          <label>Reference person name</label>
          <input type="text" name="refName" value="${esc(editBooking?.refName || '')}" placeholder="Father / Friend" class="input">
        </div>
        <div class="field">
          <label>Reference contact</label>
          <input type="tel" name="refContact" value="${esc(editBooking?.refContact || '')}" placeholder="Phone number" class="input">
        </div>
      </div>

      <div class="field">
        <label>Notes (optional)</label>
        <input type="text" name="notes" value="${esc(editBooking?.notes || '')}" placeholder="Any agreement note" class="input">
      </div>

      <button type="submit" class="btn btn-primary btn-block">${editBooking ? 'Save booking' : 'Confirm booking'}</button>
    </form>
  `);

  if (!editBooking) {
    const bldgSel = document.getElementById('bk-bldg-sel');
    const roomSel = document.getElementById('bk-room-sel');
    const fillRooms = () => {
      const bId = bldgSel.value;
      const rooms = getRooms()
        .filter((r) => {
          if (r.buildingId !== bId) return false;
          const active = getActiveBookingsForRoom(r.id).length;
          const cap = Math.max(1, Number(r.capacity) || 1);
          return r.status === 'Available' || active < cap;
        })
        .sort((a, b) => String(a.roomNumber).localeCompare(String(b.roomNumber), undefined, { numeric: true }));

      if (rooms.length === 0) {
        roomSel.innerHTML = `<option value="">No available rooms in this building</option>`;
      } else {
        roomSel.innerHTML = rooms.map((r) => {
          const active = getActiveBookingsForRoom(r.id).length;
          const cap = Math.max(1, Number(r.capacity) || 1);
          const spaceTag = cap > 1 ? ` · ${active}/${cap}` : '';
          return `<option value="${esc(r.id)}" ${r.id === preRoomId ? 'selected' : ''}>Room ${esc(r.roomNumber)} (${esc(r.type)}${spaceTag} · ${formatINR(r.rent)}/mo)</option>`;
        }).join('');
      }
    };
    fillRooms();
    bldgSel.addEventListener('change', fillRooms);
  }

  document.getElementById('booking-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await saveBooking({
      buildingId: fd.get('buildingId'),
      roomId: fd.get('roomId'),
      tenantId: fd.get('tenantId'),
      startDate: fd.get('startDate'),
      advanceDeposit: fd.get('advanceDeposit'),
      refName: fd.get('refName'),
      refContact: fd.get('refContact'),
      notes: fd.get('notes')
    }, editBooking?.id || null);
  });
}

function openVacateModal(bookingId) {
  const bk = findBooking(bookingId);
  if (!bk) return;
  const rm = findRoom(bk.roomId);
  const t = findTenant(bk.tenantId);

  openModal('End stay / Vacate room', `
    <form id="vacate-form">
      <div style="background:var(--red-bg); border-radius:12px; padding:12px; margin-bottom:14px; font-size:13.5px;">
        <strong style="color:var(--red-ink);">Ending stay in Room ${esc(rm?.roomNumber || '')}</strong>
        <div style="margin-top:4px; color:var(--ink-soft);">
          <strong>${esc(t?.fullName || 'Tenant')}</strong> moves to <strong>Past tenants</strong>. Advance deposit on file: <strong>${formatINR(bk.advanceDeposit)}</strong>.
        </div>
      </div>
      <div class="field">
        <label>Move-out date *</label>
        <input type="date" name="moveOutDate" required value="${todayISO()}" class="input">
      </div>
      <div class="field">
        <label>Deposit settlement / notes</label>
        <input type="text" name="vacateNotes" placeholder="e.g. Deposit ₹5,000 refunded in full" class="input">
      </div>
      <button type="submit" class="btn btn-danger btn-block">Confirm end stay</button>
    </form>
  `);

  document.getElementById('vacate-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await vacateBooking(bookingId, fd.get('moveOutDate'), fd.get('vacateNotes'));
  });
}

function openBillModal(editBill = null, { preRoomId = null, preCurrMeter = null, preMonth = null, preYear = null } = {}) {
  const activeBookings = getBookings().filter((bk) => bk.status === 'Active' && findRoom(bk.roomId) && findTenant(bk.tenantId));
  if (!editBill && activeBookings.length === 0) {
    showToast('Book an occupied room first before generating a bill.', 'info');
    return;
  }

  const now = new Date();
  const selMonth = editBill ? Number(editBill.month) : (preMonth !== null ? preMonth : now.getMonth());
  const selYear = editBill ? Number(editBill.year) : (preYear !== null ? preYear : now.getFullYear());
  const preBooking = preRoomId ? activeBookings.find((bk) => bk.roomId === preRoomId) : null;

  openModal(editBill ? 'Edit monthly bill' : 'Generate monthly bill', `
    <form id="bill-form">
      ${editBill ? `
        <div style="background:var(--bg); border-radius:12px; padding:11px 13px; margin-bottom:14px; font-size:13.5px;">
          <strong>${esc(findBuilding(editBill.buildingId)?.name || '')} · Room ${esc(findRoom(editBill.roomId)?.roomNumber || '')}</strong>
          <div style="color:var(--muted);">Tenant: ${esc(findTenant(editBill.tenantId)?.fullName || '')}</div>
        </div>
      ` : `
        <div class="field">
          <label>Tenant / Occupied room *</label>
          <select id="bf-booking-sel" name="bookingId" required class="select">
            ${activeBookings.map((bk) => {
              const b = findBuilding(bk.buildingId);
              const r = findRoom(bk.roomId);
              const t = findTenant(bk.tenantId);
              return `<option value="${esc(bk.id)}" ${bk.id === preBooking?.id ? 'selected' : ''}>${esc(b?.name || '')} · Room ${esc(r?.roomNumber || '')} · ${esc(t?.fullName || '')}</option>`;
            }).join('')}
          </select>
        </div>
      `}

      <div class="field-row-2">
        <div class="field">
          <label>Billing month</label>
          <select id="bf-month" name="month" class="select">
            ${MONTHS.map((m, idx) => `<option value="${idx}" ${selMonth === idx ? 'selected' : ''}>${m}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Year</label>
          <input type="number" id="bf-year" name="year" required value="${selYear}" class="input tabular">
        </div>
      </div>

      <div class="field">
        <label>Monthly room rent ₹ *</label>
        <input type="number" step="0.01" min="0" id="bf-rent" name="rentAmount" required value="${editBill ? editBill.rentAmount : 0}" class="input tabular">
      </div>

      <div style="background:var(--bg); border:1px solid var(--border); border-radius:14px; padding:12px; margin-bottom:14px;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <span style="font-size:12px; font-weight:700; color:var(--muted); text-transform:uppercase;">Electricity meter</span>
          <span id="bf-units-badge" class="badge badge-available">0 units</span>
        </div>
        <div class="field-row-2">
          <div class="field" style="margin-bottom:8px;">
            <label>Previous reading</label>
            <input type="number" step="0.1" min="0" id="bf-prev" name="prevMeter" required value="${editBill ? editBill.prevMeter : 0}" class="input tabular">
          </div>
          <div class="field" style="margin-bottom:8px;">
            <label>Current reading</label>
            <input type="number" step="0.1" min="0" id="bf-curr" name="currMeter" required value="${editBill ? editBill.currMeter : 0}" class="input tabular">
          </div>
        </div>
        <p id="bf-meter-err" class="hidden" style="margin:0 0 8px; font-size:12px; font-weight:600; color:var(--red-ink);">Current reading must be ≥ previous reading.</p>
        <div class="field-row-2">
          <div class="field" style="margin-bottom:0;">
            <label>Rate ₹/unit</label>
            <input type="number" step="0.01" min="0" id="bf-rate" name="ratePerUnit" required value="${editBill ? editBill.ratePerUnit : (state.dataset.settings?.defaultElecRate || 8)}" class="input tabular">
          </div>
          <div class="field" style="margin-bottom:0;">
            <label>Electricity ₹</label>
            <input type="number" step="0.01" min="0" id="bf-elec" name="elecCharge" required value="${editBill ? editBill.elecCharge : 0}" class="input tabular" style="font-weight:700;">
          </div>
        </div>
      </div>

      <div class="field">
        <label>Maintenance charges ₹</label>
        <input type="number" step="0.01" min="0" id="bf-maint" name="maintenanceCharge" value="${editBill ? editBill.maintenanceCharge : 0}" class="input tabular">
      </div>

      <div style="background:var(--emerald-dark); color:#FFFFFF; border-radius:14px; padding:13px 16px; display:flex; align-items:center; justify-content:space-between; margin-bottom:14px;">
        <span style="font-size:13.5px; opacity:0.86;">Total payable</span>
        <strong id="bf-total" class="tabular" style="font-family:var(--font-display); font-size:21px;">₹0</strong>
      </div>

      <button type="submit" class="btn btn-primary btn-block">${editBill ? 'Save bill' : 'Generate bill'}</button>
    </form>
  `);

  const rentEl = document.getElementById('bf-rent');
  const prevEl = document.getElementById('bf-prev');
  const currEl = document.getElementById('bf-curr');
  const rateEl = document.getElementById('bf-rate');
  const elecEl = document.getElementById('bf-elec');
  const maintEl = document.getElementById('bf-maint');
  const unitsBadge = document.getElementById('bf-units-badge');
  const meterErr = document.getElementById('bf-meter-err');
  const totalEl = document.getElementById('bf-total');

  const recalcTotal = () => {
    const t = (Number(rentEl.value) || 0) + (Number(elecEl.value) || 0) + (Number(maintEl.value) || 0);
    totalEl.textContent = formatINR(t);
  };

  const recalcMeter = () => {
    const p = Number(prevEl.value) || 0;
    const c = Number(currEl.value) || 0;
    const rate = Number(rateEl.value) || 0;
    if (c < p) {
      meterErr.classList.remove('hidden');
      unitsBadge.textContent = 'Invalid';
      unitsBadge.className = 'badge badge-unpaid';
    } else {
      meterErr.classList.add('hidden');
      const u = Number((c - p).toFixed(2));
      unitsBadge.textContent = `${u} units`;
      unitsBadge.className = 'badge badge-available';
      elecEl.value = Number((u * rate).toFixed(2));
    }
    recalcTotal();
  };

  [prevEl, currEl, rateEl].forEach((el) => el.addEventListener('input', recalcMeter));
  [rentEl, elecEl, maintEl].forEach((el) => el.addEventListener('input', recalcTotal));

  const bkSel = document.getElementById('bf-booking-sel');
  const monthSel = document.getElementById('bf-month');
  const yearEl = document.getElementById('bf-year');

  const autoFillFromSelection = () => {
    if (editBill || !bkSel) return;
    const bk = findBooking(bkSel.value);
    if (!bk) return;
    const rm = findRoom(bk.roomId);
    const bldg = findBuilding(bk.buildingId);
    rentEl.value = Number(rm?.rent) || 0;
    rateEl.value = Number(bldg?.defaultElecRate) || state.dataset.settings?.defaultElecRate || 8;
    maintEl.value = Number(bldg?.defaultMaintenance) || 0;

    const mk = `${yearEl.value}-${String(Number(monthSel.value) + 1).padStart(2, '0')}`;
    const savedMr = getMeterReadings().find((m) => m.roomId === bk.roomId && m.monthKey === mk);
    const roomBills = getBills().filter((b) => b.roomId === bk.roomId).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    let prev = 0;
    let curr = 0;
    if (savedMr) {
      prev = Number(savedMr.prevReading) || 0;
      curr = Number(savedMr.currReading) || prev;
    } else if (roomBills.length > 0) {
      prev = Number(roomBills[0].currMeter) || 0;
      curr = Number(rm?.lastMeterReading) >= prev ? Number(rm.lastMeterReading) : prev;
    } else {
      prev = Number(rm?.lastMeterReading) || 0;
      curr = prev;
    }
    if (preCurrMeter !== null && bk.roomId === preRoomId) {
      curr = preCurrMeter;
    }
    prevEl.value = prev;
    currEl.value = curr;
    recalcMeter();
  };

  if (!editBill) {
    autoFillFromSelection();
    bkSel?.addEventListener('change', autoFillFromSelection);
    monthSel?.addEventListener('change', autoFillFromSelection);
    yearEl?.addEventListener('change', autoFillFromSelection);
  } else {
    const u = Number((editBill.currMeter - editBill.prevMeter).toFixed(2));
    unitsBadge.textContent = `${u} units`;
    recalcTotal();
  }

  document.getElementById('bill-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const bk = editBill ? null : findBooking(fd.get('bookingId'));
    await saveBill({
      buildingId: editBill ? editBill.buildingId : bk.buildingId,
      roomId: editBill ? editBill.roomId : bk.roomId,
      bookingId: editBill ? editBill.bookingId : bk.id,
      tenantId: editBill ? editBill.tenantId : bk.tenantId,
      month: fd.get('month'),
      year: fd.get('year'),
      rentAmount: fd.get('rentAmount'),
      prevMeter: fd.get('prevMeter'),
      currMeter: fd.get('currMeter'),
      ratePerUnit: fd.get('ratePerUnit'),
      elecCharge: fd.get('elecCharge'),
      maintenanceCharge: fd.get('maintenanceCharge')
    }, editBill?.id || null);
  });
}

function getReceiptContext(paymentId) {
  const payment = findPayment(paymentId);
  if (!payment) return null;
  const bill = findBill(payment.billId);
  const bldg = findBuilding(payment.buildingId);
  const room = findRoom(payment.roomId);
  const tenant = findTenant(payment.tenantId);
  return { payment, bill, bldg, room, tenant, settings: state.dataset.settings };
}

function downloadReceiptFile(paymentId, format = 'pdf') {
  const ctx = getReceiptContext(paymentId);
  if (!ctx) return;
  const canvas = renderReceiptCanvas(ctx.payment, ctx.bill, ctx.bldg, ctx.room, ctx.tenant, ctx.settings);
  if (format === 'pdf') {
    const pdfBlob = canvasToPdfBlob(canvas);
    triggerBlobDownload(pdfBlob, `Receipt-${ctx.payment.receiptNo}.pdf`);
    showToast('PDF receipt downloaded');
  } else {
    canvas.toBlob((blob) => {
      if (blob) {
        triggerBlobDownload(blob, `Receipt-${ctx.payment.receiptNo}.png`);
        showToast('PNG receipt downloaded');
      }
    }, 'image/png');
  }
}

async function handleShareReceipt(paymentId) {
  const ctx = getReceiptContext(paymentId);
  if (!ctx) return;
  const outcome = await shareReceiptFileOrText(ctx.payment, ctx.bill, ctx.bldg, ctx.room, ctx.tenant, ctx.settings);
  if (outcome === 'copied') {
    showToast('Receipt text copied for sharing!', 'info');
  }
}

function openReceiptModal(paymentId) {
  const ctx = getReceiptContext(paymentId);
  if (!ctx) return;
  const { payment, bill, bldg, room, tenant } = ctx;
  const remDue = bill ? bill.balanceDue : (payment.balanceAfterPayment ?? 0);

  openModal('Payment receipt', `
    <div id="printable-receipt-area" style="border:1px solid var(--border); border-radius:18px; overflow:hidden; margin-bottom:14px; background:#FFFFFF;">
      <div style="background:linear-gradient(135deg, var(--emerald-dark), var(--emerald)); color:#FFFFFF; padding:16px;">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
          <div>
            <div style="font-size:10.5px; font-weight:700; letter-spacing:0.08em; opacity:0.8;">PAYMENT RECEIPT</div>
            <div style="font-family:var(--font-display); font-size:18px; font-weight:700; margin-top:2px;">${esc(bldg?.name || 'RentBook')}</div>
            ${bldg?.address ? `<div style="font-size:11.5px; opacity:0.82;">${esc(bldg.address)}</div>` : ''}
          </div>
          <div style="text-align:right;">
            <div style="font-weight:700; font-size:13.5px;">${esc(payment.receiptNo)}</div>
            <div style="font-size:11.5px; opacity:0.85;">${formatDate(payment.paymentDate)}</div>
          </div>
        </div>
      </div>

      <div style="padding:14px; font-size:13px;">
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; background:var(--bg); padding:11px; border-radius:12px; margin-bottom:12px;">
          <div><span style="font-size:10px; color:var(--muted); font-weight:700; display:block;">TENANT</span><strong>${esc(tenant?.fullName || 'Tenant')}</strong></div>
          <div><span style="font-size:10px; color:var(--muted); font-weight:700; display:block;">PHONE</span><strong>${esc(tenant?.contactNumber || '—')}</strong></div>
          <div><span style="font-size:10px; color:var(--muted); font-weight:700; display:block;">ROOM</span><strong>Room ${esc(room?.roomNumber || '—')}</strong></div>
          <div><span style="font-size:10px; color:var(--muted); font-weight:700; display:block;">BILL MONTH</span><strong>${bill ? `${MONTHS[bill.month]} ${bill.year}` : '—'}</strong></div>
        </div>

        ${bill ? `
          <div style="border-bottom:1px solid var(--border); padding-bottom:10px; margin-bottom:10px; display:grid; gap:6px;">
            <div style="display:flex; justify-content:space-between;"><span style="color:var(--muted);">Monthly room rent</span><strong class="tabular">${formatINR(bill.rentAmount)}</strong></div>
            <div style="display:flex; justify-content:space-between;">
              <span style="color:var(--muted);">Electricity (${bill.prevMeter}→${bill.currMeter} = ${bill.unitsConsumed}u)</span>
              <strong class="tabular">${formatINR(bill.elecCharge)}</strong>
            </div>
            <div style="display:flex; justify-content:space-between;"><span style="color:var(--muted);">Maintenance</span><strong class="tabular">${formatINR(bill.maintenanceCharge)}</strong></div>
            <div style="display:flex; justify-content:space-between; padding-top:6px; border-top:1px dashed var(--border-strong); font-size:14px;">
              <strong>Total payable</strong><strong class="tabular">${formatINR(bill.totalPayable)}</strong>
            </div>
          </div>
        ` : ''}

        <div style="background:var(--green-bg); border-radius:12px; padding:12px; display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <div>
            <div style="font-size:10.5px; font-weight:700; color:var(--green-ink);">AMOUNT PAID</div>
            <div style="font-size:11.5px; color:var(--green-ink); opacity:0.85;">${esc(payment.paymentMethod)} · By ${esc(payment.recordedBy || 'Owner')}</div>
          </div>
          <div class="tabular" style="font-family:var(--font-display); font-size:21px; font-weight:800; color:var(--green-ink);">${formatINR(payment.amountReceived)}</div>
        </div>

        <div style="background:${remDue > 0 ? 'var(--red-bg)' : 'var(--bg)'}; border-radius:10px; padding:9px 12px; display:flex; justify-content:space-between; align-items:center;">
          <span style="font-size:11.5px; font-weight:700; color:${remDue > 0 ? 'var(--red-ink)' : 'var(--green-ink)'};">REMAINING DUE</span>
          <strong class="tabular" style="font-size:15px; color:${remDue > 0 ? 'var(--red-ink)' : 'var(--green-ink)'};">${formatINR(remDue)}</strong>
        </div>
      </div>
    </div>

    <div class="no-print" style="display:grid; gap:8px;">
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
        <button type="button" id="rcpt-pdf" class="btn btn-primary" style="border-radius:12px;">${ICONS.download}<span>Download PDF</span></button>
        <button type="button" id="rcpt-share" class="btn btn-mint" style="font-weight:700;">${ICONS.share}<span>Share Receipt</span></button>
      </div>
      <div style="display:grid; grid-template-columns:repeat(3,1fr); gap:8px;">
        <button type="button" id="rcpt-png" class="btn btn-stone" style="font-size:12px;">Save PNG</button>
        <button type="button" id="rcpt-wa" class="btn btn-stone" style="font-size:12px; color:#128C7E;">WhatsApp</button>
        <button type="button" id="rcpt-copy" class="btn btn-stone" style="font-size:12px;">Copy Text</button>
      </div>
    </div>
  `);

  document.getElementById('rcpt-pdf')?.addEventListener('click', () => downloadReceiptFile(payment.id, 'pdf'));
  document.getElementById('rcpt-png')?.addEventListener('click', () => downloadReceiptFile(payment.id, 'png'));
  document.getElementById('rcpt-share')?.addEventListener('click', () => handleShareReceipt(payment.id));
  document.getElementById('rcpt-wa')?.addEventListener('click', () => {
    const text = buildReceiptText(payment, bill, bldg, room, tenant, ctx.settings);
    const digits = (tenant?.contactNumber || '').replace(/\D/g, '');
    const waPhone = digits.length === 10 ? `91${digits}` : digits;
    const url = waPhone ? `https://wa.me/${waPhone}?text=${encodeURIComponent(text)}` : `https://wa.me/?text=${encodeURIComponent(text)}`;
    window.open(url, '_blank', 'noopener');
  });
  document.getElementById('rcpt-copy')?.addEventListener('click', () => {
    const text = buildReceiptText(payment, bill, bldg, room, tenant, ctx.settings);
    if (copyToClipboard(text)) showToast('Receipt text copied');
  });
}

// ==========================================================================
// Account, 3-User Team, Google Drive/Sheets Sync & iPhone Install Modal
// ==========================================================================

function openAccountSyncModal(tab = state.accountModalTab || 'cloud') {
  state.accountModalTab = tab;
  const gUser = getStoredGoogleUser();
  const hasToken = Boolean(getStoredToken());
  const clientId = getClientId();
  const sheetId = getSpreadsheetId();
  const users = state.dataset.settings?.users || DEFAULT_USERS;
  const activeSlotId = state.dataset.settings?.activeUserSlotId || 'u1';
  const originUrl = window.location.origin;
  const redirectUrl = getRedirectUri();

  let body = `
    <div class="segmented" style="width:100%; display:grid; grid-template-columns:repeat(3,1fr); margin-bottom:16px;">
      <button type="button" data-acc-tab="cloud" class="seg-btn ${tab === 'cloud' ? 'is-active' : ''}">Gmail Backup</button>
      <button type="button" data-acc-tab="users" class="seg-btn ${tab === 'users' ? 'is-active' : ''}">3 Users</button>
      <button type="button" data-acc-tab="iphone" class="seg-btn ${tab === 'iphone' ? 'is-active' : ''}">iPhone &amp; Export</button>
    </div>
  `;

  if (tab === 'cloud') {
    body += `
      <!-- Connection Status Banner -->
      <div style="background:var(--bg); border:1px solid var(--border); border-radius:16px; padding:14px; margin-bottom:14px;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:8px;">
          <div style="display:flex; align-items:center; gap:10px; min-width:0;">
            <div class="avatar" style="width:40px; height:40px;">
              ${gUser?.picture ? `<img src="${esc(gUser.picture)}" alt="">` : 'G'}
            </div>
            <div style="min-width:0;">
              <div style="font-weight:700; font-size:14.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                ${hasToken ? esc(gUser?.email || gUser?.name || 'Personal Gmail Linked') : 'Personal Gmail Not Linked'}
              </div>
              <div style="font-size:12px; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                ${hasToken ? 'Auto-backing up to your Google Drive & Sheet' : 'Saved on this phone only until you link Gmail'}
              </div>
            </div>
          </div>
          <span class="badge ${hasToken ? 'badge-paid' : 'badge-neutral'}">${hasToken ? 'Linked' : 'Phone Only'}</span>
        </div>

        ${sheetId ? `
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding-top:8px; border-top:1px solid var(--border); font-size:12px;">
            <span style="color:var(--muted);">Saved in your Google Drive</span>
            <a href="https://docs.google.com/spreadsheets/d/${esc(sheetId)}/edit" target="_blank" rel="noopener" style="color:var(--emerald); font-weight:700;">Open RentBook Sheet ↗</a>
          </div>
        ` : ''}
      </div>

      ${hasToken ? `
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:14px;">
          <button type="button" id="gs-sync-now" class="btn btn-primary" style="border-radius:12px;">Backup Now</button>
          <button type="button" id="gs-restore" class="btn btn-mint">Restore from Gmail</button>
        </div>

        <!-- Invite User 2 & User 3 -->
        <div style="border:1px solid var(--border); border-radius:16px; padding:14px; margin-bottom:14px;">
          <div style="font-weight:700; font-size:14.5px; margin-bottom:4px;">Share with User 2 &amp; User 3</div>
          <p style="margin:0 0 10px; font-size:12.5px; color:var(--muted); line-height:1.4;">
            Enter your partner’s or caretaker’s personal <code>@gmail.com</code> to share this exact <em>RentBook Database</em> Sheet.
          </p>
          <div style="display:flex; gap:8px; margin-bottom:8px;">
            <input type="email" id="gs-invite-email" placeholder="partner@gmail.com" class="input">
            <button type="button" id="gs-invite-btn" class="btn btn-primary" style="border-radius:12px;">Share</button>
          </div>
          <button type="button" id="gs-copy-invite" class="btn btn-stone btn-block" style="font-size:13px; padding:10px;">Copy 1-Tap Team Join Link</button>
        </div>

        <button type="button" id="gs-signout" class="btn btn-danger-soft btn-block" style="font-size:13.5px; padding:10px;">Unlink Personal Gmail</button>
      ` : `
        <div style="background:var(--mint); border-radius:14px; padding:12px 14px; margin-bottom:14px; font-size:12.5px; color:var(--ink-soft); line-height:1.5;">
          <strong style="color:var(--emerald-dark); display:block; margin-bottom:3px;">100% Free with Personal Gmail (No Google Workspace)</strong>
          Sign in with your regular <code>@gmail.com</code>. All data &amp; photos are backed up automatically inside your Drive folder (<em>RentBook Data / RentBook Database</em>) — never inside emails. If your phone is lost, link the same Gmail on a new phone to restore everything.
        </div>

        <div style="display:grid; gap:8px; margin-bottom:14px;">
          <button type="button" id="gs-signin" class="btn btn-primary btn-block">Sign in with Personal Gmail</button>
          ${isIosStandalone() ? `<p style="margin:0; font-size:12px; color:var(--muted); text-align:center;">Opens Google Gmail sign-in safely and returns right to RentBook.</p>` : ''}
        </div>

        <details id="gs-setup-guide" ${clientId ? '' : 'open'} style="background:var(--bg); border-radius:14px; padding:12px; font-size:12.5px; color:var(--ink-soft);">
          <summary style="font-weight:700; cursor:pointer; color:var(--emerald-dark);">
            ${clientId ? 'Gmail App Key &amp; Partner Sheet Settings' : '1-Time Free Gmail App Key Setup (₹0 · Personal @gmail.com)'}
          </summary>

          <div style="margin-top:12px;">
            <div class="field" style="margin-bottom:10px;">
              <label>Free Google OAuth App Key (Client ID — Public ID, NOT a password)</label>
              <input type="text" id="gs-client-id" value="${esc(clientId)}" placeholder="xxxx-yyyy.apps.googleusercontent.com" class="input" style="font-size:14px;">
            </div>

            <div style="border:1px solid var(--border); background:var(--surface); border-radius:12px; padding:10px; margin-bottom:12px;">
              <div style="font-weight:700; font-size:12.5px; margin-bottom:6px;">Joining a Partner’s Gmail Sheet? (User 2 / User 3)</div>
              <div style="display:flex; gap:8px;">
                <input type="text" id="gs-join-sheet" value="${esc(sheetId)}" placeholder="Paste Sheet link or ID" class="input" style="font-size:13.5px; padding:8px 10px;">
                <button type="button" id="gs-save-sheet" class="btn btn-stone" style="padding:8px 12px;">Save</button>
              </div>
            </div>

            <ol style="padding-left:18px; margin:8px 0 6px; line-height:1.55;">
              <li>Sign in to <strong>console.cloud.google.com</strong> with your normal free <strong>@gmail.com</strong> (ignore any Google Workspace ads — no payment or card needed).</li>
              <li>Create a project → enable <strong>Google Sheets API</strong> &amp; <strong>Google Drive API</strong>.</li>
              <li>In <strong>OAuth consent screen / Audience</strong>, choose <strong>External</strong> (never "Internal" — that requires paid Workspace) and add up to <strong>3 @gmail.com emails</strong> under Test Users.</li>
              <li>Under <strong>Clients / Credentials → Create OAuth Client ID → Web application</strong>, paste:<br>
                Origin:<br>
                <code style="display:inline-block; background:#fff; padding:3px 7px; border-radius:6px; margin-top:3px; word-break:break-all;">${esc(originUrl)}</code>
                <button type="button" data-copy-val="${esc(originUrl)}" class="btn btn-stone" style="padding:3px 8px; font-size:11px; margin-left:4px;">Copy</button><br>
                Redirect URI:<br>
                <code style="display:inline-block; background:#fff; padding:3px 7px; border-radius:6px; margin-top:3px; word-break:break-all;">${esc(redirectUrl)}</code>
                <button type="button" data-copy-val="${esc(redirectUrl)}" class="btn btn-stone" style="padding:3px 8px; font-size:11px; margin-left:4px;">Copy</button>
              </li>
              <li>Paste the generated public <strong>Client ID</strong> above once (or put it in <code>js/config.js</code> on GitHub so you never see setup again).</li>
            </ol>
          </div>
        </details>
      `}
    `;
  } else if (tab === 'users') {
    body += `
      <div style="margin-bottom:14px;">
        <div style="font-weight:700; font-size:14px; margin-bottom:6px;">Active User on This iPhone</div>
        <p style="margin:0 0 10px; font-size:12.5px; color:var(--muted);">Receipts &amp; bills automatically stamp who recorded them.</p>
        <div style="display:grid; gap:8px;">
          ${users.map((u) => {
            const active = u.id === activeSlotId;
            return `
              <button type="button" data-pick-user="${esc(u.id)}" class="card card-pad" style="width:100%; text-align:left; cursor:pointer; display:flex; align-items:center; justify-content:space-between; border:2px solid ${active ? 'var(--emerald)' : 'var(--border)'};">
                <div style="display:flex; align-items:center; gap:10px;">
                  <span class="avatar" style="width:36px; height:36px; font-size:13px; background:${u.color}20; color:${u.color};">${esc(getInitials(u.name))}</span>
                  <div>
                    <div style="font-weight:700; font-size:14px;">${esc(u.name)}</div>
                    <div style="font-size:12px; color:var(--muted);">${esc(u.role)}</div>
                  </div>
                </div>
                <span class="badge ${active ? 'badge-available' : 'badge-neutral'}">${active ? 'Active' : 'Switch'}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>

      <form id="users-profile-form" style="border-top:1px solid var(--border); padding-top:14px;">
        <div style="font-weight:700; font-size:14px; margin-bottom:10px;">Edit 3 User Names &amp; Receipt Details</div>
        ${users.map((u, idx) => `
          <div class="field-row-2">
            <div class="field"><label>User ${idx + 1} Name</label><input type="text" name="u_name_${idx}" required value="${esc(u.name)}" class="input"></div>
            <div class="field"><label>Role</label><input type="text" name="u_role_${idx}" required value="${esc(u.role)}" class="input"></div>
          </div>
        `).join('')}

        <div class="field-row-2">
          <div class="field"><label>Landlord / Business Name</label><input type="text" name="landlordName" value="${esc(state.dataset.settings?.landlordName || '')}" class="input"></div>
          <div class="field"><label>Phone (on receipts)</label><input type="tel" name="landlordPhone" value="${esc(state.dataset.settings?.landlordPhone || '')}" class="input"></div>
        </div>
        <div class="field-row-2">
          <div class="field"><label>UPI ID (optional)</label><input type="text" name="upiId" value="${esc(state.dataset.settings?.upiId || '')}" placeholder="name@upi" class="input"></div>
          <div class="field"><label>Default Electricity ₹/unit</label><input type="number" step="0.01" min="0" name="defaultElecRate" value="${esc(state.dataset.settings?.defaultElecRate || 8)}" class="input tabular"></div>
        </div>
        <button type="submit" class="btn btn-primary btn-block">Save Team &amp; Receipt Settings</button>
      </form>
    `;
  } else {
    body += `
      <div style="background:var(--mint); border-radius:16px; padding:14px; margin-bottom:14px;">
        <div style="font-family:var(--font-display); font-weight:700; font-size:16px; color:var(--emerald-dark); margin-bottom:4px;">Install on iPhone Without App Store</div>
        <p style="margin:0 0 10px; font-size:12.5px; color:var(--ink-soft); line-height:1.45;">
          Install from Safari to get a permanent, full-screen iPhone app icon with zero 7-day expiry and no App Store needed.
        </p>
        <ol style="margin:0; padding-left:18px; font-size:13px; color:var(--ink); line-height:1.6;">
          <li>Open your GitHub Pages link in <strong>Safari</strong> on each of the 3 iPhones.</li>
          <li>Tap the <strong>Share</strong> icon (square with upward arrow).</li>
          <li>Tap <strong>Add to Home Screen</strong> → <strong>Add</strong>.</li>
        </ol>
        <button type="button" id="ip-copy-link" class="btn btn-primary btn-block" style="margin-top:12px; font-size:13.5px; padding:10px;">Copy App Link for Other 2 iPhones</button>
      </div>

      <div style="border:1px solid var(--border); border-radius:16px; padding:14px; margin-bottom:12px;">
        <div style="font-weight:700; font-size:14px; margin-bottom:8px;">Offline File Backup (.json)</div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
          <button type="button" id="bk-export-json" class="btn btn-stone">Export Backup</button>
          <label class="btn btn-stone" style="cursor:pointer;">
            <span>Import Backup</span>
            <input type="file" id="bk-import-json" accept=".json,application/json" class="hidden">
          </label>
        </div>
      </div>

      <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
        <button type="button" id="bk-load-sample" class="btn btn-stone" style="font-size:12.5px;">Load Demo Data</button>
        <button type="button" id="bk-clear-all" class="btn btn-danger-soft" style="font-size:12.5px;">Clear Local Data</button>
      </div>
    `;
  }

  openModal('Personal Gmail Backup & Team (3 Users)', body);

  document.querySelectorAll('[data-acc-tab]').forEach((btn) => {
    btn.addEventListener('click', () => openAccountSyncModal(btn.dataset.accTab));
  });

  document.querySelectorAll('[data-copy-val]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (copyToClipboard(btn.dataset.copyVal)) showToast('Copied!');
    });
  });

  if (tab === 'cloud') {
    document.getElementById('gs-signin')?.addEventListener('click', async () => {
      const cidInput = document.getElementById('gs-client-id');
      if (cidInput) setClientId(cidInput.value);
      try {
        const res = await signInWithGoogle({ forceConsent: true });
        if (!res.redirected) {
          closeModal();
          await runCloudSync({ mode: 'merge' });
        }
      } catch (err) {
        if (err.code === 'MISSING_CLIENT_ID') {
          const det = document.getElementById('gs-setup-guide');
          if (det) det.open = true;
          document.getElementById('gs-client-id')?.focus();
        }
        showToast(err.message || 'Gmail sign-in failed', 'error');
      }
    });

    document.getElementById('gs-save-sheet')?.addEventListener('click', () => {
      const val = document.getElementById('gs-join-sheet')?.value || '';
      setSpreadsheetId(extractSpreadsheetId(val));
      showToast('Google Sheet ID saved! Now tap Sign in with Google.');
    });

    document.getElementById('gs-sync-now')?.addEventListener('click', async () => {
      await runCloudSync({ mode: 'merge' });
      openAccountSyncModal('cloud');
    });

    document.getElementById('gs-restore')?.addEventListener('click', () => {
      openConfirm({
        title: 'Restore from Google Sheet?',
        message: 'Replaces this phone’s local data with everything saved in your Google Sheet / Drive backup.',
        confirmText: 'Restore',
        onConfirm: async () => {
          closeModal();
          await runCloudSync({ mode: 'restore' });
        }
      });
    });

    document.getElementById('gs-invite-btn')?.addEventListener('click', async () => {
      const email = document.getElementById('gs-invite-email')?.value || '';
      try {
        const res = await shareSpreadsheetWithTeammate(email);
        copyToClipboard(res.inviteUrl);
        showToast(`Shared with ${email} & invite link copied!`);
      } catch (err) {
        showToast(err.message || 'Could not share sheet', 'error');
      }
    });

    document.getElementById('gs-copy-invite')?.addEventListener('click', () => {
      const url = buildTeamInviteUrl();
      if (copyToClipboard(url)) showToast('Team join link copied!');
    });

    document.getElementById('gs-signout')?.addEventListener('click', async () => {
      await clearGoogleSession({ disconnectSheet: false });
      state.syncStatus = 'local';
      state.syncMessage = 'Signed out';
      renderHeader();
      openAccountSyncModal('cloud');
      showToast('Signed out of Google');
    });
  } else if (tab === 'users') {
    document.querySelectorAll('[data-pick-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.dataset.settings.activeUserSlotId = btn.dataset.pickUser;
        await commitDataset({ skipSync: true });
        showToast(`Active user: ${getActiveUser().name}`, 'info');
        openAccountSyncModal('users');
      });
    });

    document.getElementById('users-profile-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const prev = state.dataset.settings.users || DEFAULT_USERS;
      state.dataset.settings.users = prev.map((u, idx) => ({
        ...u,
        name: String(fd.get(`u_name_${idx}`) || u.name).trim(),
        role: String(fd.get(`u_role_${idx}`) || u.role).trim()
      }));
      state.dataset.settings.landlordName = String(fd.get('landlordName') || '').trim();
      state.dataset.settings.landlordPhone = String(fd.get('landlordPhone') || '').trim();
      state.dataset.settings.upiId = String(fd.get('upiId') || '').trim();
      state.dataset.settings.defaultElecRate = Number(fd.get('defaultElecRate')) || 8;
      state.dataset.settings.updatedAt = Date.now();
      closeModal();
      showToast('Team & receipt settings saved');
      await commitDataset();
    });
  } else {
    document.getElementById('ip-copy-link')?.addEventListener('click', () => {
      const url = getSpreadsheetId() && getClientId() ? buildTeamInviteUrl() : getRedirectUri();
      if (copyToClipboard(url)) showToast('App link copied!');
    });

    document.getElementById('bk-export-json')?.addEventListener('click', async () => {
      const jsonStr = JSON.stringify(state.dataset, null, 2);
      const filename = `rentbook-backup-${todayISO()}.json`;
      const blob = new Blob([jsonStr], { type: 'application/json' });
      if (navigator.canShare && navigator.share) {
        try {
          const file = new File([blob], filename, { type: 'application/json' });
          if (navigator.canShare({ files: [file] })) {
            await navigator.share({ title: 'RentBook Backup', files: [file] });
            return;
          }
        } catch (err) {
          if (err?.name === 'AbortError') return;
        }
      }
      triggerBlobDownload(blob, filename);
      showToast('Backup file saved (can be saved to iCloud / Files)');
    });

    document.getElementById('bk-import-json')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.buildings)) {
          throw new Error('Invalid RentBook backup file.');
        }
        state.dataset = parsed;
        closeModal();
        showToast('Backup imported successfully!');
        await commitDataset();
      } catch (err) {
        showToast(err.message || 'Could not import backup', 'error');
      }
    });

    document.getElementById('bk-load-sample')?.addEventListener('click', async () => {
      state.dataset = createSampleDataset();
      closeModal();
      showToast('Sample data loaded');
      await commitDataset();
    });

    document.getElementById('bk-clear-all')?.addEventListener('click', () => {
      openConfirm({
        title: 'Clear Local Data?',
        message: 'Clears all local buildings, rooms, tenants & bills on this iPhone. Your Google Sheet is untouched unless you sync.',
        confirmText: 'Clear',
        danger: true,
        onConfirm: async () => {
          state.dataset = emptyDataset();
          closeModal();
          showToast('Local data cleared');
          await commitDataset({ skipSync: true });
        }
      });
    });
  }
}

// ==========================================================================
// Boot Sequence
// ==========================================================================

async function initApp() {
  // 1. Register Offline Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // 2. Consume optional team invite link (?join=...&cid=...)
  const inviteInfo = consumeInviteQueryParams();

  // 3. Parse OAuth callback hash or iOS Cache bridge token
  const justAuthenticated = await checkOAuthRedirectAndBridge();

  // 4. Load permanent IndexedDB dataset immediately
  state.dataset = await loadLocalDataset();

  // 5. Bind global navigation
  document.getElementById('brand-home-btn')?.addEventListener('click', () => navigateTo('home'));
  document.getElementById('account-sync-pill')?.addEventListener('click', () => openAccountSyncModal());
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => navigateTo(btn.dataset.nav));
  });

  if (getStoredToken()) {
    state.syncStatus = 'synced';
    state.syncMessage = 'Backed up to Personal Gmail Drive';
  } else if (getClientId()) {
    state.syncStatus = 'needs-auth';
    state.syncMessage = 'Tap to link your Personal Gmail';
  }

  renderAll();

  if (inviteInfo.joined) {
    showToast('Team Gmail backup linked! Sign in with your personal Gmail to sync.', 'info');
    openAccountSyncModal('cloud');
  } else if (justAuthenticated || getStoredToken()) {
    await runCloudSync({ mode: justAuthenticated ? 'merge' : 'merge', silent: !justAuthenticated });
  }

  // Re-check Cache bridge & refresh sync when returning to standalone iOS app
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible') {
      const gotToken = await checkOAuthRedirectAndBridge();
      if (gotToken || getStoredToken()) {
        await runCloudSync({ mode: 'merge', silent: true });
      }
    }
  });
}

initApp();
