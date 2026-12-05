/* ==========================================================================
   RentBook — Payment Receipts (Offline A4/A5 PDF + PNG + WhatsApp Share)
   Updated for Emerald theme, Fixed/Meter electricity, Meter fee & Discount
   ========================================================================== */

import { MONTHS } from './db.js';
import { inr, outstanding } from './billing.js';

export const formatINR = inr;

export function formatDate(isoStr) {
  if (!isoStr) return '—';
  const parts = String(isoStr).split('-');
  if (parts.length !== 3) return isoStr;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (Number.isNaN(d.getTime())) return isoStr;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function buildReceiptText(payment, bill, bldg, room, tenant, paidUpTo = null) {
  const monthLabel = bill
    ? `${MONTHS[bill.month]} ${bill.year}${bill.finalBillThrough ? ` (Final · Till ${formatDate(bill.finalBillThrough)})` : ''}`
    : '—';
  const totalPaid = paidUpTo !== null ? paidUpTo : (bill ? bill.amountPaid : payment.totalPaidAfterPayment);
  const remDue = bill ? outstanding(bill.totalPayable, totalPaid) : (payment.balanceAfterPayment ?? 0);
  const receiptNum = String(payment.receiptNo || '').startsWith('#') ? payment.receiptNo : `#${payment.receiptNo}`;
  return `Receipt ${receiptNum}: Received ${inr(payment.amountReceived)} from ${tenant?.fullName || 'Tenant'} for Room ${room?.roomNumber || '—'} (${bldg?.name || 'Building'}), ${monthLabel}. Balance due: ${inr(remDue)}.`;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
  }
  ctx.closePath();
}

