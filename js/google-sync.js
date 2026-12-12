/* ==========================================================================
   RentBook — Google Sign-In, Google Drive & Google Sheets Sync (3 Users + Recovery)
   ========================================================================== */

import {
  emptyDataset,
  defaultSettings,
  mergeDatasets,
  normalizeDataset
} from './db.js';

const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile'
].join(' ');

const LS_CLIENT_ID = 'rb_google_client_id';
const LS_SHEET_ID = 'rb_google_spreadsheet_id';
const LS_FOLDER_ID = 'rb_google_folder_id';
const LS_TOKEN = 'rb_google_token_json';
const LS_USER = 'rb_google_user_json';
const LS_STATE = 'rb_oauth_state';
const LS_JOINED_EXPLICIT = 'rb_joined_explicit';
const CACHE_BRIDGE_NAME = 'oauth-bridge-cache';
const CACHE_BRIDGE_KEY = '/rentbook-auth-bridge';

const MAX_CELL_CHARS = 44000;

export const SHEET_SCHEMAS = {
  Buildings: ['id', 'name', 'address', 'defaultElecRate', 'defaultMaintenance', 'createdBy', 'createdAt', 'updatedAt', 'deletedAt'],
  Rooms: ['id', 'buildingId', 'roomNumber', 'rent', 'advanceDeposit', 'electricityRate', 'meterCharge', 'type', 'capacity', 'status', 'lastMeterReading', 'createdAt', 'updatedAt', 'deletedAt'],
  Tenants: ['id', 'buildingId', 'fullName', 'contactNumber', 'job', 'aadhaarNumber', 'photo1', 'photo2', 'aadhaarImg1', 'aadhaarImg2', 'aadhaarBack1', 'aadhaarBack2', 'createdBy', 'createdAt', 'updatedAt', 'deletedAt', 'alternatePhone'],
  Bookings: ['id', 'buildingId', 'roomId', 'tenantId', 'startDate', 'advanceDeposit', 'tenantRole', 'electricityMode', 'fixedElectricityAmount', 'prorateFirstMonth', 'refName', 'refContact', 'notes', 'status', 'moveOutDate', 'vacateNotes', 'createdBy', 'vacatedBy', 'createdAt', 'updatedAt', 'deletedAt'],
  BookingDeposits: ['id', 'bookingId', 'amount', 'paidOn', 'method', 'createdAt', 'updatedAt', 'deletedAt'],
  MeterReadings: ['id', 'buildingId', 'roomId', 'monthKey', 'readingDate', 'prevReading', 'currReading', 'unitsUsed', 'savedBy', 'createdAt', 'updatedAt', 'deletedAt'],
  Bills: ['id', 'buildingId', 'roomId', 'bookingId', 'tenantId', 'month', 'year', 'rentAmount', 'prevMeter', 'currMeter', 'unitsConsumed', 'ratePerUnit', 'elecCharge', 'fixedElectricityAmount', 'maintenanceCharge', 'meterCharge', 'discount', 'totalPayable', 'amountPaid', 'balanceDue', 'status', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt', 'deletedAt', 'finalBillThrough'],
  Payments: ['id', 'receiptNo', 'billId', 'buildingId', 'roomId', 'tenantId', 'amountReceived', 'paymentDate', 'paymentMethod', 'notes', 'recordedBy', 'balanceAfterPayment', 'totalPaidAfterPayment', 'createdAt', 'updatedAt', 'deletedAt'],
  Settings: ['key', 'value', 'updatedAt']
};

export function getClientId() {
  return (localStorage.getItem(LS_CLIENT_ID) || window.RENTBOOK_CONFIG?.googleClientId || '').trim();
}

export function setClientId(val) {
  const clean = String(val || '').trim();
  if (clean) localStorage.setItem(LS_CLIENT_ID, clean);
  else localStorage.removeItem(LS_CLIENT_ID);
}

export function getSpreadsheetId() {
  return (localStorage.getItem(LS_SHEET_ID) || window.RENTBOOK_CONFIG?.defaultSpreadsheetId || '').trim();
}

export function setSpreadsheetId(val) {
  const clean = String(val || '').trim();
  if (clean) localStorage.setItem(LS_SHEET_ID, clean);
  else localStorage.removeItem(LS_SHEET_ID);
}

export function getFolderId() {
  return (localStorage.getItem(LS_FOLDER_ID) || '').trim();
}

export function setFolderId(val) {
  const clean = String(val || '').trim();
  if (clean) localStorage.setItem(LS_FOLDER_ID, clean);
  else localStorage.removeItem(LS_FOLDER_ID);
}

export function isIosStandalone() {
  return window.navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
}

export function getRedirectUri() {
  return window.location.origin + window.location.pathname;
}

export function extractSpreadsheetId(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  const match = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match) return match[1];
  return s;
}

