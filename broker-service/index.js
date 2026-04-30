import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer } from 'http';

const app = express();
app.use(express.json({ limit: '50mb' }));

const httpServer = createServer(app);
const PORT = 4005;
const START_TIME = Date.now();

// ============================================================
//  CIRCUIT BREAKER
//  FAANG pattern: Prevent cascade failures when a downstream
//  service is unavailable. After N failures, the breaker
//  "opens" (rejects calls immediately) for a cooldown period.
// ============================================================
class CircuitBreaker {
    constructor(name, { failureThreshold = 5, cooldownMs = 30000 } = {}) {
        this.name = name;
        this.failureThreshold = failureThreshold;
        this.cooldownMs = cooldownMs;
        this.failures = 0;
        this.state = 'CLOSED'; // CLOSED = healthy, OPEN = failing, HALF_OPEN = testing
        this.nextRetryAt = null;
        this.trips = 0; // total lifetime trips for metrics
    }

    call(fn) {
        if (this.state === 'OPEN') {
            if (Date.now() < this.nextRetryAt) {
                throw new Error(`[CircuitBreaker:${this.name}] OPEN — rejecting call. Retry after ${Math.ceil((this.nextRetryAt - Date.now()) / 1000)}s`);
            }
            // Cooldown expired — try again
            this.state = 'HALF_OPEN';
            console.log(`[CircuitBreaker:${this.name}] → HALF_OPEN, testing downstream...`);
        }

        try {
            const result = fn();
            this._onSuccess();
            return result;
        } catch (err) {
            this._onFailure();
            throw err;
        }
    }

    _onSuccess() {
        this.failures = 0;
        if (this.state === 'HALF_OPEN') {
            console.log(`[CircuitBreaker:${this.name}] → CLOSED (recovered)`);
        }
        this.state = 'CLOSED';
    }

    _onFailure() {
        this.failures++;
        if (this.failures >= this.failureThreshold || this.state === 'HALF_OPEN') {
            this.state = 'OPEN';
            this.nextRetryAt = Date.now() + this.cooldownMs;
            this.trips++;
            console.warn(`[CircuitBreaker:${this.name}] → OPEN after ${this.failures} failures. Cooldown: ${this.cooldownMs / 1000}s`);
        }
    }

    getStatus() {
        return {
            name: this.name,
            state: this.state,
            failures: this.failures,
            threshold: this.failureThreshold,
            trips: this.trips,
            nextRetryAt: this.nextRetryAt ? new Date(this.nextRetryAt).toISOString() : null
        };
    }
}

// ============================================================
//  IN-MEMORY DISTRIBUTED CACHE (Redis Alternative)
//  TTL-based key-value store with automatic eviction.
// ============================================================
const cache = {};
let cacheHits = 0;
let cacheMisses = 0;

// Background eviction loop — runs every 2 seconds
setInterval(() => {
    const now = Date.now();
    for (const key in cache) {
        if (cache[key].expiresAt < now) {
            delete cache[key];
        }
    }
}, 2000);

// ============================================================
//  PUB/SUB MESSAGE BROKER (WebSocket-based)
//  Clients connect via WebSocket and send:
//    { action: 'SUBSCRIBE', channel: 'neo_alerts' }
//    { action: 'PUBLISH', channel: 'neo_alerts', data: {...} }
//  The broker fans out PUBLISH events to all subscribers.
// ============================================================
const channels = {}; // channelName -> Set of WebSocket clients
let totalPublishes = 0;
let totalSubscriptions = 0;

const wss = new WebSocketServer({ server: httpServer });

