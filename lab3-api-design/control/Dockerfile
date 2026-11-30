# Build context is the lab root (so the shared proto/ folder is reachable).
FROM node:22-alpine
WORKDIR /control
RUN npm init -y >/dev/null && npm install @grpc/grpc-js@1.12.5 @grpc/proto-loader@0.7.13 protobufjs@7.4.0 --omit=dev --no-audit --no-fund
COPY proto ./proto
COPY control/server.js ./
COPY control/public ./public
EXPOSE 8092
CMD ["node", "server.js"]
