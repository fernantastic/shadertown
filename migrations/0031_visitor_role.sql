ALTER TABLE users ADD COLUMN role_override TEXT CHECK (role_override IS NULL OR (role_override = 'visitor' AND role = 'student'));
