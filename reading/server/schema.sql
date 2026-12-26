CREATE TABLE IF NOT EXISTS reading_state (
  owner_id TEXT NOT NULL CHECK (length(trim(owner_id)) > 0),
  id TEXT NOT NULL CHECK (
    length(id) <= 90 AND id NOT GLOB '*[^a-z0-9-]*'
    AND (id GLOB 'lib-?*' OR id GLOB 'drive-?*' OR id GLOB 'local-?*')
  ),
  saved INTEGER NOT NULL CHECK (saved IN (0, 1)),
  chapter INTEGER NOT NULL CHECK (chapter BETWEEN 0 AND 9007199254740991),
  offset REAL NOT NULL CHECK (offset BETWEEN 0 AND 1),
  progress REAL NOT NULL CHECK (progress BETWEEN 0 AND 100),
  updated_at INTEGER NOT NULL CHECK (updated_at > 0),
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  PRIMARY KEY (owner_id, id)
) STRICT, WITHOUT ROWID;
