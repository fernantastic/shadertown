FROM golang:1.27.4-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
ENV CGO_ENABLED=0
RUN go install -trimpath -ldflags="-s -w" github.com/bluesky-social/jetstream-spaces/cmd/jetstream-spaces@$(go list -m -f '{{.Version}}' github.com/bluesky-social/jetstream-spaces)
COPY main.go ./
RUN go build -trimpath -ldflags="-s -w" -o /out/bridge .

FROM debian:bookworm-slim
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /out/bridge /go/bin/jetstream-spaces /usr/local/bin/
ENV JETSTREAM_SPACES_DATA_DIR=/data/archive \
    JETSTREAM_SPACES_ADDR=127.0.0.1:3002 \
    JETSTREAM_SPACES_NOTIFICATION_LISTEN=:3004 \
    JETSTREAM_SPACES_PUBLIC_JETSTREAM_URL=https://jetstream.us-east.bsky.network/ \
    JETSTREAM_SPACES_BROKER_TOKEN_FILE=/data/broker-token
ENTRYPOINT ["/usr/local/bin/bridge"]