export function buildTeamInviteUrl() {
  const cid = getClientId();
  const sid = getSpreadsheetId();
  const url = new URL(getRedirectUri());
  if (sid) url.searchParams.set('join', sid);
  if (cid) url.searchParams.set('cid', cid);
  return url.toString();
}

export function consumeInviteQueryParams() {
  try {
    const params = new URLSearchParams(window.location.search);
    const join = params.get('join');
    const cid = params.get('cid');
    let changed = false;
    if (cid) {
      setClientId(cid);
      changed = true;
    }
    if (join) {
      setSpreadsheetId(extractSpreadsheetId(join));
      localStorage.setItem(LS_JOINED_EXPLICIT, '1');
      changed = true;
    }
    if (changed) {
      const cleanUrl = window.location.pathname + window.location.hash;
      window.history.replaceState(null, '', cleanUrl);
    }
    return { joined: Boolean(join), clientConfigured: Boolean(cid) };
  } catch (e) {
    return { joined: false, clientConfigured: false };
  }
}

export function getStoredToken() {
  try {
    const raw = localStorage.getItem(LS_TOKEN);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.accessToken) return null;
    if (Date.now() > Number(parsed.expiresAt || 0) - 30000) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}

export function getStoredGoogleUser() {
  try {
    const raw = localStorage.getItem(LS_USER);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

async function saveTokenEverywhere(tokenObj) {
  localStorage.setItem(LS_TOKEN, JSON.stringify(tokenObj));
  try {
    if ('caches' in window) {
      const cache = await caches.open(CACHE_BRIDGE_NAME);
      await cache.put(CACHE_BRIDGE_KEY, new Response(JSON.stringify(tokenObj)));
    }
  } catch (e) {
    // ignore cache bridge error
  }
}

export async function clearGoogleSession({ disconnectSheet = false } = {}) {
  localStorage.removeItem(LS_TOKEN);
  localStorage.removeItem(LS_USER);
  if (disconnectSheet) {
    localStorage.removeItem(LS_SHEET_ID);
    localStorage.removeItem(LS_FOLDER_ID);
  }
  try {
    if ('caches' in window) {
      const cache = await caches.open(CACHE_BRIDGE_NAME);
      await cache.delete(CACHE_BRIDGE_KEY);
    }
  } catch (e) {
    // ignore
  }
}

export async function checkOAuthRedirectAndBridge() {
  let tokenFound = null;

  // 1. Check URL hash from Google OAuth redirect (#access_token=...)
  if (window.location.hash && window.location.hash.includes('access_token=')) {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const accessToken = params.get('access_token');
    const expiresIn = Number(params.get('expires_in') || 3600);
    const state = params.get('state');
    const expectedState = localStorage.getItem(LS_STATE);

    if (accessToken && (!expectedState || !state || state === expectedState)) {
      tokenFound = {
        accessToken,
        expiresAt: Date.now() + expiresIn * 1000
      };
      localStorage.removeItem(LS_STATE);
      await saveTokenEverywhere(tokenFound);
    }
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  // 2. Check iOS Safari <-> Standalone PWA Cache API bridge
  if (!getStoredToken() && 'caches' in window) {
    try {
      const cache = await caches.open(CACHE_BRIDGE_NAME);
      const res = await cache.match(CACHE_BRIDGE_KEY);
      if (res) {
        const bridged = await res.json();
        if (bridged?.accessToken && Date.now() < Number(bridged.expiresAt || 0) - 30000) {
          localStorage.setItem(LS_TOKEN, JSON.stringify(bridged));
          tokenFound = bridged;
        }
      }
    } catch (e) {
      // ignore
    }
  }

  const active = tokenFound || getStoredToken();
  if (active) {
    await fetchAndSaveUserProfile(active.accessToken);
  }
  return Boolean(active);
}

async function fetchAndSaveUserProfile(accessToken) {
  try {
    const prevEmail = getStoredGoogleUser()?.email || '';
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (res.ok) {
      const profile = await res.json();
      const nextEmail = profile.email || '';
      if (
        prevEmail &&
        nextEmail &&
        prevEmail.toLowerCase() !== nextEmail.toLowerCase() &&
        !localStorage.getItem(LS_JOINED_EXPLICIT)
      ) {
        setSpreadsheetId('');
        setFolderId('');
      }
      localStorage.setItem(LS_USER, JSON.stringify({
        email: nextEmail,
        name: profile.name || nextEmail || 'Gmail User',
        picture: profile.picture || ''
      }));
    }
  } catch (e) {
    // ignore non-fatal profile error
  }
}

export async function signInWithGoogle({ forceConsent = false, preferRedirect = false } = {}) {
  const clientId = getClientId();
  if (!clientId) {
    const err = new Error('Please add the 1-time free Personal Gmail App Key below first (₹0, free @gmail.com only).');
    err.code = 'MISSING_CLIENT_ID';
    throw err;
  }

  // On iOS Home Screen standalone PWA, GIS popups often fail or get trapped;
  // use direct window OAuth redirect flow + Cache API bridge.
  if (preferRedirect || isIosStandalone() || !window.google?.accounts?.oauth2) {
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem(LS_STATE, state);
    const qs = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getRedirectUri(),
      response_type: 'token',
      scope: SCOPES,
      include_granted_scopes: 'true',
      prompt: forceConsent ? 'consent select_account' : 'select_account',
      state
    });
    window.location.href = `https://accounts.google.com/o/oauth2/v2/auth?${qs.toString()}`;
    return { redirected: true };
  }

  // Standard popup flow via Google Identity Services (desktop / Safari tab)
  return new Promise((resolve, reject) => {
    try {
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPES,
        callback: async (resp) => {
          if (resp.error) {
            reject(new Error(resp.error_description || resp.error));
            return;
          }
          const tokenObj = {
            accessToken: resp.access_token,
            expiresAt: Date.now() + Number(resp.expires_in || 3600) * 1000
          };
          await saveTokenEverywhere(tokenObj);
          await fetchAndSaveUserProfile(tokenObj.accessToken);
          resolve({ redirected: false, tokenObj });
        },
        error_callback: (err) => {
          reject(new Error(err?.message || 'Google sign-in popup was closed or blocked.'));
        }
      });
      client.requestAccessToken({ prompt: forceConsent ? 'consent' : '' });
    } catch (err) {
      reject(err);
    }
  });
}

