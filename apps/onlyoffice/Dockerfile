# The document server: ONLYOFFICE Docs, which shows Office documents (those of Word, Excel and PowerPoint, and their
# like) in the web app, read only. It is somebody else's server, run as it is published: this unit is its image,
# and no code of pocketmice runs in it. What it is told, and why it is trusted with it, is in
# apps/api/src/external/office/onlyOffice.ts. It is ONLYOFFICE's Community Edition, under its own licence (AGPL v3);
# what is added here is fonts and a setting, and nothing of it is changed.
#
# Three things are done to the image as it comes:
# 1. Its version is named. A later one is taken by naming it here and trying it, never by itself: a new version
#    may tell the api's signature, or the settings below, in another way.
# 2. Fonts for Chinese, Japanese and Korean are put in (Noto CJK), and the list of fonts is made while the image
#    is built. Without them a document written in one of those is drawn in whatever font is there. Made at build
#    time, the list is not made again each time a container starts (GENERATE_FONTS).
# 3. It fetches a document with nothing of its own added. As it comes, it sends a token of its own in an
#    Authorization header to whatever it fetches from, for a server that would check who is fetching. A document is
#    fetched from a signed address of the bucket, which is all a bucket asks for: OSS takes no notice of the
#    header, and a MinIO refuses the request for carrying two ways of being let in (400), so that no document
#    opens. Nothing else of what it sends is for anybody: a document is never saved, so it never calls back.
#    The setting is read from a file named after the mode the server runs in: when a later version runs in
#    another, the build stops here, and does not go on to make an image that sends the header again.
#
# It keeps nothing that has to be kept: what it made of a document, it fetches and makes again when that is gone.
# It needs no database and no disk of its own.
#
# Built like the other units, with the root of the repository as the context, though it takes nothing from it:
#   docker build -f apps/onlyoffice/Dockerfile -t pocketmice-onlyoffice .
#   docker run -d -p 11212:80 --env-file apps/onlyoffice/.env pocketmice-onlyoffice
# It listens on port 80 of the container. What it is given when it starts is in .env.example beside this file.

FROM onlyoffice/documentserver:9.4.0

RUN apt-get update \
  && apt-get install -y --no-install-recommends fonts-noto-cjk \
  && rm -rf /var/lib/apt/lists/* \
  && documentserver-generate-allfonts.sh true
ENV GENERATE_FONTS=false

RUN set -eu; \
  grep -q 'NODE_ENV=production-linux' /etc/supervisor/conf.d/ds-docservice.conf \
    || { echo 'The document server no longer runs as production-linux: name the file below after the mode it runs in.'; exit 1; }; \
  printf '%s\n' '{"services":{"CoAuthoring":{"token":{"enable":{"request":{"outbox":false}}}}}}' \
    > /etc/onlyoffice/documentserver/local-production-linux.json; \
  chown ds:ds /etc/onlyoffice/documentserver/local-production-linux.json

# What starts and supervises the container asks this: true once the document server answers, which was six seconds
# after it started on a laptop. The two minutes are for a machine that is slower, or busy
HEALTHCHECK --interval=10s --timeout=3s --start-period=120s --start-interval=2s --retries=3 \
  CMD curl --fail --silent http://localhost/healthcheck | grep -q true
