CREATE TABLE IF NOT EXISTS users (
  sui_address       TEXT PRIMARY KEY,
  derivation_index  INTEGER NOT NULL UNIQUE,
  deposit_address   TEXT NOT NULL UNIQUE,
  credits           INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_deposit_address ON users(deposit_address);

-- credits granted = floor(amount_smallest_unit * rate_num / rate_den)
-- e.g. 1 SUI = 1000 credits → rate_num=1000, rate_den=1_000_000_000
CREATE TABLE IF NOT EXISTS credit_rates (
  coin_type   TEXT PRIMARY KEY,
  rate_num    TEXT NOT NULL,
  rate_den    TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  updated_by  TEXT
);

-- Per (deposit_address, coin_type) snapshot of the last on-chain balance the
-- watcher observed. The watcher credits positive deltas only; the cache survives
-- restarts so we never double-credit.
CREATE TABLE IF NOT EXISTS address_balances (
  deposit_address    TEXT NOT NULL,
  coin_type          TEXT NOT NULL,
  last_seen_balance  TEXT NOT NULL DEFAULT '0',
  last_seen_at       INTEGER NOT NULL,
  PRIMARY KEY (deposit_address, coin_type)
);

-- Audit log of every credit event (positive on-chain balance delta).
CREATE TABLE IF NOT EXISTS deposits (
  id                TEXT PRIMARY KEY,
  sui_address       TEXT NOT NULL,
  deposit_address   TEXT NOT NULL,
  coin_type         TEXT NOT NULL,
  amount_delta      TEXT NOT NULL,
  prev_balance      TEXT NOT NULL,
  new_balance       TEXT NOT NULL,
  credits_granted   INTEGER NOT NULL,
  rate_num          TEXT,
  rate_den          TEXT,
  observed_at       INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_deposits_sui_address ON deposits(sui_address);
CREATE INDEX IF NOT EXISTS idx_deposits_deposit_address ON deposits(deposit_address);

CREATE TABLE IF NOT EXISTS service_charges (
  nonce          TEXT PRIMARY KEY,
  sui_address    TEXT NOT NULL,
  credits        INTEGER NOT NULL,
  message_b64    TEXT NOT NULL,
  signature      TEXT NOT NULL,
  memo           TEXT,
  status         TEXT NOT NULL,
  error          TEXT,
  created_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_service_charges_address ON service_charges(sui_address);

CREATE TABLE IF NOT EXISTS treasury_ops (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL,
  deposit_address TEXT,
  params_json     TEXT NOT NULL,
  onchain_digest  TEXT,
  status          TEXT NOT NULL,
  error           TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_treasury_ops_kind_status ON treasury_ops(kind, status);
