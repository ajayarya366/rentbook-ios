/* ==========================================================================
   RentBook — Payment Receipts (Valid Offline PDF + High-Res PNG + Share)
   ========================================================================== */

import { MONTHS } from './db.js';

export function formatINR(amount) {
  const num = Number(amount) || 0;
  const sign = num < 0 ? '-' : '';
  return sign + '₹' + Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2
  });
}

export function formatDate(isoStr) {
  if (!isoStr) return '—';
  const parts = String(isoStr).split('-');
  if (parts.length !== 3) return isoStr;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (Number.isNaN(d.getTime())) return isoStr;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function buildReceiptText(payment, bill, bldg, room, tenant, settings) {
  const monthLabel = bill ? `${MONTHS[bill.month]} ${bill.year}` : '—';
  const remDue = bill ? bill.balanceDue : (payment.balanceAfterPayment ?? 0);
  const landlord = settings?.landlordName || bldg?.name || 'RentBook';

  return [
    `RENT PAYMENT RECEIPT`,
    `${landlord}`,
    `Receipt No: ${payment.receiptNo}`,
    `Date: ${formatDate(payment.paymentDate)}`,
    `------------------------------`,
    `Building: ${bldg?.name || 'Building'}`,
    `Room: ${room?.roomNumber || '—'}${room?.type ? ` (${room.type})` : ''}`,
    `Tenant: ${tenant?.fullName || 'Tenant'}${tenant?.contactNumber ? ` (${tenant.contactNumber})` : ''}`,
    `Billing Month: ${monthLabel}`,
    `------------------------------`,
    bill ? `Monthly Room Rent: ${formatINR(bill.rentAmount)}` : '',
    bill ? `Electricity (${bill.prevMeter} -> ${bill.currMeter} = ${bill.unitsConsumed} units × ₹${bill.ratePerUnit}): ${formatINR(bill.elecCharge)}` : '',
    bill && Number(bill.maintenanceCharge) > 0 ? `Maintenance Charges: ${formatINR(bill.maintenanceCharge)}` : '',
    bill ? `Total Payable: ${formatINR(bill.totalPayable)}` : '',
    `------------------------------`,
    `Amount Paid (This Receipt): ${formatINR(payment.amountReceived)}`,
    bill ? `Total Paid So Far: ${formatINR(bill.amountPaid)}` : '',
    `Remaining Outstanding Due: ${formatINR(remDue)}`,
    `Payment Mode: ${payment.paymentMethod}`,
    `Recorded By: ${payment.recordedBy || 'Owner'}`,
    payment.notes ? `Note: ${payment.notes}` : '',
    settings?.upiId ? `UPI ID: ${settings.upiId}` : ''
  ].filter(Boolean).join('\n');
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

export function renderReceiptCanvas(payment, bill, bldg, room, tenant, settings) {
  const canvas = document.createElement('canvas');
  const W = 900;
  const H = 1270;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Cream-tinted outer card background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);

  // Emerald Header Banner
  const grad = ctx.createLinearGradient(0, 0, W, 200);
  grad.addColorStop(0, '#074736');
  grad.addColorStop(1, '#0B5E48');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, 205);

  ctx.fillStyle = 'rgba(255,255,255,0.78)';
  ctx.font = 'bold 20px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText('RENT PAYMENT RECEIPT', 56, 62);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 40px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText(bldg?.name || settings?.landlordName || 'RentBook Property', 56, 114);

  if (bldg?.address || settings?.landlordPhone) {
    ctx.font = '500 22px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    const sub = [bldg?.address, settings?.landlordPhone].filter(Boolean).join(' • ');
    ctx.fillText(sub, 56, 156);
  }

  // Receipt # and Date on top right
  ctx.textAlign = 'right';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 26px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText(payment.receiptNo, W - 56, 68);
  ctx.font = '500 22px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.fillText(formatDate(payment.paymentDate), W - 56, 108);
  ctx.textAlign = 'left';

  // Tenant & Room Card
  let y = 240;
  ctx.fillStyle = '#FAF8F3';
  drawRoundedRect(ctx, 56, y, W - 112, 172, 20);
  ctx.fill();
  ctx.strokeStyle = '#E8E3DA';
  ctx.lineWidth = 2;
  ctx.stroke();

  const drawPair = (label, val, x, yy) => {
    ctx.fillStyle = '#6C7871';
    ctx.font = 'bold 17px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(label.toUpperCase(), x, yy);
    ctx.fillStyle = '#17211C';
    ctx.font = 'bold 24px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(String(val).slice(0, 32), x, yy + 32);
  };

  drawPair('Tenant Name', tenant?.fullName || 'Tenant', 86, y + 44);
  drawPair('Phone', tenant?.contactNumber || '—', 480, y + 44);
  drawPair('Room', `Room ${room?.roomNumber || '—'}${room?.type ? ` (${room.type})` : ''}`, 86, y + 116);
  drawPair('Billing Month', bill ? `${MONTHS[bill.month]} ${bill.year}` : '—', 480, y + 116);

  // Itemized Bill Breakdown
  y = 468;
  ctx.fillStyle = '#6C7871';
  ctx.font = 'bold 20px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText('BILL BREAKDOWN', 56, y);
  ctx.textAlign = 'right';
  ctx.fillText('AMOUNT', W - 56, y);
  ctx.textAlign = 'left';

  y += 20;
  ctx.strokeStyle = '#E8E3DA';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(56, y);
  ctx.lineTo(W - 56, y);
  ctx.stroke();

  const drawRow = (left, right, sub = '', bold = false) => {
    y += 52;
    ctx.fillStyle = '#17211C';
    ctx.font = `${bold ? 'bold' : '500'} 24px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillText(left, 56, y);
    ctx.textAlign = 'right';
    ctx.font = `bold 24px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillText(right, W - 56, y);
    ctx.textAlign = 'left';
    if (sub) {
      y += 28;
      ctx.fillStyle = '#6C7871';
      ctx.font = '500 18px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(sub, 56, y);
    }
  };

  if (bill) {
    drawRow('Monthly Room Rent', formatINR(bill.rentAmount));
    drawRow(
      'Electricity Charges',
      formatINR(bill.elecCharge),
      `Meter: ${bill.prevMeter} → ${bill.currMeter} (${bill.unitsConsumed} units × ₹${bill.ratePerUnit}/unit)`
    );
    drawRow('Maintenance Charges', formatINR(bill.maintenanceCharge));
    y += 24;
    ctx.strokeStyle = '#E8E3DA';
    ctx.beginPath();
    ctx.moveTo(56, y);
    ctx.lineTo(W - 56, y);
    ctx.stroke();
    drawRow('Total Bill Payable', formatINR(bill.totalPayable), '', true);
    if (Number(bill.amountPaid) > Number(payment.amountReceived)) {
      drawRow('Total Paid on Bill (All Receipts)', formatINR(bill.amountPaid));
    }
  }

  // Paid Banner Box
  y += 44;
  ctx.fillStyle = '#E6F5EC';
  drawRoundedRect(ctx, 56, y, W - 112, 114, 20);
  ctx.fill();

  ctx.fillStyle = '#137947';
  ctx.font = 'bold 21px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText('AMOUNT PAID (THIS RECEIPT)', 86, y + 46);
  ctx.font = '500 19px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText(`${payment.paymentMethod} • Recorded by ${payment.recordedBy || 'Owner'}`, 86, y + 82);

  ctx.textAlign = 'right';
  ctx.font = 'bold 42px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText(formatINR(payment.amountReceived), W - 86, y + 68);
  ctx.textAlign = 'left';

  // Remaining Due Box
  const remDue = bill ? bill.balanceDue : (payment.balanceAfterPayment ?? 0);
  y += 140;
  ctx.fillStyle = remDue > 0 ? '#FDECEB' : '#FAF8F3';
  drawRoundedRect(ctx, 56, y, W - 112, 84, 18);
  ctx.fill();

  ctx.fillStyle = remDue > 0 ? '#C93A3A' : '#137947';
  ctx.font = 'bold 23px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText('REMAINING OUTSTANDING DUE', 86, y + 51);
  ctx.textAlign = 'right';
  ctx.font = 'bold 30px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText(formatINR(remDue), W - 86, y + 53);
  ctx.textAlign = 'left';

  if (payment.notes) {
    y += 116;
    ctx.fillStyle = '#6C7871';
    ctx.font = '500 19px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(`Note: ${String(payment.notes).slice(0, 68)}`, 56, y);
  }

  // Footer
  ctx.fillStyle = '#6C7871';
  ctx.font = '500 18px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.textAlign = 'center';
  const footerLine = [
    settings?.landlordName || 'RentBook',
    settings?.upiId ? `UPI: ${settings.upiId}` : '',
    'Thank you for your payment'
  ].filter(Boolean).join(' • ');
  ctx.fillText(footerLine, W / 2, H - 44);
  ctx.textAlign = 'left';

  return canvas;
}

