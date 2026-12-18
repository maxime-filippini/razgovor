-- Razgovor: everything lives in the one Durable Object's SQLite.
-- Times are epoch milliseconds.

-- Small settings and state: rolling summary, pause, consent, OpenAI credentials, ...
CREATE TABLE kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Telegram updates waiting to be processed (the webhook only enqueues).
CREATE TABLE inbox (
  update_id INTEGER PRIMARY KEY,
  body TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  done_at INTEGER
);

-- The chat transcript.
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL CHECK (role IN ('user', 'bot')),
  text TEXT NOT NULL,
  telegram_id INTEGER,
  -- chat | opener | quiz | lesson | note
  kind TEXT NOT NULL DEFAULT 'chat',
  -- the target words given to the model for this bot message (JSON array of word ids)
  targets TEXT,
  created_at INTEGER NOT NULL,
  -- set once the rolling summary covers this message
  summarized INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX messages_telegram ON messages (telegram_id);

-- Reply log: every message the bot initiates.
CREATE TABLE initiated (
  id TEXT PRIMARY KEY,
  -- opener | quiz | lesson
  kind TEXT NOT NULL,
  telegram_id INTEGER,
  sent_at INTEGER NOT NULL,
  answered_at INTEGER,
  latency_ms INTEGER,
  answer_message_id INTEGER,
  -- pending | answered | unanswered | paused | failed
  status TEXT NOT NULL
);
CREATE INDEX initiated_sent ON initiated (sent_at);

-- Facts the bot learned about me.
CREATE TABLE facts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fact TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

-- Things I said that deserve a follow-up ("Kako je prošao sastanak?").
CREATE TABLE followups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  about TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  done_at INTEGER
);

-- The character's own life events.
CREATE TABLE timeline (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- local date YYYY-MM-DD
  day TEXT NOT NULL,
  event TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Vocabulary: new -> shaky -> solid.
CREATE TABLE words (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hr TEXT NOT NULL UNIQUE,
  en TEXT NOT NULL,
  topic TEXT,
  -- seed | english | introduced | mistake | lesson
  source TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'shaky', 'solid')),
  interval_days REAL NOT NULL DEFAULT 0,
  due_at INTEGER,
  used_count INTEGER NOT NULL DEFAULT 0,
  misused_count INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER,
  last_misused_at INTEGER,
  last_targeted_at INTEGER,
  created_at INTEGER NOT NULL
);

-- Mistakes found by the analysis pass.
CREATE TABLE mistakes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL,
  original TEXT NOT NULL,
  correction TEXT NOT NULL,
  category TEXT NOT NULL,
  explanation TEXT NOT NULL,
  -- the whole sentence I wrote, and its corrected version
  sentence TEXT NOT NULL,
  corrected_sentence TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX mistakes_created ON mistakes (created_at);

-- Grammar patterns (mistake categories), with the same states as words.
CREATE TABLE patterns (
  category TEXT PRIMARY KEY,
  state TEXT NOT NULL DEFAULT 'shaky' CHECK (state IN ('new', 'shaky', 'solid')),
  mistakes INTEGER NOT NULL DEFAULT 0,
  exercises_right INTEGER NOT NULL DEFAULT 0,
  exercises_wrong INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- Weekend lessons.
CREATE TABLE lessons (
  id TEXT PRIMARY KEY,
  -- local date of the Friday the lesson was built
  week TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  explanation TEXT NOT NULL,
  -- JSON: [{ original, corrected }]
  sentences TEXT NOT NULL,
  -- JSON: [{ kind, prompt, answer }]
  exercises TEXT NOT NULL,
  -- JSON: [string] once submitted
  answers TEXT,
  -- JSON: [{ correct, feedback }] once graded
  grades TEXT,
  score REAL,
  created_at INTEGER NOT NULL,
  submitted_at INTEGER
);
