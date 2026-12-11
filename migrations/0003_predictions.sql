-- Every prediction as made: the distribution, per-strike probabilities next to the market's quotes at
-- that moment, and the inputs used. Scored later against settled results.
CREATE TABLE predictions (
  event_ticker  TEXT    NOT NULL,
  ts_ms         INTEGER NOT NULL,
  model         TEXT    NOT NULL,
  series_ticker TEXT    NOT NULL,
  summary       TEXT    NOT NULL,   -- {mean,q10,q50,q90}
  dist          TEXT    NOT NULL,   -- {v0,step,p}
  strikes       TEXT    NOT NULL,   -- [{t, p, bid, ask}]
  features      TEXT    NOT NULL,
  PRIMARY KEY (event_ticker, ts_ms, model)
);
CREATE INDEX predictions_ts ON predictions (ts_ms);

CREATE TABLE latest_predictions (
  event_ticker  TEXT PRIMARY KEY,
  ts_ms         INTEGER NOT NULL,
  model         TEXT    NOT NULL,
  series_ticker TEXT    NOT NULL,
  title         TEXT,
  close_ms      INTEGER,
  summary       TEXT    NOT NULL,
  dist          TEXT    NOT NULL,
  strikes       TEXT    NOT NULL,
  features      TEXT    NOT NULL
);

-- Paper (simulated) orders. Live orders would go to `orders` through the same risk checks.
CREATE TABLE paper_orders (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_ms        INTEGER NOT NULL,
  ticker       TEXT    NOT NULL,
  event_ticker TEXT    NOT NULL,
  side         TEXT    NOT NULL,   -- 'yes' | 'no'
  price        REAL    NOT NULL,   -- price paid per contract for that side
  count        REAL    NOT NULL,
  fee          REAL    NOT NULL,
  model_p      REAL    NOT NULL,   -- model P(YES)
  edge         REAL    NOT NULL,   -- expected value per contract after fee
  status       TEXT    NOT NULL,   -- 'filled' | 'rejected'
  reason       TEXT,
  result       TEXT,               -- 'yes' | 'no' once settled
  pnl          REAL
);
CREATE INDEX paper_orders_ticker ON paper_orders (ticker);
CREATE INDEX paper_orders_ts ON paper_orders (ts_ms);

-- Live order log (every attempt, allowed or blocked). Nothing writes here until live trading is approved.
CREATE TABLE orders (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_ms        INTEGER NOT NULL,
  ticker       TEXT    NOT NULL,
  side         TEXT    NOT NULL,
  action       TEXT    NOT NULL,
  price        REAL,
  count        REAL,
  mode         TEXT    NOT NULL,   -- 'paper' | 'live'
  allowed      INTEGER NOT NULL,
  block_reason TEXT,
  request      TEXT,
  response     TEXT
);
