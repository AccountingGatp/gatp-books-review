-- GATP Books Review tables. The app creates these automatically on first use;
-- running this file in the Neon SQL Editor first is optional.

CREATE TABLE IF NOT EXISTS qbo_connections (
  env text NOT NULL,
  realm_id text NOT NULL,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (env, realm_id)
);

CREATE TABLE IF NOT EXISTS app_locks (
  key text PRIMARY KEY,
  owner text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_failures (
  ip text PRIMARY KEY,
  count integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS app_docs (
  path text PRIMARY KEY,
  collection text NOT NULL,
  doc_id text NOT NULL,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS app_docs_collection_idx ON app_docs (collection);
