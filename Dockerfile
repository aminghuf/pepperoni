# Deploy image: the pinned toolchain plus the source, used by CI to publish the Worker.
# The app itself runs on Cloudflare Workers, not in this container.
# The full (non-slim) image is used because deploy.sh needs curl.
FROM node:22-bookworm

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .

# Credentials are passed at run time (docker run -e), never baked into the image.
CMD ["npm", "run", "deploy"]
