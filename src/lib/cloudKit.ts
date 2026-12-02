/**
 * The setup files for a cloud desktop, written into a folder the user picks:
 * a Dockerfile that downloads this version's worker bundle from the public
 * GitHub release, and ready-made config for Fly.io, Railway or Docker Compose.
 * Secrets are never written here — only placeholders the user fills in on the host.
 */
export const RELEASES = "https://github.com/Barry-Anil/tombot/releases/download";

export interface KitInput {
  version: string;
  deviceId: string;
  name: string;
  /** fly app name */
  appName: string;
  /** CLOWDER_KEY_… settings this workspace needs, with what each is for */
  keys: { name: string; label: string }[];
  publicUrl: string;
}

export function cloudKit(k: KitInput): Record<string, string> {
  const dockerfile = `# Clowder cloud desktop: the Clowder app, headless, on a virtual screen.
# Built from the ${k.version} release bundle (no source code, no secrets).
FROM node:22-bookworm-slim

ARG CLOWDER_VERSION=${k.version}

RUN apt-get update && apt-get install -y --no-install-recommends \\
      ca-certificates curl dumb-init xvfb xauth util-linux \\
      libgtk-3-0 libnss3 libasound2 libgbm1 libxss1 libxtst6 libatk-bridge2.0-0 libdrm2 \\
      libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libcups2 libpango-1.0-0 libcairo2 \\
      fonts-liberation fonts-noto-color-emoji \\
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN curl -fsSL "${RELEASES}/v\${CLOWDER_VERSION}/clowder-worker-\${CLOWDER_VERSION}.tgz" | tar -xz \\
 && npm install --omit=dev --no-audit --no-fund \\
 && chmod 755 start.sh

RUN useradd --create-home clowder && mkdir -p /data && chown clowder:clowder /data
USER clowder

ENV CLOWDER_WORKER=1 \\
    TOMBOT_USER_DATA=/data \\
    ELECTRON_LOAD=dist \\
    PORT=8080
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=60s --timeout=5s --start-period=90s CMD curl -fsS http://127.0.0.1:8080/v1/health || exit 1
ENTRYPOINT ["dumb-init", "--"]
CMD ["sh", "start.sh"]
`;

  const env = [
    "# Clowder cloud desktop settings. Keep this file private; never commit it.",
    "# Fill in every <paste> value yourself.",
    "",
    "# Your Postgres connection string: the same one you entered on your computer.",
    "CLOWDER_DATABASE_URL=<paste>",
    "",
    "# Who this cloud desktop is (shown in Settings → Devices).",
    `CLOWDER_DEVICE_ID=${k.deviceId}`,
    `CLOWDER_DEVICE_NAME=${k.name}`,
    "",
    "# Model account keys. They stay on this server and are only sent to their own provider.",
    ...k.keys.flatMap((x) => [`# ${x.label}`, `${x.name}=<paste>`]),
    "",
    "# Optional: actions it may take without your approval (nobody is there to click Approve).",
    "# Comma-separated, e.g. browser.act,files.write,mcp.composio — or * for everything. Empty: it only reads.",
    "CLOWDER_ALLOW=",
    "",
    "# Optional: this server's public https address, for webhooks and the Bot API from anywhere.",
    `CLOWDER_PUBLIC_URL=${k.publicUrl}`,
    "",
  ].join("\n");

  const fly = `# Fly.io: fly launch --copy-config --no-deploy, then see README.md
app = "${k.appName}"
primary_region = "iad"

[build]
  dockerfile = "Dockerfile"

[env]
  CLOWDER_DEVICE_ID = "${k.deviceId}"
  CLOWDER_DEVICE_NAME = "${k.name.replace(/"/g, "'")}"
  CLOWDER_PUBLIC_URL = "https://${k.appName}.fly.dev"

[[mounts]]
  source = "clowder_data"
  destination = "/data"

[http_service]
  internal_port = 8080
  force_https = true
  # it has to stay awake to run your routines
  auto_stop_machines = "off"
  auto_start_machines = true
  min_machines_running = 1

  [[http_service.checks]]
    grace_period = "90s"
    interval = "60s"
    method = "GET"
    path = "/v1/health"
    timeout = "5s"

[[vm]]
  size = "shared-cpu-1x"
  memory = "1gb"
`;

  const compose = `# Your own server: docker compose up -d --build
services:
  clowder:
    build: .
    restart: unless-stopped
    env_file: .env
    # only this machine can reach it; put HTTPS in front (Caddy, a Cloudflare Tunnel…) for webhooks from the internet
    ports:
      - "127.0.0.1:8080:8080"
    volumes:
      - clowder-data:/data
    shm_size: "1gb"

volumes:
  clowder-data: {}
`;

  const railway = JSON.stringify(
    {
      $schema: "https://railway.com/railway.schema.json",
      build: { builder: "DOCKERFILE", dockerfilePath: "Dockerfile" },
      deploy: { healthcheckPath: "/v1/health", healthcheckTimeout: 300, restartPolicyType: "ALWAYS" },
    },
    null,
    2,
  );

  const quote = (name: string, value: string) => `${name}="${value}"`;
  const secrets = ["CLOWDER_DATABASE_URL", ...k.keys.map((x) => x.name)];
  const readme = `# Clowder cloud desktop

The same Clowder app, running on a small always-on server. It shares your
workspace through your Postgres database and runs routines and tasks while
your computer sleeps. Model keys and the database address are set on the
server only; they never pass through the Clowder app or the database.

Built for Clowder ${k.version}. When you update Clowder on your computer,
update this too: change \`CLOWDER_VERSION\` in the Dockerfile and deploy again.

It needs about 1 GB of memory (Chromium runs inside it).

## Fly.io

\`\`\`sh
fly launch --copy-config --no-deploy --name ${k.appName}
fly volumes create clowder_data --size 1 --app ${k.appName}
fly secrets set --app ${k.appName} ${secrets.map((s) => quote(s, "<paste>")).join(" ")}
fly deploy --app ${k.appName}
\`\`\`

## Railway

\`\`\`sh
railway init
railway up
\`\`\`

Then in the Railway dashboard: add a Volume mounted at \`/data\`, add every
setting from \`.env.example\` under Variables, and Settings → Networking →
Generate domain (use it for \`CLOWDER_PUBLIC_URL\`).

## Your own server (Docker)

\`\`\`sh
cp .env.example .env    # then fill in every <paste>
docker compose up -d --build
\`\`\`

## Good to know

- Actions that would ask for your approval are declined on the cloud desktop
  (nobody is there to click Approve); the agent says what it wanted to do.
  To let it act anyway, list those actions in CLOWDER_ALLOW (for example
  browser.act,files.write,mcp.composio — or * for everything). Your computer's
  Permissions rules don't carry over, on purpose: whoever can write to the
  database must not be able to widen what agents may do.
- It can't use your computer's screen, files or browser logins. Its built-in
  browser signs in separately.
- Pause or disconnect it any time in Clowder: Settings → Devices.
`;

  return {
    Dockerfile: dockerfile,
    ".dockerignore": ".env\n",
    ".env.example": env,
    "fly.toml": fly,
    "docker-compose.yml": compose,
    "railway.json": railway + "\n",
    "README.md": readme,
  };
}
