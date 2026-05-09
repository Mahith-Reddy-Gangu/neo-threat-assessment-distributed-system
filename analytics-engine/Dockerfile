# ── Stage 1: Build ──────────────────────────────────────────────
# Use the official Maven image with Java 21 to compile the project.
FROM maven:3.9-eclipse-temurin-21 AS build

WORKDIR /app

# Copy the Maven project descriptor first for dependency caching
COPY pom.xml ./
RUN mvn dependency:go-offline -q

# Copy source and build a single executable JAR (with all deps shaded in)
COPY src ./src
RUN mvn clean package -q -DskipTests

# ── Stage 2: Run ────────────────────────────────────────────────
# Use a minimal JRE image — no Maven, no JDK, just what we need to run.
FROM eclipse-temurin:21-jre-alpine

WORKDIR /app

# Copy only the compiled artifact from the build stage
COPY --from=build /app/target/analytics-engine-1.0-SNAPSHOT.jar ./app.jar

CMD ["java", "-jar", "app.jar"]
