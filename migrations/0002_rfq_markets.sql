-- Per-market RFQ demand (aggregated; every RFQ message is in the R2 stream archive).
CREATE TABLE rfq_markets (
  market_ticker TEXT PRIMARY KEY,
  first_seen_ms INTEGER NOT NULL,
  last_seen_ms  INTEGER NOT NULL,
  rfqs          INTEGER NOT NULL DEFAULT 0,
  deletes       INTEGER NOT NULL DEFAULT 0,
  max_contracts REAL    NOT NULL DEFAULT 0,
  sum_contracts REAL    NOT NULL DEFAULT 0
);
CREATE INDEX rfq_markets_last ON rfq_markets (last_seen_ms);
