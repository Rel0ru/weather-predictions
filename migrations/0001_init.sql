-- Raw archive index. Every distinct version of every input item, with the time it first arrived.
-- Bodies live in R2 (gzip JSONL bundles); this table says which bundle holds which version.
CREATE TABLE raw_items (
  item_key     TEXT    NOT NULL,          -- e.g. "metar:KNYC:<sha>", "twc:primary:KNYC:2026-12-10"
  sha256       TEXT    NOT NULL,
  arrived_ms   INTEGER NOT NULL,          -- when our collector first saw this exact content
  published_ms INTEGER,                   -- publisher's own timestamp, when the source gives one
  r2_key       TEXT    NOT NULL,
  PRIMARY KEY (item_key, sha256)
);
CREATE INDEX raw_items_arrived ON raw_items (arrived_ms);

CREATE TABLE raw_latest (
  item_key   TEXT PRIMARY KEY,
  sha256     TEXT    NOT NULL,
  arrived_ms INTEGER NOT NULL
);

CREATE TABLE raw_bundles (
  r2_key     TEXT PRIMARY KEY,
  source     TEXT    NOT NULL,
  created_ms INTEGER NOT NULL,
  items      INTEGER NOT NULL,
  bytes      INTEGER NOT NULL
);
CREATE INDEX raw_bundles_source ON raw_bundles (source, created_ms);

-- Collector bookkeeping: last run, cursors, errors.
CREATE TABLE collector_state (
  name        TEXT PRIMARY KEY,
  last_run_ms INTEGER,
  last_ok_ms  INTEGER,
  cursor      TEXT,
  last_error  TEXT,
  stats       TEXT
);

-- Kalshi weather index, one row per city-minute, first value seen. Later changes go to index_revisions.
CREATE TABLE index_points (
  city          TEXT    NOT NULL,
  t_ms          INTEGER NOT NULL,
  v             REAL,
  status        TEXT    NOT NULL,
  contributors  INTEGER,
  receipt_basis TEXT,
  first_seen_ms INTEGER NOT NULL,
  PRIMARY KEY (city, t_ms)
);
CREATE TABLE index_revisions (
  city          TEXT    NOT NULL,
  t_ms          INTEGER NOT NULL,
  v             REAL,
  status        TEXT    NOT NULL,
  contributors  INTEGER,
  seen_ms       INTEGER NOT NULL
);
CREATE INDEX index_revisions_ct ON index_revisions (city, t_ms);

-- Per-station readings behind each index minute (detailed=true), first seen.
CREATE TABLE index_station_readings (
  city        TEXT    NOT NULL,
  t_ms        INTEGER NOT NULL,
  station_id  TEXT    NOT NULL,
  code        TEXT    NOT NULL,
  source      TEXT,
  temp_f      REAL,
  obs_ms      INTEGER,
  received_ms INTEGER,
  first_seen_ms INTEGER NOT NULL,
  PRIMARY KEY (city, t_ms, station_id)
);

CREATE TABLE index_calibrations (
  city           TEXT    NOT NULL,
  config_version TEXT    NOT NULL,
  effective_ms   INTEGER NOT NULL,
  published_ms   INTEGER,
  body           TEXT    NOT NULL,
  first_seen_ms  INTEGER NOT NULL,
  PRIMARY KEY (city, config_version)
);

-- METAR / SPECI as received from aviationweather.gov.
CREATE TABLE metar (
  icao        TEXT    NOT NULL,
  obs_ms      INTEGER NOT NULL,
  raw_sha     TEXT    NOT NULL,
  metar_type  TEXT,
  raw         TEXT    NOT NULL,
  temp_c      REAL,            -- from T-group (tenths) when present, else whole-degree body
  dewp_c      REAL,
  wdir        INTEGER,
  wspd_kt     INTEGER,
  wgst_kt     INTEGER,
  precip_in   REAL,            -- Pxxxx hourly precip group
  max6_c      REAL,            -- 1snTTT
  min6_c      REAL,            -- 2snTTT
  max24_c     REAL,            -- 4snTTTsnTTT
  min24_c     REAL,
  precip6_in  REAL,            -- 6RRRR
  precip24_in REAL,            -- 7RRRR
  receipt_ms  INTEGER,         -- aviationweather receiptTime
  first_seen_ms INTEGER NOT NULL,
  PRIMARY KEY (icao, obs_ms, raw_sha)
);
CREATE INDEX metar_icao_first ON metar (icao, first_seen_ms);

