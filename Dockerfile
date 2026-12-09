FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY testnet-worker.js ./
COPY src/engine ./src/engine
CMD ["node", "testnet-worker.js"]
