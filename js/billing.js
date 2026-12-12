/* ==========================================================================
   RentBook Domain Calculations & Filters
   Matches Lovable src/lib/{billing,billBalance,bookingRent,bookingElectricity,
   buildingRecords,meterBill,meterReadingSheet,roomAvailability,roomBookings,
   roomHistory,roomLedger,roomTenants,tenantOrder}.ts
   ========================================================================== */

export function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

export function inr(n) {
  const v = Number(n ?? 0);
  const abs = Math.abs(v);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return (v < 0 ? '-' : '') + '₹' + formatted;
}

export function inrCompact(n) {
  const v = Number(n ?? 0);
  const abs = Math.abs(v);
  return (v < 0 ? '-' : '') + '₹' + abs.toLocaleString('en-IN', {
    maximumFractionDigits: 2
  });
}

export function monthLabel(monthStr) {
  if (!monthStr) return '—';
  const normalized = monthStr.length === 7 ? `${monthStr}-01T12:00:00` : `${monthStr.slice(0, 10)}T12:00:00`;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return monthStr;
  return d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
}

export function shortDate(dateStr) {
  if (!dateStr || !String(dateStr).includes('-')) return dateStr || '—';
  const parts = String(dateStr).slice(0, 10).split('-');
  if (parts.length !== 3) return String(dateStr);
  return `${parts[2]}/${parts[1]}/${parts[0].slice(-2)}`;
}

export function dateLabel(dateStr) {
  return shortDate(dateStr);
}

export function sheetDate(dateStr) {
  return shortDate(dateStr);
}

/** Max people per room: Single = 3, any other type = 4. */
export function roomCapacity(roomType) {
  return roomType === 'Single' ? 3 : 4;
}

export function calcBill({
  rent = 0,
  prevReading = 0,
  currReading = 0,
  unitRate = 0,
  maintenance = 0,
  fixedElectricity = undefined,
  discount = 0,
  meterCharge = 0
}) {
  const fixed = fixedElectricity !== undefined && fixedElectricity !== null && fixedElectricity !== '';
  const units = fixed ? 0 : Math.max(0, Number(currReading) - Number(prevReading));
  const electricity = round2(fixed ? Math.max(0, Number(fixedElectricity || 0)) : units * Number(unitRate || 0));
  const safeMaint = Math.max(0, Number(maintenance || 0));
  const safeMeter = fixed ? 0 : Math.max(0, Number(meterCharge || 0));
  const safeDisc = Math.max(0, Number(discount || 0));
  const total = round2(Number(rent || 0) + electricity + safeMaint + safeMeter - safeDisc);
  return { units, electricity, total };
}

export function isPrimaryBilling(booking) {
  return Boolean(booking && booking.tenantRole === 'primary' && booking.status === 'Active');
}

export function outstanding(total, paid) {
  return round2(Number(total || 0) - Number(paid || 0));
}

export function paymentStatus(total, paid) {
  const p = Number(paid || 0);
  const t = Number(total || 0);
  if (p >= t - 0.005) return 'Paid';
  if (p <= 0) return 'Unpaid';
  return 'Partial';
}

