/* ==========================================================================
   RentBook Permanent Storage Engine & Domain Mutations
   ========================================================================== */

import {
  billMonthKey,
  bookingElectricity,
  bookingRent,
  calcBill,
  outstanding,
  paymentStatus,
  round2
} from './billing.js';

const DB_NAME = 'rentbook_ios_v1';
const DB_VERSION = 1;
const STORE_NAME = 'kv';
const STATE_KEY = 'rentbook_dataset';

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

export const ROOM_TYPES = ['Single', 'Double', 'Triple', '1 BHK', '2 BHK', 'Shop'];
export const PAYMENT_MODES = ['Cash', 'UPI', 'Bank transfer', 'Cheque'];

export const DEFAULT_USERS = [
  { id: 'u1', name: 'Owner (User 1)', role: 'Admin', color: '#005B57' },
  { id: 'u2', name: 'Partner (User 2)', role: 'Co-Owner', color: '#2C965D' },
  { id: 'u3', name: 'Manager (User 3)', role: 'Caretaker', color: '#B4690E' }
];

export function defaultSettings() {
  return {
    users: DEFAULT_USERS.map((u) => ({ ...u })),
    activeUserSlotId: 'u1',
    landlordName: 'RentBook Property',
    landlordPhone: '',
    upiId: '',
    receiptPrefix: '',
    nextReceiptSeq: 1001,
    defaultElecRate: 8,
    updatedAt: 0
  };
}

export function emptyDataset() {
  return {
    buildings: [],
    rooms: [],
    tenants: [],
    bookings: [],
    meterReadings: [],
    bills: [],
    payments: [],
    settings: defaultSettings()
  };
}

function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadLocalDataset() {
  try {
    const db = await openDB();
    const data = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(STATE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    if (data) return normalizeDataset(data);
  } catch (err) {
    console.warn('IndexedDB read fallback to localStorage:', err);
  }

  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (raw) return normalizeDataset(JSON.parse(raw));
  } catch (e) {
    // ignore
  }
  return emptyDataset();
}

export async function saveLocalDataset(dataset) {
  const clean = normalizeDataset(dataset);
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(clean, STATE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('IndexedDB write fallback to localStorage:', err);
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(clean));
    } catch (e) {
      console.error('Local storage full:', e);
    }
  }
  return clean;
}

export function normalizeDataset(raw) {
  const base = emptyDataset();
  if (!raw || typeof raw !== 'object') return base;
  const arr = (v) => (Array.isArray(v) ? v : []);
  const num = (v, fb = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  };

  return {
    buildings: arr(raw.buildings).map((b) => ({
      ...b,
      address: b.address || '',
      defaultElecRate: num(b.defaultElecRate, 8),
      defaultMaintenance: num(b.defaultMaintenance, 0)
    })),
    rooms: arr(raw.rooms).map((r) => ({
      ...r,
      rent: num(r.rent),
      advanceDeposit: num(r.advanceDeposit),
      electricityRate: r.electricityRate !== undefined && r.electricityRate !== '' ? num(r.electricityRate) : 8,
      meterCharge: num(r.meterCharge),
      type: r.type || 'Single',
      status: r.status === 'Occupied' ? 'Occupied' : 'Available',
      lastMeterReading: num(r.lastMeterReading)
    })),
    tenants: arr(raw.tenants).map((t) => ({
      ...t,
      job: t.job || '',
      photoDataUrl: t.photoDataUrl || '',
      aadhaarImgDataUrl: t.aadhaarImgDataUrl || '',
      aadhaarBackDataUrl: t.aadhaarBackDataUrl || ''
    })),
    bookings: arr(raw.bookings).map((bk) => ({
      ...bk,
      advanceDeposit: num(bk.advanceDeposit),
      tenantRole: bk.tenantRole === 'roommate' ? 'roommate' : (bk.tenantRole === 'primary' || bk.tenantRole === undefined || bk.tenantRole === '' ? 'primary' : bk.tenantRole),
      electricityMode: bk.electricityMode === 'fixed' ? 'fixed' : 'meter',
      fixedElectricityAmount: num(bk.fixedElectricityAmount),
      prorateFirstMonth: bk.prorateFirstMonth !== false && bk.prorateFirstMonth !== 'false' && bk.prorateFirstMonth !== 0,
      status: bk.status === 'Active' ? 'Active' : 'Ended'
    })),
    meterReadings: arr(raw.meterReadings).map((m) => ({
      ...m,
      monthKey: String(m.monthKey || '').slice(0, 7),
      readingDate: m.readingDate || (m.createdAt ? new Date(Number(m.createdAt)).toISOString().slice(0, 10) : `${String(m.monthKey || '').slice(0, 7)}-01`),
      prevReading: num(m.prevReading),
      currReading: num(m.currReading),
      unitsUsed: num(m.unitsUsed)
    })),
    bills: arr(raw.bills).map((bl) => {
      const hasFixed = bl.fixedElectricityAmount !== undefined && bl.fixedElectricityAmount !== null && bl.fixedElectricityAmount !== '';
      const fixedVal = hasFixed ? num(bl.fixedElectricityAmount) : null;
      return {
        ...bl,
        rentAmount: num(bl.rentAmount),
        prevMeter: num(bl.prevMeter),
        currMeter: num(bl.currMeter),
        unitsConsumed: num(bl.unitsConsumed),
        ratePerUnit: num(bl.ratePerUnit),
        elecCharge: num(bl.elecCharge),
        fixedElectricityAmount: fixedVal,
        maintenanceCharge: num(bl.maintenanceCharge),
        meterCharge: num(bl.meterCharge),
        discount: num(bl.discount),
        totalPayable: num(bl.totalPayable),
        amountPaid: num(bl.amountPaid),
        balanceDue: num(bl.balanceDue)
      };
    }),
    payments: arr(raw.payments).map((p) => ({
      ...p,
      amountReceived: num(p.amountReceived),
      balanceAfterPayment: num(p.balanceAfterPayment),
      totalPaidAfterPayment: num(p.totalPaidAfterPayment)
    })),
    settings: {
      ...defaultSettings(),
      ...(raw.settings || {}),
      users: Array.isArray(raw.settings?.users) && raw.settings.users.length === 3
        ? raw.settings.users
        : DEFAULT_USERS.map((u) => ({ ...u }))
    }
  };
}

