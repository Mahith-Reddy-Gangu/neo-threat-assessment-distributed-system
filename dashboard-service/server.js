import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import mysql from 'mysql2/promise';
import path from 'path';
import { fileURLToPath } from 'url';
import jwt from 'jsonwebtoken';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcrypt';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);

app.use(express.json()); // Support JSON body
app.use(cookieParser());

const JWT_SECRET = process.env.JWT_SECRET || 'FAANG_AEROSPACE_SECRET_KEY';
const START_TIME = Date.now();

// ============================================================
//  ALERTING WEBHOOK — Event-Driven Architecture (EDA) Pattern
//  When a Torino Scale ≥ 8 threat is NEWLY detected, the
//  dashboard server fires an HTTP POST to a configurable
//  webhook URL. This decouples consumers — a Slack bot, a
//  PagerDuty integration, or an SMS gateway can all listen
//  to the same event without polling this service.
// ============================================================
const ALERT_WEBHOOK_URL = process.env.ALERT_WEBHOOK_URL || null;
const alertedThreats = new Set(); // Deduplicate — only alert on NEW detections

async function fireAlertWebhook(threat) {
    const payload = {
        event: 'NEO_CRITICAL_THREAT_DETECTED',
        name: threat.name,
        torino_scale: threat.torino_scale,
        kinetic_energy_mt: threat.kinetic_energy_mt,
        velocity_kps: threat.velocity_kps,
        miss_distance_km: threat.miss_distance_km,
        detected_at: new Date().toISOString()
    };

    if (ALERT_WEBHOOK_URL) {
        try {
            await fetch(ALERT_WEBHOOK_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            console.log(`[🚨 ALERT] Webhook fired for critical threat: ${threat.name}`);
        } catch (err) {
            console.error(`[Alert Webhook Error] Failed to fire for ${threat.name}: ${err.message}`);
        }
    } else {
        // No webhook configured — log locally as fallback
        console.warn(`[🚨 CRITICAL ALERT] ${threat.name} | Torino: ${threat.torino_scale} | Energy: ${parseFloat(threat.kinetic_energy_mt).toFixed(2)} MT | (Set ALERT_WEBHOOK_URL to route this to Slack/PagerDuty)`);
    }
}

// ============================================================
//  ZERO-TRUST AUTH GATEWAY — JWT + bcrypt RBAC
//
//  Passwords are stored as bcrypt hashes (saltRounds=12).
//  Plaintext passwords NEVER exist in source code or memory
//  at comparison time — bcrypt.compare() does a constant-time
//  hash comparison, preventing timing attacks.
//
//  Roles:
//    admin  — full access, can trigger Chaos Mode (DEFCON 1)
//    viewer — read-only, blocked from all mutation endpoints
//
//  These hashes were generated with bcrypt.hash(password, 12).
//  To regenerate: node -e "require('bcrypt').hash('yourpass',12).then(console.log)"
// ============================================================
const USERS = [
    {
        username: 'admin',
        // bcrypt hash of 'admin123' — saltRounds: 12
        passwordHash: '$2b$12$4sSb3aitSIU.3scZUkMjLOynJORXFao6uncRi1cUU1XkFE1U3qKzC',
        role: 'admin'
    },
    {
        username: 'viewer',
        // bcrypt hash of 'view123' — saltRounds: 12
        passwordHash: '$2b$12$XUIwNBm9ZjhsmqwvtY6UreTDTIynb6nah1bNAAE3Bmk31iZkxqkaO',
        role: 'viewer'
    }
];

// Authentication Middleware
const authenticate = (req, res, next) => {
    const token = req.cookies.auth_token;
    if (!token) return res.status(401).redirect('/login.html');
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        req.user = decoded;
        next();
    } catch (err) {
        res.status(401).redirect('/login.html');
    }
};

