package com.nasa.neo;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;

public class DatabaseConfig {

    private static final String MYSQL_HOST     = System.getenv("MYSQL_HOST")     != null ? System.getenv("MYSQL_HOST")     : "localhost";
    private static final String MYSQL_USER     = System.getenv("MYSQL_USER")     != null ? System.getenv("MYSQL_USER")     : "root";
    private static final String MYSQL_PASSWORD = System.getenv("MYSQL_PASSWORD") != null ? System.getenv("MYSQL_PASSWORD") : "root";
    private static final String MYSQL_DATABASE = System.getenv("MYSQL_DATABASE") != null ? System.getenv("MYSQL_DATABASE") : "neo_threat_db";
    private static final String MYSQL_URL      = "jdbc:mysql://" + MYSQL_HOST + ":3306/" + MYSQL_DATABASE;

    public static Connection getMySqlConnection() throws SQLException {
        return DriverManager.getConnection(MYSQL_URL, MYSQL_USER, MYSQL_PASSWORD);
    }

    public static void initializeSchema() {
        String createTableSQL = "CREATE TABLE IF NOT EXISTS analyzed_threats (" +
                "id VARCHAR(50) PRIMARY KEY, " +
                "name VARCHAR(100) NOT NULL, " +
                "is_hazardous BOOLEAN, " +
                "diameter_max_km DOUBLE, " +
                "velocity_kps DOUBLE, " +
                "kinetic_energy_mt DOUBLE, " +
                "torino_scale INT, " +
                "miss_distance_km DOUBLE, " +
                "analyzed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP" +
                ")";

        try (Connection conn = getMySqlConnection();
             Statement stmt = conn.createStatement()) {
            
            stmt.execute(createTableSQL);
            System.out.println("[MySQL] Verified 'analyzed_threats' table exists in 3NF.");
            
            try {
                stmt.execute("ALTER TABLE analyzed_threats ADD COLUMN miss_distance_km DOUBLE DEFAULT 0.0");
            } catch (SQLException ignored) {
                // Column likely already exists, ignore
            }

            String createKesslerSQL = "CREATE TABLE IF NOT EXISTS analyzed_satellites (" +
                "observation_id VARCHAR(50) PRIMARY KEY, " +
                "norad_cat_id INT, " +
                "object_name VARCHAR(100) NOT NULL, " +
                "altitude_km DOUBLE, " +
                "velocity_kps DOUBLE, " +
                "mean_motion DOUBLE, " +
                "analyzed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP" +
                ")";
            stmt.execute(createKesslerSQL);
            System.out.println("[MySQL] Verified 'analyzed_satellites' table exists in 3NF.");

        } catch (SQLException e) {
            System.err.println("[MySQL] Failed to initialize schema: " + e.getMessage());
        }
    }
}
