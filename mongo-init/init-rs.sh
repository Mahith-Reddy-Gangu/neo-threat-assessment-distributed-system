#!/bin/bash
# Wait until MongoDB is ready, then initiate the Replica Set.
# This script runs once inside a temporary container and exits.

echo "[mongo-init] Waiting for MongoDB to become ready..."
until mongosh --host mongodb --quiet --eval "db.adminCommand('ping').ok" 2>/dev/null | grep -q 1; do
  echo "[mongo-init] MongoDB not ready yet, retrying in 2s..."
  sleep 2
done

echo "[mongo-init] MongoDB is up. Initiating Replica Set rs0..."
mongosh --host mongodb --quiet --eval "
  try {
    rs.status();
    print('[mongo-init] Replica Set already initialized. Skipping.');
  } catch(e) {
    rs.initiate({ _id: 'rs0', members: [{ _id: 0, host: 'mongodb:27017' }] });
    print('[mongo-init] Replica Set rs0 initiated successfully.');
  }
"
