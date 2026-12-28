# Not a way to use Safari MCP: its tools need macOS and Safari. Install it with npx, as the README says.
# This image is for directories such as Glama, which start a server on Linux to read its list of tools.

FROM node:22-alpine
WORKDIR /app

# package.json allows only macOS ("os": ["darwin"]), and npm stops on Linux unless it is forced.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --force

COPY *.js ./
COPY src ./src
# The server finds and presses things on a page the way its extension does.
COPY extension/hand.js ./extension/

ENTRYPOINT ["node", "index.js"]