/** Calendar days are inclusive; the daily-rate divisor is always 30. */
export function firstMonthRent(monthlyRent, joiningDate) {
  if (!joiningDate || joiningDate.length !== 10) return null;
  const date = new Date(`${joiningDate}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== joiningDate) return null;
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  const days = lastDay - date.getUTCDate() + 1;
  const mRent = Number(monthlyRent || 0);
  return {
    days,
    dailyRent: mRent / 30,
    rent: round2((mRent / 30) * days)
  };
}

export function bookingRent(monthlyRent, booking, billMonthYYYYMM) {
  const mRent = Number(monthlyRent || 0);
  if (!booking?.prorateFirstMonth) return mRent;
  if (!booking.startDate || booking.startDate.slice(0, 7) !== String(billMonthYYYYMM || '').slice(0, 7)) {
    return mRent;
  }
  return firstMonthRent(mRent, booking.startDate)?.rent ?? mRent;
}

/** Short joining months (< 28 days) prorate fixed electricity on a 30-day basis. */
export function bookingElectricity(monthlyAmount, booking, billMonthYYYYMM) {
  const mAmt = Number(monthlyAmount || 0);
  if (!booking?.prorateFirstMonth) return mAmt;
  if (!booking.startDate || booking.startDate.slice(0, 7) !== String(billMonthYYYYMM || '').slice(0, 7)) {
    return mAmt;
  }
  const first = firstMonthRent(mAmt, booking.startDate);
  if (!first || first.days >= 28) return mAmt;
  return first.rent;
}

export function rentPeriod(bill, booking) {
  const mk = billMonthKey(bill);
  const [yStr, mStr] = mk.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return null;
  const firstDay = `${mk}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const startDate = String(booking?.startDate || '').slice(0, 10);
  const from = booking?.prorateFirstMonth && startDate.slice(0, 7) === mk && startDate > firstDay
    ? startDate
    : firstDay;
  const finalThrough = String(bill?.finalBillThrough || '').slice(0, 10);
  const to = finalThrough.slice(0, 7) === mk && finalThrough < lastDay
    ? finalThrough
    : lastDay;
  return { from, to: to < from ? from : to };
}

export function rentPeriodLabel(bill, booking) {
  const period = rentPeriod(bill, booking);
  if (!period) return '';
  return `(${shortDate(period.from)} to ${shortDate(period.to)})`;
}

export function homeSummary({ buildings = [], rooms = [], bookings = [], bills = [] }) {
  const byBooking = new Map();
  for (const bill of bills) {
    const key = bill.bookingId || bill.id;
    byBooking.set(key, round2((byBooking.get(key) || 0) + outstanding(bill.totalPayable, bill.amountPaid)));
  }
  let totalDue = 0;
  for (const net of byBooking.values()) {
    if (net > 0) totalDue = round2(totalDue + net);
  }
  return {
    buildings: buildings.length,
    rooms: rooms.length,
    available: rooms.filter((r) => r.status === 'Available').length,
    tenants: new Set(bookings.filter((b) => b.status === 'Active').map((b) => b.tenantId).filter(Boolean)).size,
    totalDue
  };
}

export function billMonthKey(bill) {
  return `${bill.year}-${String(Number(bill.month) + 1).padStart(2, '0')}`;
}

/** Prior dues and overpayment credits stay on their original bills. */
export function billBalance(bill, allBills) {
  const targetMonth = billMonthKey(bill);
  const priorBills = (allBills || []).filter((other) => {
    if (!other || other.id === bill.id || other.deletedAt) return false;
    if (other.bookingId !== bill.bookingId) return false;
    return billMonthKey(other) < targetMonth && Math.abs(outstanding(other.totalPayable, other.amountPaid)) > 0.005;
  });
  const previousDue = round2(priorBills.reduce((s, o) => s + outstanding(o.totalPayable, o.amountPaid), 0));
  const currentDue = outstanding(bill.totalPayable, bill.amountPaid);
  return {
    priorBills,
    previousDue,
    currentDue,
    totalPayable: round2(Number(bill.totalPayable || 0) + previousDue),
    balanceDue: round2(currentDue + previousDue)
  };
}

export function buildingRecords(records, buildingId) {
  return buildingId ? (records || []).filter((r) => r.buildingId === buildingId) : [];
}

export function isRoomEmpty(room, bookings) {
  return (bookings || []).filter((b) => b.roomId === room.id && b.status === 'Active').length === 0;
}

export function canBookRoom() {
  return true;
}

export function roomBookings(bookings) {
  return (bookings || []).filter((b) => b.tenantRole !== 'roommate');
}

export function roomTenants(bookings, roomId) {
  return (bookings || [])
    .filter((b) => b.roomId === roomId && b.status === 'Active')
    .sort((a, b) => {
      if (a.tenantRole === 'primary' && b.tenantRole !== 'primary') return -1;
      if (b.tenantRole === 'primary' && a.tenantRole !== 'primary') return 1;
      return Number(a.createdAt || 0) - Number(b.createdAt || 0);
    });
}

export function tenantNumberStart(residents) {
  return residents.length > 0 && residents.every((b) => b.tenantRole === 'roommate') ? 2 : 1;
}

export function roomHistory(bookings, roomId) {
  const stays = (bookings || [])
    .filter((b) => b.roomId === roomId)
    .sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
  const responsible = roomBookings(stays);
  const mapped = responsible.map((booking, index) => {
    const next = responsible[index + 1];
    const end = booking.moveOutDate || next?.startDate || '9999-12-31';
    const residents = stays.filter(
      (stay) =>
        stay.tenantRole === 'roommate' &&
        (stay.startDate || '') <= end &&
        (stay.moveOutDate || '9999-12-31') >= (booking.startDate || '') &&
        (!next || Number(stay.createdAt || 0) < Number(next.createdAt || 0))
    );
    return { booking, residents };
  });
  return mapped.sort((a, b) => {
    const aCur = a.booking.status === 'Active' ? 0 : 1;
    const bCur = b.booking.status === 'Active' ? 0 : 1;
    if (aCur !== bCur) return aCur - bCur;
    return Number(b.booking.createdAt || 0) - Number(a.booking.createdAt || 0);
  });
}

export function roomLedger(roomId, bills, payments, bookingId = '') {
  const months = new Map();
  for (const bill of bills || []) {
    if (bill.roomId !== roomId) continue;
    if (bookingId && bill.bookingId !== bookingId) continue;
    const mk = billMonthKey(bill);
    const entry = months.get(mk) ?? {
      month: mk,
      rent: 0,
      light: 0,
      maintenance: 0,
      meterCharge: 0,
      total: 0,
      paid: 0,
      due: 0,
      lastDue: 0,
      runningDue: 0,
      bills: [],
      payments: []
    };
    entry.rent = round2(entry.rent + Number(bill.rentAmount || 0));
    entry.light = round2(entry.light + Number(bill.elecCharge || 0));
    entry.maintenance = round2(entry.maintenance + Number(bill.maintenanceCharge || 0));
    entry.meterCharge = round2(entry.meterCharge + Number(bill.meterCharge || 0));
    entry.total = round2(entry.total + Number(bill.totalPayable || 0));
    entry.paid = round2(entry.paid + Number(bill.amountPaid || 0));
    entry.due = round2(entry.due + outstanding(bill.totalPayable, bill.amountPaid));
    entry.bills.push(bill);
    months.set(mk, entry);
  }
  let runningDue = 0;
  return [...months.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((entry) => {
      const ids = new Set(entry.bills.map((b) => b.id));
      entry.payments = (payments || [])
        .filter((p) => ids.has(p.billId))
        .sort((a, b) => (a.paymentDate || '').localeCompare(b.paymentDate || '') || Number(a.createdAt || 0) - Number(b.createdAt || 0));
      const lastDue = runningDue;
      runningDue = round2(lastDue + entry.due);
      return { ...entry, lastDue, runningDue };
    });
}

export function meterReadingSheets(rooms, readings, buildingId) {
  const bRooms = (rooms || []).filter((r) => r.buildingId === buildingId);
  const roomIds = new Set(bRooms.map((r) => r.id));
  const dates = new Map();
  for (const r of readings || []) {
    if (!roomIds.has(r.roomId)) continue;
    const date = r.readingDate || (r.createdAt ? new Date(r.createdAt).toISOString().slice(0, 10) : `${r.monthKey}-01`);
    const values = dates.get(date) ?? new Map();
    values.set(r.roomId, Number(r.currReading));
    dates.set(date, values);
  }
  return [...dates.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, values]) => ({
      date,
      month: date.slice(0, 7),
      rooms: bRooms.map((room) => ({
        roomId: room.id,
        roomNumber: room.roomNumber,
        reading: values.get(room.id) ?? null
      }))
    }));
}

