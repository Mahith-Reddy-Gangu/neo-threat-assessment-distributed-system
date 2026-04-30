package com.nasa.neo;

import com.mongodb.client.MongoClient;
import com.mongodb.client.MongoClients;
import com.mongodb.client.MongoCollection;
import com.mongodb.client.MongoDatabase;
import org.bson.Document;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;

/**
 * Dead Letter Queue (DLQ) with Self-Healing via Exponential Backoff.
 *
 * FAANG Design Pattern: In any distributed system, downstream dependencies (like a
 * database) will fail transiently — connections drop, primary failovers happen, etc.
 * A naive system logs the error and silently drops the data. A FAANG-grade system
 * never loses a message. Instead, it routes the failed payload to a DLQ and retries
 * it later using Exponential Backoff — a strategy where each retry waits 2x as long
 * as the last, preventing a "thundering herd" that hammers an already-sick database.
 *
 * Architecture:
 *   MySQL Write Fails → payload routed to this DLQ (backed by MongoDB 'dead_letter' collection)
 *   Background self-healing thread drains the DLQ with backoff: 2s → 4s → 8s → 16s → 32s
 *   After MAX_RETRIES exhausted, payload is permanently archived in MongoDB for human review.
 */
public class DeadLetterQueue {

    private static final String MONGO_URI      = "mongodb://127.0.0.1:27017/?replicaSet=rs0";
    private static final String DB_NAME        = "neo_threat_db";
    private static final String DLQ_COLLECTION = "dead_letter_queue";

    private static final int    MAX_RETRIES    = 5;
    private static final long   BASE_DELAY_MS  = 2000L; // 2 seconds base

    // In-memory queue: fast path for pending retries
    private static final BlockingQueue<DLQEntry> memoryQueue = new LinkedBlockingQueue<>();

    // Singleton: one DLQ shared across all worker threads
    private static volatile DeadLetterQueue instance;
    private static final Object instanceLock = new Object();

    // One persistent background retrier thread
    private final Thread retryThread;

    // =========================================================
    //  DLQ Entry — the failed payload plus retry metadata
    // =========================================================
    public static class DLQEntry {
        final String type;          // "ASTEROID" or "SATELLITE"
        final Document payload;     // The original Mongo document that failed
        final String reason;        // The exception message that caused the failure
        int attempts;               // How many times we have tried
        long nextRetryAt;           // Epoch ms when we should next attempt

        public DLQEntry(String type, Document payload, String reason) {
            this.type        = type;
            this.payload     = payload;
            this.reason      = reason;
            this.attempts    = 0;
            this.nextRetryAt = System.currentTimeMillis(); // Retry immediately at first
        }
    }

    // =========================================================
    //  Singleton accessor
    // =========================================================
    public static DeadLetterQueue getInstance() {
        if (instance == null) {
            synchronized (instanceLock) {
                if (instance == null) {
                    instance = new DeadLetterQueue();
                }
            }
        }
        return instance;
    }

    // =========================================================
    //  Constructor — starts the background retrier daemon
    // =========================================================
    private DeadLetterQueue() {
        // Persist anything already in the in-memory queue to MongoDB on startup
        // (and reload from MongoDB so restarts don't lose queued items)
        reloadFromMongo();

        retryThread = new Thread(this::retryLoop, "DLQ-Retrier");
        retryThread.setDaemon(true); // Don't prevent JVM shutdown
        retryThread.start();

        System.out.println("[DLQ] Dead Letter Queue initialized. Self-healing retrier is active.");
    }

    // =========================================================
    //  Public API: route a failed payload into the DLQ
    // =========================================================
    public void enqueue(String type, Document payload, String reason) {
        DLQEntry entry = new DLQEntry(type, payload, reason);
        memoryQueue.offer(entry);

        // Also persist to MongoDB so the DLQ survives process restarts
        persistToMongo(entry, "PENDING");

        System.err.printf("[DLQ] ⚠ Enqueued failed %s payload. Reason: %s. Queue depth: %d%n",
            type, reason, memoryQueue.size());
    }

