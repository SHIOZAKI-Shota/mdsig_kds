CREATE TABLE keys (
  email_hash TEXT NOT NULL,
  email TEXT NOT NULL,
  type TEXT NOT NULL,
  key TEXT NOT NULL,
  label TEXT,
  added TEXT NOT NULL,
  PRIMARY KEY (email_hash, type, key)
);

CREATE TABLE challenges (
  challenge TEXT PRIMARY KEY,
  expires INTEGER NOT NULL
);

CREATE TABLE pending (
  token_hash TEXT PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('register', 'remove')),
  email TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  type TEXT,
  key TEXT,
  label TEXT,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX pending_email ON pending (email_hash, created);
CREATE INDEX pending_expires ON pending (expires);
CREATE INDEX challenges_expires ON challenges (expires);