export function newestFirst(items) {
  return [...(items || [])].sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
}

export function billMessage({
  tenant,
  building,
  room,
  month,
  rent,
  prev,
  curr,
  rate,
  maintenance,
  meterCharge = 0,
  previousDue = 0,
  savedTotal,
  fixedElectricity
}) {
  const fixed = fixedElectricity !== undefined && fixedElectricity !== null;
  const c = calcBill({
    rent,
    prevReading: prev,
    currReading: curr,
    unitRate: rate,
    maintenance,
    meterCharge,
    ...(fixed ? { fixedElectricity } : {})
  });
  const electricity = round2(c.electricity + (fixed ? 0 : Math.max(0, meterCharge)));
  const totalPayable = round2((savedTotal ?? c.total) + previousDue);
  return [
    `Hello ${tenant},`,
    `Your bill for ${monthLabel(month)} — ${building}, Room ${room}:`,
    `Rent: ${inrCompact(rent)}`,
    `Electricity: ${inrCompact(electricity)}`,
    `Maintenance: ${inrCompact(maintenance)}`,
    ...(previousDue > 0 ? [`Previous unpaid dues: ${inrCompact(previousDue)}`] : []),
    `Total payable: ${inrCompact(totalPayable)}`
  ].join('\n');
}

export function whatsappLink(phone, text) {
  const digits = String(phone || '').replace(/\D/g, '');
  const wa = digits.length === 10 ? '91' + digits : digits;
  return `https://wa.me/${wa}?text=${encodeURIComponent(text)}`;
}

/** A month's bill can be made from meter readings only on or after that month's last day. */
export function monthEnded(month, today) {
  const mk = String(month || '').slice(0, 7);
  if (mk.length !== 7) return false;
  const y = Number(mk.slice(0, 4));
  const m = Number(mk.slice(5, 7));
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return false;
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return String(today || '') >= last;
}

/** Monthly bills include the joining month, never months before the stay. */
export function billWithinBookingPeriod(month, startDate, today) {
  const mk = String(month || '').slice(0, 7);
  const start = String(startDate || '').slice(0, 10);
  return Boolean(start && start <= String(today || '') && mk >= start.slice(0, 7));
}

