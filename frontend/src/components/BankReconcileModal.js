import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import { API_BASE_URL } from '../api/config';
import { formatINR, formatMonthLabel } from '../utils/paymentMonthlyReport';

/**
 * Shared Bank Statement Auto-Reconciliation Modal used by both Warden and Owner portals.
 * Accepts uploaded PDF, Excel (.xlsx/.xls), CSV, TSV, or TXT statements, matches single or split
 * PhonePe/UPI transactions against pending student payments using an L2 Logistic Regression ML verifier,
 * quarantines duplicate/friend receipts, and batch-verifies safe matches.
 */
function BankReconcileModal({ isOpen, onClose, token, selectedMonth, onReconciled }) {
  const [statementText, setStatementText] = useState('');
  const [fileBase64, setFileBase64] = useState('');
  const [fileName, setFileName] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [trainingMl, setTrainingMl] = useState(false);
  const [mlModel, setMlModel] = useState(null);
  const [error, setError] = useState('');
  const [report, setReport] = useState(null);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [resultMsg, setResultMsg] = useState('');

  const fetchMlStatus = useCallback(async () => {
    if (!token) return;
    try {
      const res = await axios.get(`${API_BASE_URL}/reconcile/ml-status`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.data?.mlModel) setMlModel(res.data.mlModel);
    } catch (_) {
      // Non-fatal UI enrichment
    }
  }, [token]);

  useEffect(() => {
    if (isOpen) {
      fetchMlStatus();
    }
  }, [isOpen, fetchMlStatus]);

  if (!isOpen) return null;

  const handleTrainMl = async () => {
    setTrainingMl(true);
    setError('');
    try {
      const res = await axios.post(
        `${API_BASE_URL}/reconcile/train`,
        {},
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (res.data?.mlModel) setMlModel(res.data.mlModel);
      if (res.data?.message) setResultMsg(res.data.message);
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Failed to train ML verification model.');
    } finally {
      setTrainingMl(false);
    }
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      setError('Bank statement file exceeds 4 MB limit.');
      e.target.value = '';
      return;
    }
    setFileName(file.name);
    setError('');
    setReport(null);
    setResultMsg('');

    const lower = file.name.toLowerCase();
    const isBinary = lower.endsWith('.pdf') || lower.endsWith('.xlsx') || lower.endsWith('.xls');
    const reader = new FileReader();
    reader.onload = (evt) => {
      if (isBinary) {
        setFileBase64(String(evt.target?.result || ''));
        setStatementText('');
      } else {
        setStatementText(String(evt.target?.result || ''));
        setFileBase64('');
      }
    };
    if (isBinary) reader.readAsDataURL(file);
    else reader.readAsText(file);
  };

  const handlePreview = async () => {
    if (!statementText.trim() && !fileBase64) {
      setError('Please upload a bank statement (.pdf, .xlsx, .xls, .csv, .txt) or paste statement rows.');
      return;
    }
    setAnalyzing(true);
    setError('');
    setResultMsg('');
    try {
      const monthParam = selectedMonth && selectedMonth !== 'all' ? selectedMonth : undefined;
      const res = await axios.post(
        `${API_BASE_URL}/reconcile/preview`,
        {
          statementText: statementText.trim() ? statementText : undefined,
          fileBase64: fileBase64 || undefined,
          fileName: fileName || undefined,
          month: monthParam
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = res.data;
      setReport(data);
      if (data?.mlModel) setMlModel(data.mlModel);
      const preSelected = new Set((data.verifiedMatches || []).map((m) => m.paymentId));
      setSelectedIds(preSelected);
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Failed to parse bank statement.');
    } finally {
      setAnalyzing(false);
    }
  };

  const toggleSelect = (paymentId) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(paymentId)) next.delete(paymentId);
      else next.add(paymentId);
      return next;
    });
  };

  const handleConfirmSelected = async () => {
    if (!report || selectedIds.size === 0) return;
    const allCandidates = [...(report.verifiedMatches || []), ...(report.probableMatches || [])];
    const matchesToConfirm = allCandidates
      .filter((m) => selectedIds.has(m.paymentId))
      .map((m) => ({
        paymentId: m.paymentId,
        matchedAmount: m.bankAmount,
        bankUtr: m.bankUtr,
        bankDate: m.bankDate,
        bankNarration: m.bankNarration,
        matchType: m.matchType,
        mlScore: m.mlScore,
        mlDecision: m.mlDecision
      }));

    if (matchesToConfirm.length === 0) return;
    setConfirming(true);
    setError('');
    try {
      const res = await axios.post(
        `${API_BASE_URL}/reconcile/confirm`,
        { matches: matchesToConfirm },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setResultMsg(res.data?.message || `Verified ${matchesToConfirm.length} payment(s).`);
      if (onReconciled) await onReconciled();
      // Remove verified IDs from local preview state cleanly
      setReport((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          verifiedMatches: (prev.verifiedMatches || []).filter((m) => !selectedIds.has(m.paymentId)),
          probableMatches: (prev.probableMatches || []).filter((m) => !selectedIds.has(m.paymentId))
        };
      });
      setSelectedIds(new Set());
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Batch verification failed.');
    } finally {
      setConfirming(false);
    }
  };

  const combinedCandidates = report
    ? [
        ...(report.verifiedMatches || []).map((m) => ({ ...m, tier: 'verified' })),
        ...(report.probableMatches || []).map((m) => ({ ...m, tier: 'probable' }))
      ]
    : [];

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.78)',
        backdropFilter: 'blur(4px)',
        zIndex: 1200,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px'
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '1040px',
          maxHeight: '90vh',
          overflowY: 'auto',
          background: 'var(--bg-surface, #0a0a0a)',
          border: '1px solid var(--border-dim, #262626)',
          borderRadius: '14px',
          padding: '24px',
          color: 'var(--text-main, #ededed)',
          boxShadow: '0 24px 72px rgba(0, 0, 0, 0.85)'
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', marginBottom: '18px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '20px', fontWeight: 700 }}>
              Bank Statement UTR Reconciliation &amp; ML Verifier
            </h2>
            <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: 'var(--text-muted, #a1a1aa)' }}>
              Scope: <strong>{selectedMonth && selectedMonth !== 'all' ? formatMonthLabel(selectedMonth) : 'All Pending Months'}</strong> &middot; Matches student <strong>12-digit UTR No.</strong> against uploaded <strong>PDF, Excel (.xlsx/.xls), CSV, or TXT</strong> bank statements.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: '#171717',
              border: '1px solid #333',
              color: '#ededed',
              borderRadius: '8px',
              padding: '6px 12px',
              cursor: 'pointer',
              fontWeight: 600
            }}
          >
            Close
          </button>
        </div>

        {/* ML Model Status & Retrain Controls */}
        {mlModel && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', background: '#0b1116', border: '1px solid rgba(56, 189, 248, 0.3)', borderRadius: '10px', padding: '10px 14px', marginBottom: '14px', fontSize: '12px' }}>
            <div>
              <strong style={{ color: '#38bdf8' }}>ML Payment Verifier ({mlModel.algorithm} · v{mlModel.version})</strong>
              <span style={{ color: '#a1a1aa', marginLeft: '10px' }}>
                Accuracy: <strong style={{ color: '#34d399' }}>{mlModel.metrics?.accuracy || 0}%</strong>
                {' · '}F1: <strong style={{ color: '#34d399' }}>{mlModel.metrics?.f1Score || 0}%</strong>
                {' · '}Samples: <strong>{mlModel.metrics?.trainSamples || 0}</strong> ({mlModel.metrics?.realDbSamples || 0} from Hostel DB)
              </span>
            </div>
            <button
              type="button"
              onClick={handleTrainMl}
              disabled={trainingMl}
              style={{ background: '#0c4a6e', border: '1px solid #0284c7', color: '#e0f2fe', borderRadius: '6px', padding: '5px 11px', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}
            >
              {trainingMl ? 'Training ML Model...' : 'Retrain ML Model'}
            </button>
          </div>
        )}

        {/* Statement Input Section */}
        <div style={{ background: '#050505', border: '1px solid #262626', borderRadius: '10px', padding: '16px', marginBottom: '18px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', marginBottom: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}>
                Upload Bank Statement (.pdf, .xlsx, .xls, .csv, .tsv, .txt)
              </label>
              <input type="file" accept=".pdf,.xlsx,.xls,.csv,.tsv,.txt,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv,text/plain" onChange={handleFileChange} />
              {fileName && <span style={{ marginLeft: '10px', fontSize: '12px', color: '#34d399' }}>Loaded: {fileName}</span>}
            </div>
            <button
              type="button"
              className="btn-primary"
              onClick={handlePreview}
              disabled={analyzing || (!statementText.trim() && !fileBase64)}
            >
              {analyzing ? 'Matching Transactions...' : 'Analyze & Match Statement'}
            </button>
          </div>

          <textarea
            rows="5"
            value={statementText}
            onChange={(e) => {
              setStatementText(e.target.value);
              if (e.target.value.trim()) setFileBase64('');
            }}
            placeholder={'Or paste statement rows (comma or tab separated), e.g.:\nDate,Description,Ref/UTR,Credit\n05/12/2026 14:32,UPI/432198765432/Siddharth Nair,432198765432,8500'}
            style={{
              width: '100%',
              background: '#0d0d10',
              border: '1px solid #2a2a32',
              borderRadius: '8px',
              padding: '10px 12px',
              color: '#ededed',
              fontFamily: 'monospace',
              fontSize: '12px',
              resize: 'vertical'
            }}
          />
        </div>

        {error && (
          <div style={{ padding: '12px 16px', borderRadius: '8px', background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.4)', color: '#fca5a5', marginBottom: '16px', fontSize: '13px' }}>
            {error}
          </div>
        )}

        {resultMsg && (
          <div style={{ padding: '12px 16px', borderRadius: '8px', background: 'rgba(16, 185, 129, 0.14)', border: '1px solid rgba(52, 211, 153, 0.4)', color: '#34d399', marginBottom: '16px', fontSize: '13px', fontWeight: 600 }}>
            {resultMsg}
          </div>
        )}

        {report && (
          <>
            {/* Summary Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '12px', marginBottom: '18px' }}>
              <div style={{ background: '#0f1613', border: '1px solid rgba(52, 211, 153, 0.35)', borderRadius: '8px', padding: '12px' }}>
                <div style={{ fontSize: '11px', color: '#a1a1aa' }}>Verified Matches</div>
                <div style={{ fontSize: '22px', fontWeight: 700, color: '#34d399' }}>{report.summary?.verifiedCount || 0}</div>
              </div>
              <div style={{ background: '#0f141c', border: '1px solid rgba(96, 165, 250, 0.35)', borderRadius: '8px', padding: '12px' }}>
                <div style={{ fontSize: '11px', color: '#a1a1aa' }}>Probable (Review)</div>
                <div style={{ fontSize: '22px', fontWeight: 700, color: '#60a5fa' }}>{report.summary?.probableCount || 0}</div>
              </div>
              <div style={{ background: '#1c1012', border: '1px solid rgba(248, 113, 113, 0.45)', borderRadius: '8px', padding: '12px' }}>
                <div style={{ fontSize: '11px', color: '#a1a1aa' }}>Duplicates Caught</div>
                <div style={{ fontSize: '22px', fontWeight: 700, color: '#f87171' }}>{report.summary?.duplicateCount || 0}</div>
              </div>
              <div style={{ background: '#1a150b', border: '1px solid rgba(251, 191, 36, 0.35)', borderRadius: '8px', padding: '12px' }}>
                <div style={{ fontSize: '11px', color: '#a1a1aa' }}>Amount Mismatch</div>
                <div style={{ fontSize: '22px', fontWeight: 700, color: '#fbbf24' }}>{report.summary?.mismatchCount || 0}</div>
              </div>
              <div style={{ background: '#121215', border: '1px solid #262626', borderRadius: '8px', padding: '12px' }}>
                <div style={{ fontSize: '11px', color: '#a1a1aa' }}>Bank Credits Parsed</div>
                <div style={{ fontSize: '22px', fontWeight: 700, color: '#ededed' }}>{report.summary?.totalBankCredits || 0}</div>
              </div>
            </div>

            {/* Duplicate Receipt Alert Quarantine */}
            {(report.duplicateAlerts || []).length > 0 && (
              <div style={{ background: 'rgba(239, 68, 68, 0.10)', border: '1px solid rgba(248, 113, 113, 0.45)', borderRadius: '10px', padding: '14px 16px', marginBottom: '18px' }}>
                <h4 style={{ margin: '0 0 8px 0', color: '#f87171', fontSize: '14px' }}>
                  Duplicate / Shared Friend Receipt Alerts ({report.duplicateAlerts.length}) — Blocked From Auto-Approval
                </h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {report.duplicateAlerts.map((dup) => (
                    <div key={dup.paymentId} style={{ background: '#0d0809', border: '1px solid rgba(248, 113, 113, 0.25)', borderRadius: '6px', padding: '10px 12px', fontSize: '13px' }}>
                      <strong>{dup.studentName}</strong> (Room {dup.roomNumber}, {dup.month}) &mdash; {(dup.reasons || []).join('; ')}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Matched Rows Ready for Batch Approval */}
            <div style={{ marginBottom: '18px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '10px' }}>
                <h4 style={{ margin: 0, fontSize: '15px' }}>
                  Matched Payments ({combinedCandidates.length})
                </h4>
                {combinedCandidates.length > 0 && (
                  <button
                    type="button"
                    className="btn-success"
                    disabled={confirming || selectedIds.size === 0}
                    onClick={handleConfirmSelected}
                  >
                    {confirming ? 'Verifying...' : `Verify & Approve Selected (${selectedIds.size})`}
                  </button>
                )}
              </div>

              {combinedCandidates.length > 0 ? (
                <div style={{ overflowX: 'auto', border: '1px solid #262626', borderRadius: '8px' }}>
                  <table className="data-table" style={{ margin: 0 }}>
                    <thead>
                      <tr>
                        <th>Select</th>
                        <th>Student</th>
                        <th>Submitted UTR No.</th>
                        <th>Bank Statement UTR No.</th>
                        <th>Claimed / Bank</th>
                        <th>ML UTR Verification</th>
                      </tr>
                    </thead>
                    <tbody>
                      {combinedCandidates.map((m) => (
                        <tr key={m.paymentId}>
                          <td>
                            <input
                              type="checkbox"
                              checked={selectedIds.has(m.paymentId)}
                              onChange={() => toggleSelect(m.paymentId)}
                            />
                          </td>
                          <td>
                            <strong>{m.studentName}</strong>
                            <div style={{ fontSize: '11px', color: '#a1a1aa' }}>
                              Room {m.roomNumber} &middot; {m.month}
                            </div>
                          </td>
                          <td>
                            <div style={{ fontFamily: 'monospace', fontSize: '12px', color: '#60a5fa' }}>{m.submittedUtr}</div>
                            <div style={{ fontSize: '11px', color: '#a1a1aa' }}>
                              {m.paymentDateTime ? new Date(m.paymentDateTime).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' }) : 'No timestamp'}
                            </div>
                          </td>
                          <td>
                            <div style={{ fontFamily: 'monospace', fontSize: '12px', color: '#34d399' }}>{m.bankUtr}</div>
                            <div style={{ fontSize: '11px', color: '#a1a1aa', maxWidth: '280px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={m.bankNarration}>
                              {m.bankNarration}
                            </div>
                          </td>
                          <td>
                            <strong>₹{formatINR(m.expectedOnline)}</strong> / <strong style={{ color: '#34d399' }}>₹{formatINR(m.bankAmount)}</strong>
                          </td>
                          <td>
                            <span
                              style={{
                                display: 'inline-block',
                                padding: '3px 9px',
                                borderRadius: '999px',
                                fontSize: '11px',
                                fontWeight: 700,
                                background: m.tier === 'verified' ? 'rgba(52, 211, 153, 0.15)' : 'rgba(96, 165, 250, 0.15)',
                                color: m.tier === 'verified' ? '#34d399' : '#60a5fa'
                              }}
                            >
                              {m.mlScore !== undefined
                                ? `ML ${m.mlScore}% · ${m.mlDecision === 'AUTO_APPROVE' ? 'Auto-Approve' : m.mlDecision === 'HIGH_RISK_FLAG' ? 'Risk' : 'Review'}`
                                : (m.tier === 'verified' ? `Exact UTR (${m.confidence}%)` : `Probable (${m.confidence}%)`)}
                            </span>
                            {m.splitCount > 1 && (
                              <div style={{ fontSize: '10px', color: '#34d399', marginTop: '3px', fontWeight: 600 }}>
                                Combined {m.splitCount} Split Receipts
                              </div>
                            )}
                            {(m.topSignals || []).length > 0 && (
                              <div style={{ fontSize: '10px', color: '#a1a1aa', marginTop: '3px' }}>
                                {m.topSignals.slice(0, 2).map((s) => `${s.direction === 'risk' ? '!' : '+'} ${s.label}`).join(' · ')}
                              </div>
                            )}
                            {m.reason && <div style={{ fontSize: '11px', color: '#a1a1aa', marginTop: '3px' }}>{m.reason}</div>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div style={{ padding: '16px', background: '#111', borderRadius: '8px', fontSize: '13px', color: '#a1a1aa' }}>
                  No pending online payments matched this statement.
                </div>
              )}
            </div>

            {/* Amount Mismatches */}
            {(report.amountMismatches || []).length > 0 && (
              <div style={{ marginBottom: '16px', padding: '12px 16px', background: 'rgba(251, 191, 36, 0.08)', border: '1px solid rgba(251, 191, 36, 0.35)', borderRadius: '8px' }}>
                <h4 style={{ margin: '0 0 8px 0', color: '#fbbf24', fontSize: '14px' }}>
                  Amount Mismatches ({report.amountMismatches.length})
                </h4>
                {report.amountMismatches.map((mm) => (
                  <div key={mm.paymentId} style={{ fontSize: '13px', marginBottom: '4px' }}>
                    <strong>{mm.studentName}</strong> (UTR <code>{mm.bankUtr}</code>): Claimed ₹{formatINR(mm.expectedOnline)} vs Bank Credited ₹{formatINR(mm.bankAmount)}
                  </div>
                ))}
              </div>
            )}

            {/* Unmatched Pending & Unclaimed Credits summary */}
            {((report.unmatchedPending || []).length > 0 || (report.unclaimedCredits || []).length > 0) && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '12px', fontSize: '12px', color: '#a1a1aa' }}>
                <div style={{ background: '#0c0c0f', border: '1px solid #222', borderRadius: '8px', padding: '12px' }}>
                  <strong style={{ color: '#ededed' }}>Unmatched Pending Students ({report.unmatchedPending?.length || 0})</strong>
                  <ul style={{ margin: '8px 0 0 0', paddingLeft: '18px' }}>
                    {(report.unmatchedPending || []).slice(0, 6).map((u) => (
                      <li key={u.paymentId}>{u.studentName} (Room {u.roomNumber}) &mdash; ₹{formatINR(u.expectedOnline)} {u.submittedUtrs?.[0] ? `(${u.submittedUtrs[0]})` : ''}</li>
                    ))}
                  </ul>
                </div>
                <div style={{ background: '#0c0c0f', border: '1px solid #222', borderRadius: '8px', padding: '12px' }}>
                  <strong style={{ color: '#ededed' }}>Unclaimed Bank Credits ({report.unclaimedCredits?.length || 0})</strong>
                  <ul style={{ margin: '8px 0 0 0', paddingLeft: '18px' }}>
                    {(report.unclaimedCredits || []).slice(0, 6).map((c) => (
                      <li key={c.rowIndex}>₹{formatINR(c.amount)} &middot; {c.utr || 'No UTR'} &middot; {c.narration?.slice(0, 42)}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default BankReconcileModal;
