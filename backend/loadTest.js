// backend/loadTest.js
const autocannon = require('autocannon');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

// Configure high rate-limit ceiling for throughput stress testing
process.env.NODE_ENV = 'production';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'load-test-jwt-secret-32bytes-minimum!';
process.env.API_RATE_LIMIT_MAX = '100000';
process.env.GROQ_API_KEY = process.env.GROQ_API_KEY || 'gsk_load_test_placeholder';

const User = require('./models/User');
const Room = require('./models/Room');
const Poll = require('./models/Poll');
const Payment = require('./models/Payment');
const Complaint = require('./models/Complaint');
const { getCacheStats, closeCache } = require('./utils/cacheService');
const app = require('./server');

const runAutocannon = (opts) => new Promise((resolve, reject) => {
  autocannon(opts, (err, result) => {
    if (err) return reject(err);
    resolve(result);
  });
});

async function runLoadSuite() {
  const ownerId = new mongoose.Types.ObjectId().toString();
  const stuId = new mongoose.Types.ObjectId().toString();

  // Stub DB reads with realistic 39 rooms / 78 students dataset so we isolate Express + Cache + Auth concurrency
  const fakeStudents = Array.from({ length: 78 }, (_, idx) => ({
    _id: new mongoose.Types.ObjectId().toString(),
    name: `Student ${idx + 1}`,
    username: `stu${idx + 1}`,
    role: 'student',
    status: 'active',
    createdAt: new Date(),
    roomNumber: 101 + Math.floor(idx / 2)
  }));

  const fakeRooms = Array.from({ length: 39 }, (_, idx) => ({
    roomNumber: idx < 18 ? 101 + idx : 201 + (idx - 18),
    capacity: 2,
    rentAmount: 3500,
    status: 'occupied'
  }));

  User.findById = (id) => ({
    select: () => ({
      lean: async () => {
        if (String(id) === ownerId) return { _id: ownerId, username: 'owner', name: 'StayTrack Owner', role: 'owner', status: 'active' };
        if (String(id) === stuId) return { _id: stuId, username: 'stu101a', name: 'Aarav Sharma', role: 'student', status: 'active', roomNumber: 101 };
        return null;
      }
    })
  });
  User.find = () => {
    const query = Promise.resolve(fakeStudents);
    query.select = () => ({ lean: async () => fakeStudents });
    return query;
  };
  User.countDocuments = async () => 78;
  Room.find = () => ({ lean: async () => fakeRooms });
  Room.countDocuments = async () => 39;
  Payment.findOne = async () => ({ status: 'paid', month: new Date().toISOString().slice(0, 7) });
  Payment.countDocuments = async () => 52;
  Payment.aggregate = async () => [{ _id: null, total: 221000 }];
  Complaint.countDocuments = async () => 4;
  Poll.find = () => ({
    sort: () => ({
      lean: async () => ([
        {
          _id: new mongoose.Types.ObjectId().toString(),
          title: 'Plumber Visit',
          options: ['Yes (Need repair)', 'No (All good)'],
          status: 'active',
          responses: []
        }
      ])
    })
  });

  const ownerToken = jwt.sign(
    { userId: ownerId, username: 'owner', role: 'owner', name: 'StayTrack Owner' },
    process.env.JWT_SECRET,
    { expiresIn: '1h', algorithm: 'HS256' }
  );

  const stuToken = jwt.sign(
    { userId: stuId, username: 'stu101a', role: 'student', name: 'Aarav Sharma' },
    process.env.JWT_SECRET,
    { expiresIn: '1h', algorithm: 'HS256' }
  );

  const server = app.listen(0);
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    console.log('\n🚀 Starting StayTrack Load Test Suite...\n');

    const scenarios = [
      {
        name: '1. Public Health Endpoint (GET /api/health)',
        url: `${baseUrl}/api/health`,
        connections: 50,
        duration: 3,
        headers: { 'x-forwarded-proto': 'https' }
      },
      {
        name: '2. Cached Room Inventory (GET /api/warden/rooms)',
        url: `${baseUrl}/api/warden/rooms`,
        connections: 50,
        duration: 3,
        headers: { Authorization: `Bearer ${ownerToken}`, 'x-forwarded-proto': 'https' }
      },
      {
        name: '3. Cached Active Polls (GET /api/polls/active)',
        url: `${baseUrl}/api/polls/active`,
        connections: 50,
        duration: 3,
        headers: { Authorization: `Bearer ${stuToken}`, 'x-forwarded-proto': 'https' }
      },
      {
        name: '4. Cached Owner Dashboard (GET /api/owner/dashboard)',
        url: `${baseUrl}/api/owner/dashboard`,
        connections: 50,
        duration: 3,
        headers: { Authorization: `Bearer ${ownerToken}`, 'x-forwarded-proto': 'https' }
      }
    ];

    let totalRequests = 0;
    for (const s of scenarios) {
      const res = await runAutocannon({
        url: s.url,
        connections: s.connections,
        duration: s.duration,
        headers: s.headers
      });
      totalRequests += res.requests.total;
      const status2xx = res['2xx'] || 0;
      const non2xx = res.non2xx || 0;
      console.log(`${s.name}`);
      console.log(`   Total Requests : ${res.requests.total} (${status2xx} HTTP 2xx, ${non2xx} non-2xx, ${res.errors} net errors)`);
      console.log(`   Throughput     : ${res.requests.average} req/sec`);
      console.log(`   Latency        : avg ${res.latency.average} ms | p50 ${res.latency.p50} ms | p99 ${res.latency.p99} ms\n`);
    }

    const cacheStats = getCacheStats();
    console.log('📊 Summary:');
    console.log(`   Total Requests Served : ${totalRequests}`);
    console.log(`   Cache Backend         : ${cacheStats.backend} (hits=${cacheStats.hits}, misses=${cacheStats.misses}, keys=${cacheStats.memoryKeys})`);
  } finally {
    server.close();
    await closeCache();
  }
}

runLoadSuite().catch((err) => {
  console.error('Load test failed:', err);
  process.exit(1);
});
