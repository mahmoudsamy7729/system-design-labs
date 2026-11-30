FROM node:22-alpine
WORKDIR /control
RUN npm init -y >/dev/null && npm install pg@8.13.1 --omit=dev --no-audit --no-fund
COPY server.js .
COPY public ./public
EXPOSE 8091
CMD ["node", "server.js"]
