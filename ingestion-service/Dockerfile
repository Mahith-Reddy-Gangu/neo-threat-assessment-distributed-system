FROM node:20-slim

WORKDIR /app

# Copy dependency manifests first for layer caching
COPY package.json package-lock.json ./

# Install production dependencies only
RUN npm ci --omit=dev

# Copy application source
COPY index.js ./

EXPOSE 4000

CMD ["node", "index.js"]