wss.on('connection', (ws) => {
    ws.subscribedChannels = new Set();
    console.log('[PubSub] New client connected');

    ws.on('message', (raw) => {
        try {
            const msg = JSON.parse(raw.toString());

            if (msg.action === 'SUBSCRIBE') {
                const ch = msg.channel;
                if (!ch) return;
                if (!channels[ch]) channels[ch] = new Set();
                channels[ch].add(ws);
                ws.subscribedChannels.add(ch);
                totalSubscriptions++;
                ws.send(JSON.stringify({ event: 'SUBSCRIBED', channel: ch }));
                console.log(`[PubSub] Client subscribed to channel: "${ch}"`);

            } else if (msg.action === 'PUBLISH') {
                const ch = msg.channel;
                if (!ch || !channels[ch]) return;
                const payload = JSON.stringify({ event: 'MESSAGE', channel: ch, data: msg.data });
                let delivered = 0;
                channels[ch].forEach(client => {
                    if (client !== ws && client.readyState === WebSocket.OPEN) {
                        client.send(payload);
                        delivered++;
                    }
                });
                totalPublishes++;
                console.log(`[PubSub] Published to "${ch}" → delivered to ${delivered} subscriber(s)`);

            } else if (msg.action === 'UNSUBSCRIBE') {
                const ch = msg.channel;
                if (channels[ch]) channels[ch].delete(ws);
                ws.subscribedChannels.delete(ch);
                ws.send(JSON.stringify({ event: 'UNSUBSCRIBED', channel: ch }));
            }
        } catch (e) {
            ws.send(JSON.stringify({ event: 'ERROR', message: 'Invalid JSON' }));
        }
    });

    ws.on('close', () => {
        // Clean up all channel subscriptions for this client
        ws.subscribedChannels.forEach(ch => {
            if (channels[ch]) channels[ch].delete(ws);
        });
        console.log('[PubSub] Client disconnected, cleaned up subscriptions');
    });
});

// ============================================================
//  CIRCUIT BREAKERS (one per downstream service)
// ============================================================
const breakers = {
    nasa_api: new CircuitBreaker('nasa_api', { failureThreshold: 3, cooldownMs: 60000 }),
    mysql_db: new CircuitBreaker('mysql_db', { failureThreshold: 5, cooldownMs: 30000 }),
    mongodb:  new CircuitBreaker('mongodb',  { failureThreshold: 5, cooldownMs: 30000 }),
};

// ============================================================
//  REST API: CACHE ENDPOINTS
// ============================================================

// SET
app.post('/cache/set', (req, res) => {
    const { key, value, ttlSeconds } = req.body;
    if (!key || value === undefined) return res.status(400).json({ error: 'Missing key/value' });

    cache[key] = {
        value,
        expiresAt: Date.now() + (ttlSeconds || 10) * 1000,
        setAt: Date.now()
    };
    res.json({ success: true });
});

// GET (with cache hit/miss tracking)
app.get('/cache/get/:key', (req, res) => {
    const item = cache[req.params.key];
    if (!item || item.expiresAt < Date.now()) {
        cacheMisses++;
        return res.json({ hit: false, value: null });
    }
    cacheHits++;
    res.json({ hit: true, value: item.value, ttlRemainingMs: item.expiresAt - Date.now() });
});

// INVALIDATE
app.post('/cache/invalidate', (req, res) => {
    const { key } = req.body;
    if (cache[key]) delete cache[key];
    res.json({ success: true });
});

// FLUSH ALL
app.post('/cache/flush', (req, res) => {
    const count = Object.keys(cache).length;
    for (const k in cache) delete cache[k];
    res.json({ success: true, flushed: count });
});

// ============================================================
//  REST API: CIRCUIT BREAKER CONTROL
// ============================================================
app.get('/breaker/:name', (req, res) => {
    const breaker = breakers[req.params.name];
    if (!breaker) return res.status(404).json({ error: 'Unknown breaker' });
    res.json(breaker.getStatus());
});

// Manually reset a breaker (e.g. after a fix is deployed)
app.post('/breaker/:name/reset', (req, res) => {
    const breaker = breakers[req.params.name];
    if (!breaker) return res.status(404).json({ error: 'Unknown breaker' });
    breaker.failures = 0;
    breaker.state = 'CLOSED';
    breaker.nextRetryAt = null;
    console.log(`[CircuitBreaker:${req.params.name}] Manually reset to CLOSED`);
    res.json({ success: true, status: breaker.getStatus() });
});

