/* ==========================================================================
   RentBook Permanent Storage Engine & Domain Mutations
   ========================================================================== */

import {
  billBalance,
  billMonthKey,
  billWithinBookingPeriod,
  bookingElectricity,
  bookingRent,
  calcBill,
  isPrimaryBilling,
  monthEnded,
  monthLabel,
  outstanding,
  paymentStatus,
  round2,
  vacancyBillCharge,
  vacancyFixedElectricity
} from './billing.js';
import { createLovableDataset } from './lovable-seed.js';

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
    bookingDeposits: [],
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
      alternatePhone: t.alternatePhone || '',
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
    bookingDeposits: arr(raw.bookingDeposits).map((dp) => ({
      ...dp,
      amount: num(dp.amount),
      paidOn: dp.paidOn || '',
      method: dp.method || 'Cash',
      createdAt: num(dp.createdAt),
      updatedAt: num(dp.updatedAt),
      deletedAt: dp.deletedAt || ''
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
        balanceDue: num(bl.balanceDue),
        finalBillThrough: bl.finalBillThrough || ''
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

  const tables = ['buildings', 'rooms', 'tenants', 'bookings', 'bookingDeposits', 'meterReadings', 'bills', 'payments'];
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

function addMonthsISO(isoDate, monthsToAdd) {
  const parts = String(isoDate || '').slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return '9999-12-31';
  const [y, m, d] = parts;
  const totalZeroMonths = (m - 1) + monthsToAdd;
  const targetYear = y + Math.floor(totalZeroMonths / 12);
  const targetMonth = ((totalZeroMonths % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, maxDay);
  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

/**
 * Generates due monthly bills for active primary bookings with fixed electricity.
 * Matches Lovable `supabase.rpc("generate_due_bills")` (0019): creates bill for month `n-1` once `start_date + n months <= today`.
 */
export function generateDueBillsLocal(dataset, actor = 'Owner (User 1)') {
  const todayIso = new Date().toISOString().slice(0, 10);
  const now = Date.now();
  let changed = false;

  const activePrimary = dataset.bookings.filter(
    (b) => !b.deletedAt && b.status === 'Active' && b.tenantRole === 'primary' && b.electricityMode === 'fixed'
  );

  for (const bk of activePrimary) {
    if (!bk.startDate) continue;
    const room = dataset.rooms.find((r) => r.id === bk.roomId && !r.deletedAt);
    const bld = dataset.buildings.find((b) => b.id === bk.buildingId && !b.deletedAt);
    if (!room) continue;

    for (let n = 1; n <= 120; n += 1) {
      const dueTriggerDate = addMonthsISO(bk.startDate, n);
      if (dueTriggerDate > todayIso) break;

      const billDateStr = addMonthsISO(bk.startDate, n - 1);
      const monthKey = billDateStr.slice(0, 7);
      const year = Number(monthKey.slice(0, 4));
      const month = Number(monthKey.slice(5, 7)) - 1;
      if (!Number.isFinite(year) || !Number.isFinite(month)) continue;

      const exists = dataset.bills.some(
        (bl) => !bl.deletedAt && bl.roomId === bk.roomId && bl.month === month && bl.year === year
      );
      if (exists) continue;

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
        finalBillThrough: '',
        createdBy: actor,
        updatedBy: actor,
        createdAt: now,
        updatedAt: now,
        deletedAt: ''
      });
      changed = true;
    }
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
    if (bl.deletedAt || bl.roomId !== roomId || bl.finalBillThrough) continue;
    const bk = activeBkMap.get(bl.bookingId);
    if (!bk) continue;
    // Preserve fully paid or overpaid bills
    if (Number(bl.amountPaid || 0) >= Number(bl.totalPayable || 0) - 0.005 && Number(bl.totalPayable || 0) > 0) {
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
  return createLovableDataset();
}

export function recordStayPaymentLocal(dataset, { bookingId, amount, discount = 0, paidOn, method = 'Cash', note = '', actor = 'Owner (User 1)' }) {
  const amt = round2(Number(amount));
  const disc = round2(Number(discount || 0));
  if (!Number.isFinite(amt) || amt <= 0) throw new Error('Enter a valid amount');
  if (!Number.isFinite(disc) || disc < 0) throw new Error('Enter a valid discount');
  const todayStr = new Date().toISOString().slice(0, 10);
  if (paidOn && String(paidOn).slice(0, 10) > todayStr) {
    throw new Error('Payment date cannot be in the future');
  }
  const stay = dataset.bookings.find((b) => !b.deletedAt && b.id === bookingId);
  if (!stay) throw new Error('Stay not found or unavailable');

  const allStayBills = dataset.bills
    .filter((bl) => !bl.deletedAt && bl.bookingId === bookingId)
    .sort((a, b) => billMonthKey(a).localeCompare(billMonthKey(b)) || Number(a.createdAt || 0) - Number(b.createdAt || 0));
  if (allStayBills.length === 0) throw new Error('No bills found for this stay');

  const stayBills = allStayBills.filter((bl) => outstanding(bl.totalPayable, bl.amountPaid) > 0);
  const netDue = round2(allStayBills.reduce((s, b) => s + outstanding(b.totalPayable, b.amountPaid), 0));
  const posDue = round2(stayBills.reduce((s, b) => s + outstanding(b.totalPayable, b.amountPaid), 0));
  if (disc > Math.max(0, netDue)) throw new Error('Discount cannot exceed the total due');

  let remainingDiscount = disc;
  let remainingAmount = amt;
  let lastBill = stayBills[stayBills.length - 1] || allStayBills[allStayBills.length - 1];
  let receipts = 0;
  const now = Date.now();

  if (posDue > 0) {
    for (const bill of stayBills) {
      let due = outstanding(bill.totalPayable, bill.amountPaid);
      if (remainingDiscount > 0 && due > 0) {
        const partDisc = round2(Math.min(remainingDiscount, due));
        bill.discount = round2(Number(bill.discount || 0) + partDisc);
        bill.totalPayable = Math.max(0, round2(Number(bill.totalPayable || 0) - partDisc));
        bill.balanceDue = outstanding(bill.totalPayable, bill.amountPaid);
        bill.status = paymentStatus(bill.totalPayable, bill.amountPaid);
        bill.updatedBy = actor;
        bill.updatedAt = now;
        remainingDiscount = round2(remainingDiscount - partDisc);
        due = outstanding(bill.totalPayable, bill.amountPaid);
      }
      if (remainingAmount > 0 && due > 0) {
        const isLastPositive = bill.id === stayBills[stayBills.length - 1].id && stayBills[stayBills.length - 1].id === lastBill.id;
        const partAmt = isLastPositive && remainingAmount >= due ? remainingAmount : round2(Math.min(remainingAmount, due));
        bill.amountPaid = round2(Number(bill.amountPaid || 0) + partAmt);
        bill.balanceDue = outstanding(bill.totalPayable, bill.amountPaid);
        bill.status = paymentStatus(bill.totalPayable, bill.amountPaid);
        bill.updatedBy = actor;
        bill.updatedAt = now;
        dataset.payments.unshift({
          id: genId('pay'),
          receiptNo: nextNumericReceiptNo(dataset),
          billId: bill.id,
          buildingId: bill.buildingId,
          roomId: bill.roomId,
          tenantId: bill.tenantId,
          amountReceived: partAmt,
          paymentDate: paidOn,
          paymentMethod: method || 'Cash',
          notes: note || '',
          recordedBy: actor,
          balanceAfterPayment: bill.balanceDue,
          totalPaidAfterPayment: bill.amountPaid,
          createdAt: now,
          updatedAt: now,
          deletedAt: ''
        });
        remainingAmount = round2(remainingAmount - partAmt);
        receipts += 1;
      }
    }
  }

  if (remainingAmount > 0 && lastBill) {
    lastBill.amountPaid = round2(Number(lastBill.amountPaid || 0) + remainingAmount);
    lastBill.balanceDue = outstanding(lastBill.totalPayable, lastBill.amountPaid);
    lastBill.status = paymentStatus(lastBill.totalPayable, lastBill.amountPaid);
    lastBill.updatedBy = actor;
    lastBill.updatedAt = now;
    dataset.payments.unshift({
      id: genId('pay'),
      receiptNo: nextNumericReceiptNo(dataset),
      billId: lastBill.id,
      buildingId: lastBill.buildingId,
      roomId: lastBill.roomId,
      tenantId: lastBill.tenantId,
      amountReceived: remainingAmount,
      paymentDate: paidOn,
      paymentMethod: method || 'Cash',
      notes: note || '',
      recordedBy: actor,
      balanceAfterPayment: lastBill.balanceDue,
      totalPaidAfterPayment: lastBill.amountPaid,
      createdAt: now,
      updatedAt: now,
      deletedAt: ''
    });
    receipts += 1;
  }

  if (receipts === 0) throw new Error('Payment could not be saved');
  return receipts;
}

export function vacateRoomWithFinalBillLocal(dataset, { roomId, period, currentReading, todayIso, actor = 'Owner (User 1)' }) {
  if (period !== 'today' && period !== 'month_end') throw new Error('Choose a final bill period');
  const curr = Number(currentReading);
  if (!Number.isFinite(curr) || curr < 0) throw new Error('Enter a valid current meter reading');
  const room = dataset.rooms.find((r) => !r.deletedAt && r.id === roomId);
  if (!room) throw new Error('Room not found or unavailable');

  const activeList = dataset.bookings.filter((b) => !b.deletedAt && b.roomId === roomId && b.status === 'Active');
  if (activeList.length === 0) throw new Error('No tenants are staying in this room');
  const primary = activeList.find((b) => b.tenantRole === 'primary');

  const sortedReadings = dataset.meterReadings
    .filter((m) => !m.deletedAt && m.roomId === roomId)
    .sort((a, b) => (b.readingDate || b.monthKey || '').localeCompare(a.readingDate || a.monthKey || '') || Number(b.createdAt || 0) - Number(a.createdAt || 0));
  const lastSaved = sortedReadings.length ? Number(sortedReadings[0].currReading || 0) : 0;
  if (curr < lastSaved) throw new Error(`Current reading cannot be less than the last saved reading (${lastSaved})`);

  const monthKey = todayIso.slice(0, 7);
  const year = Number(monthKey.slice(0, 4));
  const monthZero = Number(monthKey.slice(5, 7)) - 1;
  const now = Date.now();
  let billId = null;

  if (primary) {
    if (primary.startDate && primary.startDate > todayIso) throw new Error('This stay has not started yet');
    const existing = dataset.bills.find(
      (bl) => !bl.deletedAt && bl.bookingId === primary.id && bl.year === year && bl.month === monthZero
    );
    let previous = 0;
    if (existing) {
      previous = Number(existing.prevMeter || 0);
    } else {
      const priorMeterBills = dataset.bills
        .filter((b) => !b.deletedAt && b.roomId === roomId && billMonthKey(b) < monthKey && (b.fixedElectricityAmount === null || b.fixedElectricityAmount === undefined))
        .sort((a, b) => billMonthKey(b).localeCompare(billMonthKey(a)) || Number(b.createdAt || 0) - Number(a.createdAt || 0));
      if (priorMeterBills.length) {
        previous = Number(priorMeterBills[0].currMeter || 0);
      } else {
        const priorReading = sortedReadings.find((m) => m.monthKey < monthKey);
        previous = priorReading ? Number(priorReading.currReading || 0) : 0;
      }
    }

    const isFixed = primary.electricityMode === 'fixed';
    if (!isFixed && curr < previous) {
      throw new Error(`Current reading cannot be less than the previous bill reading (${previous})`);
    }

    const rentCharge = vacancyBillCharge(room.rent, primary.startDate, primary.prorateFirstMonth, todayIso, period);
    const fixedCharge = isFixed
      ? vacancyFixedElectricity(primary.fixedElectricityAmount, primary.startDate, todayIso, period)
      : null;

    const bld = dataset.buildings.find((b) => !b.deletedAt && b.id === room.buildingId);
    const maint = Number(bld?.defaultMaintenance || 0);
    const rate = fixedCharge ? fixedCharge.amount : Number(room.electricityRate || 0);
    const meterFee = fixedCharge ? 0 : Number(room.meterCharge || 0);
    const prevUsed = fixedCharge ? 0 : previous;
    const currUsed = fixedCharge ? 1 : curr;
    const existingDisc = Number(existing?.discount || 0);

    const calc = calcBill({
      rent: rentCharge.amount,
      prevReading: prevUsed,
      currReading: currUsed,
      unitRate: rate,
      maintenance: maint,
      meterCharge: meterFee,
      discount: existingDisc,
      ...(fixedCharge ? { fixedElectricity: fixedCharge.amount } : {})
    });

    if (existing && calc.total < Number(existing.amountPaid || 0)) {
      throw new Error('The final bill would be less than the amount already paid. Review the existing bill before marking this room vacant.');
    }

    if (existing) {
      existing.rentAmount = rentCharge.amount;
      existing.prevMeter = prevUsed;
      existing.currMeter = currUsed;
      existing.unitsConsumed = calc.units;
      existing.ratePerUnit = rate;
      existing.elecCharge = calc.electricity;
      existing.fixedElectricityAmount = fixedCharge ? fixedCharge.amount : null;
      existing.maintenanceCharge = maint;
      existing.meterCharge = meterFee;
      existing.totalPayable = calc.total;
      existing.balanceDue = outstanding(calc.total, existing.amountPaid);
      existing.status = paymentStatus(calc.total, existing.amountPaid);
      existing.finalBillThrough = rentCharge.through;
      existing.updatedBy = actor;
      existing.updatedAt = now;
      billId = existing.id;
    } else {
      billId = genId('bil');
      dataset.bills.unshift({
        id: billId,
        buildingId: primary.buildingId,
        roomId: room.id,
        bookingId: primary.id,
        tenantId: primary.tenantId,
        month: monthZero,
        year,
        rentAmount: rentCharge.amount,
        prevMeter: prevUsed,
        currMeter: currUsed,
        unitsConsumed: calc.units,
        ratePerUnit: rate,
        elecCharge: calc.electricity,
        fixedElectricityAmount: fixedCharge ? fixedCharge.amount : null,
        maintenanceCharge: maint,
        meterCharge: meterFee,
        discount: 0,
        totalPayable: calc.total,
        amountPaid: 0,
        balanceDue: calc.total,
        status: calc.total <= 0 ? 'Paid' : 'Unpaid',
        finalBillThrough: rentCharge.through,
        createdBy: actor,
        updatedBy: actor,
        createdAt: now,
        updatedAt: now,
        deletedAt: ''
      });
    }
  }

  const existingMr = dataset.meterReadings.find((m) => !m.deletedAt && m.roomId === roomId && m.monthKey === monthKey);
  const mrPrev = existingMr ? Number(existingMr.prevReading || 0) : lastSaved;
  if (existingMr) {
    existingMr.currReading = curr;
    existingMr.readingDate = todayIso;
    existingMr.unitsUsed = Math.max(0, round2(curr - mrPrev));
    existingMr.savedBy = actor;
    existingMr.updatedAt = now;
  } else {
    dataset.meterReadings.unshift({
      id: genId('mr'),
      buildingId: room.buildingId,
      roomId: room.id,
      monthKey,
      readingDate: todayIso,
      prevReading: mrPrev,
      currReading: curr,
      unitsUsed: Math.max(0, round2(curr - mrPrev)),
      savedBy: actor,
      createdAt: now,
      updatedAt: now,
      deletedAt: ''
    });
  }
  room.lastMeterReading = curr;
  room.updatedAt = now;

  for (const bk of activeList) {
    bk.status = 'Ended';
    bk.moveOutDate = todayIso;
    bk.vacatedBy = actor;
    bk.updatedAt = now;
  }
  recalculateRoomStatus(dataset, roomId);
  return { billId };
}

export function priorMeterReadingForMonth(readings, roomId, monthKey) {
  const mk = String(monthKey || '').slice(0, 7);
  const prevRd = (readings || [])
    .filter((r) => !r.deletedAt && r.roomId === roomId && String(r.monthKey || '') < mk)
    .sort((a, b) => String(b.monthKey || '').localeCompare(String(a.monthKey || '')) || Number(b.createdAt || 0) - Number(a.createdAt || 0))[0];
  return Number(prevRd?.currReading ?? 0);
}

export function saveMeterReadingLocal(
  dataset,
  { roomId, readingDate, currentReading, todayIso, actor = 'Owner (User 1)' }
) {
  const saveDate = String(readingDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(saveDate)) {
    throw new Error('Choose a valid meter reading date');
  }
  const today = String(todayIso || new Date().toISOString().slice(0, 10)).slice(0, 10);
  if (saveDate > today) {
    throw new Error('Future meter reading dates are not allowed');
  }
  const current = Number(currentReading);
  if (!Number.isFinite(current) || current < 0) {
    throw new Error('Enter a valid current meter reading');
  }

  const room = dataset.rooms.find((r) => !r.deletedAt && r.id === roomId);
  if (!room) throw new Error('Room not found');
  const building = dataset.buildings.find((b) => !b.deletedAt && b.id === room.buildingId);

  const saveMk = saveDate.slice(0, 7);
  const yearNum = Number(saveMk.slice(0, 4));
  const monthZero = Number(saveMk.slice(5, 7)) - 1;
  const previous = priorMeterReadingForMonth(dataset.meterReadings, roomId, saveMk);

  if (current < previous) {
    throw new Error(`Current reading cannot be less than previous reading (${previous})`);
  }

  const now = Date.now();
  const units = Math.max(0, round2(current - previous));
  const existingRd = dataset.meterReadings.find(
    (r) => !r.deletedAt && r.roomId === roomId && r.monthKey === saveMk
  );
  if (existingRd) {
    existingRd.prevReading = previous;
    existingRd.currReading = current;
    existingRd.unitsUsed = units;
    existingRd.readingDate = saveDate;
    existingRd.savedBy = actor;
    existingRd.updatedAt = now;
  } else {
    dataset.meterReadings.push({
      id: genId('mr'),
      buildingId: room.buildingId,
      roomId,
      monthKey: saveMk,
      readingDate: saveDate,
      prevReading: previous,
      currReading: current,
      unitsUsed: units,
      savedBy: actor,
      createdAt: now,
      updatedAt: now,
      deletedAt: ''
    });
  }

  const latestRd = dataset.meterReadings
    .filter((r) => !r.deletedAt && r.roomId === roomId)
    .sort(
      (a, b) =>
        (b.readingDate || b.monthKey || '').localeCompare(a.readingDate || a.monthKey || '') ||
        Number(b.createdAt || 0) - Number(a.createdAt || 0)
    )[0];
  room.lastMeterReading = Number(latestRd?.currReading ?? current);
  room.updatedAt = now;

  const primaryBookings = dataset.bookings.filter((b) => !b.deletedAt && b.roomId === roomId && isPrimaryBilling(b));
  const outMessages = [];
  let skippedReason = '';

  for (const bk of primaryBookings) {
    if (!billWithinBookingPeriod(`${saveMk}-01`, bk.startDate, today)) {
      skippedReason = 'Reading saved. No bill was made because this tenant was not staying in the room yet.';
      continue;
    }
    let targetBill = dataset.bills.find(
      (bl) => !bl.deletedAt && bl.bookingId === bk.id && bl.month === monthZero && bl.year === yearNum
    );
    if (!targetBill && !monthEnded(saveMk, today)) {
      skippedReason = `Reading saved. The ${monthLabel(`${saveMk}-01`)} bill can be made only when the month ends.`;
      continue;
    }
    const isFixed = bk.electricityMode === 'fixed';
    const fixedAmt = bookingElectricity(bk.fixedElectricityAmount, bk, saveMk);
    const rentAmt = bookingRent(room.rent, bk, saveMk);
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
      targetBill.updatedBy = actor;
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
        createdBy: actor,
        updatedBy: actor,
        createdAt: now,
        updatedAt: now,
        deletedAt: ''
      };
      dataset.bills.unshift(targetBill);
    }

    const tenant = dataset.tenants.find((t) => !t.deletedAt && t.id === bk.tenantId);
    const liveBills = liveRows(dataset.bills);
    const bal = billBalance(targetBill, liveBills);
    outMessages.push({
      tenant: tenant?.fullName || 'Tenant',
      phone: tenant?.contactNumber || '',
      building: building?.name || '',
      room: room.roomNumber,
      month: `${saveMk}-01`,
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

  return {
    monthKey: saveMk,
    readingDate: saveDate,
    previous,
    current,
    hasPrimaryBookings: primaryBookings.length > 0,
    outMessages,
    skippedReason
  };
}
