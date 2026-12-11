-- When a paper position settled, so the daily-loss limit counts losses on the day they are realized.
ALTER TABLE paper_orders ADD COLUMN settled_ms INTEGER;
