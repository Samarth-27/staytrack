import React from 'react';
import { formatINR } from '../utils/paymentMonthlyReport';

/**
 * Shared Month-wise Summary table, Month pill selector, and Filter toolbar
 * used by WardenPayments and OwnerPayments.
 */
function MonthlySummaryPanel({
  monthlySummary,
  selectedMonth,
  onSelectMonth,
  statusFilter,
  onStatusChange,
  searchTerm,
  onSearchChange,
  showChannelBreakdown = false,
  actions
}) {
  return (
    <>
      <div className="monthly-toolbar">
        <div className="month-pills" role="tablist" aria-label="Filter payments by month">
          <button
            type="button"
            className={`month-pill ${selectedMonth === 'all' ? 'active' : ''}`}
            onClick={() => onSelectMonth('all')}
          >
            All Months ({monthlySummary.length})
          </button>
          {monthlySummary.map((m) => (
            <button
              key={m.month}
              type="button"
              className={`month-pill ${selectedMonth === m.month ? 'active' : ''}`}
              onClick={() => onSelectMonth(m.month)}
            >
              {m.label}
              <span className="month-pill-badge">{m.paidCount}/{m.totalCount}</span>
            </button>
          ))}
        </div>

        <div className="monthly-controls-row">
          <div className="monthly-filters">
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search student..."
              className="monthly-search-input"
              aria-label="Search student by name"
            />
            <select
              value={statusFilter}
              onChange={(e) => onStatusChange(e.target.value)}
              className="monthly-status-select"
              aria-label="Filter by payment status"
            >
              <option value="all">All Statuses</option>
              <option value="pending">Pending</option>
              <option value="pending_verification">Reviewing</option>
              <option value="paid">Paid</option>
              <option value="overdue">Overdue</option>
            </select>
          </div>
          {actions && <div className="monthly-actions">{actions}</div>}
        </div>
      </div>

      {monthlySummary.length > 0 && (
        <div className="monthly-summary-section">
          <div className="monthly-summary-header">
            <div>
              <h3>Monthly Payment Report</h3>
              <p>Click any month row to focus on that month&apos;s student ledger.</p>
            </div>
            {selectedMonth !== 'all' && (
              <button
                type="button"
                className="btn-small"
                onClick={() => onSelectMonth('all')}
              >
                Show All Months
              </button>
            )}
          </div>

          <div className="monthly-table-wrap">
            <table className="data-table monthly-summary-table">
              <thead>
                <tr>
                  <th>Month</th>
                  <th>Students</th>
                  <th>Paid</th>
                  <th>Unpaid</th>
                  {showChannelBreakdown && <th>Online</th>}
                  {showChannelBreakdown && <th>Cash</th>}
                  <th>Total</th>
                  <th>Received</th>
                  <th>Pending</th>
                  <th>Collection</th>
                  <th>View</th>
                </tr>
              </thead>
              <tbody>
                {monthlySummary.map((m) => {
                  const isSelected = selectedMonth === m.month;
                  return (
                    <tr
                      key={m.month}
                      className={isSelected ? 'monthly-row-selected' : 'monthly-row-clickable'}
                      onClick={() => onSelectMonth(isSelected ? 'all' : m.month)}
                    >
                      <td><strong>{m.label}</strong></td>
                      <td>{m.totalCount}</td>
                      <td><span className="status paid">{m.paidCount}</span></td>
                      <td>
                        <span className={`status ${m.pendingCount > 0 ? 'pending' : 'paid'}`}>
                          {m.pendingCount}
                        </span>
                      </td>
                      {showChannelBreakdown && <td className="amount">₹{formatINR(m.onlineAmount)}</td>}
                      {showChannelBreakdown && <td className="amount">₹{formatINR(m.cashAmount)}</td>}
                      <td className="amount"><strong>₹{formatINR(m.totalAmount)}</strong></td>
                      <td className="amount" style={{ color: '#34d399' }}>₹{formatINR(m.receivedAmount)}</td>
                      <td className="amount" style={{ color: m.pendingAmount > 0 ? '#fbbf24' : '#a1a1aa' }}>
                        ₹{formatINR(m.pendingAmount)}
                      </td>
                      <td>
                        <div className="collection-cell">
                          <div className="progress-bar-track">
                            <div
                              className="progress-bar-fill"
                              style={{ width: `${m.collectionRate}%` }}
                            />
                          </div>
                          <span>{m.collectionRate}%</span>
                        </div>
                      </td>
                      <td>
                        <button
                          type="button"
                          className={`btn-small ${isSelected ? 'success' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectMonth(isSelected ? 'all' : m.month);
                          }}
                        >
                          {isSelected ? 'Selected' : 'View'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

export default MonthlySummaryPanel;