async function gFetch(url, options = {}) {
  const tok = getStoredToken();
  if (!tok) {
    const err = new Error('Google session expired. Tap Sync / Sign in with Google to reconnect.');
    err.code = 'AUTH_EXPIRED';
    throw err;
  }
  const headers = new Headers(options.headers || {});
  headers.set('Authorization', `Bearer ${tok.accessToken}`);
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    await clearGoogleSession({ disconnectSheet: false });
    const err = new Error('Google session expired. Please sign in again.');
    err.code = 'AUTH_EXPIRED';
    throw err;
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : {};
  } catch (e) {
    json = { raw: text };
  }
  if (!res.ok) {
    const msg = json?.error?.message || `Google API error (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return json;
}

// ==========================================================================
// Drive Folder & Spreadsheet Discovery / Creation
// ==========================================================================

async function ensureDriveFolder() {
  const saved = getFolderId();
  if (saved) {
    try {
      const check = await gFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(saved)}?fields=id,trashed`);
      if (check?.id && !check.trashed) return check.id;
    } catch (e) {
      // ignore and recreate/find
    }
  }

  const q = encodeURIComponent("name = 'RentBook Data' and mimeType = 'application/vnd.google-apps.folder' and trashed = false");
  const list = await gFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&orderBy=modifiedTime desc`);
  if (list.files?.length > 0) {
    setFolderId(list.files[0].id);
    return list.files[0].id;
  }

  const created = await gFetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'RentBook Data',
      mimeType: 'application/vnd.google-apps.folder'
    })
  });
  setFolderId(created.id);
  return created.id;
}

export async function ensureConnectedSpreadsheet() {
  const existingId = getSpreadsheetId();
  if (existingId) {
    try {
      const meta = await gFetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(existingId)}?fields=spreadsheetId,properties.title,sheets.properties(sheetId,title)`);
      await ensureAllTabsExist(meta);
      return { spreadsheetId: meta.spreadsheetId, createdNew: false };
    } catch (err) {
      if (err.code === 'AUTH_EXPIRED') throw err;
      // If user lost access or wrong sheet ID, keep clear error if it was explicitly joined
      if (err.status === 403) {
        throw new Error('This Gmail does not have Editor access to that Google Sheet yet. Ask the owner to share it via "Invite Team".');
      }
    }
  }

  // Search Google Drive for existing 'RentBook Database' (Lost phone / reinstall recovery!)
  const q = encodeURIComponent("name = 'RentBook Database' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false");
  const list = await gFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc`);
  if (list.files?.length > 0) {
    const foundId = list.files[0].id;
    setSpreadsheetId(foundId);
    const meta = await gFetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(foundId)}?fields=spreadsheetId,properties.title,sheets.properties(sheetId,title)`);
    await ensureAllTabsExist(meta);
    return { spreadsheetId: foundId, createdNew: false, recoveredExisting: true };
  }

  // Create fresh spreadsheet inside 'RentBook Data' folder
  const folderId = await ensureDriveFolder();
  const sheetsPayload = Object.keys(SHEET_SCHEMAS).map((title) => ({
    properties: {
      title,
      gridProperties: { frozenRowCount: 1 }
    }
  }));

  const created = await gFetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      properties: { title: 'RentBook Database' },
      sheets: sheetsPayload
    })
  });

  const spreadsheetId = created.spreadsheetId;
  setSpreadsheetId(spreadsheetId);

  // Move inside RentBook Data folder
  if (folderId) {
    try {
      const fileMeta = await gFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}?fields=parents`);
      const prevParents = (fileMeta.parents || []).join(',');
      await gFetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}?addParents=${encodeURIComponent(folderId)}&removeParents=${encodeURIComponent(prevParents)}`,
        { method: 'PATCH' }
      );
    } catch (e) {
      // non-fatal
    }
  }

  // Style header rows nicely
  await writeHeadersAndStyle(created);
  return { spreadsheetId, createdNew: true };
}

