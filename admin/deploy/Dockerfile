FROM node:24-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app

COPY admin/package.json admin/package-lock.json ./admin/
RUN npm ci --prefix admin --omit=dev --ignore-scripts && npm cache clean --force
COPY cloudfunctions/yzym_volunteerGateway/package.json cloudfunctions/yzym_volunteerGateway/package-lock.json ./cloudfunctions/yzym_volunteerGateway/
RUN npm ci --prefix cloudfunctions/yzym_volunteerGateway --omit=dev --ignore-scripts && npm cache clean --force
COPY cloudfunctions/yzym_aiRecognize/package.json cloudfunctions/yzym_aiRecognize/package-lock.json ./cloudfunctions/yzym_aiRecognize/
RUN npm ci --prefix cloudfunctions/yzym_aiRecognize --omit=dev --ignore-scripts && npm cache clean --force

COPY cloudfunctions/yzym_submissions/package.json cloudfunctions/yzym_submissions/package-lock.json ./cloudfunctions/yzym_submissions/
RUN npm ci --prefix cloudfunctions/yzym_submissions --omit=dev --ignore-scripts && npm cache clean --force

COPY admin/lib ./admin/lib
COPY admin/public ./admin/public
COPY admin/*.js ./admin/
COPY admin/deploy/healthcheck.js ./admin/deploy/healthcheck.js
COPY cloud-shared ./cloud-shared
COPY cloudfunctions/yzym_volunteerGateway/lib ./cloudfunctions/yzym_volunteerGateway/lib
COPY cloudfunctions/yzym_aiRecognize/lib ./cloudfunctions/yzym_aiRecognize/lib
COPY cloudfunctions/yzym_participation/lib ./cloudfunctions/yzym_participation/lib
COPY cloudfunctions/yzym_submissions/lib ./cloudfunctions/yzym_submissions/lib
COPY cloudfunctions/yzym_publicData/lib ./cloudfunctions/yzym_publicData/lib
COPY miniprogram/config/campus-map.js miniprogram/config/campus-places.js miniprogram/config/release-notes.js ./miniprogram/config/
COPY miniprogram/assets/maps/campus-confirmed.jpg ./miniprogram/assets/maps/campus-confirmed.jpg
RUN mkdir -p admin/.local && chown node:node admin/.local && chmod 700 admin/.local
USER node
EXPOSE 4318
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["node", "admin/deploy/healthcheck.js"]
CMD ["node", "admin/server.js"]
