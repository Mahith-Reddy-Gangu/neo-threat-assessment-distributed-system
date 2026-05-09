import { MongoClient } from 'mongodb';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';

// Load environment variables from .env file
dotenv.config();

// ============================================================
//  TOKEN BUCKET RATE LIMITER
//  FAANG Pattern: Protect upstream APIs (NASA quota) and
//  downstream DB (MongoDB write throughput) from being
//  overwhelmed. The bucket fills at a fixed rate and each
//  API call consumes one token. If empty → HTTP 429.
//
//  Why Token Bucket over a simple counter?
//  A counter resets hard every N seconds (bursty). A token
//  bucket allows natural bursts up to `capacity` then
//  smooths to the refill rate — matching real traffic shapes.
// ============================================================
class TokenBucket {
    constructor({ capacity, refillRatePerSecond }) {
        this.capacity = capacity;
        this.tokens = capacity;             // Start full
        this.refillRate = refillRatePerSecond;
        this.lastRefillTime = Date.now();
    }

    _refill() {
        const now = Date.now();
        const elapsedSeconds = (now - this.lastRefillTime) / 1000;
        const newTokens = elapsedSeconds * this.refillRate;
        this.tokens = Math.min(this.capacity, this.tokens + newTokens);
        this.lastRefillTime = now;
    }

    consume(tokens = 1) {
        this._refill();
        if (this.tokens >= tokens) {
            this.tokens -= tokens;
            return true;  // Allowed
        }
        return false; // Rejected — bucket empty
    }

    getStatus() {
        this._refill();
        return {
            tokens: Math.floor(this.tokens),
            capacity: this.capacity,
            refillRatePerSecond: this.refillRate
        };
    }
}

// Ingestion rate limiter: allow max 6 NASA API calls/min (burst up to 10)
const apiRateLimiter = new TokenBucket({ capacity: 10, refillRatePerSecond: 0.1 });
// Chaos write limiter: allow up to 50 mock inserts/sec
const chaosRateLimiter = new TokenBucket({ capacity: 50, refillRatePerSecond: 50 });

const NASA_API_KEY = process.env.NASA_API_KEY || 'DEMO_KEY';
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/?replicaSet=rs0';
const DB_NAME = 'neo_threat_db';
const COLLECTION_NAME = 'raw_telemetry';

// Wait 10 seconds between API calls to avoid rate limits (especially on DEMO_KEY)
const POLLING_INTERVAL_MS = 10000; 

// Chaos Mode State
let isChaosMode = false;

// Setup Command API
const app = express();
app.use(cors());
app.use(express.json());

app.post('/api/chaos', (req, res) => {
    isChaosMode = !isChaosMode;
    console.log(`\n🚨 [DEFCON 1] CHAOS MODE ${isChaosMode ? 'ACTIVATED' : 'DEACTIVATED'}! 🚨\n`);
    res.json({ chaosMode: isChaosMode });
});

// Health endpoint — standard in every FAANG microservice deployment
app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        service: 'ingestion-service',
        uptime: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
        chaosMode: isChaosMode,
        rateLimiter: {
            nasaApi: apiRateLimiter.getStatus(),
            chaosWrites: chaosRateLimiter.getStatus()
        }
    });
});

app.listen(4000, () => {
    console.log('[API] Command Server listening on port 4000');
    console.log('[API] Health check: http://localhost:4000/health');
});

function generateMockAsteroids(count) {
    const mocks = [];
    for (let i = 0; i < count; i++) {
        // Create a realistic mix of mostly small (safe) and rare massive (dangerous) objects
        const isHuge = Math.random() > 0.95; // Only 5% chance of being huge
        const diameter = isHuge ? (Math.random() * 3 + 0.5) : (Math.random() * 0.05 + 0.01);
        const velocity = isHuge ? (Math.random() * 40 + 10) : (Math.random() * 15 + 5);
        
        // In Chaos Mode, force a 10% chance of a direct collision trajectory (distance near 0)
        const willCollide = Math.random() > 0.90;
        const missDistance = willCollide ? (Math.random() * 500) : (Math.random() * 10000000 + 100000);

        mocks.push({
            id: `MOCK-${Date.now()}-${i}`,
            name: `DEFCON-OBJ-${Math.floor(Math.random() * 100000)}`,
            is_potentially_hazardous_asteroid: isHuge,
            estimated_diameter: {
                kilometers: {
                    estimated_diameter_max: diameter 
                }
            },
            close_approach_data: [{
                relative_velocity: {
                    kilometers_per_second: velocity.toFixed(2)
                },
                miss_distance: {
                    kilometers: missDistance.toFixed(2)
                }
            }]
        });
    }
    return mocks;
}