async function ensureAllTabsExist(meta) {
  const existingTitles = new Set((meta.sheets || []).map((s) => s.properties.title));
  const missing = Object.keys(SHEET_SCHEMAS).filter((t) => !existingTitles.has(t));
  if (missing.length === 0) return;

  const res = await gFetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(meta.spreadsheetId)}:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requests: missing.map((title) => ({
        addSheet: {
          properties: { title, gridProperties: { frozenRowCount: 1 } }
        }
      }))
    })
  });

  const headerData = missing.map((title) => ({
    range: `${title}!A1`,
    values: [SHEET_SCHEMAS[title]]
  }));
  await gFetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(meta.spreadsheetId)}/values:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ valueInputOption: 'RAW', data: headerData })
  });

  if (res.replies) {
    const formatReqs = [];
    for (const rep of res.replies) {
      const sid = rep?.addSheet?.properties?.sheetId;
      if (sid !== undefined) {
        formatReqs.push(headerFormatRequest(sid));
      }
    }
    if (formatReqs.length) {
      await gFetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(meta.spreadsheetId)}:batchUpdate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests: formatReqs })
      });
    }
  }
}

function headerFormatRequest(sheetId) {
  return {
    repeatCell: {
      range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
      cell: {
        userEnteredFormat: {
          backgroundColor: { red: 0.0, green: 0.36, blue: 0.34 },
          textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } }
        }
      },
      fields: 'userEnteredFormat(backgroundColor,textFormat)'
    }
  };
}

async function writeHeadersAndStyle(spreadsheetMeta) {
  const spreadsheetId = spreadsheetMeta.spreadsheetId;
  const headerData = Object.entries(SHEET_SCHEMAS).map(([title, cols]) => ({
    range: `${title}!A1`,
    values: [cols]
  }));

  await gFetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ valueInputOption: 'RAW', data: headerData })
  });

  const requests = (spreadsheetMeta.sheets || []).map((s) => headerFormatRequest(s.properties.sheetId));
  if (requests.length) {
    await gFetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests })
    });
  }
}

