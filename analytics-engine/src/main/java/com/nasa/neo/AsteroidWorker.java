package com.nasa.neo;

import org.bson.Document;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;

public class AsteroidWorker implements Runnable {

    private final Document asteroidData;

    public AsteroidWorker(Document asteroidData) {
        this.asteroidData = asteroidData;
    }

    @Override
    public void run() {
        try {
            // 1. Extract raw data
            String id = asteroidData.getString("id");
            String name = asteroidData.getString("name");
            boolean isHazardous = asteroidData.getBoolean("is_potentially_hazardous_asteroid", false);
            
            Document estimatedDiameter = (Document) asteroidData.get("estimated_diameter");
            Document kilometers = (Document) estimatedDiameter.get("kilometers");
            double diameterMaxKm = kilometers.getDouble("estimated_diameter_max");

            // Extract velocity and miss distance.
            var approachDataList = asteroidData.getList("close_approach_data", Document.class);
            double velocityKps = 0.0;
            double missDistanceKm = 0.0;
            if (approachDataList != null && !approachDataList.isEmpty()) {
                Document relativeVelocity = (Document) approachDataList.get(0).get("relative_velocity");
                velocityKps = Double.parseDouble(relativeVelocity.getString("kilometers_per_second"));
                
                Document missDistance = (Document) approachDataList.get(0).get("miss_distance");
                missDistanceKm = Double.parseDouble(missDistance.getString("kilometers"));
            }

            // 2. Run complex algorithms (Mathematical Simulation)
            double kineticEnergy = TorinoCalculator.calculateKineticEnergyMT(diameterMaxKm, velocityKps);
            int torinoScale = TorinoCalculator.calculateTorinoScale(kineticEnergy, isHazardous);

            System.out.printf("[Worker-%s] Analyzed %s | Torino Scale: %d | Energy: %.2f MT | Dist: %.0f km\n", 
                Thread.currentThread().threadId(), name, torinoScale, kineticEnergy, missDistanceKm);

            // 3. Persist to Relational Database strictly using Transactions
            insertIntoOracle(id, name, isHazardous, diameterMaxKm, velocityKps, kineticEnergy, torinoScale, missDistanceKm);

        } catch (Exception e) {
            System.err.println("[Worker Error] Failed to process asteroid: " + e.getMessage());
        }
    }

    private void insertIntoOracle(String id, String name, boolean isHazardous, double diameter, 
                                  double velocity, double energy, int torino, double missDistanceKm) {
                                    
        String sql = "INSERT INTO analyzed_threats " +
                     "(id, name, is_hazardous, diameter_max_km, velocity_kps, kinetic_energy_mt, torino_scale, miss_distance_km) " +
                     "VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
                     "ON DUPLICATE KEY UPDATE " +
                     "is_hazardous=VALUES(is_hazardous), kinetic_energy_mt=VALUES(kinetic_energy_mt), torino_scale=VALUES(torino_scale), miss_distance_km=VALUES(miss_distance_km)";

        // Removed global lock to allow true multithreaded database insertions
        try (Connection conn = DatabaseConfig.getMySqlConnection()) {
                // Enforce ACID properties explicitly
                conn.setAutoCommit(false);
                
                try (PreparedStatement pstmt = conn.prepareStatement(sql)) {
                    pstmt.setString(1, id);
                    pstmt.setString(2, name);
                    pstmt.setBoolean(3, isHazardous);
                    pstmt.setDouble(4, diameter);
                    pstmt.setDouble(5, velocity);
                    pstmt.setDouble(6, energy);
                    pstmt.setInt(7, torino);
                    pstmt.setDouble(8, missDistanceKm);
                    
                    pstmt.executeUpdate();
                    conn.commit(); // Transaction success
                } catch (SQLException e) {
                    conn.rollback(); // Transaction failed, rollback everything
                    throw e;
                }
            } catch (SQLException e) {
                System.err.printf("[MySQL Error] Transaction failed for %s: %s — routing to DLQ.%n", name, e.getMessage());
                // FAANG Fault Tolerance: Route to DLQ instead of silently dropping data.
                // The self-healing retrier will attempt reinsert with exponential backoff.
                DeadLetterQueue.getInstance().enqueue("ASTEROID", asteroidData, e.getMessage());
            }
    }
}
