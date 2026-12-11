-- Index minutes are first published "incomplete" (no value); the value arrives minutes later.
-- Keep the latest value and record when a value was first seen (the point-in-time availability).
ALTER TABLE index_points ADD COLUMN value_seen_ms INTEGER;
UPDATE index_points SET
  v = (SELECT r.v FROM index_revisions r WHERE r.city = index_points.city AND r.t_ms = index_points.t_ms AND r.v IS NOT NULL ORDER BY r.seen_ms DESC LIMIT 1),
  status = COALESCE((SELECT r.status FROM index_revisions r WHERE r.city = index_points.city AND r.t_ms = index_points.t_ms AND r.v IS NOT NULL ORDER BY r.seen_ms DESC LIMIT 1), status),
  value_seen_ms = (SELECT MIN(r.seen_ms) FROM index_revisions r WHERE r.city = index_points.city AND r.t_ms = index_points.t_ms AND r.v IS NOT NULL)
WHERE v IS NULL;
UPDATE index_points SET value_seen_ms = first_seen_ms WHERE v IS NOT NULL AND value_seen_ms IS NULL;