// ==========================================================================
// Serialization & Image Cell Chunking (< 50k chars per Google Sheet cell)
// ==========================================================================

function splitCell(str) {
  const s = String(str || '');
  if (!s) return ['', ''];
  return [s.slice(0, MAX_CELL_CHARS), s.slice(MAX_CELL_CHARS, MAX_CELL_CHARS * 2)];
}

function joinCell(a, b) {
  return `${a || ''}${b || ''}`;
}

function numOrZero(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function datasetToSheetMatrices(dataset) {
  const ds = normalizeDataset(dataset);
  const toRows = (list, cols, mapper) => [cols, ...list.map(mapper)];

  return {
    Buildings: toRows(ds.buildings, SHEET_SCHEMAS.Buildings, (b) => [
      b.id, b.name || '', b.address || '', numOrZero(b.defaultElecRate), numOrZero(b.defaultMaintenance),
      b.createdBy || '', numOrZero(b.createdAt), numOrZero(b.updatedAt), b.deletedAt || ''
    ]),
    Rooms: toRows(ds.rooms, SHEET_SCHEMAS.Rooms, (r) => [
      r.id, r.buildingId || '', String(r.roomNumber || ''), numOrZero(r.rent),
      numOrZero(r.advanceDeposit), numOrZero(r.electricityRate ?? 8), numOrZero(r.meterCharge),
      r.type || 'Single', numOrZero(r.capacity || 3), r.status || 'Available', numOrZero(r.lastMeterReading),
      numOrZero(r.createdAt), numOrZero(r.updatedAt), r.deletedAt || ''
    ]),
    Tenants: toRows(ds.tenants, SHEET_SCHEMAS.Tenants, (t) => {
      const [p1, p2] = splitCell(t.photoDataUrl);
      const [a1, a2] = splitCell(t.aadhaarImgDataUrl);
      const [ab1, ab2] = splitCell(t.aadhaarBackDataUrl);
      return [
        t.id, t.buildingId || '', t.fullName || '', t.contactNumber || '', t.job || '', t.aadhaarNumber || '',
        p1, p2, a1, a2, ab1, ab2,
        t.createdBy || '', numOrZero(t.createdAt), numOrZero(t.updatedAt), t.deletedAt || '', t.alternatePhone || ''
      ];
    }),
    Bookings: toRows(ds.bookings, SHEET_SCHEMAS.Bookings, (bk) => [
      bk.id, bk.buildingId || '', bk.roomId || '', bk.tenantId || '', bk.startDate || '',
      numOrZero(bk.advanceDeposit), bk.tenantRole || 'primary', bk.electricityMode || 'meter',
      numOrZero(bk.fixedElectricityAmount), bk.prorateFirstMonth !== false ? '1' : '0',
      bk.refName || '', bk.refContact || '', bk.notes || '',
      bk.status || 'Active', bk.moveOutDate || '', bk.vacateNotes || '',
      bk.createdBy || '', bk.vacatedBy || '', numOrZero(bk.createdAt), numOrZero(bk.updatedAt), bk.deletedAt || ''
    ]),
    BookingDeposits: toRows(ds.bookingDeposits || [], SHEET_SCHEMAS.BookingDeposits, (dp) => [
      dp.id, dp.bookingId || '', numOrZero(dp.amount), dp.paidOn || '', dp.method || 'Cash',
      numOrZero(dp.createdAt), numOrZero(dp.updatedAt), dp.deletedAt || ''
    ]),
    MeterReadings: toRows(ds.meterReadings, SHEET_SCHEMAS.MeterReadings, (m) => [
      m.id, m.buildingId || '', m.roomId || '', m.monthKey || '', m.readingDate || '',
      numOrZero(m.prevReading), numOrZero(m.currReading), numOrZero(m.unitsUsed),
      m.savedBy || '', numOrZero(m.createdAt), numOrZero(m.updatedAt), m.deletedAt || ''
    ]),
    Bills: toRows(ds.bills, SHEET_SCHEMAS.Bills, (bl) => [
      bl.id, bl.buildingId || '', bl.roomId || '', bl.bookingId || '', bl.tenantId || '',
      numOrZero(bl.month), numOrZero(bl.year), numOrZero(bl.rentAmount),
      numOrZero(bl.prevMeter), numOrZero(bl.currMeter), numOrZero(bl.unitsConsumed),
      numOrZero(bl.ratePerUnit), numOrZero(bl.elecCharge),
      bl.fixedElectricityAmount !== null && bl.fixedElectricityAmount !== undefined && bl.fixedElectricityAmount !== ''
        ? numOrZero(bl.fixedElectricityAmount)
        : '',
      numOrZero(bl.maintenanceCharge), numOrZero(bl.meterCharge), numOrZero(bl.discount),
      numOrZero(bl.totalPayable), numOrZero(bl.amountPaid), numOrZero(bl.balanceDue),
      bl.status || 'Unpaid', bl.createdBy || '', bl.updatedBy || '',
      numOrZero(bl.createdAt), numOrZero(bl.updatedAt), bl.deletedAt || '', bl.finalBillThrough || ''
    ]),
    Payments: toRows(ds.payments, SHEET_SCHEMAS.Payments, (p) => [
      p.id, p.receiptNo || '', p.billId || '', p.buildingId || '', p.roomId || '', p.tenantId || '',
      numOrZero(p.amountReceived), p.paymentDate || '', p.paymentMethod || 'Cash', p.notes || '',
      p.recordedBy || '', numOrZero(p.balanceAfterPayment), numOrZero(p.totalPaidAfterPayment),
      numOrZero(p.createdAt), numOrZero(p.updatedAt), p.deletedAt || ''
    ]),
    Settings: [
      SHEET_SCHEMAS.Settings,
      ['rentbook_settings', JSON.stringify(ds.settings || defaultSettings()), numOrZero(ds.settings?.updatedAt)]
    ]
  };
}

function sheetMatricesToDataset(valueRanges) {
  const ds = emptyDataset();
  const byTitle = {};
  for (const vr of valueRanges || []) {
    const title = String(vr.range || '').split('!')[0].replace(/^'|'$/g, '');
    byTitle[title] = vr.values || [];
  }

  const parseObjects = (title) => {
    const rows = byTitle[title] || [];
    if (rows.length < 2) return [];
    const headers = rows[0];
    const out = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || !r[0]) continue;
      const obj = {};
      headers.forEach((h, idx) => {
        obj[h] = r[idx] !== undefined ? r[idx] : '';
      });
      out.push(obj);
    }
    return out;
  };

  ds.buildings = parseObjects('Buildings').map((b) => ({
    ...b,
    defaultElecRate: numOrZero(b.defaultElecRate || 8),
    defaultMaintenance: numOrZero(b.defaultMaintenance),
    createdAt: numOrZero(b.createdAt),
    updatedAt: numOrZero(b.updatedAt),
    deletedAt: b.deletedAt ? numOrZero(b.deletedAt) : ''
  }));

  ds.rooms = parseObjects('Rooms').map((r) => ({
    ...r,
    rent: numOrZero(r.rent),
    advanceDeposit: numOrZero(r.advanceDeposit),
    electricityRate: r.electricityRate !== undefined && r.electricityRate !== '' ? numOrZero(r.electricityRate) : 8,
    meterCharge: numOrZero(r.meterCharge),
    capacity: Math.max(1, numOrZero(r.capacity || 3)),
    lastMeterReading: numOrZero(r.lastMeterReading),
    createdAt: numOrZero(r.createdAt),
    updatedAt: numOrZero(r.updatedAt),
    deletedAt: r.deletedAt ? numOrZero(r.deletedAt) : ''
  }));

  ds.tenants = parseObjects('Tenants').map((t) => ({
    id: t.id,
    buildingId: t.buildingId || '',
    fullName: t.fullName,
    contactNumber: t.contactNumber,
    alternatePhone: t.alternatePhone || '',
    job: t.job || '',
    aadhaarNumber: t.aadhaarNumber,
    photoDataUrl: joinCell(t.photo1, t.photo2),
    aadhaarImgDataUrl: joinCell(t.aadhaarImg1, t.aadhaarImg2),
    aadhaarBackDataUrl: joinCell(t.aadhaarBack1, t.aadhaarBack2),
    createdBy: t.createdBy,
    createdAt: numOrZero(t.createdAt),
    updatedAt: numOrZero(t.updatedAt),
    deletedAt: t.deletedAt ? numOrZero(t.deletedAt) : ''
  }));

  ds.bookings = parseObjects('Bookings').map((bk) => ({
    ...bk,
    advanceDeposit: numOrZero(bk.advanceDeposit),
    tenantRole: bk.tenantRole === 'roommate' ? 'roommate' : 'primary',
    electricityMode: bk.electricityMode === 'fixed' ? 'fixed' : 'meter',
    fixedElectricityAmount: numOrZero(bk.fixedElectricityAmount),
    prorateFirstMonth: bk.prorateFirstMonth !== '0' && bk.prorateFirstMonth !== 'false',
    status: bk.status === 'Active' ? 'Active' : 'Ended',
    createdAt: numOrZero(bk.createdAt),
    updatedAt: numOrZero(bk.updatedAt),
    deletedAt: bk.deletedAt ? numOrZero(bk.deletedAt) : ''
  }));

  ds.bookingDeposits = parseObjects('BookingDeposits').map((dp) => ({
    ...dp,
    amount: numOrZero(dp.amount),
    paidOn: dp.paidOn || '',
    method: dp.method || 'Cash',
    createdAt: numOrZero(dp.createdAt),
    updatedAt: numOrZero(dp.updatedAt),
    deletedAt: dp.deletedAt ? numOrZero(dp.deletedAt) : ''
  }));

  ds.meterReadings = parseObjects('MeterReadings').map((m) => ({
    ...m,
    readingDate: m.readingDate || '',
    prevReading: numOrZero(m.prevReading),
    currReading: numOrZero(m.currReading),
    unitsUsed: numOrZero(m.unitsUsed),
    createdAt: numOrZero(m.createdAt),
    updatedAt: numOrZero(m.updatedAt),
    deletedAt: m.deletedAt ? numOrZero(m.deletedAt) : ''
  }));

  ds.bills = parseObjects('Bills').map((bl) => ({
    ...bl,
    month: numOrZero(bl.month),
    year: numOrZero(bl.year),
    rentAmount: numOrZero(bl.rentAmount),
    prevMeter: numOrZero(bl.prevMeter),
    currMeter: numOrZero(bl.currMeter),
    unitsConsumed: numOrZero(bl.unitsConsumed),
    ratePerUnit: numOrZero(bl.ratePerUnit),
    elecCharge: numOrZero(bl.elecCharge),
    fixedElectricityAmount: bl.fixedElectricityAmount !== undefined && bl.fixedElectricityAmount !== ''
      ? numOrZero(bl.fixedElectricityAmount)
      : null,
    maintenanceCharge: numOrZero(bl.maintenanceCharge),
    meterCharge: numOrZero(bl.meterCharge),
    discount: numOrZero(bl.discount),
    totalPayable: numOrZero(bl.totalPayable),
    amountPaid: numOrZero(bl.amountPaid),
    balanceDue: numOrZero(bl.balanceDue),
    finalBillThrough: bl.finalBillThrough || '',
    createdAt: numOrZero(bl.createdAt),
    updatedAt: numOrZero(bl.updatedAt),
    deletedAt: bl.deletedAt ? numOrZero(bl.deletedAt) : ''
  }));

  ds.payments = parseObjects('Payments').map((p) => ({
    ...p,
    amountReceived: numOrZero(p.amountReceived),
    balanceAfterPayment: numOrZero(p.balanceAfterPayment),
    totalPaidAfterPayment: numOrZero(p.totalPaidAfterPayment),
    createdAt: numOrZero(p.createdAt),
    updatedAt: numOrZero(p.updatedAt),
    deletedAt: p.deletedAt ? numOrZero(p.deletedAt) : ''
  }));

  const settingsRows = parseObjects('Settings');
  const ws = settingsRows.find((s) => s.key === 'rentbook_settings' || s.key === 'workspace_settings');
  if (ws?.value) {
    try {
      ds.settings = { ...defaultSettings(), ...JSON.parse(ws.value) };
    } catch (e) {
      // ignore
    }
  }

  return normalizeDataset(ds);
}

