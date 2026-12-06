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
  getRecordedPaidAmount,
  getWardenPaymentAmount,
  isUnpaidStatus
} from '../../utils/paymentMonthlyReport';

const API_URL = API_BASE_URL;

const CURRENT_MONTH = new Date().toISOString().slice(0, 7);

function WardenPayments({ token }) {
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sendingReminders, setSendingReminders] = useState(false);
  const [selectedMonth, setSelectedMonth] = useState(CURRENT_MONTH);
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [showReconcileModal, setShowReconcileModal] = useState(false);

  const fetchPayments = useCallback(async () => {
    try {
      const response = await axios.get(`${API_URL}/warden/payments`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const rows = response.data || [];
      setPayments(rows);
      if (rows.length > 0 && !rows.some((p) => p.month === CURRENT_MONTH)) {
        const latest = [...new Set(rows.map((p) => p.month).filter(Boolean))].sort((a, b) => b.localeCompare(a))[0];
        if (latest) setSelectedMonth(latest);
      }
    } catch (error) {
      console.error('Error:', error);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    fetchPayments();
  }, [fetchPayments]);

  const handleMarkPaid = async (paymentId, verifyPartialOnly = false) => {
    try {
      await axios.put(`${API_URL}/warden/payment/${paymentId}`, { verifyPartialOnly }, {
        headers: { Authorization: `Bearer ${token}` }
      });
      fetchPayments();
    } catch (error) {
      console.error('Error marking paid:', error);
    }
  };

  const handleRejectPayment = async (paymentId) => {
    if (!window.confirm('Are you sure you want to reject this payment? The screenshot will be deleted and the student must submit it again.')) return;
    try {
      await axios.put(`${API_URL}/warden/payment/${paymentId}/reject`, {}, {
        headers: { Authorization: `Bearer ${token}` }
      });
      fetchPayments();
    } catch (error) {
      console.error('Error rejecting payment:', error);
      alert('Failed to reject payment: ' + (error.response?.data?.message || error.message));
    }
  };

  const handleWaivePenalty = async (paymentId) => {
    if (!window.confirm('Are you sure you want to waive the late fee penalty for this payment?')) return;
    try {
      await axios.put(`${API_URL}/warden/payment/${paymentId}/waive-penalty`, {}, {
        headers: { Authorization: `Bearer ${token}` }
      });
      fetchPayments();
    } catch (error) {
      console.error('Error waiving penalty:', error);
      alert('Failed to waive penalty: ' + (error.response?.data?.message || error.message));
    }
  };

  const handleSendReminders = async () => {
    setSendingReminders(true);
    try {
      const response = await axios.post(`${API_URL}/ai/notifications/remind-fees`, {}, {
        headers: { Authorization: `Bearer ${token}` }
      });
      alert(response.data.message);
    } catch (error) {
      console.error('Error sending reminders:', error);
      alert('Failed to send reminders.');
    } finally {
      setSendingReminders(false);
    }
  };

  const monthlySummary = useMemo(
    () => buildMonthlyReport(payments, getWardenPaymentAmount),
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
      docTitle: 'Warden Monthly Payment Report',
      fileName: `warden-payments-${suffix}.pdf`,
      selectedMonth,
      statusFilter,
      monthlySummary,
      filteredPayments,
      detailHeaders: ['Student', 'Month', 'Online', 'Cash', 'Total', 'Status'],
      detailRowMapper: (p) => [
        p.student?.name || 'Unknown',
        formatMonthLabel(p.month),
        `Rs ${formatINR(p.onlineAmount || 0)}`,
        `Rs ${formatINR(p.cashAmount || 0)}`,
        `Rs ${formatINR(getWardenPaymentAmount(p))}`,
        p.status === 'pending_verification' ? 'Reviewing' : p.status
      ]
    });
  };

  if (loading) return <div className="loading">Loading...</div>;

  const totalAmount = monthScopedPayments.reduce((sum, p) => sum + getWardenPaymentAmount(p), 0);
  const paidAmount = monthScopedPayments.reduce(
    (sum, p) => sum + getRecordedPaidAmount(p, getWardenPaymentAmount(p)),
    0
  );
  const pendingAmount = Math.max(0, totalAmount - paidAmount);
  const paidCount = monthScopedPayments.filter((p) => p.status === 'paid').length;
  const duplicateRowsCount = monthScopedPayments.filter((p) => p.duplicateAlert?.isDuplicate).length;
  const activeMonthTitle = selectedMonth === 'all'
    ? 'All Months'
    : formatMonthLabel(selectedMonth);

  return (
    <div className="payments-container">
      <div className="summary-cards">
        <div className="card">
          <h4>{activeMonthTitle} Fee</h4>
          <p className="amount">₹{formatINR(totalAmount)}</p>
          <span className="card-subtext">{monthScopedPayments.length} students</span>
        </div>
        <div className="card paid">
          <h4>Received ({activeMonthTitle})</h4>
          <p className="amount">₹{formatINR(paidAmount)}</p>
          <span className="card-subtext">{paidCount} fully paid</span>
        </div>
        <div className="card pending">
          <h4>Pending ({activeMonthTitle})</h4>
          <p className="amount">₹{formatINR(pendingAmount)}</p>
          <span className="card-subtext">{monthScopedPayments.length - paidCount} unpaid / partial</span>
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
        showChannelBreakdown
        actions={
          <>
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
            <button
              type="button"
              onClick={handleSendReminders}
              disabled={sendingReminders}
              className="btn-ai-reminders"
            >
              {sendingReminders ? 'Sending...' : 'AI Smart Reminders'}
            </button>
          </>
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
          Duplicate Guard Alert: {duplicateRowsCount} payment submission(s) in {activeMonthTitle} match another student&apos;s UTR or uploaded screenshot. Review highlighted rows before approving.
        </div>
      )}

      <div className="monthly-ledger-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <h3 style={{ margin: 0 }}>
          {selectedMonth === 'all'
            ? 'All Monthly Transactions'
            : `${formatMonthLabel(selectedMonth)} — Student Ledger`}
          <span className="ledger-count"> ({filteredPayments.length})</span>
        </h3>
        <button
          type="button"
          className="btn-primary"
          style={{ background: '#0f766e', borderColor: '#14b8a6', color: '#fff' }}
          onClick={() => setShowReconcileModal(true)}
        >
          Reconcile Bank Statement (ML + UTR)
        </button>
      </div>

      <table className="data-table">
        <thead>
          <tr>
            <th>Student</th>
            <th>Month</th>
            <th>Online</th>
            <th>Cash</th>
            <th>Total</th>
            <th>Proof</th>
            <th>Status</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {filteredPayments.length > 0 ? (
            filteredPayments.map((payment) => (
              <tr key={payment._id}>
                <td>{payment.student?.name || 'Unknown/Deleted Student'}</td>
                <td>
                  <div>{formatMonthLabel(payment.month)}</div>
                  <div className="month-code-sub">{payment.month}</div>
                </td>
                <td className="amount">
                  ₹{formatINR(payment.onlineAmount || 0)}
                  {(payment.messTransactionId || payment.rentTransactionId || payment.transactionId) && (
                    <div style={{ fontSize: '11px', color: '#60a5fa', fontFamily: 'monospace', marginTop: '2px' }}>
                      UTR: {payment.messTransactionId || payment.rentTransactionId || payment.transactionId}
                    </div>
                  )}
                  {(payment.paymentDateTime || payment.ocrDetails?.date) && (
                    <div style={{ fontSize: '10px', color: '#9ca3af', marginTop: '2px' }}>
                      {new Date(payment.paymentDateTime || payment.ocrDetails?.date).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}
                    </div>
                  )}
                </td>
                <td className="amount">₹{formatINR(payment.cashAmount || 0)}</td>
                <td className="amount">
                  <strong>₹{formatINR(getWardenPaymentAmount(payment))}</strong>
                  {payment.status !== 'paid' && ((payment.onlineAmount || 0) + (payment.cashAmount || 0)) > 0 && (
                    <div style={{ fontSize: '11px', color: '#fbbf24' }}>
                      Paid ₹{formatINR((payment.onlineAmount || 0) + (payment.cashAmount || 0))} · Due ₹{formatINR(Math.max(0, getWardenPaymentAmount(payment) - ((payment.onlineAmount || 0) + (payment.cashAmount || 0))))}
                    </div>
                  )}
                  {payment.penaltyAmount > 0 && (
                    <div style={{ fontSize: '12px', color: '#f87171' }}>
                      Inc. ₹{formatINR(payment.penaltyAmount)} Late Fee
                    </div>
                  )}
                </td>
                <td>
                  {payment.hasScreenshot ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' }}>
                      {(payment.hasMessScreenshot || payment.messScreenshotUrl) && (
                        <button type="button" onClick={() => viewProtectedScreenshot(payment._id, 'mess')} className="proof-link-btn">
                          Mess Proof
                        </button>
                      )}
                      {(payment.hasRentScreenshot || payment.rentScreenshotUrl) && (
                        <button type="button" onClick={() => viewProtectedScreenshot(payment._id, 'rent')} className="proof-link-btn">
                          Rent Proof
                        </button>
                      )}
                      {(!payment.hasMessScreenshot && !payment.hasRentScreenshot && !payment.messScreenshotUrl && !payment.rentScreenshotUrl && (payment.hasLegacyScreenshot || payment.screenshotUrl)) && (
                        <button type="button" onClick={() => viewProtectedScreenshot(payment._id)} className="proof-link-btn">
                          View Proof
                        </button>
                      )}
                    </div>
                  ) : '-'}
                </td>
                <td>
                  <span className={`status ${payment.status}`}>
                    {payment.status === 'pending_verification'
                      ? 'Reviewing'
                      : payment.status === 'pending' && ((payment.onlineAmount || 0) + (payment.cashAmount || 0)) > 0
                        ? 'Half Paid'
                        : payment.status}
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
                        fontWeight: 700,
                        lineHeight: 1.3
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
                  {isUnpaidStatus(payment.status) ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                      <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
                        <button type="button" className="btn-small success" onClick={() => handleMarkPaid(payment._id, false)}>
                          {payment.status === 'pending_verification' ? 'Approve Full' : 'Mark Paid'}
                        </button>
                        {payment.status === 'pending_verification' &&
                          ((payment.onlineAmount || 0) + (payment.cashAmount || 0)) > 0 &&
                          ((payment.onlineAmount || 0) + (payment.cashAmount || 0)) < getWardenPaymentAmount(payment) && (
                          <button type="button" className="btn-small" onClick={() => handleMarkPaid(payment._id, true)}>
                            Verify Half
                          </button>
                        )}
                        {payment.status === 'pending_verification' && (
                          <button type="button" className="btn-small danger" onClick={() => handleRejectPayment(payment._id)}>
                            Reject
                          </button>
                        )}
                      </div>
                      {payment.penaltyAmount > 0 && (payment.status === 'pending' || payment.status === 'overdue') && (
                        <button
                          type="button"
                          className="btn-small"
                          style={{ backgroundColor: '#f39c12', color: '#fff', border: 'none' }}
                          onClick={() => handleWaivePenalty(payment._id)}
                        >
                          Waive Penalty
                        </button>
                      )}
                    </div>
                  ) : (
                    <span>✓</span>
                  )}
                </td>
              </tr>
            ))
          ) : (
            <tr><td colSpan="8" className="no-data">No payments found for this selection</td></tr>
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

export default WardenPayments;