    // =========================================================
    //  Background Self-Healing Loop
    //  Drains the DLQ continuously, honouring retry times.
    // =========================================================
    private void retryLoop() {
        while (!Thread.currentThread().isInterrupted()) {
            try {
                DLQEntry entry = memoryQueue.peek(); // Don't remove yet

                if (entry == null) {
                    Thread.sleep(1000); // Queue is empty — idle
                    continue;
                }

                long now = System.currentTimeMillis();
                if (now < entry.nextRetryAt) {
                    // Not ready yet — sleep until it is
                    long waitMs = Math.min(entry.nextRetryAt - now, 5000L);
                    Thread.sleep(waitMs);
                    continue;
                }

                // It's time — take it off the queue and try
                memoryQueue.poll();
                entry.attempts++;

                System.out.printf("[DLQ] 🔄 Retrying %s payload (attempt %d/%d)...%n",
                    entry.type, entry.attempts, MAX_RETRIES);

                boolean success = retryInsert(entry);

                if (success) {
                    System.out.printf("[DLQ] ✅ %s payload recovered successfully after %d attempt(s).%n",
                        entry.type, entry.attempts);
                    updateMongoStatus(entry, "RESOLVED");

                } else if (entry.attempts >= MAX_RETRIES) {
                    // Permanently dead — archive it for human inspection
                    System.err.printf("[DLQ] 💀 %s payload EXHAUSTED after %d attempts. Archiving permanently.%n",
                        entry.type, entry.attempts);
                    updateMongoStatus(entry, "DEAD");

                } else {
                    // Exponential backoff: 2^attempts * BASE_DELAY
                    long backoffMs = (long) Math.pow(2, entry.attempts) * BASE_DELAY_MS;
                    entry.nextRetryAt = System.currentTimeMillis() + backoffMs;
                    memoryQueue.offer(entry); // Re-enqueue

                    System.out.printf("[DLQ] ⏳ Backoff: next retry in %.1f seconds (attempt %d/%d)%n",
                        backoffMs / 1000.0, entry.attempts, MAX_RETRIES);
                    updateMongoStatus(entry, "RETRYING");
                }

            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
        }
    }

    // =========================================================
    //  Retry Logic — calls the appropriate worker logic
    // =========================================================
    private boolean retryInsert(DLQEntry entry) {
        try {
            if ("ASTEROID".equals(entry.type)) {
                new AsteroidWorker(entry.payload).run();
            } else if ("SATELLITE".equals(entry.type)) {
                new KesslerWorker(entry.payload).run();
            }
            return true;
        } catch (Exception e) {
            System.err.printf("[DLQ] Retry insert failed: %s%n", e.getMessage());
            return false;
        }
    }

    // =========================================================
    //  MongoDB Persistence — DLQ is itself durable
    // =========================================================
    private void persistToMongo(DLQEntry entry, String status) {
        try (MongoClient client = MongoClients.create(MONGO_URI)) {
            MongoDatabase db = client.getDatabase(DB_NAME);
            MongoCollection<Document> col = db.getCollection(DLQ_COLLECTION);
            Document doc = new Document()
                .append("type",      entry.type)
                .append("reason",    entry.reason)
                .append("attempts",  entry.attempts)
                .append("status",    status)
                .append("payload",   entry.payload)
                .append("queuedAt",  new java.util.Date());
            col.insertOne(doc);
        } catch (Exception e) {
            // DLQ persistence itself failed — log but don't cascade
            System.err.println("[DLQ] WARNING: Could not persist DLQ entry to MongoDB: " + e.getMessage());
        }
    }

    private void updateMongoStatus(DLQEntry entry, String status) {
        try (MongoClient client = MongoClients.create(MONGO_URI)) {
            MongoDatabase db = client.getDatabase(DB_NAME);
            MongoCollection<Document> col = db.getCollection(DLQ_COLLECTION);
            col.updateOne(
                new Document("payload._id", entry.payload.get("_id")),
                new Document("$set", new Document("status", status).append("attempts", entry.attempts))
            );
        } catch (Exception e) {
            System.err.println("[DLQ] WARNING: Could not update DLQ status in MongoDB: " + e.getMessage());
        }
    }

    private void reloadFromMongo() {
        try (MongoClient client = MongoClients.create(MONGO_URI)) {
            MongoDatabase db = client.getDatabase(DB_NAME);
            MongoCollection<Document> col = db.getCollection(DLQ_COLLECTION);

            // Reload any PENDING or RETRYING items from previous runs
            long count = col.countDocuments(new Document("status",
                new Document("$in", java.util.List.of("PENDING", "RETRYING"))));

            if (count > 0) {
                System.out.printf("[DLQ] ♻  Reloaded %d unresolved entries from MongoDB DLQ collection.%n", count);
                col.find(new Document("status", new Document("$in", java.util.List.of("PENDING", "RETRYING"))))
                    .forEach(doc -> {
                        Document payload = doc.get("payload", Document.class);
                        String type = doc.getString("type");
                        String reason = "Reloaded from persistent DLQ after restart";
                        if (payload != null && type != null) {
                            memoryQueue.offer(new DLQEntry(type, payload, reason));
                        }
                    });
            }
        } catch (Exception e) {
            System.err.println("[DLQ] Could not reload from MongoDB on startup: " + e.getMessage());
        }
    }

    // =========================================================
    //  Metrics accessor (used by health endpoint if needed)
    // =========================================================
    public int getPendingCount() {
        return memoryQueue.size();
    }
}
