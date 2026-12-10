FROM node:22-alpine

LABEL org.opencontainers.image.title="T3 Deck" \
      org.opencontainers.image.description="Obsidian Glass live sticky-note dashboard for T3 Code" \
      org.opencontainers.image.url="https://github.com/xxnian95/t3-deck" \
      org.opencontainers.image.source="https://github.com/xxnian95/t3-deck" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app

COPY server.mjs ./
COPY lib ./lib
COPY public ./public

ENV HOST=0.0.0.0 \
    PORT=3774 \
    T3_HOME=/data/t3 \
    T3_DOCKER=1 \
    T3_REOPEN_ON_WAL_CHANGE=1 \
    NODE_ENV=production

EXPOSE 3774

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3774) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--no-warnings=ExperimentalWarning", "server.mjs"]
