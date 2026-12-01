FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production DB_PATH=/app/var/comparador.db
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY shared ./shared
COPY public ./public
COPY scripts ./scripts
COPY data/regulatory ./data/regulatory
COPY data/suppliers.json ./data/suppliers.json
RUN mkdir -p /app/var && chown -R node:node /app
USER node
EXPOSE 3000
VOLUME ["/app/var"]
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
