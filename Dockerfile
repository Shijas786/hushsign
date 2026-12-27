FROM rust:1-bookworm AS mailbox
WORKDIR /app/mailbox
COPY web/src/core/relay.json /app/web/src/core/relay.json
COPY mailbox/Cargo.toml mailbox/Cargo.lock ./
COPY mailbox/src src
RUN cargo build --release --locked

FROM node:22-bookworm-slim AS cosigner
WORKDIR /app
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/src src
COPY web/cosigner cosigner
RUN npm run cosigner

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=mailbox /app/mailbox/target/release/hushsign-mailbox /usr/local/bin/
COPY --from=cosigner /app/dist-cosigner/cosigner.mjs /app/dist-cosigner/pool.mjs /app/
COPY mailbox/start.sh /app/start.sh
ENV DATA_DIR=/data
CMD ["sh", "/app/start.sh"]
