FROM rust:1-slim-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock invitation.html ./
COPY src/ src/
RUN cargo build --locked --release

FROM debian:bookworm-slim
COPY --from=build /src/target/release/mp-relay /usr/local/bin/mp-relay
RUN mkdir /data && chown 1000:1000 /data && chmod 700 /data
ENV HOST=0.0.0.0 DATA_DIR=/data
USER 1000:1000
EXPOSE 8787
VOLUME ["/data"]
ENTRYPOINT ["mp-relay"]
CMD ["serve"]
