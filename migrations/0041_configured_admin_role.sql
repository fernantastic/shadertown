UPDATE users SET role = 'student' WHERE atproto_did IS NOT NULL AND role = 'admin';
