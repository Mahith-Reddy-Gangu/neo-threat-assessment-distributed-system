package com.nasa.neo;

public class TorinoCalculator {

    // A simplified mathematical model to calculate the Torino Scale (0-10)
    // based on estimated kinetic energy and probability.
    
    public static double calculateKineticEnergyMT(double diameterKm, double velocityKps) {
        // Assume spherical asteroid, density of rock ~ 3000 kg/m^3
        double radiusMeters = (diameterKm * 1000) / 2.0;
        double volume = (4.0 / 3.0) * Math.PI * Math.pow(radiusMeters, 3);
        double massKg = volume * 3000;
        
        // E = 1/2 * m * v^2
        double velocityMps = velocityKps * 1000;
        double kineticEnergyJoules = 0.5 * massKg * Math.pow(velocityMps, 2);
        
        // Convert Joules to Megatons of TNT (1 MT = 4.184 * 10^15 Joules)
        return kineticEnergyJoules / (4.184 * Math.pow(10, 15));
    }

    public static int calculateTorinoScale(double kineticEnergyMT, boolean isHazardous) {
        // In reality, this requires complex collision probability matrices.
        // We will simulate it based on kinetic energy and the NASA "hazardous" flag.
        
        if (!isHazardous) return 0; // Safe
        
        if (kineticEnergyMT > 100000) return 10; // Global catastrophe
        if (kineticEnergyMT > 10000) return 9;
        if (kineticEnergyMT > 1000) return 8;
        if (kineticEnergyMT > 100) return 7;
        if (kineticEnergyMT > 10) return 6;
        if (kineticEnergyMT > 1) return 5;
        
        return 1; // Minimum threat level if marked hazardous
    }
}
