# Reverse Proxy Setup

Use this guide when running OhPiChamber behind Nginx, Nginx Proxy Manager, Caddy, Cloudflare, or another reverse proxy.

## Before you proxy it

1. Confirm OhPiChamber works directly first.
2. Open `http://<server-ip>:3000` or your custom port from the same network.
3. Only add the reverse proxy after the direct connection works.

## What the proxy must support

- SSE without buffering:
  - `/api/agent/v1/sessions/:sessionId/events` (main live session event stream; the Host sets `X-Accel-Buffering: no`)
  - `/api/openchamber/events` (control, scheduled tasks, and web notifications event stream)
  - `/api/notifications/stream` (legacy notification stream)
- WebSockets:
  - `/api/terminal/ws` (integrated PTY terminal)
  - `/api/dictation/ws` (voice dictation)
  - `/api/guests/:guestId/surface/ws` (extension live surface)
  - `/api/dev-tunnel` (dev-tunnel WebSocket forwarding)
  - `/api/event/ws` and `/api/global/event/ws` also exist server-side for legacy/hub compatibility; the live UI uses `/api/agent/v1/sessions/:sessionId/events`
- Large request bodies for attachments and file operations
- Long-lived read timeouts for live streams and terminal sessions
- Forwarded client IP headers when using UI login rate-limiting behind a non-loopback proxy

## Rules that matter

- Enable WebSocket proxying (`Upgrade` and `Connection` headers).
- Disable buffering and caching on SSE routes.
- Keep compression enabled in only one layer (disable gzip on the proxy/CDN when OhPiChamber compresses, or disable compression on the Host).
- Forward `Host`, `X-Real-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto`.
- Set `OPENCHAMBER_TRUSTED_PROXIES` when the proxy connects from a non-loopback address so login rate-limiting sees the real client IP.
- Increase body size limits if users upload files.

## Quick checklist

- OhPiChamber reachable directly on LAN
- WebSocket upgrade headers configured for `/api/terminal/ws`, `/api/dictation/ws`, `/api/guests/:guestId/surface/ws`, and `/api/dev-tunnel`
- SSE routes have `proxy_buffering off`, `proxy_cache off`, and `gzip off`
- `gzip off` on the proxy host if OhPiChamber compresses HTTP responses
- `client_max_body_size` large enough for attachments
- `proxy_read_timeout` long enough for streams
- `OPENCHAMBER_TRUSTED_PROXIES` configured if the proxy is not on loopback

## Trusted proxies and login rate-limiting

By default, OhPiChamber trusts `X-Forwarded-For` only from loopback addresses (`127.0.0.0/8`, `::1`). If your reverse proxy runs on another host, container bridge, or private subnet, set `OPENCHAMBER_TRUSTED_PROXIES` to a comma-separated list of proxy IPs or CIDR ranges (for example, `10.0.0.0/24, 172.18.0.2, fd00::5`). Without it, failed login attempts from different users behind the proxy share the proxy's IP in the rate-limiter.

## Compression

- Web runtime enables gzip with a 1 KB (`1024` bytes) threshold and automatically skips `Accept: text/event-stream` requests, SSE endpoints, and `Content-Type: text/event-stream` responses.
- Desktop runtime (`OPENCHAMBER_RUNTIME=desktop`) disables HTTP compression by default.
- `OPENCHAMBER_SKIP_API_COMPRESSION=true` disables gzip compression on `/api/*` responses; `OPENCHAMBER_COMPRESS_API=true` forces `/api/*` compression (or `false` disables it).

## Example: Nginx

Place the `map` block inside `http {}` in `/etc/nginx/nginx.conf` (before `server {}`), and place the `server {}` directives inside your site configuration.

<details>
<summary>Show example config</summary>

```nginx
# In http {} (e.g. /etc/nginx/nginx.conf):
map $http_upgrade $connection_upgrade {
    default "";
    ~*upgrade upgrade;
}

# Inside server {}:
client_max_body_size 50M;
client_body_buffer_size 50M;
proxy_request_buffering off;

proxy_http_version 1.1;
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-Host $host;

gzip off;

location ~ ^/api/(agent/v1/sessions/[^/]+/events|openchamber/events|notifications/stream)$ {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Connection "";
    proxy_set_header Accept "text/event-stream";
    proxy_set_header Cache-Control "no-cache";
    proxy_buffering off;
    proxy_cache off;
    gzip off;
    add_header X-Accel-Buffering "no" always;
    add_header Cache-Control "no-cache, no-transform" always;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
}

location /api {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
}

location / {
    proxy_pass http://127.0.0.1:3000;
}
```

</details>

## Example: Nginx Proxy Manager

Nginx Proxy Manager's **Advanced** tab sits inside `server {}`, where `map` is not allowed. Use explicit `location` blocks for each WebSocket and SSE route instead, and enable **Websockets Support** on the proxy host.

