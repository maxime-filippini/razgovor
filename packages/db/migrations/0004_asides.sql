-- Questions I ask with /ask, outside the conversation, and the answers.
CREATE TABLE asides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  -- what the question was about: the message I replied to, or the last helper output
  context TEXT,
  created_at INTEGER NOT NULL
);