export function renderReceiptCanvas(payment, bill, bldg, room, tenant, settings, paidUpTo = null) {
  const canvas = document.createElement('canvas');
  const W = 900;
  const H = 1320;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);

  // Royal Sapphire Blue Gradient Header
  const grad = ctx.createLinearGradient(0, 0, W, 200);
  grad.addColorStop(0, '#1E3A8A');
  grad.addColorStop(1, '#2563EB');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, 205);

  ctx.fillStyle = 'rgba(255,255,255,0.82)';
  ctx.font = 'bold 20px "Outfit", -apple-system, sans-serif';
  ctx.fillText('PAYMENT RECEIPT', 56, 66);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 38px "Outfit", -apple-system, sans-serif';
  ctx.fillText(bldg?.name || settings?.landlordName || 'RentBook', 56, 118);

  if (bldg?.address) {
    ctx.font = '500 22px "DM Sans", -apple-system, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillText(bldg.address, 56, 158);
  }

  const rLabel = String(payment.receiptNo || '').startsWith('RB-')
    ? payment.receiptNo
    : `Receipt #${payment.receiptNo}`;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 26px "Outfit", -apple-system, sans-serif';
  ctx.fillText(rLabel, W - 56, 68);
  ctx.font = '500 22px "DM Sans", -apple-system, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.fillText(formatDate(payment.paymentDate), W - 56, 108);
  ctx.textAlign = 'left';

  let y = 240;
  ctx.fillStyle = '#F4F7FB';
  drawRoundedRect(ctx, 56, y, W - 112, 172, 20);
  ctx.fill();
  ctx.strokeStyle = '#DCE5F2';
  ctx.lineWidth = 2;
  ctx.stroke();

  const drawPair = (label, val, x, yy) => {
    ctx.fillStyle = '#52657D';
    ctx.font = 'bold 17px "DM Sans", -apple-system, sans-serif';
    ctx.fillText(label.toUpperCase(), x, yy);
    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 24px "Outfit", -apple-system, sans-serif';
    ctx.fillText(String(val).slice(0, 32), x, yy + 32);
  };

  drawPair('Tenant', tenant?.fullName || 'Tenant', 86, y + 44);
  drawPair('Contact', tenant?.contactNumber || '—', 480, y + 44);
  drawPair('Room', `Room ${room?.roomNumber || '—'}${room?.type ? ` (${room.type})` : ''}`, 86, y + 116);
  drawPair('Bill month', bill ? `${MONTHS[bill.month]} ${bill.year}${bill.finalBillThrough ? ` · Till ${formatDate(bill.finalBillThrough)}` : ''}` : '—', 480, y + 116);

  y = 468;
  ctx.fillStyle = '#52657D';
  ctx.font = 'bold 20px "DM Sans", -apple-system, sans-serif';
  ctx.fillText('BILL BREAKDOWN', 56, y);
  ctx.textAlign = 'right';
  ctx.fillText('AMOUNT', W - 56, y);
  ctx.textAlign = 'left';

  y += 20;
  ctx.strokeStyle = '#DCE5F2';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(56, y);
  ctx.lineTo(W - 56, y);
  ctx.stroke();

  const drawRow = (left, right, sub = '', bold = false) => {
    y += 48;
    ctx.fillStyle = '#0F172A';
    ctx.font = `${bold ? 'bold' : '500'} 23px "DM Sans", -apple-system, sans-serif`;
    ctx.fillText(left, 56, y);
    ctx.textAlign = 'right';
    ctx.font = 'bold 23px "Outfit", -apple-system, sans-serif';
    ctx.fillText(right, W - 56, y);
    ctx.textAlign = 'left';
    if (sub) {
      y += 26;
      ctx.fillStyle = '#52657D';
      ctx.font = '500 18px "DM Sans", -apple-system, sans-serif';
      ctx.fillText(sub, 56, y);
    }
  };

  if (bill) {
    const isFixed = bill.fixedElectricityAmount !== null && bill.fixedElectricityAmount !== undefined;
    drawRow('Monthly room rent', inr(bill.rentAmount));
    drawRow(
      isFixed ? 'Fixed light bill' : 'Electricity',
      inr(bill.elecCharge),
      isFixed ? '' : `${bill.prevMeter} -> ${bill.currMeter} (${bill.unitsConsumed} units @ ₹${bill.ratePerUnit}/unit)`
    );
    drawRow('Maintenance', inr(bill.maintenanceCharge));
    if (Number(bill.meterCharge) > 0) {
      drawRow('Monthly meter fee', inr(bill.meterCharge));
    }
    if (Number(bill.discount) > 0) {
      drawRow('Discount', `- ${inr(bill.discount)}`);
    }
    y += 22;
    ctx.strokeStyle = '#DCE5F2';
    ctx.beginPath();
    ctx.moveTo(56, y);
    ctx.lineTo(W - 56, y);
    ctx.stroke();
    drawRow('Total bill', inr(bill.totalPayable), '', true);
  }

  const paidSoFar = paidUpTo !== null ? paidUpTo : (bill ? Number(bill.amountPaid || 0) : Number(payment.totalPaidAfterPayment || payment.amountReceived));
  const remDue = bill ? outstanding(bill.totalPayable, paidSoFar) : (payment.balanceAfterPayment ?? 0);

  y += 38;
  ctx.fillStyle = '#DBEAFE';
  drawRoundedRect(ctx, 56, y, W - 112, 114, 20);
  ctx.fill();

  ctx.fillStyle = '#1E3A8A';
  ctx.font = 'bold 21px "DM Sans", -apple-system, sans-serif';
  ctx.fillText(`AMOUNT RECEIVED (${payment.method || payment.paymentMethod})`, 86, y + 46);
  ctx.font = '500 19px "DM Sans", -apple-system, sans-serif';
  ctx.fillText(`Total paid so far: ${inr(paidSoFar)}`, 86, y + 82);

  ctx.textAlign = 'right';
  ctx.font = 'bold 40px "Outfit", -apple-system, sans-serif';
  ctx.fillText(inr(payment.amountReceived), W - 86, y + 68);
  ctx.textAlign = 'left';

  y += 136;
  ctx.fillStyle = remDue > 0 ? '#FEECEB' : '#E6F5EC';
  drawRoundedRect(ctx, 56, y, W - 112, 82, 18);
  ctx.fill();

  ctx.fillStyle = remDue > 0 ? '#DC2626' : '#16A34A';
  ctx.font = 'bold 22px "DM Sans", -apple-system, sans-serif';
  ctx.fillText('BALANCE DUE', 86, y + 49);
  ctx.textAlign = 'right';
  ctx.font = 'bold 28px "Outfit", -apple-system, sans-serif';
  ctx.fillText(inr(remDue), W - 86, y + 51);
  ctx.textAlign = 'left';

  if (payment.notes) {
    y += 110;
    ctx.fillStyle = '#52657D';
    ctx.font = '500 19px "DM Sans", -apple-system, sans-serif';
    ctx.fillText(`Note: ${String(payment.notes).slice(0, 70)}`, 56, y);
  }

  ctx.fillStyle = '#52657D';
  ctx.font = '500 18px "DM Sans", -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Computer generated receipt.', W / 2, H - 44);
  ctx.textAlign = 'left';

  return canvas;
}

