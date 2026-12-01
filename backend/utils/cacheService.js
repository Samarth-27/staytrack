// backend/utils/cacheService.js
const Redis = require('ioredis');

const MAX_MEMORY_ENTRIES = 500;
const memoryStore = new Map();
const stats = { hits: 0, misses: 0 };

let redisClient = null;
let redisReady = false;

const initRedis = () => {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    return null;
  }

  try {
    const client = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 2000,
      retryStrategy: (times) => (times > 3 ? null : Math.min(times * 250, 1500))
    });

    client.on('ready', () => {
      redisReady = true;
      console.log('✅ Redis cache connected');
    });

    client.on('error', (err) => {
      if (redisReady) {
        console.warn('⚠️ Redis connection degraded, falling back to memory cache:', err.message);
      }
      redisReady = false;
    });

    client.on('close', () => {
      redisReady = false;
    });

    client.connect().catch(() => {
      redisReady = false;
    });

    return client;
  } catch (_) {
    return null;
  }
};

redisClient = initRedis();

const pruneMemoryCache = () => {
  const now = Date.now();
  for (const [k, entry] of memoryStore.entries()) {
    if (entry.expiresAt <= now) {
      memoryStore.delete(k);
    }
  }
  while (memoryStore.size >= MAX_MEMORY_ENTRIES) {
    const oldestKey = memoryStore.keys().next().value;
    if (!oldestKey) break;
    memoryStore.delete(oldestKey);
  }
};

const getJson = async (key) => {
  if (redisClient && redisReady) {
    try {
      const raw = await redisClient.get(key);
      if (raw !== null) {
        stats.hits++;
        return JSON.parse(raw);
      }
      return null;
    } catch (_) {
      // Fall through to memory cache
    }
  }

  const entry = memoryStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memoryStore.delete(key);
    return null;
  }
  stats.hits++;
  return entry.value;
};

const setJson = async (key, value, ttlSeconds = 60) => {
  if (redisClient && redisReady) {
    try {
      await redisClient.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (_) {
      // Continue and write to memory fallback
    }
  }

  pruneMemoryCache();
  memoryStore.set(key, {
    value,
    expiresAt: Date.now() + ttlSeconds * 1000
  });
};

/**
 * Cache-Aside helper: returns cached payload or runs `fetcherFn()` once and stores it.
 */
const getOrSetCache = async (key, ttlSeconds, fetcherFn) => {
  const cached = await getJson(key);
  if (cached !== null) {
    return cached;
  }

  stats.misses++;
  const fresh = await fetcherFn();
  if (fresh !== undefined && fresh !== null) {
    await setJson(key, fresh, ttlSeconds);
  }
  return fresh;
};

/**
 * Invalidates exact keys or prefix patterns (using SCAN on Redis so production never blocks on KEYS).
 */
const invalidateCacheKeys = async (...prefixes) => {
  for (const prefix of prefixes) {
    for (const key of Array.from(memoryStore.keys())) {
      if (key === prefix || key.startsWith(prefix)) {
        memoryStore.delete(key);
      }
    }

    if (redisClient && redisReady) {
      try {
        let cursor = '0';
        do {
          const [nextCursor, keys] = await redisClient.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 100);
          cursor = nextCursor;
          if (keys.length > 0) {
            await redisClient.del(...keys);
          }
        } while (cursor !== '0');
      } catch (_) {
        // Ignore transient Redis errors on invalidation
      }
    }
  }
};

/**
 * Atomic single-use key marker (Redis SET NX EX with in-memory fallback) for replay protection.
 */
const setIfNotExists = async (key, value, ttlSeconds) => {
  if (redisClient && redisReady) {
    try {
      const res = await redisClient.set(key, String(value), 'EX', ttlSeconds, 'NX');
      return res === 'OK';
    } catch (_) {
      // Fallback to memory
    }
  }

  pruneMemoryCache();
  const existing = memoryStore.get(key);
  if (existing && existing.expiresAt > Date.now()) {
    return false;
  }
  memoryStore.set(key, {
    value: String(value),
    expiresAt: Date.now() + ttlSeconds * 1000
  });
  return true;
};

const getCacheStats = () => ({
  backend: redisClient && redisReady ? 'redis' : 'memory',
  redisConfigured: Boolean(process.env.REDIS_URL),
  redisConnected: redisReady,
  hits: stats.hits,
  misses: stats.misses,
  memoryKeys: memoryStore.size
});

const closeCache = async () => {
  if (redisClient) {
    try {
      await redisClient.quit();
    } catch (_) {}
  }
};

module.exports = {
  getOrSetCache,
  invalidateCacheKeys,
  setIfNotExists,
  getCacheStats,
  closeCache
};