// ==========================================================================
// Public Sync, Restore & Team Sharing API
// ==========================================================================

export async function pullRemoteDataset(spreadsheetId) {
  const ranges = Object.keys(SHEET_SCHEMAS).map((t) => `ranges=${encodeURIComponent(`${t}!A1:AF5000`)}`).join('&');
  const res = await gFetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?${ranges}`);
  return sheetMatricesToDataset(res.valueRanges || []);
}

export async function pushDatasetToSheets(spreadsheetId, dataset) {
  const matrices = datasetToSheetMatrices(dataset);
  const ranges = Object.keys(matrices).map((t) => `${t}!A1:AF5000`);

  // Clear existing rows before writing merged matrix so deleted rows are removed cleanly
  await gFetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchClear`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ranges })
  });

  const data = Object.entries(matrices).map(([title, values]) => ({
    range: `${title}!A1`,
    values
  }));

  await gFetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ valueInputOption: 'RAW', data })
  });

  // Also keep a JSON backup snapshot inside Drive 'RentBook Data' folder if owned/accessible
  await upsertDriveJsonBackup(dataset);
}

async function upsertDriveJsonBackup(dataset) {
  try {
    const folderId = await ensureDriveFolder();
    const q = encodeURIComponent("name = 'rentbook-backup.json' and trashed = false");
    const list = await gFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`);
    const existingId = list.files?.[0]?.id;

    const metadata = existingId
      ? { name: 'rentbook-backup.json', mimeType: 'application/json' }
      : { name: 'rentbook-backup.json', mimeType: 'application/json', parents: [folderId] };

    const boundary = '-------rentbook314159265';
    const body =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: application/json\r\n\r\n` +
      `${JSON.stringify(dataset)}\r\n` +
      `--${boundary}--`;

    const url = existingId
      ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingId)}?uploadType=multipart`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';

    await gFetch(url, {
      method: existingId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body
    });
  } catch (e) {
    // Secondary JSON snapshot is best-effort; Sheets is the primary cloud DB
    console.warn('Drive JSON snapshot skipped:', e.message);
  }
}

async function pullDriveJsonBackup() {
  try {
    const q = encodeURIComponent("name = 'rentbook-backup.json' and trashed = false");
    const list = await gFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&orderBy=modifiedTime desc`);
    if (list.files?.[0]?.id) {
      const jsonText = await gFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(list.files[0].id)}?alt=media`);
      return normalizeDataset(jsonText);
    }
  } catch (e) {
    // ignore
  }
  return null;
}

export async function syncWithGoogle(localDataset, { mode = 'merge' } = {}) {
  const { spreadsheetId, createdNew, recoveredExisting } = await ensureConnectedSpreadsheet();
  localStorage.removeItem(LS_JOINED_EXPLICIT);

  if (mode === 'restore') {
    const remote = await pullRemoteDataset(spreadsheetId);
    const hasData = remote.buildings.length || remote.tenants.length || remote.bills.length;
    if (!hasData) {
      const jsonBackup = await pullDriveJsonBackup();
      if (jsonBackup) {
        return {
          spreadsheetId,
          dataset: jsonBackup,
          restoredFromBackup: true
        };
      }
    }
    return {
      spreadsheetId,
      dataset: normalizeDataset(remote),
      recoveredExisting
    };
  }

  let remote = createdNew ? emptyDataset() : await pullRemoteDataset(spreadsheetId);
  const remoteEmpty = !remote.buildings.length && !remote.tenants.length && !remote.bills.length;
  let recoveredBackup = false;
  if (remoteEmpty) {
    const jsonBackup = await pullDriveJsonBackup();
    if (jsonBackup && (jsonBackup.buildings.length || jsonBackup.tenants.length || jsonBackup.bills.length)) {
      remote = jsonBackup;
      recoveredBackup = true;
    }
  }

  const merged = mergeDatasets(localDataset, remote);
  await pushDatasetToSheets(spreadsheetId, merged);

  return {
    spreadsheetId,
    dataset: merged,
    createdNew,
    recoveredExisting: recoveredExisting || recoveredBackup
  };
}

export async function shareSpreadsheetWithTeammate(email) {
  const cleanEmail = String(email || '').trim();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('Enter a valid Gmail address.');
  }
  const { spreadsheetId } = await ensureConnectedSpreadsheet();
  await gFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}/permissions?sendNotificationEmail=true`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      role: 'writer',
      type: 'user',
      emailAddress: cleanEmail
    })
  });
  return {
    spreadsheetId,
    inviteUrl: buildTeamInviteUrl()
  };
}
