-- Zero-plaintext reactions table for Cloudflare D1
CREATE TABLE IF NOT EXISTS reactions (
  chat_hash TEXT NOT NULL,
  message_id TEXT NOT NULL,
  emoji TEXT NOT NULL,
  user_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (chat_hash, message_id, emoji, user_hash)
);

CREATE INDEX IF NOT EXISTS idx_reactions_chat_msg
  ON reactions (chat_hash, message_id);
