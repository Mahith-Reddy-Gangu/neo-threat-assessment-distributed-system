# System Startup Guide (Run Sheet)

To run the full NASA NEO Threat Assessment architecture, you need to open **5 separate Command Prompts**. 

> **Important Note about Administrator Privileges:**
> You do **NOT** need to run any of these as Administrator. Standard Command Prompts are perfectly fine. (MySQL runs automatically in the background as a Windows Service, so you never need to start it manually).

---

### Terminal 1: The Database Buffer (MongoDB)
This starts the MongoDB Replica Set, which is required for Change Streams to work.
```cmd
"C:\Program Files\MongoDB\Server\8.2\bin\mongod.exe" --port 27017 --dbpath "C:\data\db" --replSet rs0
```

---

### Terminal 2: The Ingestion Daemon (Node.js)
This fetches real data from NASA (or generates mock data during Chaos Mode).
```cmd
cd C:\Users\mahit\OneDrive\Desktop\nasa\ingestion-service
node index.js
```

---

### Terminal 3: The Analytics Engine (Java)
This runs the multithreaded math algorithms and persists the results to MySQL.
```cmd
cd C:\Users\mahit\OneDrive\Desktop\nasa\analytics-engine
mvn clean compile exec:java
```

---

### Terminal 4: The Dashboard & Broadcasting Server (Node.js)
This serves the Web UI and manages the WebSocket streams.
```cmd
cd C:\Users\mahit\OneDrive\Desktop\nasa\dashboard-service
node server.js
```

---

### Terminal 5: The Kessler Ingestion Service (Node.js)
This fetches the active satellite tracking data to populate the Kessler orbital constellation.
```cmd
cd C:\Users\mahit\OneDrive\Desktop\nasa\kessler-ingestion-service
node index.js
```

---

### Terminal 6: The Broker Service — Redis Alternative (Node.js)
This runs the distributed in-memory cache, Circuit Breaker pattern, WebSocket pub/sub message broker, and Prometheus-style metrics scrape endpoint. The dashboard server automatically uses this as a read-through cache to protect MySQL.
```cmd
cd C:\Users\mahit\OneDrive\Desktop\nasa\broker-service
npm install
npm start
```

---

### Verification
Once all 6 terminals are running, open your web browser and go to:
 http://localhost:3000

**Service Health Checks** (confirm each is running):
| Service | URL |
|---|---|
| Dashboard | http://localhost:3000/health |
| Ingestion Daemon | http://localhost:4000/health |
| Broker / Cache | http://localhost:4005/health |
| Broker Metrics | http://localhost:4005/metrics |
| Circuit Breakers | http://localhost:4005/breaker/nasa_api |
