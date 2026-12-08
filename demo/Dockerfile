# Build only the static, single-origin CareRelay demo.
FROM node:24-alpine AS build
WORKDIR /app
COPY . .
RUN node scripts/build-demo.mjs

# Unprivileged, dependency-free static server; generates no outbound requests itself.
FROM node:24-alpine
WORKDIR /app
RUN addgroup -S -g 10001 demo && adduser -S -D -H -u 10001 -G demo demo
COPY --from=build /app/dist ./dist
COPY scripts/serve-static.mjs ./scripts/serve-static.mjs
USER 10001:10001
ENV HOST=0.0.0.0
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
CMD ["node", "scripts/serve-static.mjs", "dist", "--port", "8080"]
