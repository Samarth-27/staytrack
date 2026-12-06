import React, { useState, useEffect, useCallback, useMemo } from 'react';
import axios from 'axios';
import { API_BASE_URL, viewProtectedScreenshot } from '../../api/config';
import MonthlySummaryPanel from '../MonthlySummaryPanel';
import BankReconcileModal from '../BankReconcileModal';
import {
  buildMonthlyReport,
  exportMonthlyPaymentPdf,
  formatINR,
  formatMonthLabel,
  getOwnerRentAmount,
  isUnpaidStatus
} from '../../utils/paymentMonthlyReport';

const API_URL = API_BASE_URL;
const CURRENT_MONTH = new Date().toISOString().slice(0, 7);

function OwnerPayments({ token }) {
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedMonth, setSelectedMonth] = useState(CURRENT_MONTH);
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [showReconcileModal, setShowReconcileModal] = useState(false);

  const fetchPayments = useCallback(async () => {
    try {
      const response = await axios.get(`${API_URL}/owner/payments`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const rows = response.data || [];
      setPayments(rows);
      if (rows.length > 0 && !rows.some((p) => p.month === CURRENT_MONTH)) {
        const latest = [...new Set(rows.map((p) => p.month).filter(Boolean))].sort((a, b) => b.localeCompare(a))[0];
        if (latest) setSelectedMonth(latest);
      }
    } catch (error) {
      console.error('Error fetching payments:', error);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    fetchPayments();
  }, [fetchPayments]);

  const monthlySummary = useMemo(
    () => buildMonthlyReport(payments, getOwnerRentAmount),
    [payments]
  );

  const monthScopedPayments = useMemo(
    () => (selectedMonth === 'all' ? payments : payments.filter((p) => p.month === selectedMonth)),
    [payments, selectedMonth]
  );

  const filteredPayments = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    return monthScopedPayments
      .filter((p) => (statusFilter === 'all' ? true : p.status === statusFilter))
      .filter((p) => (!query ? true : (p.student?.name || '').toLowerCase().includes(query)))
      .sort((a, b) =>
        (b.month || '').localeCompare(a.month || '') ||
        (a.student?.name || '').localeCompare(b.student?.name || '')
      );
  }, [monthScopedPayments, statusFilter, searchTerm]);

  const downloadPDF = () => {
    const suffix = selectedMonth === 'all' ? 'monthly-report' : selectedMonth;
    exportMonthlyPaymentPdf({
      docTitle: 'Owner Monthly Room Rent Report',
      fileName: `owner-rent-payments-${suffix}.pdf`,
      selectedMonth,
      statusFilter,
      monthlySummary,
      filteredPayments,
      detailHeaders: ['Student', 'Room', 'Month', 'Rent Amount', 'Status', 'Paid Date'],
      detailRowMapper: (p) => [
        p.student?.name || 'Unknown',
        `Room ${p.room?.roomNumber || 'Unassigned'}`,
        formatMonthLabel(p.month),
        `Rs ${formatINR(getOwnerRentAmount())}`,
        p.status === 'pending_verification' ? 'Reviewing' : p.status,
        p.paidDate ? new Date(p.paidDate).toLocaleDateString() : '-'
      ]
    });
  };

  if (loading) return <div className="loading">Loading payments...</div>;

  const rentPerRecord = getOwnerRentAmount();
  const totalAmount = monthScopedPayments.length * rentPerRecord;
  const paidCount = monthScopedPayments.filter((p) => p.status === 'paid').length;
  const paidAmount = paidCount * rentPerRecord;
  const pendingAmount = monthScopedPayments.filter((p) => isUnpaidStatus(p.status)).length * rentPerRecord;
  const duplicateRowsCount = monthScopedPayments.filter((p) => p.duplicateAlert?.isDuplicate).length;
  const activeMonthTitle = selectedMonth === 'all'
    ? 'All Months'
    : formatMonthLabel(selectedMonth);

  return (
    <div className="payments-container">
      <div className="summary-cards">
        <div className="card">
          <h4>{activeMonthTitle} Rent</h4>
          <p className="amount">₹{formatINR(totalAmount)}</p>
          <span className="card-subtext">{monthScopedPayments.length} students</span>
        </div>
        <div className="card paid">
          <h4>Received ({activeMonthTitle})</h4>
          <p className="amount">₹{formatINR(paidAmount)}</p>
          <span className="card-subtext">{paidCount} paid</span>
        </div>
        <div className="card pending">
          <h4>Pending ({activeMonthTitle})</h4>
          <p className="amount">₹{formatINR(pendingAmount)}</p>
          <span className="card-subtext">{monthScopedPayments.length - paidCount} unpaid</span>
        </div>
      </div>

      <MonthlySummaryPanel
        monthlySummary={monthlySummary}
        selectedMonth={selectedMonth}
        onSelectMonth={setSelectedMonth}
        statusFilter={statusFilter}
        onStatusChange={setStatusFilter}
        searchTerm={searchTerm}
        onSearchChange={setSearchTerm}
        showChannelBreakdown={false}
        actions={
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-primary"
              style={{ background: '#0f766e', borderColor: '#14b8a6', color: '#fff' }}
              onClick={() => setShowReconcileModal(true)}
            >
              Reconcile Bank Statement
            </button>
            <button type="button" className="btn-primary" onClick={downloadPDF}>
              Download PDF Report
            </button>
          </div>
        }
      />

      {duplicateRowsCount > 0 && (
        <div
          style={{
            marginBottom: '16px',
            padding: '12px 16px',
            borderRadius: '8px',
            background: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(248, 113, 113, 0.45)',
            color: '#fca5a5',
            fontSize: '13px',
            fontWeight: 600
          }}
        >
          Duplicate Guard Alert: {duplicateRowsCount} submission(s) match another student&apos;s UTR or screenshot in {activeMonthTitle}.
        </div>
      )}

      <div className="monthly-ledger-header">
        <h3>
          {selectedMonth === 'all'
            ? 'All Monthly Rent Records'
            : `${formatMonthLabel(selectedMonth)} — Rent Ledger`}
          <span className="ledger-count"> ({filteredPayments.length})</span>
        </h3>
      </div>

      <table className="data-table">
        <thead>
          <tr>
            <th>Student</th>
            <th>Room</th>
            <th>Month</th>
            <th>Rent</th>
            <th>Status</th>
            <th>Paid Date</th>
            <th>Rent Proof</th>
          </tr>
        </thead>
        <tbody>
          {filteredPayments.length > 0 ? (
            filteredPayments.map((payment) => (
              <tr key={payment._id}>
                <td>{payment.student?.name || 'Unknown Student'}</td>
                <td>Room {payment.room?.roomNumber || 'Unassigned'}</td>
                <td>
                  <div>{formatMonthLabel(payment.month)}</div>
                  <div className="month-code-sub">{payment.month}</div>
                </td>
                <td>
                  ₹{formatINR(rentPerRecord)}
                  {(payment.rentTransactionId || payment.messTransactionId || payment.transactionId) && (
                    <div style={{ fontSize: '11px', color: '#60a5fa', fontFamily: 'monospace', marginTop: '2px' }}>
                      UTR: {payment.rentTransactionId || payment.messTransactionId || payment.transactionId}
                    </div>
                  )}
                </td>
                <td>
                  <span className={`status ${payment.status}`}>
                    {payment.status === 'pending_verification' ? 'Reviewing' : payment.status}
                  </span>
                  {payment.duplicateAlert?.isDuplicate && (
                    <div
                      style={{
                        marginTop: '5px',
                        padding: '3px 7px',
                        borderRadius: '4px',
                        background: 'rgba(239, 68, 68, 0.16)',
                        border: '1px solid rgba(248, 113, 113, 0.45)',
                        color: '#f87171',
                        fontSize: '10px',
                        fontWeight: 700
                      }}
                      title={(payment.duplicateAlert.reasons || []).join(' | ')}
                    >
                      DUPLICATE CAUGHT
                      {payment.duplicateAlert.matchedStudentName && (
                        <div style={{ fontWeight: 500, color: '#fca5a5' }}>
                          Matches {payment.duplicateAlert.matchedStudentName}
                        </div>
                      )}
                    </div>
                  )}
                  {payment.bankReconciliation?.reconciled && (
                    <div style={{ fontSize: '10px', color: '#34d399', marginTop: '4px', fontWeight: 600 }}>
                      Bank Reconciled
                    </div>
                  )}
                </td>
                <td>
                  {payment.paidDate ? (
                    new Date(payment.paidDate).toLocaleDateString()
                  ) : payment.paymentDateTime ? (
                    <span style={{ fontSize: '11px', color: '#9ca3af' }}>
                      Paid at {new Date(payment.paymentDateTime).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}
                    </span>
                  ) : '-'}
                </td>
                <td>
                  {payment.hasScreenshot ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' }}>
                      {(payment.hasRentScreenshot || payment.rentScreenshotUrl) && (
                        <button type="button" onClick={() => viewProtectedScreenshot(payment._id, 'rent')} className="proof-link-btn">
                          View / Download
                        </button>
                      )}
                      {(!payment.hasMessScreenshot && !payment.hasRentScreenshot && !payment.messScreenshotUrl && !payment.rentScreenshotUrl && (payment.hasLegacyScreenshot || payment.screenshotUrl)) && (
                        <button type="button" onClick={() => viewProtectedScreenshot(payment._id)} className="proof-link-btn">
                          View / Download
                        </button>
                      )}
                      {!(payment.hasRentScreenshot || payment.rentScreenshotUrl) && (payment.hasMessScreenshot || payment.messScreenshotUrl) && !(payment.hasLegacyScreenshot || payment.screenshotUrl) && (
                        <span style={{ color: '#888' }}>No rent proof</span>
                      )}
                    </div>
                  ) : '-'}
                </td>
              </tr>
            ))
          ) : (
            <tr><td colSpan="7" className="no-data">No payments found</td></tr>
          )}
        </tbody>
      </table>

      <BankReconcileModal
        isOpen={showReconcileModal}
        onClose={() => setShowReconcileModal(false)}
        token={token}
        selectedMonth={selectedMonth}
        onReconciled={fetchPayments}
      />
    </div>
  );
}

export default OwnerPayments;