export function genId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function liveRows(list) {
  return (list || []).filter((item) => !item.deletedAt);
}

/**
 * Merges a remote dataset with local IndexedDB using updatedAt/deletedAt tombstones.
 */
export function mergeDatasets(localRaw, remoteRaw) {
  const local = normalizeDataset(localRaw);
  const remote = normalizeDataset(remoteRaw);
  const merged = emptyDataset();

  const tables = ['buildings', 'rooms', 'tenants', 'bookings', 'meterReadings', 'bills', 'payments'];
  for (const tbl of tables) {
    const map = new Map();
    for (const item of local[tbl]) {
      if (item && item.id) map.set(item.id, item);
    }
    for (const item of remote[tbl]) {
      if (!item || !item.id) continue;
      const existing = map.get(item.id);
      if (!existing) {
        map.set(item.id, item);
      } else {
        const localTs = Number(existing.updatedAt || existing.deletedAt || existing.createdAt || 0);
        const remoteTs = Number(item.updatedAt || item.deletedAt || item.createdAt || 0);
        if (remoteTs >= localTs) {
          map.set(item.id, item);
        }
      }
    }
    merged[tbl] = Array.from(map.values());
  }

  const localSetTs = Number(local.settings?.updatedAt || 0);
  const remoteSetTs = Number(remote.settings?.updatedAt || 0);
  const chosenSettings = remoteSetTs >= localSetTs ? remote.settings : local.settings;

  merged.settings = {
    ...defaultSettings(),
    ...chosenSettings,
    activeUserSlotId: local.settings?.activeUserSlotId || chosenSettings?.activeUserSlotId || 'u1'
  };

  return merged;
}

export function recalculateRoomStatus(dataset, roomId) {
  const room = dataset.rooms.find((r) => r.id === roomId && !r.deletedAt);
  if (!room) return;
  const activeCount = dataset.bookings.filter(
    (b) => !b.deletedAt && b.roomId === roomId && b.status === 'Active'
  ).length;
  const nextStatus = activeCount > 0 ? 'Occupied' : 'Available';
  if (room.status !== nextStatus) {
    room.status = nextStatus;
    room.updatedAt = Date.now();
  }
}

export function nextNumericReceiptNo(dataset) {
  const livePays = liveRows(dataset.payments);
  let maxSeq = Number(dataset.settings?.nextReceiptSeq || 1001) - 1;
  for (const p of livePays) {
    const digits = Number(String(p.receiptNo || '').replace(/\D/g, ''));
    if (Number.isFinite(digits) && digits > maxSeq) maxSeq = digits;
  }
  const next = maxSeq + 1;
  dataset.settings.nextReceiptSeq = next + 1;
  dataset.settings.updatedAt = Date.now();
  return String(next);
}

/**
 * Generates due current-month bills for active primary bookings with fixed electricity.
 * Matches Lovable `supabase.rpc("generate_due_bills")`.
 */
