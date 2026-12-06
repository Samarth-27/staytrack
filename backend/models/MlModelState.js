// backend/models/MlModelState.js
const mongoose = require('mongoose');

const mlModelStateSchema = new mongoose.Schema({
  modelKey: { type: String, required: true, unique: true },
  version: { type: Number, default: 1 },
  algorithm: { type: String, default: 'l2_logistic_regression' },
  featureNames: [{ type: String }],
  weights: [{ type: Number }],
  bias: { type: Number, default: 0 },
  featureMeans: [{ type: Number }],
  featureStds: [{ type: Number }],
  metrics: {
    accuracy: { type: Number, default: 0 },
    precision: { type: Number, default: 0 },
    recall: { type: Number, default: 0 },
    f1Score: { type: Number, default: 0 },
    trainSamples: { type: Number, default: 0 },
    realDbSamples: { type: Number, default: 0 },
    positiveSamples: { type: Number, default: 0 },
    negativeSamples: { type: Number, default: 0 },
    finalLoss: { type: Number, default: 0 }
  },
  trainedAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('MlModelState', mlModelStateSchema);