// ============================================================
//  REST API: HEALTH & METRICS ENDPOINTS
// ============================================================
app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        service: 'broker-service',
        uptime: Math.floor((Date.now() - START_TIME) / 1000),
        timestamp: new Date().toISOString(),
        cache: {
            keys: Object.keys(cache).length,
            hits: cacheHits,
            misses: cacheMisses,
            hitRate: cacheHits + cacheMisses > 0
                ? ((cacheHits / (cacheHits + cacheMisses)) * 100).toFixed(1) + '%'
                : 'N/A'
        },
        pubsub: {
            channels: Object.keys(channels).length,
            totalPublishes,
            totalSubscriptions,
            activeConnections: wss.clients.size
        },
        circuitBreakers: Object.values(breakers).map(b => b.getStatus())
    });
});

// Prometheus-style plain-text metrics scrape endpoint
app.get('/metrics', (req, res) => {
    const uptime = Math.floor((Date.now() - START_TIME) / 1000);
    const total = cacheHits + cacheMisses;
    const hitRate = total > 0 ? (cacheHits / total) : 0;

    let out = '';
    out += `# HELP broker_uptime_seconds Time since broker started\n`;
    out += `# TYPE broker_uptime_seconds gauge\n`;
    out += `broker_uptime_seconds ${uptime}\n\n`;

    out += `# HELP cache_hits_total Total cache hits\n`;
    out += `# TYPE cache_hits_total counter\n`;
    out += `cache_hits_total ${cacheHits}\n\n`;

    out += `# HELP cache_misses_total Total cache misses\n`;
    out += `# TYPE cache_misses_total counter\n`;
    out += `cache_misses_total ${cacheMisses}\n\n`;

    out += `# HELP cache_hit_rate Cache hit rate (0 to 1)\n`;
    out += `# TYPE cache_hit_rate gauge\n`;
    out += `cache_hit_rate ${hitRate.toFixed(4)}\n\n`;

    out += `# HELP cache_keys_active Current number of live cache keys\n`;
    out += `# TYPE cache_keys_active gauge\n`;
    out += `cache_keys_active ${Object.keys(cache).length}\n\n`;

    out += `# HELP pubsub_publishes_total Total messages published\n`;
    out += `# TYPE pubsub_publishes_total counter\n`;
    out += `pubsub_publishes_total ${totalPublishes}\n\n`;

    out += `# HELP pubsub_active_connections Active WebSocket connections\n`;
    out += `# TYPE pubsub_active_connections gauge\n`;
    out += `pubsub_active_connections ${wss.clients.size}\n\n`;

    Object.values(breakers).forEach(b => {
        const stateVal = b.state === 'CLOSED' ? 0 : b.state === 'HALF_OPEN' ? 1 : 2;
        out += `# HELP circuit_breaker_state 0=CLOSED 1=HALF_OPEN 2=OPEN\n`;
        out += `# TYPE circuit_breaker_state gauge\n`;
        out += `circuit_breaker_state{name="${b.name}"} ${stateVal}\n`;
        out += `circuit_breaker_trips_total{name="${b.name}"} ${b.trips}\n`;
    });

    res.set('Content-Type', 'text/plain');
    res.send(out);
});

// ============================================================
//  START
// ============================================================
httpServer.listen(PORT, () => {
    console.log(`=======================================================`);
    console.log(`   🔴 Broker Service (Redis Alternative) — Port ${PORT}`);
    console.log(`=======================================================`);
    console.log(`   Cache API:        http://localhost:${PORT}/cache/get/:key`);
    console.log(`   Health Check:     http://localhost:${PORT}/health`);
    console.log(`   Prometheus Scrape: http://localhost:${PORT}/metrics`);
    console.log(`   WebSocket PubSub: ws://localhost:${PORT}`);
    console.log(`   Circuit Breakers: ${Object.keys(breakers).join(', ')}`);
    console.log(`=======================================================`);
});
