-- Weekly "worth revisiting" slot: older, well-cited papers.
ALTER TABLE items ADD COLUMN kind TEXT NOT NULL DEFAULT 'daily';  -- daily | classic
ALTER TABLE items ADD COLUMN year INTEGER;
ALTER TABLE items ADD COLUMN citations INTEGER;
