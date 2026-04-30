package com.nasa.neo;

import org.bson.Document;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;

public class KesslerWorker implements Runnable {

    private final Document satelliteData;

    public KesslerWorker(Document satelliteData) {
        this.satelliteData = satelliteData;
    }

    @Override
    public void run() {
        try {
            // Extract Celestrak JSON fields
            String observationId = satelliteData.getString("observation_id");
            if (observationId == null) return; // Ignore malformed data
            
            Integer noradId = satelliteData.getInteger("NORAD_CAT_ID");
            String name = satelliteData.getString("OBJECT_NAME");
            
            // Handle MEAN_MOTION which could be Integer or Double depending on parsing
            Object meanMotionObj = satelliteData.get("MEAN_MOTION");
            if (meanMotionObj == null) return;
            double meanMotion = ((Number) meanMotionObj).doubleValue();

            // Orbital Mechanics calculations
            // Mean motion (n) in radians per second
            double n = meanMotion * (2 * Math.PI) / 86400.0;
            // Standard gravitational parameter of Earth (mu) in km^3/s^2
            double mu = 398600.4418;
            
            // Calculate Semi-major axis (a) in km
            double semiMajorAxis = Math.cbrt(mu / Math.pow(n, 2));
            
            // Calculate orbital velocity (v) in km/s assuming circular orbit for simplicity
            double velocityKps = Math.sqrt(mu / semiMajorAxis);
            
            // Calculate altitude (Earth's radius approx 6371 km)
            double altitudeKm = semiMajorAxis - 6371.0;

            System.out.printf("[KesslerWorker-%s] Tracked %s | Alt: %.0f km | Vel: %.2f km/s\n", 
                Thread.currentThread().threadId(), name, altitudeKm, velocityKps);

            insertIntoOracle(observationId, noradId, name, altitudeKm, velocityKps, meanMotion);

        } catch (Exception e) {
            System.err.println("[KesslerWorker Error] Failed to process satellite: " + e.getMessage());
        }
    }

    private void insertIntoOracle(String obsId, Integer noradId, String name, double altitude, double velocity, double meanMotion) {
        String sql = "INSERT INTO analyzed_satellites " +
                     "(observation_id, norad_cat_id, object_name, altitude_km, velocity_kps, mean_motion) " +
                     "VALUES (?, ?, ?, ?, ?, ?) " +
                     "ON DUPLICATE KEY UPDATE " +
                     "altitude_km=VALUES(altitude_km), velocity_kps=VALUES(velocity_kps), mean_motion=VALUES(mean_motion)";

        try (Connection conn = DatabaseConfig.getMySqlConnection()) {
            conn.setAutoCommit(false);
            try (PreparedStatement pstmt = conn.prepareStatement(sql)) {
                pstmt.setString(1, obsId);
                pstmt.setObject(2, noradId);
                pstmt.setString(3, name);
                pstmt.setDouble(4, altitude);
                pstmt.setDouble(5, velocity);
                pstmt.setDouble(6, meanMotion);
                
                pstmt.executeUpdate();
                conn.commit();
            } catch (SQLException e) {
                conn.rollback();
                throw e;
            }
        } catch (SQLException e) {
            System.err.printf("[MySQL Error] Kessler Transaction failed for %s: %s — routing to DLQ.%n", name, e.getMessage());
            // FAANG Fault Tolerance: Never silently drop satellite telemetry.
            // Route to DLQ; the self-healing retrier handles recovery.
            DeadLetterQueue.getInstance().enqueue("SATELLITE", satelliteData, e.getMessage());
        }
    }
}