export function bookingDeposits(booking, extra = []) {
  const initial = Number(booking?.advanceDeposit || 0);
  const entries = [
    ...(initial > 0 ? [{ id: 'initial', amount: initial, paidOn: booking?.startDate || '', method: 'Cash' }] : []),
    ...(extra || []).filter((e) => !e.deletedAt).map((e) => ({
      id: e.id,
      amount: Number(e.amount || 0),
      paidOn: e.paidOn || '',
      method: e.method || 'Cash'
    }))
  ].sort((a, b) => String(a.paidOn || '').localeCompare(String(b.paidOn || '')));
  return {
    entries,
    total: round2(entries.reduce((sum, entry) => sum + Number(entry.amount || 0), 0))
  };
}

export function roomTenant1Name(bookings, roomId, tenantsById) {
  const primary = roomTenants(bookings, roomId).find((b) => b.tenantRole === 'primary');
  if (!primary) return '';
  const name = (tenantsById?.get ? tenantsById.get(primary.tenantId)?.fullName : primary.tenantName || '')?.trim();
  return name || '';
}

export function searchBookingsAcrossStatuses(bookings, search, tenantsById, roomsById) {
  const q = String(search || '').trim().toLowerCase();
  const list = !q
    ? (bookings || [])
    : (bookings || []).filter((bk) => {
        const tenantName = (tenantsById?.get(bk.tenantId)?.fullName || '').toLowerCase();
        const roomNo = String(roomsById?.get(bk.roomId)?.roomNumber || '').toLowerCase();
        return tenantName.includes(q) || roomNo.includes(q);
      });
  return [...list].sort(
    (a, b) => Number(a.status !== 'Active') - Number(b.status !== 'Active') || Number(b.createdAt || 0) - Number(a.createdAt || 0)
  );
}

/** Keep departed stays in Current Bills until another primary booking starts on that room. */
export function tenantBills(bills, bookingsById, buildingId) {
  const current = [];
  const past = new Map();
  const isRebooked = (booking) => {
    if (!booking || booking.status === 'Active') return false;
    for (const next of bookingsById.values()) {
      if (
        !next.deletedAt &&
        next.roomId === booking.roomId &&
        next.id !== booking.id &&
        next.tenantRole === 'primary' &&
        (
          next.status === 'Active' ||
          (
            Number(next.createdAt || 0) > Number(booking.createdAt || 0) &&
            (!booking.moveOutDate || next.startDate >= booking.moveOutDate)
          )
        )
      ) {
        return true;
      }
    }
    return false;
  };

  for (const bill of buildingRecords(bills, buildingId)) {
    const booking = bookingsById?.get(bill.bookingId);
    if (!booking || booking.status === 'Active' || !isRebooked(booking)) {
      current.push(bill);
      continue;
    }
    const due = outstanding(bill.totalPayable, bill.amountPaid);
    if (Math.abs(due) <= 0.005) continue;
    const entry = past.get(bill.bookingId) ?? { booking, bills: [], due: 0 };
    entry.bills.push(bill);
    entry.due = round2(entry.due + due);
    past.set(bill.bookingId, entry);
  }
  const pastTenants = [...past.values()]
    .filter((entry) => entry.due > 0.005)
    .sort((a, b) => {
      const aKey = a.booking.moveOutDate || String(a.booking.createdAt || 0);
      const bKey = b.booking.moveOutDate || String(b.booking.createdAt || 0);
      return bKey.localeCompare(aKey);
    });
  return {
    current,
    pastTenants,
    pastDue: round2(pastTenants.reduce((sum, entry) => sum + entry.due, 0))
  };
}

export function vacancyBillCharge(monthly, joining, prorate, today, period) {
  const date = new Date(`${today}T00:00:00Z`);
  const monthStart = `${today.slice(0, 7)}-01`;
  const monthEnd = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  const through = period === 'today' ? today : monthEnd;
  const start = joining && joining > monthStart ? joining : monthStart;
  const days = Math.max(0, Math.round((Date.parse(`${through}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1);
  const mVal = Number(monthly || 0);
  const amount = period === 'today'
    ? round2((mVal / 30) * days)
    : bookingRent(mVal, { startDate: joining, prorateFirstMonth: prorate }, monthStart);
  return { month: monthStart, through, days, amount };
}

export function vacancyFixedElectricity(monthly, joining, today, period) {
  const charge = vacancyBillCharge(monthly, joining, false, today, period);
  const mVal = Number(monthly || 0);
  const amount = period === 'month_end'
    ? bookingElectricity(mVal, { startDate: joining, prorateFirstMonth: true }, charge.month)
    : (charge.days < 28 ? round2((mVal / 30) * charge.days) : mVal);
  return {
    ...charge,
    amount
  };
}
