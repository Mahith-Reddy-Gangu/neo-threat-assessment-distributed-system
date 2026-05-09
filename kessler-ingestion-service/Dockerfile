FROM node:20-slim

WORKDIR /app

COPY package.json package-lock.json ./

RUN npm ci --omit=dev

# Copy source and the bundled satellite cache (serves as fallback if Celestrak is rate-limited)
COPY index.js satellites_cache.json ./

CMD ["node", "index.js"]
