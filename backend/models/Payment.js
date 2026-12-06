// backend/models/Payment.js
const mongoose = require('mongoose');

const paymentSchema = new mongoose.Schema({
  // References
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  room: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', required: false },
  
  // Amount Info
  amount: { type: Number, default: 8500 }, // Total Base (e.g. 8500)
  onlineAmount: { type: Number, default: 0 },
  cashAmount: { type: Number, default: 0 },
  penaltyAmount: { type: Number, default: 0 },
  penaltyWaived: { type: Boolean, default: false },
  month: { type: String, required: true }, // Format: "2024-01"
  
  // Status
  status: { 
    type: String, 
    enum: ['pending', 'pending_verification', 'paid', 'overdue'],
    default: 'pending' 
  },
  
  // Transaction Details
  transactionId: { type: String }, // Legacy/Unified
  screenshotUrl: { type: String }, // Legacy/Unified
  messTransactionId: { type: String },
  messScreenshotUrl: { type: String },
  rentTransactionId: { type: String },
  rentScreenshotUrl: { type: String },
  hasScreenshot: { type: Boolean, default: false },
  paymentDateTime: { type: Date }, // Student-reported transfer timestamp from UPI/Bank app
  submittedAt: { type: Date },
  paidDate: { type: Date },
  dueDate: { type: Date },

  // Integrity Hashes & Duplicate Detection
  normalizedUtrs: [{ type: String }],
  messProofSha256: { type: String },
  rentProofSha256: { type: String },
  messProofDHash: { type: String },
  rentProofDHash: { type: String },
  duplicateAlert: {
    isDuplicate: { type: Boolean, default: false },
    severity: { type: String, enum: ['none', 'warning', 'high'], default: 'none' },
    reasons: [{ type: String }],
    matchedPaymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment' },
    matchedStudentName: { type: String },
    matchedUsername: { type: String },
    matchedMonth: { type: String },
    detectedAt: { type: Date }
  },

  // Bank Statement Reconciliation Audit
  bankReconciliation: {
    reconciled: { type: Boolean, default: false },
    matchType: { type: String },
    bankUtr: { type: String },
    bankAmount: { type: Number },
    bankDate: { type: Date },
    bankNarration: { type: String },
    verifiedAt: { type: Date },
    verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
  },
  
  // OCR AI Data
  ocrDetails: {
    utr: { type: String },
    appTransactionId: { type: String },
    extractedAmount: { type: Number },
    bankName: { type: String },
    paidTo: { type: String },
    bankingName: { type: String },
    upiId: { type: String },
    debitedFrom: { type: String },
    date: { type: Date },
    verifiedByAI: { type: Boolean, default: false },
    confidenceScore: { type: Number },
    messOcr: {
      utr: { type: String },
      appTransactionId: { type: String },
      extractedAmount: { type: Number },
      paidTo: { type: String },
      bankingName: { type: String },
      date: { type: Date },
      confidenceScore: { type: Number }
    },
    rentOcr: {
      utr: { type: String },
      appTransactionId: { type: String },
      extractedAmount: { type: Number },
      paidTo: { type: String },
      bankingName: { type: String },
      date: { type: Date },
      confidenceScore: { type: Number }
    }
  },

  // ML Verification Audit Score
  mlVerification: {
    score: { type: Number },
    decision: { type: String },
    modelVersion: { type: Number },
    scoredAt: { type: Date }
  },

  // Tracking
  createdAt: { type: Date, default: Date.now }
});

// Performance Indexes for payment lookups, dashboards, and monthly billing reports
paymentSchema.index({ student: 1, month: 1 });
paymentSchema.index({ student: 1, createdAt: -1 });
paymentSchema.index({ status: 1, createdAt: -1 });
paymentSchema.index({ status: 1, month: 1, paidDate: -1 });
paymentSchema.index({ normalizedUtrs: 1 }, { sparse: true });
paymentSchema.index({ messProofSha256: 1 }, { sparse: true });
paymentSchema.index({ rentProofSha256: 1 }, { sparse: true });

module.exports = mongoose.model('Payment', paymentSchema);
