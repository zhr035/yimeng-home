FROM node:24-slim AS admin-builder
WORKDIR /app
COPY admin/package.json ./admin/
RUN npm --prefix admin install
COPY admin ./admin
RUN npm --prefix admin run build

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3099
ENV DATA_DIR=/app/data
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev
COPY server ./server
COPY public ./public
COPY --from=admin-builder /app/dist/admin ./dist/admin
RUN mkdir -p /app/data/uploads && chown -R node:node /app/data
USER node
EXPOSE 3099
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3099/api/public/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.mjs"]
