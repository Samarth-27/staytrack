import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { API_BASE_URL, viewProtectedScreenshot } from '../../api/config';
import { generateFeeReceiptPDF, formatMonthName } from '../../utils/feeReceiptGenerator';

const API_URL = API_BASE_URL;

function StudentPayments({ token, user }) {
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [downloadingId, setDownloadingId] = useState(null);
  const [receiptToast, setReceiptToast] = useState(null);

  const [form, setForm] = useState({
    month: new Date().toISOString().slice(0, 7),
    messTransactionId: '',
    messScreenshotUrl: '',
    rentTransactionId: '',
    rentScreenshotUrl: '',
    penaltyAmount: 0
  });
  const [messMode, setMessMode] = useState('');
  const [rentMode, setRentMode] = useState('');

  const today = new Date();
  const dayOfMonth = today.getDate();
  const showWarning = dayOfMonth >= 5 && dayOfMonth <= 8;

  const handlePayNow = (payment) => {
    setForm({
      month: payment.month,
      messTransactionId: '',
      messScreenshotUrl: '',
      rentTransactionId: '',
      rentScreenshotUrl: '',
      penaltyAmount: payment.penaltyAmount || 0
    });
    setShowForm(true);
  };

  useEffect(() => {
    fetchPayments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchPayments = async () => {
    try {
      const response = await axios.get(`${API_URL}/student/payments`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setPayments(response.data);
    } catch (error) {
      console.error('Error:', error);
    } finally {
      setLoading(false);
    }
  };

  const compressImage = (file) => {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (event) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const MAX_WIDTH = 800;
          let width = img.width;
          let height = img.height;

          if (width > MAX_WIDTH) {
            height = Math.round((height * MAX_WIDTH) / width);
            width = MAX_WIDTH;
          }

          canvas.width = width;
          canvas.height = height;

          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);

          // Compress to JPEG with 70% quality
          const compressedDataUrl = canvas.toDataURL('image/jpeg', 0.7);
          resolve(compressedDataUrl);
        };
        img.src = event.target.result;
      };
      reader.readAsDataURL(file);
    });
  };

  const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const MAX_RAW_FILE_BYTES = 5 * 1024 * 1024;

  const handleProofFileChange = async (e, targetField) => {
    const file = e.target.files[0];
    if (!file) return;
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      alert('Invalid file type. Only JPEG, PNG, and WebP images are permitted.');
      e.target.value = '';
      return;
    }
    if (file.size > MAX_RAW_FILE_BYTES) {
      alert('Image file exceeds maximum 5 MB limit.');
      e.target.value = '';
      return;
    }
    try {
      const compressedBase64 = await compressImage(file);
      setForm(prev => ({ ...prev, [targetField]: compressedBase64 }));
    } catch (err) {
      console.error('Error compressing image', err);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const penalty = form.penaltyAmount || 0;
    const onlineAmount = (messMode === 'online' ? 5000 : 0) + (rentMode === 'online' ? 3500 + penalty : 0);
    const cashAmount = (messMode === 'cash' ? 5000 : 0) + (rentMode === 'cash' ? 3500 + penalty : 0);
    
    try {
      await axios.post(`${API_URL}/student/payment`, { 
        ...form, 
        onlineAmount, 
        cashAmount, 
        messMode, 
        rentMode 
      }, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setForm({ month: new Date().toISOString().slice(0, 7), messTransactionId: '', messScreenshotUrl: '', rentTransactionId: '', rentScreenshotUrl: '' });
      setMessMode('');
      setRentMode('');
      setShowForm(false);
      fetchPayments();
    } catch (error) {
      console.error('Error:', error);
      alert('Payment failed: ' + (error.response?.data?.message || error.message));
    }
  };

  const handleDownloadReceipt = (payment) => {
    try {
      setDownloadingId(payment._id);
      const { fileName, receiptNumber } = generateFeeReceiptPDF(payment, user, { action: 'download' });
      setReceiptToast({
        type: 'success',
        text: `Fee Receipt #${receiptNumber} for ${formatMonthName(payment.month)} downloaded successfully (${fileName})!`
      });
      setTimeout(() => {
        setReceiptToast(null);
      }, 6000);
    } catch (err) {
      console.error('Error generating fee receipt:', err);
      alert('Failed to generate fee receipt PDF: ' + (err.message || 'Unknown error'));
    } finally {
      setDownloadingId(null);
    }
  };

  if (loading) return <div className="loading">Loading payments...</div>;

  const paidPayments = payments.filter(p => p.status === 'paid');
  const totalPaid = paidPayments.reduce((sum, p) => sum + (p.amount || 8500) + (p.penaltyAmount || 0), 0);
  const latestPaid = paidPayments.length > 0 ? paidPayments[0] : null;

  return (
    <div className="payments-container">
      <div className="summary-cards">
        <div className="card">
          <h4>Standard Rent</h4>
          <p className="amount">₹8500</p>
        </div>
        <div className="card pending">
          <h4>Pending Months</h4>
          <p className="amount">{payments.filter(p => p.status === 'pending').length}</p>
        </div>
        <div className="card paid">
          <h4>Total Paid</h4>
          <p className="amount">₹{totalPaid}</p>
        </div>
        {latestPaid && (
          <div className="card receipt-summary-card">
            <h4>Official Receipt</h4>
            <button 
              type="button"
              className="btn-quick-receipt"
              onClick={() => handleDownloadReceipt(latestPaid)}
              disabled={downloadingId === latestPaid._id}
              title={`Download official fee receipt for ${formatMonthName(latestPaid.month)}`}
            >
              📄 {downloadingId === latestPaid._id ? 'Generating...' : `Latest (${formatMonthName(latestPaid.month)})`}
            </button>
          </div>
        )}
      </div>

      {receiptToast && (
        <div className={`receipt-toast ${receiptToast.type}`}>
          <div className="toast-content">
            <span className="toast-icon">✓</span>
            <span>{receiptToast.text}</span>
          </div>
          <button className="toast-dismiss" onClick={() => setReceiptToast(null)}>✕</button>
        </div>
      )}

      <div style={{ margin: '20px 0' }}>
        <button className="btn-primary" onClick={() => setShowForm(!showForm)}>
          {showForm ? '✕ Cancel Payment' : '➕ Make New Payment'}
        </button>
      </div>

      {showWarning && (
        <div style={{ background: '#fff3cd', color: '#856404', padding: '15px', borderRadius: '8px', marginBottom: '20px', border: '1px solid #ffeeba' }}>
          <strong>⚠️ Warning:</strong> Please submit your current month's fee by the 8th. A ₹100 penalty will be applied to late payments starting from the 9th.
        </div>
      )}

      {showForm && (
        <form className="form-card" onSubmit={handleSubmit} style={{ background: 'var(--bg-surface)', padding: '20px', borderRadius: '8px', marginBottom: '20px' }}>
          <h3>Submit Payment Details</h3>
          
          <div className="form-group">
            <label>Payment Month</label>
            <input
              type="month"
              value={form.month}
              onChange={(e) => setForm({ ...form, month: e.target.value })}
              required
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px', marginBottom: '24px' }}>
            <div className="form-group">
              <label>Mess Fee (₹5000)</label>
              <select value={messMode} onChange={(e) => setMessMode(e.target.value)} required>
                <option value="" disabled>Select payment method</option>
                <option value="online">Pay Online</option>
                <option value="cash">Pay Cash (To Warden)</option>
              </select>
            </div>
            <div className="form-group">
              <label>Room Rent (₹3500) {form.penaltyAmount > 0 && <span style={{color: 'red'}}>+ ₹{form.penaltyAmount} Late Fee</span>}</label>
              <select value={rentMode} onChange={(e) => setRentMode(e.target.value)} required>
                <option value="" disabled>Select payment method</option>
                <option value="online">Pay Online</option>
                <option value="cash">Pay Cash (To Warden)</option>
              </select>
            </div>
          </div>
          
          {messMode === 'online' && (
            <div style={{ padding: '20px', background: 'var(--bg-base)', borderRadius: '8px', border: '1px solid var(--border-strong)', marginBottom: '20px' }}>
              <h4 style={{ marginBottom: '16px', color: 'var(--warning)' }}>Mess Fee - Online Proof</h4>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '15px' }}>
                <div className="form-group">
                  <label>Transaction ID</label>
                  <input
                    type="text"
                    value={form.messTransactionId}
                    onChange={(e) => setForm({ ...form, messTransactionId: e.target.value })}
                    placeholder="E.g., TXN123456789"
                    required={true}
                  />
                </div>

                <div className="form-group">
                  <label>Upload Screenshot (JPEG, PNG, WebP)</label>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => handleProofFileChange(e, 'messScreenshotUrl')}
                    required={!form.messScreenshotUrl}
                  />
                  {form.messScreenshotUrl && (
                    <div style={{ marginTop: '10px' }}>
                      <img src={form.messScreenshotUrl} alt="Mess UPI payment receipt screenshot preview" style={{ maxWidth: '200px', borderRadius: '8px', border: '1px solid var(--border-dim)' }} />
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {rentMode === 'online' && (
            <div style={{ padding: '20px', background: 'var(--bg-base)', borderRadius: '8px', border: '1px solid var(--border-strong)', marginBottom: '20px' }}>
              <h4 style={{ marginBottom: '16px', color: 'var(--info)' }}>Room Rent - Online Proof</h4>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '15px' }}>
                <div className="form-group">
                  <label>Transaction ID</label>
                  <input
                    type="text"
                    value={form.rentTransactionId}
                    onChange={(e) => setForm({ ...form, rentTransactionId: e.target.value })}
                    placeholder="E.g., TXN123456789"
                    required={true}
                  />
                </div>

                <div className="form-group">
                  <label>Upload Screenshot (JPEG, PNG, WebP)</label>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => handleProofFileChange(e, 'rentScreenshotUrl')}
                    required={!form.rentScreenshotUrl}
                  />
                  {form.rentScreenshotUrl && (
                    <div style={{ marginTop: '10px' }}>
                      <img src={form.rentScreenshotUrl} alt="Room rent UPI payment receipt screenshot preview" style={{ maxWidth: '200px', borderRadius: '8px', border: '1px solid var(--border-dim)' }} />
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          <div style={{ marginTop: '20px' }}>
            <button type="submit" className="btn-success" disabled={!messMode || !rentMode}>
              Confirm Payment
            </button>
          </div>
        </form>
      )}

      <div className="payment-history">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
          <h3>Payment History & Receipts</h3>
          <span style={{ fontSize: '13px', color: 'var(--text-muted)' }}>
            Official PDF receipts are unlocked instantly upon payment verification.
          </span>
        </div>

        <table className="data-table">
          <thead>
            <tr>
              <th>Month</th>
              <th>Online (₹)</th>
              <th>Cash (₹)</th>
              <th>Total Amount</th>
              <th>Status</th>
              <th>Date</th>
              <th>Proof</th>
              <th style={{ textAlign: 'center' }}>Action / Receipt</th>
            </tr>
          </thead>
          <tbody>
            {payments.length > 0 ? (
              payments.map(payment => (
                <tr key={payment._id}>
                  <td><strong>{payment.month}</strong></td>
                  <td>₹{payment.onlineAmount || 0}</td>
                  <td>₹{payment.cashAmount || 0}</td>
                  <td className="amount">
                    <strong>₹{(payment.amount || 8500) + (payment.penaltyAmount || 0)}</strong>
                    {payment.penaltyAmount > 0 && <div style={{fontSize:'12px', color:'red'}}>Inc. ₹{payment.penaltyAmount} Late Fee</div>}
                  </td>
                  <td>
                    <span className={`status ${payment.status}`}>
                      {payment.status === 'pending' ? 'Pending' : payment.status === 'pending_verification' ? '🔍 Under Review' : '✓ Paid'}
                    </span>
                  </td>
                  <td>{payment.paidDate ? new Date(payment.paidDate).toLocaleDateString() : '-'}</td>
                  <td>
                    {payment.hasScreenshot ? (
                      <div style={{display:'flex', flexDirection:'column', gap:'4px', fontSize: '12px'}}>
                        {(payment.hasMessScreenshot || payment.messScreenshotUrl) && (
                          <button type="button" onClick={() => viewProtectedScreenshot(payment._id, 'mess')} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer', color: '#3498db', textDecoration: 'underline' }}>Mess Proof</button>
                        )}
                        {(payment.hasRentScreenshot || payment.rentScreenshotUrl) && (
                          <button type="button" onClick={() => viewProtectedScreenshot(payment._id, 'rent')} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer', color: '#3498db', textDecoration: 'underline' }}>Rent Proof</button>
                        )}
                        {(!payment.hasMessScreenshot && !payment.hasRentScreenshot && !payment.messScreenshotUrl && !payment.rentScreenshotUrl && (payment.hasLegacyScreenshot || payment.screenshotUrl)) && (
                          <button type="button" onClick={() => viewProtectedScreenshot(payment._id)} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer', color: '#3498db', textDecoration: 'underline' }}>View Proof</button>
                        )}
                      </div>
                    ) : 'No Proof'}
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    {payment.status === 'pending' ? (
                      <button className="btn-small" onClick={() => handlePayNow(payment)}>Pay Now</button>
                    ) : payment.status === 'pending_verification' ? (
                      <span className="pending" style={{ fontSize: '12px' }}>Under Review</span>
                    ) : (
                      <div style={{ display: 'inline-flex', flexDirection: 'column', gap: '6px', alignItems: 'center' }}>
                        <button
                          type="button"
                          className="btn-download-receipt"
                          onClick={() => handleDownloadReceipt(payment)}
                          disabled={downloadingId === payment._id}
                          title="Download Official PDF Fee Receipt"
                        >
                          {downloadingId === payment._id ? '⏳ Preparing...' : '📄 Receipt (PDF)'}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))
            ) : (
              <tr><td colSpan="8" className="no-data">No payment records yet</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default StudentPayments;
