FROM node:24-alpine
ENV HOST=0.0.0.0 DATA_DIR=/data
RUN mkdir /data && chown node:node /data
COPY relay.mjs invitation.html /app/
USER node
EXPOSE 8787
VOLUME ["/data"]
CMD ["node", "/app/relay.mjs"]