-- The Weather Company climate portal (weather.com/kalshi): each distinct version per station-day.
CREATE TABLE twc_daily (
  icao          TEXT    NOT NULL,
  date          TEXT    NOT NULL,     -- station-local climate day
  scope         TEXT    NOT NULL,     -- 'primary' | 'international'
  sha256        TEXT    NOT NULL,
  status        TEXT,
  max_t         REAL,
  min_t         REAL,
  precip        REAL,
  precip_trace  INTEGER,
  snow          REAL,
  snow_trace    INTEGER,
  last_updated_ms INTEGER,
  body          TEXT    NOT NULL,
  first_seen_ms INTEGER NOT NULL,
  PRIMARY KEY (icao, date, scope, sha256)
);
CREATE INDEX twc_daily_first ON twc_daily (icao, date, first_seen_ms);

-- NWS Climatological Report (Daily) products.
CREATE TABLE cli_products (
  product_id    TEXT PRIMARY KEY,     -- api.weather.gov product id
  cli_id        TEXT    NOT NULL,     -- e.g. NYC (from AWIPS id CLINYC)
  wfo           TEXT,
  issued_ms     INTEGER NOT NULL,
  climate_date  TEXT,
  high_f        INTEGER,
  low_f         INTEGER,
  precip_in     REAL,
  precip_trace  INTEGER,
  snow_in       REAL,
  snow_trace    INTEGER,
  max_wind_mph  INTEGER,
  max_gust_mph  INTEGER,
  is_correction INTEGER,
  text          TEXT    NOT NULL,
  first_seen_ms INTEGER NOT NULL
);
CREATE INDEX cli_products_station ON cli_products (cli_id, climate_date, issued_ms);

-- NBM text bulletins: one row per product-cycle file; parsed station blocks are in R2.
CREATE TABLE nbm_files (
  product        TEXT    NOT NULL,    -- nbh | nbs | nbe | nbp | nbx
  cycle_ms       INTEGER NOT NULL,
  s3_key         TEXT    NOT NULL,
  etag           TEXT,
  s3_last_modified_ms INTEGER,
  bytes          INTEGER,
  stations       INTEGER,
  r2_key         TEXT    NOT NULL,
  first_seen_ms  INTEGER NOT NULL,
  PRIMARY KEY (product, cycle_ms)
);

-- Kalshi catalogue.
CREATE TABLE series (
  ticker        TEXT PRIMARY KEY,
  title         TEXT,
  frequency     TEXT,
  category      TEXT,
  contract_terms_url TEXT,
  settlement_sources TEXT,
  tracked       INTEGER NOT NULL DEFAULT 0,
  next_poll_ms  INTEGER NOT NULL DEFAULT 0,
  open_events   INTEGER NOT NULL DEFAULT 0,
  updated_ms    INTEGER NOT NULL
);

CREATE TABLE markets (
  ticker          TEXT PRIMARY KEY,
  event_ticker    TEXT    NOT NULL,
  series_ticker   TEXT    NOT NULL,
  title           TEXT,
  strike_type     TEXT,
  floor_strike    REAL,
  cap_strike      REAL,
  yes_sub_title   TEXT,
  rules_primary   TEXT,
  rules_secondary TEXT,
  open_ms         INTEGER,
  close_ms        INTEGER,
  expected_expiration_ms INTEGER,
  status          TEXT,
  result          TEXT,
  expiration_value TEXT,
  settled_ms      INTEGER,
  updated_ms      INTEGER NOT NULL
);
CREATE INDEX markets_event ON markets (event_ticker);
CREATE INDEX markets_series_status ON markets (series_ticker, status);

-- Top of book whenever it changes (from the WebSocket ticker channel or REST snapshots).
CREATE TABLE quotes (
  ticker        TEXT    NOT NULL,
  ts_ms         INTEGER NOT NULL,
  yes_bid       REAL,
  yes_ask       REAL,
  yes_bid_size  REAL,
  yes_ask_size  REAL,
  last_price    REAL,
  volume        REAL,
  open_interest REAL,
  source        TEXT    NOT NULL,
  PRIMARY KEY (ticker, ts_ms, source)
);

CREATE TABLE trades (
  trade_id    TEXT PRIMARY KEY,
  ticker      TEXT    NOT NULL,
  ts_ms       INTEGER NOT NULL,
  yes_price   REAL    NOT NULL,
  count       REAL    NOT NULL,
  taker_side  TEXT
);
CREATE INDEX trades_ticker_ts ON trades (ticker, ts_ms);

-- RFQs seen on the communications channel (weather point markets).
CREATE TABLE rfqs (
  rfq_id        TEXT PRIMARY KEY,
  market_ticker TEXT    NOT NULL,
  contracts     REAL,
  target_cost   REAL,
  created_ms    INTEGER,
  deleted_ms    INTEGER,
  first_seen_ms INTEGER NOT NULL,
  body          TEXT    NOT NULL
);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_ms INTEGER NOT NULL
);
