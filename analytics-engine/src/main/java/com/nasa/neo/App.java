package com.nasa.neo;

import com.mongodb.client.MongoClient;
import com.mongodb.client.MongoClients;
import com.mongodb.client.MongoCollection;
import com.mongodb.client.MongoDatabase;
import com.mongodb.client.model.changestream.ChangeStreamDocument;
import org.bson.Document;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class App {

    private static final String MONGO_URI = System.getenv("MONGO_URI") != null
            ? System.getenv("MONGO_URI")
            : "mongodb://127.0.0.1:27017/?replicaSet=rs0";
    private static final int THREAD_POOL_SIZE = 10;

    public static void main(String[] args) {
        System.out.println("==========================================");
        System.out.println("   Java Analytics & Algorithm Engine      ");
        System.out.println("==========================================");

        // 1. Initialize MySQL Schema
        DatabaseConfig.initializeSchema();

        // 2. Initialize the Dead Letter Queue (self-healing background daemon)
        //    This eagerly starts the retrier thread and reloads any pending entries
        //    from MongoDB that survived from a previous process restart.
        DeadLetterQueue.getInstance();

        // 3. Initialize Thread Pool for parallel processing
        ExecutorService executor = Executors.newFixedThreadPool(THREAD_POOL_SIZE);
        System.out.println("[System] Thread pool created with " + THREAD_POOL_SIZE + " workers.");

        // 3. Connect to MongoDB and open a Change Stream
        try (MongoClient mongoClient = MongoClients.create(MONGO_URI)) {
            
            // Create the Thread Pool
            ExecutorService executorService = Executors.newFixedThreadPool(15);
            System.out.println("[Thread Pool] Initialized with 15 parallel workers.");
            
            MongoDatabase db = mongoClient.getDatabase("neo_threat_db");

            // Spawn Daemon Thread for Asteroid Listener
            Thread asteroidListener = new Thread(() -> {
                MongoCollection<Document> collection = db.getCollection("raw_telemetry");
                try (var cursor = collection.watch().iterator()) {
                    System.out.println("[NASA Event Bus] Listening for Deep Space NEO anomalies...");
                    while (cursor.hasNext()) {
                        var change = cursor.next();
                        if (change.getOperationType().getValue().equals("insert")) {
                            executorService.submit(new AsteroidWorker(change.getFullDocument()));
                        }
                    }
                } catch (Exception e) {
                    System.err.println("[NASA Event Bus] Error: " + e.getMessage());
                }
            });

            // Spawn Daemon Thread for Kessler Satellite Listener
            Thread kesslerListener = new Thread(() -> {
                MongoCollection<Document> kesslerCol = db.getCollection("kessler_telemetry");
                try (var cursor = kesslerCol.watch().iterator()) {
                    System.out.println("[Kessler Event Bus] Listening for Orbital Debris telemetry...");
                    while (cursor.hasNext()) {
                        var change = cursor.next();
                        if (change.getOperationType().getValue().equals("insert")) {
                            executorService.submit(new KesslerWorker(change.getFullDocument()));
                        }
                    }
                } catch (Exception e) {
                    System.err.println("[Kessler Event Bus] Error: " + e.getMessage());
                }
            });

            asteroidListener.start();
            kesslerListener.start();

            // Block main thread to keep application alive
            asteroidListener.join();
            kesslerListener.join();

        } catch (Exception e) {
            System.err.println("[System Error] " + e.getMessage());
        } finally {
            executor.shutdown();
        }
    }
}
