-- The order in which the catalogue is browsed without search text (see `browse_query` in
-- src/routes/products.rs, whose expressions must stay identical to these for the index to be used).
CREATE INDEX products_browse_idx ON products ((name ~ '^[^[:alpha:]]'), (f_unaccent(lower(name)) COLLATE "C"), id) WHERE available;