export function generateDueBillsLocal(dataset, actor = 'Owner (User 1)') {
  const d = new Date();
  const year = d.getFullYear();
  const month = d.getMonth();
  const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
  const now = Date.now();
  let changed = false;

  const activePrimary = dataset.bookings.filter(
    (b) => !b.deletedAt && b.status === 'Active' && b.tenantRole === 'primary' && b.electricityMode === 'fixed'
  );

  for (const bk of activePrimary) {
    if (bk.startDate && bk.startDate.slice(0, 7) > monthKey) continue;
    const exists = dataset.bills.some(
      (bl) => !bl.deletedAt && bl.bookingId === bk.id && bl.month === month && bl.year === year
    );
    if (exists) continue;

    const room = dataset.rooms.find((r) => r.id === bk.roomId && !r.deletedAt);
    const bld = dataset.buildings.find((b) => b.id === bk.buildingId && !b.deletedAt);
    if (!room) continue;

    const rent = bookingRent(room.rent, bk, monthKey);
    const fixedAmt = bookingElectricity(bk.fixedElectricityAmount, bk, monthKey);
    const maint = Number(bld?.defaultMaintenance || 0);
    const calc = calcBill({
      rent,
      prevReading: 0,
      currReading: 1,
      unitRate: fixedAmt,
      maintenance: maint,
      fixedElectricity: fixedAmt,
      meterCharge: 0,
      discount: 0
    });

    dataset.bills.unshift({
      id: genId('bil'),
      buildingId: bk.buildingId,
      roomId: bk.roomId,
      bookingId: bk.id,
      tenantId: bk.tenantId,
      month,
      year,
      rentAmount: rent,
      prevMeter: 0,
      currMeter: 1,
      unitsConsumed: 0,
      ratePerUnit: fixedAmt,
      elecCharge: calc.electricity,
      fixedElectricityAmount: fixedAmt,
      maintenanceCharge: maint,
      meterCharge: 0,
      discount: 0,
      totalPayable: calc.total,
      amountPaid: 0,
      balanceDue: calc.total,
      status: 'Unpaid',
      createdBy: actor,
      updatedBy: actor,
      createdAt: now,
      updatedAt: now,
      deletedAt: ''
    });
    changed = true;
  }
  return changed;
}

/**
 * Synchronize room charge edits to unpaid and partly paid bills for active stays;
 * preserve fully paid bills intact (Lovable roadmap.md).
 */
export function syncRoomChargesToOpenBills(dataset, roomId, actor = 'Owner (User 1)') {
  const room = dataset.rooms.find((r) => r.id === roomId && !r.deletedAt);
  if (!room) return;
  const now = Date.now();
  const activeBkMap = new Map(
    dataset.bookings
      .filter((bk) => !bk.deletedAt && bk.roomId === roomId && bk.status === 'Active')
      .map((bk) => [bk.id, bk])
  );

  for (const bl of dataset.bills) {
    if (bl.deletedAt || bl.roomId !== roomId) continue;
    const bk = activeBkMap.get(bl.bookingId);
    if (!bk) continue;
    // Preserve fully paid bills
    if (Number(bl.amountPaid || 0) >= Number(bl.totalPayable || 0) && Number(bl.totalPayable || 0) > 0) {
      continue;
    }

    const mk = billMonthKey(bl);
    const newRent = bookingRent(room.rent, bk, mk);
    const isFixed = bl.fixedElectricityAmount !== null && bl.fixedElectricityAmount !== undefined;
    const newRate = isFixed ? Number(bl.fixedElectricityAmount) : Number(room.electricityRate || 0);
    const newMeterCharge = isFixed ? 0 : Number(room.meterCharge || 0);

    const calc = calcBill({
      rent: newRent,
      prevReading: bl.prevMeter,
      currReading: bl.currMeter,
      unitRate: newRate,
      maintenance: bl.maintenanceCharge,
      meterCharge: newMeterCharge,
      discount: bl.discount,
      ...(isFixed ? { fixedElectricity: Number(bl.fixedElectricityAmount) } : {})
    });

    bl.rentAmount = newRent;
    bl.ratePerUnit = newRate;
    bl.meterCharge = newMeterCharge;
    bl.unitsConsumed = calc.units;
    bl.elecCharge = calc.electricity;
    bl.totalPayable = calc.total;
    bl.balanceDue = outstanding(calc.total, bl.amountPaid);
    bl.status = paymentStatus(calc.total, bl.amountPaid);
    bl.updatedBy = actor;
    bl.updatedAt = now;
  }
}

