# NASA NEO Threat Assessment System — Startup Guide

This platform is fully containerized using Docker Compose. All 8 microservices (including databases, replica sets, Node.js ingestion engines, Java analytics engine, and React/HTML dashboard) are managed through a single command.

## ⚡ Prerequisites
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) installed and running.
- Port `3000` available for the dashboard.
- Port `4000`, `4005` available for API services.
- Ports `27017` (MongoDB) and `3306` (MySQL) available.

## 1. Configure Environment Variables
A `.env` file must exist in the root directory.
Edit the `.env` file to include your NASA API key. 

```env
NASA_API_KEY=YOUR_KEY_HERE
MYSQL_ROOT_PASSWORD=root
MYSQL_DATABASE=neo_threat_db
JWT_SECRET=FAANG_AEROSPACE_SECRET_KEY
```
*(Get a free NASA API key at: https://api.nasa.gov)*

## 2. Start the Distributed System
Navigate to the root directory and start the entire stack:
```bash
docker compose up --build
```
> **Note:** The first run may take ~2-3 minutes as it compiles the Java analytics engine via Maven inside Docker and pulls the Node base images. Subsequent runs will use the Docker build cache and start in seconds.

## 3. Access the Platform
Once you see logs indicating the services are running, open the dashboard in your browser:

🔗 **http://localhost:3000**

### Authentication
The dashboard requires authentication. Use the following credentials:
| Role | Username | Password |
|---|---|---|
| Admin (full access) | `admin` | `admin123` |
| Viewer (read-only)  | `viewer` | `view123`  |

## 🛠 Features & Testing

### 🌪 Chaos Mode (Stress Testing)
To demonstrate the platform's ability to handle high-throughput telemetry independently of NASA's API rate limits, enable **Chaos Mode**. 
You can toggle this inside the dashboard UI, or manually via the ingestion daemon:
```bash
curl -X POST http://localhost:4000/api/chaos
```
*When activated, the system instantly blasts mock planetary defense data into the event pipeline to stress-test the Java analytics engine.*

### Service Health Checks
| Service | Health Check URL |
|---|---|
| Dashboard | http://localhost:3000/health |
| Ingestion Daemon | http://localhost:4000/health |
| Broker / Cache | http://localhost:4005/health |
| Broker Metrics (Prometheus) | http://localhost:4005/metrics |
| Circuit Breakers | http://localhost:4005/breaker/nasa_api |

## 🛑 Stopping the System

To gracefully stop all microservices:
```bash
docker compose down
```

To stop and **completely wipe** the persistent databases (MongoDB and MySQL volumes):
```bash
docker compose down -v
```
