# The Oakfield 24h Pharmacy API. Build context: sites/pharmacy-oakfield (one level up), so the
# image can take the same rule modules the page uses from js/.
FROM node:22-alpine

WORKDIR /app
# The page's modules are ES modules without their own package.json.
RUN echo '{"type":"module"}' > /app/package.json

COPY server/package.json server/package-lock.json server/
RUN cd server && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY js/oakfield-formulary.js js/oakfield-clock.js js/oakfield-rules.js js/oakfield-page.js js/
COPY server/src server/src

ENV NODE_ENV=production PORT=8080
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/pharmacy-oakfield/api/health || exit 1
CMD ["node", "server/src/main.js"]
