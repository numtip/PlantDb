-- C7 additions beside the C4 Schema A baseline. No C4 table or constraint is changed.
CREATE TABLE IF NOT EXISTS item_photo (
  item_id      integer  NOT NULL REFERENCES item(item_id),
  position     smallint NOT NULL,
  legacy_path  text     NOT NULL,
  role         text     NOT NULL CHECK (role IN ('main','gallery')),
  origin       text     NOT NULL CHECK (origin IN ('snapshot','snapshot+live','live')),
  source_page  text     NULL,
  sha256       char(64) NOT NULL,
  bytes        bigint   NOT NULL,
  width        integer  NOT NULL,
  height       integer  NOT NULL,
  PRIMARY KEY (item_id, position),
  UNIQUE (item_id, legacy_path)
);
COMMENT ON TABLE item_photo IS 'Original photographs per record: snapshot image first, then the gallery shown on the public legacy page.';

-- English copy, one row per distinct source line, so a correction applies everywhere the line is used
CREATE TABLE IF NOT EXISTS translation (
  source_hash   char(64) NOT NULL,
  locale        text     NOT NULL CHECK (locale = 'en'),
  source_text   text     NOT NULL,
  value         text     NOT NULL CHECK (value <> ''),
  review_status text     NOT NULL CHECK (review_status IN ('in-review','approved')),
  method        text     NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_hash, locale)
);
COMMENT ON TABLE translation IS 'in-review = machine translation nobody has checked; reloading never overwrites an approved row.';
