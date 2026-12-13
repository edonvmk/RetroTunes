# syntax=docker/dockerfile:1

# --- Stage 1: Build Frontend (Vite) & Server (TypeScript) + Native Addons ---
FROM node:22-bookworm-slim AS builder

WORKDIR /app

# Unique cache IDs prevent cross-stage apt lock contention with runner;
# --force-unsafe-io skips per-file dpkg fsync() calls inside ephemeral build layers (crucial on ZFS HDDs).
RUN --mount=type=cache,id=apt-cache-builder,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lib-builder,target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends \
    -o Dpkg::Options::="--force-unsafe-io" \
    python3 \
    make \
    g++

ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1

# Skip desktop postinstall/sidecar binary downloads (electron, ffmpeg-static, ffprobe-static);
# only rebuild better-sqlite3 native bindings so edits to scripts/ never bust the npm ci layer.
COPY package.json package-lock.json ./
RUN --mount=type=cache,id=npm-cache-builder,target=/root/.npm \
    npm ci --ignore-scripts && npm rebuild better-sqlite3

COPY tsconfig.json tsconfig.electron.json vite.config.ts index.html ./
COPY src ./src
COPY electron ./electron

RUN npm run build:server && npx vite build && npm prune --omit=dev

# --- Stage 1B: Build Pure-Rust bliss-rs Sonic Analyzer (rtunes-sonic) ---
FROM rust:1-bookworm AS bliss-builder

WORKDIR /build

# Cap parallel LLVM codegen jobs to avoid OOM/swap thrashing on 4 GiB RAM Docker hosts
ENV CARGO_BUILD_JOBS=2 \
    CARGO_INCREMENTAL=0

COPY native/bliss-analyzer/Cargo.toml ./native/bliss-analyzer/Cargo.toml
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=cargo-git,target=/usr/local/cargo/git \
    --mount=type=cache,id=bliss-target,target=/build/native/bliss-analyzer/target \
    mkdir -p native/bliss-analyzer/src && \
    echo 'fn main() {}' > native/bliss-analyzer/src/main.rs && \
    cargo build --release --manifest-path native/bliss-analyzer/Cargo.toml

COPY native/bliss-analyzer ./native/bliss-analyzer
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=cargo-git,target=/usr/local/cargo/git \
    --mount=type=cache,id=bliss-target,target=/build/native/bliss-analyzer/target \
    touch native/bliss-analyzer/src/main.rs && \
    cargo build --release --manifest-path native/bliss-analyzer/Cargo.toml && \
    mkdir -p /out && \
    cp /build/native/bliss-analyzer/target/release/rtunes-sonic /out/rtunes-sonic

# --- Stage 2: Minimal Headless rTunes-Server Runtime ---
FROM node:22-bookworm-slim AS runner

WORKDIR /app

RUN --mount=type=cache,id=apt-cache-runner,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=apt-lib-runner,target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends \
    -o Dpkg::Options::="--force-unsafe-io" \
    ffmpeg \
    ca-certificates

ENV NODE_ENV=production \
    DOCKER_CONTAINER=true \
    PORT=3000 \
    HOST=0.0.0.0 \
    RTUNES_DATA_DIR=/config \
    RTUNES_MEDIA_DIR=/media

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-electron ./dist-electron
COPY --from=bliss-builder /out/rtunes-sonic /usr/local/bin/rtunes-sonic

RUN mkdir -p /config /media /app/.data && chmod 0777 /config /app/.data

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist-electron/server.js"]
