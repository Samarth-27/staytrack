// backend/migrateUtrsTo12Digit.js
// Non-destructive utility to convert legacy placeholder / non-12-digit UTR strings
// (e.g. UPI-RNT-12-STU101A, UPI-SPL-12-STU204A) into deterministic 12-digit NPCI UTRs.
//
// Usage:
//   node migrateUtrsTo12Digit.js           -> Dry run (prints planned updates, writes nothing)
//   node migrateUtrsTo12Digit.js --apply   -> Applies updates safely in MongoDB

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const mongoose = require('mongoose');
const Payment = require('./models/Payment');
const { migrateLegacyUtrs } = require('./utils/utrMigrator');

async function main() {
  const apply = process.argv.includes('--apply');
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI || 'mongodb://localhost:27017/staytrack';

  await mongoose.connect(uri);
  const result = await migrateLegacyUtrs(Payment, { dryRun: !apply });
  console.log(JSON.stringify(result, null, 2));

  if (!apply && result.candidatesFound > 0) {
    console.log('\nDry run complete. Re-run with --apply to write these 12-digit UTR updates.');
  }

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('Migration error:', err);
  process.exit(1);
});