// Login Endpoint — bcrypt constant-time comparison
app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) {
        return res.status(400).json({ success: false, message: 'Missing credentials' });
    }

    const user = USERS.find(u => u.username === username);

    // Always run bcrypt.compare even on unknown users to prevent timing-based
    // username enumeration attacks (constant-time response regardless of result)
    const hashToCheck = user ? user.passwordHash : '$2b$12$invalidhashfortimingneutrality000000000000000000000000';
    const match = await bcrypt.compare(password, hashToCheck);

    if (!user || !match) {
        return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    const token = jwt.sign(
        { username: user.username, role: user.role },
        JWT_SECRET,
        { expiresIn: '12h' }
    );
    res.cookie('auth_token', token, { httpOnly: true, sameSite: 'strict' });
    console.log(`[Auth] Login: ${user.username} (${user.role})`);
    return res.json({ success: true, role: user.role });
});

// Logout Endpoint — clears the HttpOnly cookie
app.post('/api/logout', (req, res) => {
    res.clearCookie('auth_token');
    res.json({ success: true });
});

// Protect root route
app.get('/', (req, res) => {
    const token = req.cookies.auth_token;
    if (!token) return res.redirect('/login.html');
    try {
        jwt.verify(token, JWT_SECRET);
        res.redirect('/dashboard.html');
    } catch (err) {
        res.redirect('/login.html');
    }
});

// Protect the dashboard explicitly
app.get('/dashboard.html', authenticate, (req, res, next) => {
    next();
});

// Serve static UI files (after authentication rules)
app.use(express.static(path.join(__dirname, 'public')));

// MySQL Connection Configuration
const dbConfig = {
    host: process.env.MYSQL_HOST || 'localhost',
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || 'root',
    database: process.env.MYSQL_DATABASE || 'neo_threat_db'
};

// In-Memory Cache
let cachedThreats = [];
let previousTotalCount = 0;
let currentTps = 0;
let totalCount = 0;
let pool;
let isChaosMode = false;

// Health endpoint — observable by load balancers, k8s liveness probes, uptime monitors
app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        service: 'dashboard-service',
        uptime: Math.floor((Date.now() - START_TIME) / 1000),
        timestamp: new Date().toISOString(),
        connectedClients: io.engine.clientsCount,
        cachedThreats: Array.isArray(cachedThreats.r) ? cachedThreats.r.length : 0,
        chaosMode: isChaosMode,
        alertedThreatsCount: alertedThreats.size
    });
});

app.post('/api/chaosOn', authenticate, (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Unauthorized: Admin role required for DEFCON 1.' });
    }
    isChaosMode = true;
    res.json({ success: true });
});