<details>
<summary>Show Advanced tab example</summary>

```nginx
client_max_body_size 50M;
client_body_buffer_size 50M;
proxy_request_buffering off;

proxy_http_version 1.1;
proxy_set_header Connection "";
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-Host $host;

gzip off;

location = /api/terminal/ws {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_connect_timeout 30s;
}

location = /api/dictation/ws {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_connect_timeout 30s;
}

location ~ ^/api/guests/[^/]+/surface/ws$ {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_connect_timeout 30s;
}

location = /api/dev-tunnel {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_connect_timeout 30s;
}

location = /api/event/ws {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_connect_timeout 30s;
}

location = /api/global/event/ws {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_connect_timeout 30s;
}

location ~ ^/api/agent/v1/sessions/[^/]+/events$ {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Accept "text/event-stream";
    proxy_set_header Cache-Control "no-cache";
    proxy_buffering off;
    proxy_cache off;
    gzip off;
    add_header X-Accel-Buffering "no" always;
    add_header Cache-Control "no-cache, no-transform" always;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_connect_timeout 30s;
}

location = /api/openchamber/events {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Accept "text/event-stream";
    proxy_set_header Cache-Control "no-cache";
    proxy_buffering off;
    proxy_cache off;
    gzip off;
    add_header X-Accel-Buffering "no" always;
    add_header Cache-Control "no-cache, no-transform" always;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_connect_timeout 30s;
}

location = /api/notifications/stream {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Accept "text/event-stream";
    proxy_set_header Cache-Control "no-cache";
    proxy_buffering off;
    proxy_cache off;
    gzip off;
    add_header X-Accel-Buffering "no" always;
    add_header Cache-Control "no-cache, no-transform" always;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_connect_timeout 30s;
}

location /api {
    proxy_pass http://127.0.0.1:3000;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_connect_timeout 30s;
}

location / {
    proxy_pass http://127.0.0.1:3000;
}
```

</details>

## Common failure signs

### Page loads, but messages or live updates fail

- `/api/agent/v1/sessions/:sessionId/events` is buffered or compressed by the proxy
- `X-Accel-Buffering "no"` or `proxy_buffering off` is missing on the SSE block
- `proxy_read_timeout` is shorter than idle periods between stream events

### Terminal, dictation, guest surfaces, or dev tunnels fail to connect

- WebSockets are not enabled in the proxy
- `Upgrade` and `Connection` headers are missing on `/api/terminal/ws`, `/api/dictation/ws`, `/api/guests/:guestId/surface/ws`, or `/api/dev-tunnel`

### Notifications or scheduled task events do not update

- `/api/openchamber/events` or `/api/notifications/stream` is buffered or cached
- `X-Accel-Buffering "no"` is missing

### Login rate-limiting triggers unexpectedly

- The proxy connects from a non-loopback IP and `OPENCHAMBER_TRUSTED_PROXIES` is unset
- `X-Forwarded-For` is not forwarded by the proxy

### File uploads fail

- `client_max_body_size` is too small

### Everything works locally, but breaks only behind the proxy

- the proxy is compressing or buffering live SSE traffic
- the proxy is stripping WebSocket upgrade headers

## Example: Caddy

<details>
<summary>Show example config</summary>

```caddy
reverse_proxy 127.0.0.1:3000 {
    # WebSocket support is automatic in Caddy

    # Flush SSE responses immediately
    flush_interval -1

    # Pass through Host and proxy headers
    header_up Host {host}
    header_up X-Real-IP {remote_host}
    header_up X-Forwarded-For {remote_host}
    header_up X-Forwarded-Proto {scheme}

    # Increase timeouts for long-lived streams
    transport http {
        read_timeout 3600s
        write_timeout 3600s
    }
}
```

</details>

Caddy handles WebSocket upgrades automatically. `flush_interval -1` forwards SSE chunks immediately without buffering.

## CDN and double-compression warning

If you place a CDN (such as Cloudflare) in front of your reverse proxy, avoid double compression:

- OhPiChamber web runtime compresses HTTP responses with gzip (1 KB threshold) by default.
- Cloudflare and other CDNs also compress responses by default.
- Compressing twice can produce broken responses or mismatched `Content-Encoding` headers.

Disable compression at **one** layer:

- **Cloudflare:** Rules → Compression → disable (or use "Passthrough" mode).
- **Nginx:** `gzip off` (shown in the examples above).
- **Caddy:** Caddy does not re-compress when the upstream already sends compressed content.
- **OhPiChamber:** set `OPENCHAMBER_SKIP_API_COMPRESSION=true` to disable `/api/*` gzip compression on the Host.

OhPiChamber excludes SSE routes from compression, but a CDN may still buffer them. Check your CDN settings for disabling buffering on SSE paths.
