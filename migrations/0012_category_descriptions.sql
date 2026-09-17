ALTER TABLE category_order ADD COLUMN description TEXT NOT NULL DEFAULT '';

UPDATE category_order
SET description = UPPER(SUBSTR(name, 1, 1)) || LOWER(SUBSTR(name, 2))
WHERE description = '';
