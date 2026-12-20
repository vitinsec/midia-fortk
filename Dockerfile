FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    PYTHONUNBUFFERED=1 \
    CHROMIUM_PATH=/usr/bin/chromium \
    PATH="/opt/yt-dlp/bin:${PATH}"

WORKDIR /app

COPY package.json package-lock.json ./
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates chromium ffmpeg python3-venv zip \
    && python3 -m venv /opt/yt-dlp \
    && /opt/yt-dlp/bin/pip install --no-cache-dir yt-dlp==2026.12.12 \
    && npm ci --omit=dev \
    && rm -rf /var/lib/apt/lists/*

COPY --chown=node:node index.html servidor.mjs tiktok.mjs ./

USER node
EXPOSE 10000
ENV PORT=10000 HOST=0.0.0.0
CMD ["npm", "start"]
