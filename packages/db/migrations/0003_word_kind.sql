-- Words and phrases (expressions, idioms, set phrases) share the vocab loop:
-- `kind` separates them for the Vocab and Phrases pages.
ALTER TABLE words ADD COLUMN kind TEXT NOT NULL DEFAULT 'word' CHECK (kind IN ('word', 'phrase'));
-- Existing multi-word entries are phrases, except reflexive verbs ("bojati se").
UPDATE words SET kind = 'phrase'
  WHERE (trim(hr) LIKE '% %' AND trim(hr) NOT LIKE '% se') OR trim(hr) LIKE '% % se';
