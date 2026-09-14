CREATE TABLE category_order (
  name TEXT PRIMARY KEY,
  position INTEGER NOT NULL UNIQUE
);
INSERT INTO category_order (name, position) VALUES
  ('start', 0), ('basic', 1), ('math', 2), ('2D', 3),
  ('3D', 4), ('3D SDFs', 5), ('landscape', 6), ('advanced', 7);
