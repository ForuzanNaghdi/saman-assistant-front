FROM docker.si24.ir/node:20.13.1 AS builder
WORKDIR /app
RUN npm config set registry https://nexus.si24.ir/repository/npm_group/
COPY package*.json ./
RUN npm ci --include=optional --no-audit
COPY . .
ARG ENVIRONMENT
RUN npm run build:${ENVIRONMENT}

# Stage 2
FROM docker.si24.ir/nginx-brotli:1.27.3 AS runtime
ARG ENVIRONMENT
# Expose the build environment to the entrypoint so it derives the right
# API_UPSTREAM (develop vs stage) at container start.
ENV ENVIRONMENT=${ENVIRONMENT}
# The entrypoint renders nginx.conf.template at start, substituting the API
# origin and the gateway secret (hardcoded default in docker-entrypoint.sh).
COPY ./nginx.conf.template /etc/nginx/nginx.conf.template
COPY ./docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh
WORKDIR /usr/share/nginx/html
RUN rm -rf ./*
COPY --from=builder /app/dist .
EXPOSE 80
ENTRYPOINT ["/docker-entrypoint.sh"]