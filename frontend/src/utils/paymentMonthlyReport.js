import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

/**
 * Convert a "YYYY-MM" string into a human-readable month label (e.g. "December 2026").
 */
export function formatMonthLabel(monthStr) {
  if (!monthStr || typeof monthStr !== 'string') return 'Unknown Month';
  const match = monthStr.trim().match(/^(\d{4})-(\d{2})$/);
  if (!match) return monthStr;
  const year = match[1];
  const monthIdx = parseInt(match[2], 10) - 1;
  if (monthIdx < 0 || monthIdx > 11) return monthStr;
  return `${MONTH_NAMES[monthIdx]} ${year}`;
}

export function formatINR(amount) {
  return Number(amount || 0).toLocaleString('en-IN');
}

export function isUnpaidStatus(status) {
  return status === 'pending' || status === 'pending_verification' || status === 'overdue';
}

export function getWardenPaymentAmount(payment) {
  return (Number(payment?.amount) || 8500) + (Number(payment?.penaltyAmount) || 0);
}

export function getRecordedPaidAmount(payment, totalAmount) {
  if (!payment) return 0;
  if (payment.status === 'paid') return totalAmount;
  const recorded = (Number(payment.onlineAmount) || 0) + (Number(payment.cashAmount) || 0);
  return Math.min(totalAmount, recorded);
}

export function getOwnerRentAmount() {
  return 3500;
}

/**
 * Aggregate an array of payment records into descending month-wise summaries.
 */
export function buildMonthlyReport(payments, getAmountFn = getWardenPaymentAmount) {
  const monthMap = new Map();

  for (const p of payments || []) {
    const monthKey = p.month || 'Unknown';
    if (!monthMap.has(monthKey)) {
      monthMap.set(monthKey, {
        month: monthKey,
        label: formatMonthLabel(monthKey),
        totalCount: 0,
        paidCount: 0,
        pendingCount: 0,
        reviewingCount: 0,
        overdueCount: 0,
        totalAmount: 0,
        receivedAmount: 0,
        pendingAmount: 0,
        onlineAmount: 0,
        cashAmount: 0,
        payments: []
      });
    }

    const bucket = monthMap.get(monthKey);
    const amt = getAmountFn(p);

    bucket.totalCount += 1;
    bucket.totalAmount += amt;
    bucket.onlineAmount += Number(p.onlineAmount) || 0;
    bucket.cashAmount += Number(p.cashAmount) || 0;
    bucket.payments.push(p);

    if (p.status === 'paid') {
      bucket.paidCount += 1;
      bucket.receivedAmount += amt;
    } else {
      const partialPaid = getAmountFn === getOwnerRentAmount
        ? Math.min(amt, Math.max(0, ((Number(p.onlineAmount) || 0) + (Number(p.cashAmount) || 0)) - 5000))
        : getRecordedPaidAmount(p, amt);
      bucket.receivedAmount += partialPaid;
      bucket.pendingAmount += Math.max(0, amt - partialPaid);
      bucket.pendingCount += 1;
      if (p.status === 'pending_verification') bucket.reviewingCount += 1;
      else if (p.status === 'overdue') bucket.overdueCount += 1;
    }
  }

  return Array.from(monthMap.values())
    .sort((a, b) => b.month.localeCompare(a.month))
    .map((m) => ({
      ...m,
      collectionRate: m.totalAmount > 0 ? Math.round((m.receivedAmount / m.totalAmount) * 100) : 0
    }));
}

/**
 * Generate a month-wise PDF report containing a Monthly Summary table followed by detailed records.
 */
export function exportMonthlyPaymentPdf({
  docTitle,
  fileName,
  selectedMonth,
  statusFilter,
  monthlySummary,
  filteredPayments,
  detailHeaders,
  detailRowMapper
}) {
  const doc = new jsPDF();
  const scopeLabel = selectedMonth === 'all' ? 'All Months' : formatMonthLabel(selectedMonth);
  const statusLabel = statusFilter && statusFilter !== 'all' ? ` | Status: ${statusFilter}` : '';

  doc.setFontSize(14);
  doc.text(docTitle, 14, 15);
  doc.setFontSize(9.5);
  doc.setTextColor(100);
  doc.text(`Period: ${scopeLabel}${statusLabel} | Generated: ${new Date().toLocaleDateString('en-IN')}`, 14, 21);
  doc.setTextColor(0);

  const summarySource = selectedMonth === 'all'
    ? monthlySummary
    : monthlySummary.filter((m) => m.month === selectedMonth);

  autoTable(doc, {
    head: [['Month', 'Students', 'Paid', 'Unpaid', 'Expected', 'Received', 'Pending', 'Rate']],
    body: summarySource.map((m) => [
      m.label,
      m.totalCount,
      m.paidCount,
      m.pendingCount,
      `Rs ${formatINR(m.totalAmount)}`,
      `Rs ${formatINR(m.receivedAmount)}`,
      `Rs ${formatINR(m.pendingAmount)}`,
      `${m.collectionRate}%`
    ]),
    startY: 26,
    styles: { fontSize: 8.5 }
  });

  const sortedDetails = [...filteredPayments].sort((a, b) =>
    (b.month || '').localeCompare(a.month || '') ||
    (a.student?.name || '').localeCompare(b.student?.name || '')
  );

  const nextY = (doc.lastAutoTable?.finalY || 40) + 10;
  doc.setFontSize(11);
  doc.text(`Detailed Records (${sortedDetails.length})`, 14, nextY);

  autoTable(doc, {
    head: [detailHeaders],
    body: sortedDetails.map(detailRowMapper),
    startY: nextY + 4,
    styles: { fontSize: 8.5 }
  });

  doc.save(fileName);
}
