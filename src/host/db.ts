/// <reference types="node" />
/**
 * The user's own Postgres. The connection string comes from the vault (it is
 * typed once into Settings, encrypted with the OS keychain, and never sent to
 * the page or written to a log); this module only ever reports host + database
 * name back.
 */
import pg from "pg";

export type Tls = "verified" | "unverified" | "none";

export interface DbTarget {
  config: pg.PoolConfig;
  label: string;
  tls: Tls;
}

/** Turn a postgres:// URL into pool settings, honouring libpq's sslmode words. */
export function parseTarget(raw: string): DbTarget {
  const text = raw.trim();
  if (!/^postgres(ql)?:\/\//i.test(text)) throw new Error("That isn't a postgres:// connection string.");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("The connection string couldn't be read.");
  }
  if (!url.hostname) throw new Error("The connection string has no host.");
  const mode = (url.searchParams.get("sslmode") ?? "verify-full").toLowerCase();
  // pg lets query-string ssl settings override the ssl object, so they go
  for (const key of ["sslmode", "ssl", "sslcert", "sslkey", "sslrootcert", "uselibpqcompat"]) url.searchParams.delete(key);

  let ssl: pg.PoolConfig["ssl"];
  let tls: Tls;
  if (mode === "disable") {
    ssl = false;
    tls = "none";
  } else if (mode === "verify-full" || mode === "verify-ca") {
    ssl = { rejectUnauthorized: true };
    tls = "verified";
  } else {
    // require / prefer / allow: encrypted, but the certificate isn't checked
    ssl = { rejectUnauthorized: false };
    tls = "unverified";
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, "")) || "postgres";
  return {
    config: {
      connectionString: url.toString(),
      ssl,
      max: 3,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 8_000,
      // client-side: poolers (PgBouncer, Supavisor) reject statement_timeout
      // as a startup parameter
      query_timeout: 30_000,
      application_name: "Clowder",
    },
    label: `${url.hostname}${url.port ? `:${url.port}` : ""}/${database}`,
    tls,
  };
}

/** Error text without anything that looks like a credential. */
export function cleanError(error: unknown, secret?: string): string {
  let text = error instanceof Error ? error.message : String(error);
  if (secret) text = text.split(secret).join("[connection string]");
  return text
    .replace(/postgres(ql)?:\/\/\S+/gi, "[connection string]")
    .replace(/password=\S+/gi, "password=[redacted]")
    .slice(0, 300);
}

const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
create table if not exists clowder_devices (
  id text primary key,
  name text not null,
  app_version text,
  last_seen timestamptz not null default now()
);

create table if not exists clowder_bots (
  id text primary key,
  doc jsonb not null,
  deleted boolean not null default false,
  updated_at bigint not null,
  device text not null,
  synced_at timestamptz not null default now(),
  name text generated always as (doc->>'name') stored
);

create table if not exists clowder_threads (
  id text primary key,
  doc jsonb not null,
  deleted boolean not null default false,
  updated_at bigint not null,
  device text not null,
  synced_at timestamptz not null default now(),
  bot_id text generated always as (doc->>'botId') stored,
  parent_id text generated always as (doc->>'parentId') stored,
  title text generated always as (doc->>'title') stored
);
create index if not exists clowder_threads_bot on clowder_threads (bot_id);

create table if not exists clowder_messages (
  thread_id text not null,
  id text not null,
  seq integer not null,
  doc jsonb not null,
  deleted boolean not null default false,
  updated_at bigint not null,
  device text not null,
  synced_at timestamptz not null default now(),
  author text generated always as (doc->>'author') stored,
  kind text generated always as (doc->'body'->>'kind') stored,
  primary key (thread_id, id)
);
create index if not exists clowder_messages_order on clowder_messages (thread_id, seq);

create table if not exists clowder_automations (
  id text primary key,
  doc jsonb not null,
  deleted boolean not null default false,
  updated_at bigint not null,
  device text not null,
  synced_at timestamptz not null default now()
);

