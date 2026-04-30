import { MongoClient } from 'mongodb';
import dotenv from 'dotenv';
import crypto from 'crypto';
import fs from 'fs';

dotenv.config();

const url = process.env.MONGO_URI;
const client = new MongoClient(url);
const dbName = process.env.DB_NAME;

const CELESTRAK_URL = 'https://celestrak.org/NORAD/elements/gp.php?GROUP=starlink&FORMAT=json';
let satellitesCache = [];

async function fetchCelestrakData() {
    try {
        console.log(`\n[API] Fetching latest active satellite telemetry from Celestrak...`);
        const response = await fetch(CELESTRAK_URL, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
            }
        });
        
        if (!response.ok) {
            if (response.status === 403) {
                console.warn('\n[Warning] Celestrak API enforces a 2-hour rate limit per IP. You have been temporarily blocked.');
                console.warn('[System] Initiating Graceful Degradation: Falling back to local offline satellite cache...\n');
                const localData = JSON.parse(fs.readFileSync('./satellites_cache.json', 'utf-8'));
                satellitesCache = localData;
                console.log(`[Cache] Successfully loaded ${satellitesCache.length} satellites from local fallback.`);
                return;
            }
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        
        const data = await response.json();
        
        if (data && Array.isArray(data)) {
            satellitesCache = data;
            // Also write to cache to keep it fresh for next time
            fs.writeFileSync('./satellites_cache.json', JSON.stringify(data));
            console.log(`[API] Successfully cached ${satellitesCache.length} active satellites.`);
        }
    } catch (error) {
        console.error('[API] Failed to fetch Celestrak data, falling back to local cache.');
        try {
            const localData = JSON.parse(fs.readFileSync('./satellites_cache.json', 'utf-8'));
            satellitesCache = localData;
            console.log(`[Cache] Successfully loaded ${satellitesCache.length} satellites from local fallback.`);
        } catch(e) {
            console.error('[System] CRITICAL ERROR: Local cache missing.');
        }
    }
}

async function startKesslerDaemon() {
    try {
        await client.connect();
        console.log('[MongoDB] Kessler Daemon Connected successfully to Replica Set');
        const db = client.db(dbName);
        const collection = db.collection('kessler_telemetry');

        // Initial fetch from Celestrak
        await fetchCelestrakData();
        
        // Refresh Celestrak cache every 6 hours
        setInterval(fetchCelestrakData, 6 * 60 * 60 * 1000);

        // Radar Sweep Loop: Instead of flooding the system, we track a stable 
        // constellation of 100 satellites for real-data monitoring.
        setInterval(async () => {
            if (satellitesCache.length === 0) return;

            const batch = [];
            for (let i = 0; i < 50 && i < satellitesCache.length; i++) {
                const sat = { ...satellitesCache[i] };
                sat.ingested_at = new Date();
                sat.observation_id = sat.NORAD_CAT_ID ? sat.NORAD_CAT_ID.toString() : crypto.randomUUID(); // Stable ID
                batch.push(sat);
            }

            try {
                await collection.insertMany(batch);
                console.log(`[Radar] Updated tracking for ${batch.length} stable satellites.`);
            } catch (err) {
                console.error('[MongoDB] Insert failed:', err.message);
            }

        }, 2000);

    } catch (err) {
        console.error('[System Error]', err);
    }
}

startKesslerDaemon();
