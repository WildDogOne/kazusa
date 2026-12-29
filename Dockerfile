# Kazusa in a container: `scripts/dev.mjs --container`.
#
#   docker build -t kazusa .
#   docker run -d --init --stop-timeout 300 -p 3000:3000 \
#     -v kazusa-world:/app/apps/kazusa/world kazusa
#
# The world lives in the volume, so it outlives the container. The frontend
# answers on port 3000 in public mode: the world is private, and its owner signs
# in with the Gateway token in the world's `.state/.env`. The first
# visit is the setup guide: pick or make a world, its cast and your role.
#
# Port 3000 is plain HTTP, which is fine on the machine itself. Reached over a
# network, put HTTPS in front of it (a tunnel or a reverse proxy): signing in
# sends the token.
#
# A world an older Kazusa made is set aside in `old-worlds/` rather than run.
# Mount that too (`-v kazusa-old-worlds:/app/apps/kazusa/old-worlds`) when the
# volume holds such a world, or what is set aside goes with the container.
#
# Whoever starts a container can make those choices ahead (`-e`, each read
# only until the world is set up):
# - `KAZUSA_WORLD`: a listed world's id or any world's address; the guide opens
#   on it, already downloading, until a world is downloaded.
# - `KAZUSA_PROVIDER_KEY`, for `KAZUSA_PROVIDER` (default `openrp`): saved
#   before setup (`scripts/provider-key.mjs`); the guide skips its key step.
# - `KAZUSA_OWNER_TOKEN`: the Gateway token, so the owner can be sent a sign-in
#   link, `https://<where it answers>/#owner=<token>`, instead of typing it.
#
# - `KAZUSA_SIGN_IN_URL`, read all along: where a host signs its owner in. A
#   private world links there instead of asking for a token.
# - `KAZUSA_UPDATE_URL`, read all along: the page where a host lets its owner
#   update Kazusa. The owner is then told of new versions, with a link there.
# - `KAZUSA_AI_NOTICE=1`, read all along: chats say that AI writes the messages,
#   as laws on AI companions ask of whoever runs one for others. On anyway in a
#   world with `KAZUSA_SIGN_IN_URL`.
#
# OpenClaw's debug trace of every run (its prompt, answer and tool calls) is
# off: up to 512 MB a character fills a small disk, and Kazusa never reads it.
# `-e OPENCLAW_TRAJECTORY=1` turns it on, as `tools/quality` needs. While it is
# off, each start removes the traces a world already has.
#
# A clean stop lets turns finish and autosaves, which can take minutes, hence
# the long stop timeout.
#
# Kazusa in a container doesn't update itself: Settings says so, or links to
# `KAZUSA_UPDATE_URL`. Start a newer image on the same volume instead. The world
# still updates from Settings.
#
# A host that runs worlds for other people (Kazusa Cloud) keeps each one from
# the machine and from the others: any user but root (`--user`), a read-only
# image (`--read-only`), no capabilities. For that, all a running world writes
# is `world/`, `$HOME` and `/tmp`, plus the folders the `kazusa.writable` label
# names: such a host mounts storage of the world's own on each.
FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . .
RUN npm ci --no-audit --no-fund
# The plugin as one bundle, not TypeScript: the Gateway starts seconds faster.
RUN node scripts/build-plugin.mjs
# Next fetches every Google Fonts subset at once and some connections drop in a
# build container; what arrived is cached, so a few tries get them all.
RUN cd apps/web && for try in 1 2 3 4 5 6; do \
    node ../../node_modules/next/dist/bin/next build > /tmp/next-build.log 2>&1 \
      && break; \
    echo "next build try $try failed: $(grep -c 'establishing a connection' /tmp/next-build.log) font requests dropped"; \
    [ "$try" = 6 ] && { tail -40 /tmp/next-build.log; exit 1; }; \
  done; tail -5 /tmp/next-build.log

# Which Kazusa this is, for Settings, a world's saves and whoever runs the
# image. A release's build gives its tag; without one, Kazusa shows none.
ARG KAZUSA_VERSION=
RUN if [ -n "$KAZUSA_VERSION" ]; then echo "$KAZUSA_VERSION" > VERSION; fi
LABEL org.opencontainers.image.version=$KAZUSA_VERSION
# For the updater (`installKind` in `scripts/update.mjs`).
ENV KAZUSA_CONTAINER=1
# No debug traces (above). `scripts/dev.mjs` passes it on to the Gateway.
ENV OPENCLAW_TRAJECTORY=0

# Next's caches are this build's own (`clearOtherBuildCaches`).
RUN for dir in cache server/route-cache; do \
    mkdir -p apps/web/.next/$dir \
    && cp apps/web/.next/BUILD_ID apps/web/.next/$dir/.kazusa-build; \
  done

# Worlds setup set back or set aside, and what Next keeps of rendered pages.
LABEL kazusa.writable="/app/apps/kazusa/library /app/apps/kazusa/old-worlds /app/apps/web/.next/cache /app/apps/web/.next/server/route-cache"
EXPOSE 3000
CMD ["sh", "-c", "node scripts/provider-key.mjs && exec node scripts/dev.mjs --container"]
