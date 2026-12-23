# Fallback deployment for any host that runs a container: no external database
# needed, the SQLite file lives on the volume at /data.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 SQLITE_PATH=/data/twiggy.db
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY . .
RUN node scripts/migrate.js && node scripts/seed.js
EXPOSE 3000
CMD ["node", "src/server.js"]