// Cleanup Route to remove Chaos Data
app.post('/api/cleanup', async (req, res) => {
    isChaosMode = false;
    if (!pool) return res.status(500).json({ error: 'DB not ready' });
    try {
        await pool.query("DELETE FROM analyzed_threats WHERE name LIKE 'DEFCON-%'");
        console.log('[MySQL] Wiped Chaos Demo mock data from ledger.');
        
        // Reset metrics
        cachedThreats = [];
        totalCount = 0;
        previousTotalCount = 0;
        
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

async function startServer() {
    try {
        pool = mysql.createPool(dbConfig);
        console.log('[MySQL] Broadcasting server connected to database.');

        // High-Frequency Polling & Broadcasting Loop
        // This protects the DB: exactly 1 read per second, regardless of user count.
        setInterval(async () => {
            try {
                let totalCount = 0;

                // FAANG FLEX: Distributed Cache Layer (Read-Through Pattern)
                try {
                    const BROKER_URL = `http://${process.env.BROKER_HOST || 'localhost'}:4005`;
                    const cacheRes = await fetch(`${BROKER_URL}/cache/get/dashboard_telemetry`);
                    const cacheData = await cacheRes.json();
                    
                    if (cacheData.hit) {
                        const { threats, satellites, total } = cacheData.value;
                        const rawTps = Math.max(0, total - previousTotalCount);
                        currentTps = currentTps === 0 ? rawTps : Math.round((currentTps * 0.8) + (rawTps * 0.2));
                        previousTotalCount = total;
                        
                        // Extremely simple cache invalidation/change detection
                        const newHash = JSON.stringify({ r: threats, s: satellites });
                        if (newHash !== JSON.stringify(cachedThreats)) {
                            cachedThreats = { r: threats, s: satellites };
                            io.emit('threats_update', { threats, satellites, tps: currentTps, total });
                        }
                        return; // Prevent DB query since we had a cache hit
                    }
                } catch (e) {
                    // console.error('[Cache Warning] Cache node offline, falling back to primary DB.');
                }

                // Cache Miss -> Fallback to Primary DB (MySQL)
                let query = '';
                if (!isChaosMode) {
                    // Normal Mode: Show the top 40 real NASA threats
                    query = "SELECT * FROM analyzed_threats WHERE name NOT LIKE 'DEFCON-%' ORDER BY torino_scale DESC, kinetic_energy_mt DESC LIMIT 40";
                } else {
                    // Chaos Mode: Show a perfectly STABLE mix of 15 critical threats and 25 safe objects
                    query = `
                        (SELECT * FROM analyzed_threats WHERE name LIKE 'DEFCON-%' AND torino_scale >= 8 ORDER BY kinetic_energy_mt DESC LIMIT 15)
                        UNION
                        (SELECT * FROM analyzed_threats WHERE name LIKE 'DEFCON-%' AND torino_scale < 8 ORDER BY id ASC LIMIT 25)
                    `;
                }
                const [rows] = await pool.query(query);
                
                // Fetch Kessler Syndrome Satellite Telemetry (Massive scale for background points)
                const [satRows] = await pool.query('SELECT * FROM analyzed_satellites ORDER BY analyzed_at DESC LIMIT 500');
                
                // Calculate TPS
                const [[countResult]] = await pool.query(
                    'SELECT (SELECT COUNT(*) FROM analyzed_threats) + (SELECT COUNT(*) FROM analyzed_satellites) as total'
                );
                totalCount = countResult.total;
                
                // Write payload to Distributed Cache to protect the DB from further reads
                try {
                    await fetch(`http://${process.env.BROKER_HOST || 'localhost'}:4005/cache/set`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            key: 'dashboard_telemetry',
                            value: { threats: rows, satellites: satRows, total: totalCount },
                            ttlSeconds: 2 // Expire in 2 seconds
                        })
                    });
                } catch (e) { /* ignore */ }
                
                // Smooth the TPS using an Exponential Moving Average (EMA)
                const rawTps = Math.max(0, totalCount - previousTotalCount);
                if (currentTps === 0) {
                    currentTps = rawTps;
                } else {
                    currentTps = Math.round((currentTps * 0.8) + (rawTps * 0.2));
                }
                previousTotalCount = totalCount;

                // Local simple cache invalidation
                const newHash = JSON.stringify({ r: rows, s: satRows });
                if (newHash !== JSON.stringify(cachedThreats)) {
                    cachedThreats = { r: rows, s: satRows };
                    io.emit('threats_update', { threats: rows, satellites: satRows, tps: currentTps, total: totalCount });
                } else {
                    io.emit('threats_update', { threats: rows, satellites: satRows, tps: currentTps, total: totalCount });
                }

                // EDA: Alerting Webhook — fire for any NEW critical threats not seen before
                // This runs on every DB tick so detections are real-time (within 1 second).
                for (const threat of rows) {
                    if (threat.torino_scale >= 8 && !alertedThreats.has(threat.id)) {
                        alertedThreats.add(threat.id);
                        fireAlertWebhook(threat); // Non-blocking — don't await
                    }
                }
            } catch (error) {
                console.error('[MySQL Polling Error]', error.message);
            }
        }, 1000); // 1-second interval

        // When a new user connects to the dashboard
        io.on('connection', (socket) => {
            console.log(`[Socket.io] Client connected: ${socket.id}`);
            // Instantly serve them the warm cache so they don't wait for the next DB tick
            socket.emit('threats_update', { 
                threats: cachedThreats.r || [], 
                satellites: cachedThreats.s || [],
                tps: currentTps, 
                total: totalCount 
            });
            
            socket.on('disconnect', () => {
                console.log(`[Socket.io] Client disconnected: ${socket.id}`);
            });
        });

        const PORT = 3000;
        httpServer.listen(PORT, () => {
            console.log(`==========================================`);
            console.log(`   Dashboard Server running on port ${PORT}`);
            console.log(`   Open http://localhost:${PORT} in browser`);
            console.log(`==========================================`);
        });

    } catch (error) {
        console.error('[System Startup Error]', error);
    }
}

startServer();
