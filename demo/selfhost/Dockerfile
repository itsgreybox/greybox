# Build from the demo/ folder:  docker build -f selfhost/Dockerfile -t greybox-selfhost demo
FROM node:22-slim
WORKDIR /app
COPY selfhost/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY api ./api
COPY site ./site
COPY selfhost/server.js ./selfhost/server.js
ENV PORT=8080 GREYBOX_SITE_DIR=/app/site
USER node
EXPOSE 8080
CMD ["node", "selfhost/server.js"]