export function createSampleDataset() {
  const now = Date.now();
  const b1 = genId('bld');
  const b2 = genId('bld');
  const r1 = genId('rm');
  const r2 = genId('rm');
  const r3 = genId('rm');
  const r4 = genId('rm');
  const t1 = genId('ten');
  const t2 = genId('ten');
  const bk1 = genId('bk');
  const bill1 = genId('bil');
  const pay1 = genId('pay');

  const d = new Date();
  const monthIdx = d.getMonth();
  const year = d.getFullYear();
  const monthKey = `${year}-${String(monthIdx + 1).padStart(2, '0')}`;
  const todayStr = `${monthKey}-${String(d.getDate()).padStart(2, '0')}`;

  const rent = 1800;
  const elec = 800;
  const meterFee = 300;
  const total = round2(rent + elec + meterFee);

  return {
    buildings: [
      { id: b1, name: 'Sunrise Residency', address: 'MG Road, Sector 4', defaultElecRate: 8, defaultMaintenance: 0, createdBy: 'Owner (User 1)', createdAt: now, updatedAt: now, deletedAt: '' },
      { id: b2, name: 'Green View Annex', address: 'Station Road', defaultElecRate: 8, defaultMaintenance: 0, createdBy: 'Owner (User 1)', createdAt: now, updatedAt: now, deletedAt: '' }
    ],
    rooms: [
      { id: r1, buildingId: b1, roomNumber: '02', rent: 1800, advanceDeposit: 5000, electricityRate: 8, meterCharge: 300, type: 'Single', status: 'Occupied', lastMeterReading: 100, createdAt: now, updatedAt: now, deletedAt: '' },
      { id: r2, buildingId: b1, roomNumber: '03', rent: 2200, advanceDeposit: 5000, electricityRate: 8, meterCharge: 200, type: 'Double', status: 'Available', lastMeterReading: 0, createdAt: now, updatedAt: now, deletedAt: '' },
      { id: r3, buildingId: b1, roomNumber: '04', rent: 2500, advanceDeposit: 5000, electricityRate: 8, meterCharge: 200, type: 'Single', status: 'Available', lastMeterReading: 0, createdAt: now, updatedAt: now, deletedAt: '' },
      { id: r4, buildingId: b2, roomNumber: 'G1', rent: 6000, advanceDeposit: 10000, electricityRate: 10, meterCharge: 0, type: 'Shop', status: 'Available', lastMeterReading: 0, createdAt: now, updatedAt: now, deletedAt: '' }
    ],
    tenants: [
      { id: t1, buildingId: b1, fullName: 'Rahul Sharma', contactNumber: '9876543210', job: 'Shopkeeper', aadhaarNumber: '', photoDataUrl: '', aadhaarImgDataUrl: '', aadhaarBackDataUrl: '', createdBy: 'Owner (User 1)', createdAt: now, updatedAt: now, deletedAt: '' },
      { id: t2, buildingId: '', fullName: 'Vikram Patel', contactNumber: '9825011223', job: 'Technician', aadhaarNumber: '', photoDataUrl: '', aadhaarImgDataUrl: '', aadhaarBackDataUrl: '', createdBy: 'Owner (User 1)', createdAt: now - 1000, updatedAt: now - 1000, deletedAt: '' }
    ],
    bookings: [
      { id: bk1, buildingId: b1, roomId: r1, tenantId: t1, startDate: `${monthKey}-01`, advanceDeposit: 5000, tenantRole: 'primary', electricityMode: 'meter', fixedElectricityAmount: 0, prorateFirstMonth: true, refName: '', refContact: '', notes: '', status: 'Active', moveOutDate: '', vacateNotes: '', createdBy: 'Owner (User 1)', vacatedBy: '', createdAt: now, updatedAt: now, deletedAt: '' }
    ],
    meterReadings: [
      { id: genId('mr'), buildingId: b1, roomId: r1, monthKey, readingDate: todayStr, prevReading: 0, currReading: 100, unitsUsed: 100, savedBy: 'Owner (User 1)', createdAt: now, updatedAt: now, deletedAt: '' }
    ],
    bills: [
      { id: bill1, buildingId: b1, roomId: r1, bookingId: bk1, tenantId: t1, month: monthIdx, year, rentAmount: rent, prevMeter: 0, currMeter: 100, unitsConsumed: 100, ratePerUnit: 8, elecCharge: elec, fixedElectricityAmount: null, maintenanceCharge: 0, meterCharge: meterFee, discount: 0, totalPayable: total, amountPaid: 2500, balanceDue: 400, status: 'Partial', createdBy: 'Owner (User 1)', updatedBy: 'Owner (User 1)', createdAt: now, updatedAt: now, deletedAt: '' }
    ],
    payments: [
      { id: pay1, receiptNo: '1001', billId: bill1, buildingId: b1, roomId: r1, tenantId: t1, amountReceived: 2500, paymentDate: todayStr, paymentMethod: 'Cash', notes: '', recordedBy: 'Owner (User 1)', balanceAfterPayment: 400, totalPaidAfterPayment: 2500, createdAt: now, updatedAt: now, deletedAt: '' }
    ],
    settings: {
      ...defaultSettings(),
      nextReceiptSeq: 1002,
      updatedAt: now
    }
  };
}
