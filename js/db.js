/* ==========================================================================
   RentBook Permanent Storage Engine (IndexedDB + Tombstones + JSON Backup)
   ========================================================================== */

const DB_NAME = 'rentbook_ios_v1';
const DB_VERSION = 1;
const STORE_NAME = 'kv';
const STATE_KEY = 'rentbook_dataset';

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

export const ROOM_TYPES = ['Single', 'Double', 'Triple', '1 BHK', '2 BHK', 'Shop', 'PG Bed', 'Office'];
export const PAYMENT_MODES = ['UPI', 'Cash', 'Bank Transfer', 'Cheque'];

export const DEFAULT_USERS = [
  { id: 'u1', name: 'Owner (User 1)', role: 'Admin', color: '#007AFF' },
  { id: 'u2', name: 'Partner (User 2)', role: 'Co-Owner', color: '#1D6FA5' },
  { id: 'u3', name: 'Manager (User 3)', role: 'Caretaker', color: '#B4690E' }
];

export function defaultSettings() {
  return {
    users: DEFAULT_USERS.map((u) => ({ ...u })),
    activeUserSlotId: 'u1',
    landlordName: 'RentBook Property',
    landlordPhone: '',
    upiId: '',
    receiptPrefix: 'RB',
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
  return {
    buildings: arr(raw.buildings),
    rooms: arr(raw.rooms),
    tenants: arr(raw.tenants),
    bookings: arr(raw.bookings),
    meterReadings: arr(raw.meterReadings),
    bills: arr(raw.bills),
    payments: arr(raw.payments),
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
 * Merges a remote dataset (e.g. from Google Sheets) with local IndexedDB dataset
 * using per-record updatedAt timestamps and deletedAt tombstones so 3 users
 * never resurrect deleted items or overwrite newer edits.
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
    // Keep this device's active local user slot intact
    activeUserSlotId: local.settings?.activeUserSlotId || chosenSettings?.activeUserSlotId || 'u1'
  };

  return merged;
}

/**
 * Recompute room status based on active bookings.
 * When booked -> Occupied; when all stays end -> Available.
 */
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

  return {
    buildings: [
      { id: b1, name: 'Sunrise Residency', address: 'MG Road, Sector 4', defaultElecRate: 9, defaultMaintenance: 200, createdBy: 'Owner (User 1)', createdAt: now, updatedAt: now, deletedAt: '' },
      { id: b2, name: 'Green View Annex', address: 'Station Road', defaultElecRate: 8, defaultMaintenance: 0, createdBy: 'Owner (User 1)', createdAt: now, updatedAt: now, deletedAt: '' }
    ],
    rooms: [
      { id: r1, buildingId: b1, roomNumber: '101', rent: 5500, type: 'Single', capacity: 1, status: 'Occupied', lastMeterReading: 420, createdAt: now, updatedAt: now, deletedAt: '' },
      { id: r2, buildingId: b1, roomNumber: '102', rent: 7500, type: 'Double', capacity: 2, status: 'Available', lastMeterReading: 150, createdAt: now, updatedAt: now, deletedAt: '' },
      { id: r3, buildingId: b1, roomNumber: '103', rent: 6000, type: 'Single', capacity: 1, status: 'Available', lastMeterReading: 0, createdAt: now, updatedAt: now, deletedAt: '' },
      { id: r4, buildingId: b2, roomNumber: 'G1', rent: 9000, type: 'Shop', capacity: 1, status: 'Available', lastMeterReading: 0, createdAt: now, updatedAt: now, deletedAt: '' }
    ],
    tenants: [
      { id: t1, buildingId: b1, fullName: 'Rahul Sharma', contactNumber: '9876543210', aadhaarNumber: '4521 8890 1234', photoDataUrl: '', aadhaarImgDataUrl: '', createdBy: 'Owner (User 1)', createdAt: now, updatedAt: now, deletedAt: '' },
      { id: t2, buildingId: '', fullName: 'Vikram Patel', contactNumber: '9825011223', aadhaarNumber: '7890 1122 3344', photoDataUrl: '', aadhaarImgDataUrl: '', createdBy: 'Owner (User 1)', createdAt: now, updatedAt: now, deletedAt: '' }
    ],
    bookings: [
      { id: bk1, buildingId: b1, roomId: r1, tenantId: t1, startDate: todayStr, advanceDeposit: 5500, refName: 'Suresh Sharma', refContact: '9876500001', notes: '1st floor front room', status: 'Active', moveOutDate: '', vacateNotes: '', createdBy: 'Owner (User 1)', vacatedBy: '', createdAt: now, updatedAt: now, deletedAt: '' }
    ],
    meterReadings: [
      { id: genId('mr'), buildingId: b1, roomId: r1, monthKey, prevReading: 380, currReading: 420, unitsUsed: 40, savedBy: 'Owner (User 1)', createdAt: now, updatedAt: now, deletedAt: '' }
    ],
    bills: [
      { id: bill1, buildingId: b1, roomId: r1, bookingId: bk1, tenantId: t1, month: monthIdx, year, rentAmount: 5500, prevMeter: 380, currMeter: 420, unitsConsumed: 40, ratePerUnit: 9, elecCharge: 360, maintenanceCharge: 200, totalPayable: 6060, amountPaid: 3000, balanceDue: 3060, status: 'Partial', createdBy: 'Owner (User 1)', updatedBy: 'Owner (User 1)', createdAt: now, updatedAt: now, deletedAt: '' }
    ],
    payments: [
      { id: pay1, receiptNo: 'RB-1001', billId: bill1, buildingId: b1, roomId: r1, tenantId: t1, amountReceived: 3000, paymentDate: todayStr, paymentMethod: 'UPI', notes: 'Part payment via GPay', recordedBy: 'Owner (User 1)', balanceAfterPayment: 3060, totalPaidAfterPayment: 3000, createdAt: now, updatedAt: now, deletedAt: '' }
    ],
    settings: {
      ...defaultSettings(),
      nextReceiptSeq: 1002,
      updatedAt: now
    }
  };
}