create table if not exists clowder_usage (
  id text primary key,
  doc jsonb not null,
  deleted boolean not null default false,
  updated_at bigint not null,
  device text not null,
  synced_at timestamptz not null default now(),
  connection_id text generated always as (doc->>'connectionId') stored,
  bot_id text generated always as (doc->>'botId') stored,
  model text generated always as (doc->>'model') stored,
  input_tokens numeric generated always as ((doc->>'input')::numeric) stored,
  output_tokens numeric generated always as ((doc->>'output')::numeric) stored
);

create table if not exists clowder_settings (
  id text primary key,
  doc jsonb not null,
  deleted boolean not null default false,
  updated_at bigint not null,
  device text not null,
  synced_at timestamptz not null default now()
);

create table if not exists clowder_audit (
  device text not null,
  seq bigint not null,
  at timestamptz not null,
  kind text not null,
  run_id text,
  agent_id text,
  thread_id text,
  tool text,
  decision text,
  decided_by text,
  outcome text,
  summary text not null,
  duration_ms integer,
  prev_hash text not null,
  hash text not null,
  primary key (device, seq)
);
create index if not exists clowder_audit_at on clowder_audit (at desc);

-- synced_at drives incremental pulls; keep those lookups cheap
create index if not exists clowder_bots_sync on clowder_bots (synced_at);
create index if not exists clowder_threads_sync on clowder_threads (synced_at);
create index if not exists clowder_messages_sync on clowder_messages (synced_at);
create index if not exists clowder_automations_sync on clowder_automations (synced_at);
create index if not exists clowder_usage_sync on clowder_usage (synced_at);
create index if not exists clowder_settings_sync on clowder_settings (synced_at);
`,
  },
  {
    // the cloud desktop: what kind each device is, pause/disconnect, who runs which job,
    // and memory notes + small shared settings that travel between devices
    version: 2,
    sql: `
alter table clowder_devices add column if not exists kind text not null default 'desktop';
alter table clowder_devices add column if not exists paused boolean not null default false;
alter table clowder_devices add column if not exists revoked boolean not null default false;
alter table clowder_devices add column if not exists info jsonb not null default '{}'::jsonb;

create table if not exists clowder_claims (
  job text primary key,
  device text not null,
  claimed_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists clowder_claims_expires on clowder_claims (expires_at);

create table if not exists clowder_memory (
  bot_id text not null,
  path text not null,
  content text not null,
  updated_at bigint not null,
  device text not null,
  synced_at timestamptz not null default now(),
  primary key (bot_id, path)
);
create index if not exists clowder_memory_sync on clowder_memory (synced_at);

create table if not exists clowder_kv (
  id text primary key,
  doc jsonb not null,
  updated_at bigint not null,
  device text not null,
  synced_at timestamptz not null default now()
);
`,
  },
];

export async function migrate(pool: pg.Pool): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query(
      "create table if not exists clowder_schema_migrations (version integer primary key, applied_at timestamptz not null default now())",
    );
    // one migrator at a time, even with two devices starting together
    await client.query("select pg_advisory_lock(hashtext('clowder_migrate'))");
    try {
      const done = new Set(
        (await client.query<{ version: number }>("select version from clowder_schema_migrations")).rows.map((r) => r.version),
      );
      for (const m of MIGRATIONS) {
        if (done.has(m.version)) continue;
        await client.query("begin");
        try {
          await client.query(m.sql);
          await client.query("insert into clowder_schema_migrations (version) values ($1)", [m.version]);
          await client.query("commit");
        } catch (error) {
          await client.query("rollback");
          throw error;
        }
      }
    } finally {
      await client.query("select pg_advisory_unlock(hashtext('clowder_migrate'))");
    }
    return MIGRATIONS.at(-1)!.version;
  } finally {
    client.release();
  }
}
