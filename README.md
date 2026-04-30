# NASA NEO & Kessler Syndrome Threat Assessment System

This repository contains a FAANG-level distributed polyglot architecture built to track, analyze, and visualize Near-Earth Objects (NEOs) and Kessler Syndrome orbital debris in real time.

It is designed to demonstrate profound proficiency in system design, concurrent programming, relational/NoSQL databases, distributed system fault tolerance, and custom performance optimization. **No Machine Learning is used in this project**; it relies entirely on deterministic algorithms, physics models, and hardened backend engineering patterns.

---

## 🏗️ System Architecture

The project consists of 5 discrete microservices communicating across a hybrid database layer:

1. **Ingestion Daemon (Node.js)**: Pulls real NASA NeoWs telemetry into MongoDB.
2. **Kessler Ingestion Service (Node.js)**: Pulls real CelesTrak satellite telemetry into MongoDB.
3. **Analytics Engine (Java 21)**: Listens to MongoDB Change Streams, calculates collision physics, and writes to MySQL via ACID transactions.
4. **Broker Service (Node.js)**: A custom-built Redis-alternative providing a read-through cache, Circuit Breakers, and a WebSocket Pub/Sub broker.
5. **Dashboard Service (Node.js/Express)**: Serves the WebGL frontend, enforces JWT RBAC auth, and handles alerting webhooks.

---

## 📊 Data Honesty: What's Real vs. Synthesized?

I believe in total transparency regarding the system's data integrity:

*   **NASA Asteroid Data (Real)**: By default, the `ingestion-service` pulls 100% real, live daily data from the official NASA NeoWs API.
*   **CelesTrak Satellite Data (Real)**: The `kessler-ingestion-service` pulls 100% real, live orbital TLE data from CelesTrak.
*   **Kessler Constellation Sweeps (Stable Subset)**: To prevent massive MySQL bloat over time, the Kessler ingestion daemon tracks a stable rotating subset of 50-100 real active satellites to represent the Earth's low-orbit shell.
*   **DEFCON 1 "Chaos Mode" (Synthesized)**: Because catastrophic NASA threat events are exceptionally rare, an admin can trigger "Chaos Mode" from the frontend. This sends a command signal from the Dashboard to the Ingestion Service's API. The Ingestion Service then halts the real NASA feed and begins generating high-TPS synthesized threat data, throttling its own mock generation via a Token Bucket rate limiter to prevent flooding MongoDB. This allows us to stress-test the pipeline, thread pools, and UI rendering limits without waiting for an actual global catastrophe.

---

## 🛠️ In-Depth Feature Breakdown (The FAANG Flex)

### 1. Zero-Trust Auth Gateway (JWT + Bcrypt RBAC)
*   **Implementation**: Passwords for `admin` and `viewer` are pre-hashed using `bcrypt` (saltRounds=12) and stored in memory. The login endpoint uses `bcrypt.compare()` yielding a constant-time comparison that is immune to timing attacks.
*   **Tokens**: Successful logins return a JWT stored explicitly as an `HttpOnly` cookie with `SameSite=strict`, neutralizing cross-site scripting (XSS) token theft. *(Note: For ease of local demonstration and recruiter evaluation without complex setup, the `JWT_SECRET` is currently hardcoded in `server.js`. In a FAANG production environment, this would be injected via AWS Secrets Manager or a `.env` file).*
*   **RBAC**: The `authenticate` middleware strictly blocks non-admins from hitting mutation endpoints (e.g., triggering Chaos Mode).

### 2. Dead Letter Queue (DLQ) & Self-Healing Exponential Backoff
*   **Implementation**: In the Java Analytics Engine, if an `AsteroidWorker` or `KesslerWorker` attempts an ACID insert to MySQL and the database connection drops or times out, the payload is *not* silently dropped.
*   **Durability**: The failed payload is routed to a Singleton `DeadLetterQueue` backed by a `dead_letter_queue` MongoDB collection.
*   **Self-Healing**: A background retrier daemon attempts to re-insert the failed payload using an **Exponential Backoff** schedule (2s → 4s → 8s → 16s → 32s) to avoid thundering-herd retry storms against a sick database. If it fails 5 times, it is permanently marked as `DEAD` for human review.

### 3. Change Data Capture (CDC) via MongoDB Change Streams
*   **Implementation**: The Java engine does not poll MongoDB. Instead, MongoDB runs as a single-node Replica Set (`rs0`), allowing the Java engine to open a push-based Change Stream against the `raw_telemetry` collection.
*   **Why**: This provides sub-millisecond, event-driven latency mirroring Kafka's consumer model, but using MongoDB's underlying replication oplog.

