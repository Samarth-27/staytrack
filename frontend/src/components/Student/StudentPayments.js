import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import { API_BASE_URL, viewProtectedScreenshot } from '../../api/config';
import { generateFeeReceiptPDF, formatMonthName } from '../../utils/feeReceiptGenerator';
import { formatINR, getRecordedPaidAmount, getWardenPaymentAmount } from '../../utils/paymentMonthlyReport';

const API_URL = API_BASE_URL;

// Extract YYYY-MM-DDTHH:MM automatically from PhonePe TYYMMDDHHMMSS... IDs
function extractPhonePeDateTimeLocal(rawId) {
  if (!rawId || typeof rawId !== 'string') return '';
  const m = rawId.trim().toUpperCase().match(/^T(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (!m) return '';
  const yr = 2000 + Number(m[1]);
  const mo = Number(m[2]);
  const dy = Number(m[3]);
  const hr = Number(m[4]);
  const mn = Number(m[5]);
  if (mo < 1 || mo > 12 || dy < 1 || dy > 31 || hr > 23 || mn > 59) return '';
  return `${yr}-${String(mo).padStart(2, '0')}-${String(dy).padStart(2, '0')}T${String(hr).padStart(2, '0')}:${String(mn).padStart(2, '0')}`;
}

const PAYMENT_PLANS = [
  { id: 'full_online', title: 'Full Online (With Proofs)', desc: 'Pay full remaining fee via UPI/Online + upload proof' },
  { id: 'full_cash', title: 'Full Cash (Offline)', desc: 'Pay full remaining fee in cash to the Warden' },
  { id: 'half_split', title: 'Half Online + Half Cash', desc: 'Split 50% Online (with proof) + 50% Offline Cash' },
  { id: 'half_fee', title: 'Pay Half Fee (50%)', desc: 'Pay half now (Online, Cash, or Split) & rest later' },
  { id: 'custom', title: 'Mess / Rent Custom', desc: 'Choose Mess (₹5,000) & Rent (₹3,500) separately or skip one' }
];

function StudentPayments({ token, user }) {
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [downloadingId, setDownloadingId] = useState(null);
  const [receiptToast, setReceiptToast] = useState(null);

  const [paymentPlan, setPaymentPlan] = useState('full_online');
  const [halfMode, setHalfMode] = useState('online');
  const [messMode, setMessMode] = useState('online');
  const [rentMode, setRentMode] = useState('online');
  const [form, setForm] = useState({
    month: new Date().toISOString().slice(0, 7),
    paymentDateTime: '',
    messTransactionId: '',
    messScreenshotUrl: '',
    messProofDHash: '',
    rentTransactionId: '',
    rentScreenshotUrl: '',
    rentProofDHash: '',
    penaltyAmount: 0,
    alreadyPaid: 0
  });

  const today = new Date();
  const dayOfMonth = today.getDate();
  const showWarning = dayOfMonth >= 5 && dayOfMonth <= 8;

  const fetchPayments = useCallback(async () => {
    try {
      const response = await axios.get(`${API_URL}/student/payments`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      setPayments(response.data || []);
    } catch (error) {
      console.error('Error:', error);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    fetchPayments();
  }, [fetchPayments]);

  const handlePayNow = (payment) => {
    const totalDue = getWardenPaymentAmount(payment);
    const paidSoFar = getRecordedPaidAmount(payment, totalDue);
    const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    setForm({
      month: payment.month,
      paymentDateTime: nowLocal,
      messTransactionId: '',
      messScreenshotUrl: '',
      messProofDHash: '',
      rentTransactionId: '',
      rentScreenshotUrl: '',
      rentProofDHash: '',
      penaltyAmount: payment.penaltyAmount || 0,
      alreadyPaid: paidSoFar
    });
    setPaymentPlan('full_online');
    setShowForm(true);
  };

  /**
   * Computes a 64-bit grayscale difference hash (dHash) so duplicate or re-saved
   * screenshots uploaded by different students are detected automatically.
   */
  const computeCanvasDHash = (img) => {
    try {
      const w = 9;
      const h = 8;
      const hc = document.createElement('canvas');
      hc.width = w;
      hc.height = h;
      const hctx = hc.getContext('2d');
      hctx.drawImage(img, 0, 0, w, h);
      const px = hctx.getImageData(0, 0, w, h).data;
      let hex = '';
      let nibble = 0;
      let bitCount = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < h; x++) {
          const idxL = (y * w + x) * 4;
          const idxR = (y * w + x + 1) * 4;
          const lumL = 0.299 * px[idxL] + 0.587 * px[idxL + 1] + 0.114 * px[idxL + 2];
          const lumR = 0.299 * px[idxR] + 0.587 * px[idxR + 1] + 0.114 * px[idxR + 2];
          nibble = (nibble << 1) | (lumL > lumR ? 1 : 0);
          bitCount++;
          if (bitCount === 4) {
            hex += nibble.toString(16);
            nibble = 0;
            bitCount = 0;
          }
        }
      }
      return hex;
    } catch (_) {
      return '';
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
          const dHash = computeCanvasDHash(img);
          resolve({ dataUrl: canvas.toDataURL('image/jpeg', 0.7), dHash });
        };
        img.src = event.target.result;
      };
      reader.readAsDataURL(file);
    });
  };

  const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const MAX_RAW_FILE_BYTES = 5 * 1024 * 1024;

  const handleProofFileChange = async (e, targetField, hashField) => {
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
      const { dataUrl, dHash } = await compressImage(file);
      setForm((prev) => ({
        ...prev,
        [targetField]: dataUrl,
        ...(hashField ? { [hashField]: dHash } : {})
      }));
    } catch (err) {
      console.error('Error compressing image', err);
    }
  };

  // Compute live breakdown preview for the active plan
  const matchedMonthPayment = payments.find((p) => p.month === form.month);
  const penalty = matchedMonthPayment ? (Number(matchedMonthPayment.penaltyAmount) || 0) : (Number(form.penaltyAmount) || 0);
  const totalBill = (matchedMonthPayment?.amount || 8500) + penalty;
  const alreadyPaid = matchedMonthPayment ? getRecordedPaidAmount(matchedMonthPayment, totalBill) : (Number(form.alreadyPaid) || 0);
  const remainingDue = Math.max(0, totalBill - alreadyPaid);

  let previewOnline = 0;
  let previewCash = 0;
  if (paymentPlan === 'full_online') {
    previewOnline = remainingDue;
  } else if (paymentPlan === 'full_cash') {
    previewCash = remainingDue;
  } else if (paymentPlan === 'half_split') {
    previewOnline = Math.ceil(remainingDue / 2);
    previewCash = remainingDue - previewOnline;
  } else if (paymentPlan === 'half_fee') {
    const targetHalf = Math.min(remainingDue, Math.ceil(totalBill / 2));
    if (halfMode === 'online') previewOnline = targetHalf;
    else if (halfMode === 'cash') previewCash = targetHalf;
    else {
      previewOnline = Math.ceil(targetHalf / 2);
      previewCash = targetHalf - previewOnline;
    }
  } else {
    const rawOnline = (messMode === 'online' ? 5000 : 0) + (rentMode === 'online' ? 3500 + penalty : 0);
    const rawCash = (messMode === 'cash' ? 5000 : 0) + (rentMode === 'cash' ? 3500 + penalty : 0);
    if (rawOnline + rawCash > remainingDue && remainingDue > 0) {
      previewOnline = Math.min(rawOnline, remainingDue);
      previewCash = Math.min(rawCash, Math.max(0, remainingDue - previewOnline));
    } else {
      previewOnline = rawOnline;
      previewCash = rawCash;
    }
  }
  const balanceAfterSubmit = Math.max(0, remainingDue - (previewOnline + previewCash));

  const needsSingleOnlineProof =
    paymentPlan === 'full_online' ||
    paymentPlan === 'half_split' ||
    (paymentPlan === 'half_fee' && (halfMode === 'online' || halfMode === 'split'));

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      const res = await axios.post(
        `${API_URL}/student/payment`,
        {
          month: form.month,
          paymentDateTime: form.paymentDateTime ? new Date(form.paymentDateTime).toISOString() : undefined,
          paymentPlan,
          halfMode,
          messMode: paymentPlan === 'custom' ? messMode : '',
          rentMode: paymentPlan === 'custom' ? rentMode : '',
          messTransactionId: form.messTransactionId,
          messScreenshotUrl: form.messScreenshotUrl,
          messProofDHash: form.messProofDHash,
          rentTransactionId: form.rentTransactionId,
          rentScreenshotUrl: form.rentScreenshotUrl,
          rentProofDHash: form.rentProofDHash
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (res.data?.duplicateWarning?.isDuplicate) {
        setReceiptToast({
          type: 'error',
          text: `Flagged for Duplicate Review: ${res.data.duplicateWarning.reasons?.[0] || 'This UTR or receipt screenshot already exists on another record.'}`
        });
      }
      setForm({
        month: new Date().toISOString().slice(0, 7),
        paymentDateTime: '',
        messTransactionId: '',
        messScreenshotUrl: '',
        messProofDHash: '',
        rentTransactionId: '',
        rentScreenshotUrl: '',
        rentProofDHash: '',
        penaltyAmount: 0,
        alreadyPaid: 0
      });
      setPaymentPlan('full_online');
      setHalfMode('online');
      setMessMode('online');
      setRentMode('online');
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

  const paidPayments = payments.filter((p) => p.status === 'paid');
  const totalPaid = payments.reduce((sum, p) => sum + getRecordedPaidAmount(p, getWardenPaymentAmount(p)), 0);
  const totalBalanceDue = payments.reduce(
    (sum, p) => sum + Math.max(0, getWardenPaymentAmount(p) - getRecordedPaidAmount(p, getWardenPaymentAmount(p))),
    0
  );
  const latestPaid = paidPayments.length > 0 ? paidPayments[0] : null;

  return (
    <div className="payments-container">
      <div className="summary-cards">
        <div className="card">
          <h4>Monthly Fee (Mess + Rent)</h4>
          <p className="amount">₹8,500</p>
        </div>
        <div className="card pending">
          <h4>Balance Due</h4>
          <p className="amount">₹{formatINR(totalBalanceDue)}</p>
          <span className="card-subtext">{payments.filter((p) => p.status !== 'paid').length} unpaid / partial month(s)</span>
        </div>
        <div className="card paid">
          <h4>Total Paid</h4>
          <p className="amount">₹{formatINR(totalPaid)}</p>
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
              {downloadingId === latestPaid._id ? 'Generating...' : `Latest (${formatMonthName(latestPaid.month)})`}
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
          <button type="button" className="toast-dismiss" onClick={() => setReceiptToast(null)}>✕</button>
        </div>
      )}

      <div style={{ margin: '20px 0' }}>
        <button type="button" className="btn-primary" onClick={() => setShowForm(!showForm)}>
          {showForm ? 'Cancel Payment' : '+ Make New Payment'}
        </button>
      </div>

      {showWarning && (
        <div style={{ background: '#fff3cd', color: '#856404', padding: '15px', borderRadius: '8px', marginBottom: '20px', border: '1px solid #ffeeba' }}>
          <strong>Notice:</strong> Please submit your current month&apos;s fee by the 8th. A ₹100 penalty will be applied starting from the 9th.
        </div>
      )}

      {showForm && (
        <form className="form-card" onSubmit={handleSubmit} style={{ background: 'var(--bg-surface)', padding: '22px', borderRadius: '10px', marginBottom: '24px' }}>
          <h3>Submit Fee Payment</h3>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '15px', marginBottom: '18px' }}>
            <div className="form-group">
              <label>Payment Month</label>
              <input
                type="month"
                value={form.month}
                onChange={(e) => setForm({ ...form, month: e.target.value })}
                required
              />
            </div>
            {previewOnline > 0 && (
              <div className="form-group">
                <label>Payment Date &amp; Time (From UPI / Bank App)</label>
                <input
                  type="datetime-local"
                  value={form.paymentDateTime}
                  onChange={(e) => setForm({ ...form, paymentDateTime: e.target.value })}
                  required
                />
              </div>
            )}
          </div>

          <div className="payment-plan-grid">
            {PAYMENT_PLANS.map((plan) => (
              <button
                key={plan.id}
                type="button"
                className={`payment-plan-card ${paymentPlan === plan.id ? 'active' : ''}`}
                onClick={() => setPaymentPlan(plan.id)}
              >
                <div className="payment-plan-title">{plan.title}</div>
                <div className="payment-plan-desc">{plan.desc}</div>
              </button>
            ))}
          </div>

          {paymentPlan === 'half_fee' && (
            <div className="form-group" style={{ marginBottom: '18px' }}>
              <label>How would you like to pay the 50% Half Fee?</label>
              <select value={halfMode} onChange={(e) => setHalfMode(e.target.value)}>
                <option value="online">Online (UPI / Bank Transfer with Proof)</option>
                <option value="cash">Offline Cash (Pay to Warden)</option>
                <option value="split">Half Online (with Proof) + Half Cash</option>
              </select>
            </div>
          )}

          {paymentPlan === 'custom' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px', marginBottom: '20px' }}>
              <div className="form-group">
                <label>Mess Fee (₹5,000)</label>
                <select value={messMode} onChange={(e) => setMessMode(e.target.value)}>
                  <option value="">Skip / Pay Later</option>
                  <option value="online">Pay Online (With Proof)</option>
                  <option value="cash">Pay Cash (To Warden)</option>
                </select>
              </div>
              <div className="form-group">
                <label>Room Rent (₹3,500){penalty > 0 && <span style={{ color: '#f87171' }}> + ₹{penalty} Late Fee</span>}</label>
                <select value={rentMode} onChange={(e) => setRentMode(e.target.value)}>
                  <option value="">Skip / Pay Later</option>
                  <option value="online">Pay Online (With Proof)</option>
                  <option value="cash">Pay Cash (To Warden)</option>
                </select>
              </div>
            </div>
          )}

          {(needsSingleOnlineProof || (paymentPlan === 'custom' && messMode === 'online')) && (
            <div style={{ padding: '18px', background: 'var(--bg-base)', borderRadius: '8px', border: '1px solid var(--border-strong)', marginBottom: '18px' }}>
              <h4 style={{ marginBottom: '14px', color: 'var(--warning)' }}>
                {paymentPlan === 'custom' ? 'Mess Fee - Online Proof' : 'Online Payment Proof (Required)'}
              </h4>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px' }}>
                <div className="form-group">
                  <label>UTR (12-digit) or PhonePe / UPI Transaction ID</label>
                  <input
                    type="text"
                    value={form.messTransactionId}
                    onChange={(e) => {
                      const val = e.target.value;
                      const autoDt = !form.paymentDateTime ? extractPhonePeDateTimeLocal(val) : '';
                      setForm({
                        ...form,
                        messTransactionId: val,
                        ...(autoDt ? { paymentDateTime: autoDt } : {})
                      });
                    }}
                    placeholder="E.g., 129847314443 or T2612051007435004893394"
                    minLength={6}
                    maxLength={35}
                    required={paymentPlan !== 'custom' || messMode === 'online'}
                  />
                </div>
                <div className="form-group">
                  <label>Upload Screenshot (JPEG, PNG, WebP)</label>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => handleProofFileChange(e, 'messScreenshotUrl', 'messProofDHash')}
                    required={!form.messScreenshotUrl && (paymentPlan === 'full_online' || paymentPlan === 'half_split' || (paymentPlan === 'half_fee' && halfMode !== 'cash') || (paymentPlan === 'custom' && messMode === 'online'))}
                  />
                  {form.messScreenshotUrl && (
                    <div style={{ marginTop: '10px' }}>
                      <img src={form.messScreenshotUrl} alt="Mess or online UPI payment receipt screenshot preview" style={{ maxWidth: '180px', borderRadius: '8px', border: '1px solid var(--border-dim)' }} />
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {(paymentPlan === 'full_online' || (paymentPlan === 'custom' && rentMode === 'online')) && (
            <div style={{ padding: '18px', background: 'var(--bg-base)', borderRadius: '8px', border: '1px solid var(--border-strong)', marginBottom: '18px' }}>
              <h4 style={{ marginBottom: '14px', color: 'var(--info)' }}>Room Rent - Online Proof</h4>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px' }}>
                <div className="form-group">
                  <label>Rent UTR (12-digit) or PhonePe / UPI Transaction ID</label>
                  <input
                    type="text"
                    value={form.rentTransactionId}
                    onChange={(e) => {
                      const val = e.target.value;
                      const autoDt = !form.paymentDateTime ? extractPhonePeDateTimeLocal(val) : '';
                      setForm({
                        ...form,
                        rentTransactionId: val,
                        ...(autoDt ? { paymentDateTime: autoDt } : {})
                      });
                    }}
                    placeholder="E.g., 862872974601 or T2612051006167479637931"
                    minLength={6}
                    maxLength={35}
                    required={paymentPlan === 'custom' && rentMode === 'online'}
                  />
                </div>
                <div className="form-group">
                  <label>Upload Rent Screenshot (JPEG, PNG, WebP)</label>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => handleProofFileChange(e, 'rentScreenshotUrl', 'rentProofDHash')}
                    required={!form.rentScreenshotUrl && paymentPlan === 'custom' && rentMode === 'online'}
                  />
                  {form.rentScreenshotUrl && (
                    <div style={{ marginTop: '10px' }}>
                      <img src={form.rentScreenshotUrl} alt="Room rent UPI payment receipt screenshot preview" style={{ maxWidth: '180px', borderRadius: '8px', border: '1px solid var(--border-dim)' }} />
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="payment-breakdown-box">
            <div><span>Total Bill:</span> <strong>₹{formatINR(totalBill)}</strong></div>
            <div><span>Paying Online:</span> <strong style={{ color: '#60a5fa' }}>₹{formatINR(previewOnline)}</strong></div>
            <div><span>Paying Cash:</span> <strong style={{ color: '#34d399' }}>₹{formatINR(previewCash)}</strong></div>
            <div><span>Balance After Payment:</span> <strong style={{ color: balanceAfterSubmit > 0 ? '#fbbf24' : '#34d399' }}>₹{formatINR(balanceAfterSubmit)}</strong></div>
          </div>

          <div style={{ marginTop: '16px' }}>
            <button
              type="submit"
              className="btn-success"
              disabled={(previewOnline + previewCash) <= 0 || (paymentPlan === 'custom' && !messMode && !rentMode)}
            >
              Confirm Payment (₹{formatINR(previewOnline + previewCash)})
            </button>
          </div>
        </form>
      )}

      <div className="payment-history">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
          <h3>Payment History & Receipts</h3>
          <span style={{ fontSize: '13px', color: 'var(--text-muted)' }}>
            Pay online with proofs, cash, half online + half cash, or pay half fee and clear balance later.
          </span>
        </div>

        <table className="data-table">
          <thead>
            <tr>
              <th>Month</th>
              <th>Online (₹)</th>
              <th>Cash (₹)</th>
              <th>Total / Balance</th>
              <th>Status</th>
              <th>Date</th>
              <th>Proof</th>
              <th style={{ textAlign: 'center' }}>Action / Receipt</th>
            </tr>
          </thead>
          <tbody>
            {payments.length > 0 ? (
              payments.map((payment) => {
                const rowTotal = getWardenPaymentAmount(payment);
                const rowPaid = getRecordedPaidAmount(payment, rowTotal);
                const rowDue = Math.max(0, rowTotal - rowPaid);
                const isHalfPaid = payment.status !== 'paid' && rowPaid > 0 && rowDue > 0;

                return (
                  <tr key={payment._id}>
                    <td>
                      <strong>{formatMonthName(payment.month)}</strong>
                      <div className="month-code-sub">{payment.month}</div>
                    </td>
                    <td>₹{formatINR(payment.onlineAmount || 0)}</td>
                    <td>₹{formatINR(payment.cashAmount || 0)}</td>
                    <td className="amount">
                      <strong>₹{formatINR(rowTotal)}</strong>
                      {isHalfPaid && (
                        <div style={{ fontSize: '11px', color: '#fbbf24' }}>
                          Paid ₹{formatINR(rowPaid)} · Due ₹{formatINR(rowDue)}
                        </div>
                      )}
                      {payment.penaltyAmount > 0 && (
                        <div style={{ fontSize: '12px', color: '#f87171' }}>Inc. ₹{formatINR(payment.penaltyAmount)} Late Fee</div>
                      )}
                    </td>
                    <td>
                      <span className={`status ${payment.status}`}>
                        {payment.status === 'paid'
                          ? 'Paid'
                          : payment.status === 'pending_verification'
                            ? 'Under Review'
                            : isHalfPaid
                              ? 'Half Paid'
                              : 'Pending'}
                      </span>
                      {payment.duplicateAlert?.isDuplicate && (
                        <div style={{ fontSize: '11px', color: '#f87171', marginTop: '4px', fontWeight: 600 }}>
                          Duplicate Alert
                        </div>
                      )}
                    </td>
                    <td>
                      {payment.paidDate ? (
                        new Date(payment.paidDate).toLocaleDateString()
                      ) : payment.paymentDateTime ? (
                        <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                          {new Date(payment.paymentDateTime).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}
                        </span>
                      ) : '-'}
                    </td>
                    <td>
                      {payment.hasScreenshot ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' }}>
                          {(payment.hasMessScreenshot || payment.messScreenshotUrl) && (
                            <button type="button" onClick={() => viewProtectedScreenshot(payment._id, 'mess')} className="proof-link-btn">Mess Proof</button>
                          )}
                          {(payment.hasRentScreenshot || payment.rentScreenshotUrl) && (
                            <button type="button" onClick={() => viewProtectedScreenshot(payment._id, 'rent')} className="proof-link-btn">Rent Proof</button>
                          )}
                          {(!payment.hasMessScreenshot && !payment.hasRentScreenshot && !payment.messScreenshotUrl && !payment.rentScreenshotUrl && (payment.hasLegacyScreenshot || payment.screenshotUrl)) && (
                            <button type="button" onClick={() => viewProtectedScreenshot(payment._id)} className="proof-link-btn">View Proof</button>
                          )}
                        </div>
                      ) : 'No Proof'}
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      {payment.status === 'paid' ? (
                        <div style={{ display: 'inline-flex', flexDirection: 'column', gap: '6px', alignItems: 'center' }}>
                          <button
                            type="button"
                            className="btn-download-receipt"
                            onClick={() => handleDownloadReceipt(payment)}
                            disabled={downloadingId === payment._id}
                            title="Download Official PDF Fee Receipt"
                          >
                            {downloadingId === payment._id ? 'Preparing...' : 'Receipt (PDF)'}
                          </button>
                        </div>
                      ) : payment.status === 'pending_verification' ? (
                        <span className="pending" style={{ fontSize: '12px' }}>Under Review</span>
                      ) : (
                        <button type="button" className="btn-small" onClick={() => handlePayNow(payment)}>
                          {isHalfPaid ? `Pay Balance (₹${formatINR(rowDue)})` : 'Pay Now'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })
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