/**
 * Pure-JS valid single-page A4 PDF builder embedding the crisp JPEG receipt image.
 * Supports ₹ rupee symbol natively via Canvas rendering and works 100% offline.
 */
export function canvasToPdfBlob(canvas) {
  const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.92);
  const base64 = jpegDataUrl.split(',')[1];
  const binStr = atob(base64);
  const jpegBytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    jpegBytes[i] = binStr.charCodeAt(i);
  }

  const pageW = 595.28; // A4 width in pt
  const pageH = 841.89; // A4 height in pt
  const margin = 28;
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

export async function shareReceiptFileOrText(payment, bill, bldg, room, tenant, settings) {
  const text = buildReceiptText(payment, bill, bldg, room, tenant, settings);
  const canvas = renderReceiptCanvas(payment, bill, bldg, room, tenant, settings);

  if (navigator.share) {
    try {
      const pdfBlob = canvasToPdfBlob(canvas);
      const pdfFile = new File([pdfBlob], `Receipt-${payment.receiptNo}.pdf`, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
        await navigator.share({ title: `Receipt ${payment.receiptNo}`, text, files: [pdfFile] });
        return 'shared';
      }

      const pngBlob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
      const pngFile = pngBlob ? new File([pngBlob], `Receipt-${payment.receiptNo}.png`, { type: 'image/png' }) : null;
      if (pngFile && navigator.canShare && navigator.canShare({ files: [pngFile] })) {
        await navigator.share({ title: `Receipt ${payment.receiptNo}`, text, files: [pngFile] });
        return 'shared';
      }

      await navigator.share({ title: `Receipt ${payment.receiptNo}`, text });
      return 'shared';
    } catch (err) {
      if (err && err.name === 'AbortError') return 'cancelled';
    }
  }

  copyToClipboard(text);
  return 'copied';
}