async function fetchNeoData() {
    try {
        // Fetch data for the past 7 days (maximum allowed by NASA API) to increase data volume
        const todayDate = new Date();
        const endDate = todayDate.toISOString().split('T')[0];
        
        const startDateObj = new Date(todayDate);
        startDateObj.setDate(startDateObj.getDate() - 6); // 7-day inclusive window
        const startDate = startDateObj.toISOString().split('T')[0];

        const url = `https://api.nasa.gov/neo/rest/v1/feed?start_date=${startDate}&end_date=${endDate}&api_key=${NASA_API_KEY}`;
        
        console.log(`[NeoWs] Fetching asteroid data from ${startDate} to ${endDate}...`);
        const response = await fetch(url);
        
        if (!response.ok) {
            throw new Error(`NASA API returned status ${response.status}: ${response.statusText}`);
        }
        
        const data = await response.json();
        
        // The API groups asteroids by date. We extract them into a flat array.
        let asteroids = [];
        for (const date in data.near_earth_objects) {
            asteroids = asteroids.concat(data.near_earth_objects[date]);
        }
        
        console.log(`[NeoWs] Retrieved ${asteroids.length} near-earth objects from the last 7 days.`);
        
        return asteroids;
    } catch (error) {
        console.error(`[Error] Failed to fetch data from NASA:`, error.message);
        return [];
    }
}

async function startDaemon() {
    console.log("==========================================");
    console.log("   NEO Ingestion Daemon Starting...       ");
    console.log("==========================================");

    const client = new MongoClient(MONGO_URI);

    try {
        await client.connect();
        console.log("[MongoDB] Connected to Replica Set rs0 successfully.");
        
        const db = client.db(DB_NAME);
        const collection = db.collection(COLLECTION_NAME);

        // Infinite polling loop
        while (true) {
            if (isChaosMode) {
                // CHAOS MODE: Generate high-volume synthetic data instantly
                // Apply rate limiter — even chaos mode is throttled to protect MongoDB
                if (!chaosRateLimiter.consume(1)) {
                    console.warn('[Rate Limiter] Chaos write throttled — token bucket empty. Waiting...');
                    await new Promise(resolve => setTimeout(resolve, 100));
                    continue;
                }
                const asteroids = generateMockAsteroids(75);
                const payloads = asteroids.map(asteroid => ({
                    ...asteroid,
                    ingested_at: new Date(),
                    is_mock: true
                }));
                
                const result = await collection.insertMany(payloads);
                console.log(`[CHAOS MODE] Blasted ${result.insertedCount} mock records into MongoDB.`);
                
                // Sleep for only 1 second to create massive TPS load
                await new Promise(resolve => setTimeout(resolve, 1000));
            } else {
                // NORMAL MODE: Fetch real data
                // Apply rate limiter — guard the NASA API key from being exhausted
                if (!apiRateLimiter.consume(1)) {
                    console.warn('[Rate Limiter] NASA API call throttled — token bucket empty. Waiting 5s...');
                    await new Promise(resolve => setTimeout(resolve, 5000));
                    continue;
                }
                const asteroids = await fetchNeoData();
                
                if (asteroids.length > 0) {
                    const payloads = asteroids.map(asteroid => ({
                        ...asteroid,
                        ingested_at: new Date()
                    }));

                    const result = await collection.insertMany(payloads);
                    console.log(`[MongoDB] Inserted ${result.insertedCount} real asteroid records into Data Lake.`);
                }

                console.log(`[Daemon] Sleeping for ${POLLING_INTERVAL_MS / 1000} seconds before next fetch...\n`);
                
                // Wait for the next interval but check chaos mode frequently so we don't get stuck for 10s
                for (let i = 0; i < POLLING_INTERVAL_MS / 1000; i++) {
                    if (isChaosMode) break;
                    await new Promise(resolve => setTimeout(resolve, 1000));
                }
            }
        }

    } catch (error) {
        console.error("[Daemon Error]", error);
    } finally {
        // This won't be reached in the infinite loop unless an error breaks it
        await client.close();
        console.log("[MongoDB] Connection closed.");
    }
}

// Start the continuous ingestion process
startDaemon();
