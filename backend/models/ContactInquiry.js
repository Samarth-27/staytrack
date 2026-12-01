// backend/models/ContactInquiry.js
const mongoose = require('mongoose');

const contactInquirySchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  email: { type: String, required: true, trim: true, maxlength: 120 },
  phone: { type: String, trim: true, maxlength: 15 },
  inquiryType: {
    type: String,
    enum: ['room_admission', 'parent_visit', 'fee_query', 'support', 'other'],
    default: 'room_admission'
  },
  message: { type: String, required: true, trim: true, maxlength: 1500 },
  ip: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now, index: true }
});

contactInquirySchema.index({ createdAt: -1 });

module.exports = mongoose.model('ContactInquiry', contactInquirySchema);
