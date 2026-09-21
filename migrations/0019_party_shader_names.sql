UPDATE sketches
SET title = (
      SELECT u.username || '''s Collaborative Shader'
      FROM users u
      WHERE u.id = sketches.owner_id
    ),
    note = (
      SELECT 'This is ' || u.username || '''s shader, but can be edited by other classmates. Share the browser URL to work on it together.'
      FROM users u
      WHERE u.id = sketches.owner_id
    ),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE purpose = 'party'
  AND owner_id NOT IN (SELECT id FROM users WHERE username = 'fernando' COLLATE NOCASE);
