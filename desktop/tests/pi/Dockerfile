FROM debian:13.7-slim
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    chromium nodejs ffmpeg fonts-liberation ca-certificates curl tar >/dev/null && rm -rf /var/lib/apt/lists/*
WORKDIR /lab
COPY fetch-navidrome.mjs scripts/
RUN node scripts/fetch-navidrome.mjs && bin/navidrome --version
USER nobody
ENV HOME=/tmp
ENTRYPOINT ["node","test/run.mjs"]