export function canvasToPdfBlob(canvas) {
  const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.92);
  const base64 = jpegDataUrl.split(',')[1];
  const binStr = atob(base64);
  const jpegBytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    jpegBytes[i] = binStr.charCodeAt(i);
  }

  const pageW = 419.53; // A5 pt
  const pageH = 595.28;
  const margin = 18;
  const maxW = pageW - margin * 2;
  const maxH = pageH - margin * 2;
  const ratio = Math.min(maxW / canvas.width, maxH / canvas.height);
  const drawW = (canvas.width * ratio).toFixed(2);
  const drawH = (canvas.height * ratio).toFixed(2);
  const drawX = ((pageW - canvas.width * ratio) / 2).toFixed(2);
  const drawY = (pageH - margin - canvas.height * ratio).toFixed(2);

  const enc = new TextEncoder();
  const chunks = [];
  const offsets = [0];
  let byteLen = 0;

  const pushBytes = (u8) => {
    chunks.push(u8);
    byteLen += u8.length;
  };
  const pushStr = (s) => pushBytes(enc.encode(s));

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  const startObj = (num) => {
    offsets[num] = byteLen;
    pushStr(`${num} 0 obj\n`);
  };

  startObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  startObj(2);
  pushStr('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  startObj(3);
  pushStr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`);

  startObj(4);
  pushStr(`<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`);
  pushBytes(jpegBytes);
  pushStr('\nendstream\nendobj\n');

  const contentStream = `q\n${drawW} 0 0 ${drawH} ${drawX} ${drawY} cm\n/Im0 Do\nQ\n`;
  startObj(5);
  pushStr(`<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`);

  const xrefPos = byteLen;
  pushStr('xref\n0 6\n0000000000 65535 f \n');
  for (let i = 1; i <= 5; i++) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`);

  return new Blob(chunks, { type: 'application/pdf' });
}

export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => {});
    return true;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (e) {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

export async function shareReceiptFileOrText(payment, bill, bldg, room, tenant, settings, paidUpTo = null) {
  const text = buildReceiptText(payment, bill, bldg, room, tenant, paidUpTo);
  const canvas = renderReceiptCanvas(payment, bill, bldg, room, tenant, settings, paidUpTo);

  if (navigator.share) {
    try {
      const pdfBlob = canvasToPdfBlob(canvas);
      const pdfFile = new File([pdfBlob], `receipt-${payment.receiptNo}.pdf`, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
        await navigator.share({ title: 'Payment receipt', text, files: [pdfFile] });
        return 'shared';
      }
      await navigator.share({ title: 'Payment receipt', text });
      return 'shared';
    } catch (err) {
      if (err && err.name === 'AbortError') return 'cancelled';
    }
  }

  const digits = String(tenant?.contactNumber || '').replace(/\D/g, '');
  const wa = digits.length === 10 ? '91' + digits : digits;
  if (wa) {
    window.open(`https://wa.me/${wa}?text=${encodeURIComponent(text)}`, '_blank', 'noreferrer');
    const pdfBlob = canvasToPdfBlob(canvas);
    triggerBlobDownload(pdfBlob, `receipt-${payment.receiptNo}.pdf`);
    return 'whatsapp';
  }

  copyToClipboard(text);
  return 'copied';
}
