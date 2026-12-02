import React, { useState, useEffect, useCallback, useMemo } from 'react';
import axios from 'axios';
import { API_BASE_URL, viewProtectedScreenshot } from '../../api/config';
import MonthlySummaryPanel from '../MonthlySummaryPanel';
import {
  buildMonthlyReport,
  exportMonthlyPaymentPdf,
  formatINR,
  formatMonthLabel,
  getOwnerRentAmount,
  isUnpaidStatus
} from '../../utils/paymentMonthlyReport';

const API_URL = API_BASE_URL;

function OwnerPayments({ token }) {
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedMonth, setSelectedMonth] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');

  const fetchPayments = useCallback(async () => {
    try {
      const response = await axios.get(`${API_URL}/owner/payments`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setPayments(response.data || []);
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
  const periodLabel = selectedMonth === 'all'
    ? `Across ${monthlySummary.length} month${monthlySummary.length === 1 ? '' : 's'}`
    : formatMonthLabel(selectedMonth);

  return (
    <div className="payments-container">
      <div className="summary-cards">
        <div className="card">
          <h4>Total Rent Expected ({periodLabel})</h4>
          <p className="amount">₹{formatINR(totalAmount)}</p>
          <span className="card-subtext">{monthScopedPayments.length} records</span>
        </div>
        <div className="card paid">
          <h4>Rent Received</h4>
          <p className="amount">₹{formatINR(paidAmount)}</p>
          <span className="card-subtext">{paidCount} paid</span>
        </div>
        <div className="card pending">
          <h4>Rent Pending</h4>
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
          <button type="button" className="btn-primary" onClick={downloadPDF}>
            Download PDF Report
          </button>
        }
      />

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
                <td>₹{formatINR(rentPerRecord)}</td>
                <td>
                  <span className={`status ${payment.status}`}>
                    {payment.status === 'pending_verification' ? 'Reviewing' : payment.status}
                  </span>
                </td>
                <td>{payment.paidDate ? new Date(payment.paidDate).toLocaleDateString() : '-'}</td>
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
    </div>
  );
}

export default OwnerPayments;