### 4. Concurrent Java Thread Pools & ACID Transactions
*   **Implementation**: The Java App spins up an `ExecutorService` with a fixed pool of 15 worker threads.
*   **Safety**: When a worker processes an asteroid, it calculates its Torino Scale and writes it to MySQL. It acquires a JDBC connection, disables autocommit, and executes an `ON DUPLICATE KEY UPDATE` insert. If successful, it commits; if an error occurs, it rolls back entirely. No partial data is ever committed.

### 5. Token Bucket Rate Limiting
*   **Implementation**: Built from scratch without external libraries in the `ingestion-service`.
*   **Why**: A standard counter limits X requests per minute but resets harshly. The Token Bucket algorithm allows for rapid bursts up to a `capacity`, then throttles to a steady `refillRate`. It protects our NASA API key quota from exhaustion and prevents MongoDB write-flooding during Chaos Mode.

### 6. The Broker Service: Custom Redis Alternative
*   Instead of installing Redis, I built a custom broker (`broker-service/index.js`) to showcase low-level systems understanding. It exposes three distinct FAANG patterns:
    *   **Read-Through Cache**: The Dashboard Service queries the broker via REST. On a cache MISS, the dashboard queries MySQL and sets the broker cache with a 2-second TTL. On a HIT, the dashboard serves from the broker's RAM, shielding MySQL from heavy multi-user read traffic. The dashboard then uses Socket.io to push the data to the browser frontend.
    *   **Circuit Breakers**: Wraps external downstream calls. Tracks consecutive failures. If it hits a threshold (e.g., 5), the breaker OPENS, instantly rejecting calls for a 30s cooldown to prevent cascade failures.
    *   **WebSocket Pub/Sub (Decoupled Integration)**: While the main dashboard pipeline uses the Read-Through Cache + Socket.io, the Broker *also* exposes a raw WebSocket pub/sub implementation on `ws://localhost:4005`. This is built to demonstrate how Redis pub/sub works under the hood. Independent downstream consumers (like a separate alerting microservice) can send `SUBSCRIBE` and `PUBLISH` events for O(n) fan-out messaging across the architecture, entirely decoupled from the dashboard.
    *   **Prometheus Metrics**: Exposes `/metrics` in standard plain-text format tracking cache hit ratios, breaker states, and pub/sub active connections.

### 7. Event-Driven Alerting Webhook (EDA)
*   **Implementation**: When the dashboard server polls the database/cache and detects a *newly* analyzed asteroid with a Torino Scale >= 8, it fires an asynchronous HTTP POST to a configurable `ALERT_WEBHOOK_URL`.
*   **Why**: This decouples consumers. A Slack bot, an SMS gateway, or PagerDuty can listen for these critical events without constantly polling our servers.

### 8. Frontend: WebGL 3D Globe + HTML5 Canvas Radar
*   **Performance**: Rendering thousands of objects in the DOM causes severe memory leaks. The "2D Tactical" view uses pure HTML5 `<canvas>` and `requestAnimationFrame` for a smooth 60fps radar sweep.
*   **3D Globe**: Built on `globe.gl` (Three.js/WebGL). To fix extreme lag during Chaos Mode, I implemented a hashing check that ensures the 3D labels layer *only* re-renders when the actual payload underlying the telemetry hash changes.
*   **Cinematic Choreography**: In 3D Chaos Mode, if a critical asteroid and a satellite are present, a background loop occasionally triggers a "destruction event", panning the camera smoothly, spawning WebGL blast rings, and throwing surface-level radiation debris points.
*   **TPS Smoothing**: High-TPS data flows are visually erratic. The UI uses an Exponential Moving Average (EMA) to smooth the Transactions-Per-Second counter, giving it a professional, fluid feel mirroring AWS CloudWatch metrics.

---

## 🚀 How to Run the System

The entire system runs natively on your machine using standard runtimes. See the included [run.md](./run.md) file for the exact commands needed to boot the 6 required terminals:

1. **MongoDB Replica Set**
2. **Node.js Ingestion Daemon**
3. **Java Analytics Engine**
4. **Node.js Dashboard Server**
5. **Node.js Kessler Ingestion Service**
6. **Node.js Broker Service**

### Health Checks & Observability
Every service exposes a `/health` endpoint for load balancer liveness probes.
* Dashboard: `http://localhost:3000/health`
* Ingestion: `http://localhost:4000/health`
* Broker: `http://localhost:4005/health`
* Broker Metrics: `http://localhost:4005/metrics`
