FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY testnet-worker.js paper-dashboard.js paper-dashboard.html ./
COPY src/engine ./src/engine
CMD ["node", "testnet-worker.js"]
