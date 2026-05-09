FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json ./

RUN npm ci --omit=dev

# Copy server and static UI assets
COPY server.js ./
COPY public ./public

EXPOSE 3000

CMD ["node", "server.js"]
