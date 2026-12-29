-- PlantDb staging schema: C4 "Schema Option A" (provisional baseline) plus the C5 localization layer.
-- Idempotent. Legacy ids are primary keys and are never renumbered.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS application (
  application_id    integer PRIMARY KEY,
  name              text NOT NULL,
  alias             text NOT NULL UNIQUE,
  application_group text NOT NULL,
  legacy_params     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS category (
  category_id    integer PRIMARY KEY,
  application_id integer NOT NULL REFERENCES application(application_id),
  parent_id      integer NULL REFERENCES category(category_id),
  name           text NOT NULL,
  alias          text NOT NULL,
  description    text NOT NULL DEFAULT '',
  ordering       integer NOT NULL DEFAULT 0,
  published      boolean NOT NULL DEFAULT true,
  legacy_params  jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT category_alias_unique UNIQUE (alias)
);
CREATE INDEX IF NOT EXISTS category_app_parent_idx ON category (application_id, parent_id);

CREATE TABLE IF NOT EXISTS item (
  item_id          integer PRIMARY KEY,
  application_id   integer NOT NULL REFERENCES application(application_id),
  legacy_type      text NOT NULL,
  name             text NOT NULL,
  alias            text NOT NULL,
  state            smallint NOT NULL,
  access           integer NOT NULL DEFAULT 1,
  created          timestamptz NOT NULL,
  modified         timestamptz NOT NULL,
  modified_by      integer NOT NULL DEFAULT 0,
  created_by       integer NOT NULL DEFAULT 0,
  created_by_alias text NOT NULL DEFAULT '',
  publish_up       timestamptz NULL,
  publish_down     timestamptz NULL,
  publish_up_was_zero_date boolean NOT NULL DEFAULT false,
  priority         integer NOT NULL DEFAULT 0,
  hits             integer NOT NULL DEFAULT 0,
  searchable       smallint NOT NULL DEFAULT 1,
  priority_rank    smallint NOT NULL DEFAULT 0,
  fields           jsonb NOT NULL,
  undeclared_fields jsonb NOT NULL DEFAULT '{}'::jsonb,
  legacy_params    jsonb NOT NULL DEFAULT '{}'::jsonb,
  elements_sha256  char(64) NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT item_alias_unique UNIQUE (alias)
);
CREATE INDEX IF NOT EXISTS item_app_state_idx  ON item (application_id, state);
CREATE INDEX IF NOT EXISTS item_name_trgm_idx  ON item USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS item_fields_gin_idx ON item USING gin (fields jsonb_path_ops);
CREATE INDEX IF NOT EXISTS item_search_tsv_idx ON item USING gin (to_tsvector('simple', name || ' ' || coalesce(fields->>'__search_text','')));

-- byte-exact legacy payload, so provenance can be re-proven from the database alone
CREATE TABLE IF NOT EXISTS item_legacy_raw (
  item_id      integer PRIMARY KEY REFERENCES item(item_id),
  elements_raw text NOT NULL,
  params_raw   text NOT NULL
);

CREATE TABLE IF NOT EXISTS item_category (
  item_id             integer NOT NULL REFERENCES item(item_id),
  legacy_category_id  integer NOT NULL,
  category_id         integer NULL REFERENCES category(category_id),
  is_orphan_reference boolean NOT NULL,
  note                text NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, legacy_category_id)
);
CREATE INDEX IF NOT EXISTS item_category_cat_idx ON item_category (category_id) WHERE category_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS item_category_orphan_idx ON item_category (legacy_category_id) WHERE is_orphan_reference;

CREATE TABLE IF NOT EXISTS tag (tag_id serial PRIMARY KEY, name text NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS item_tag (
  item_id integer NOT NULL REFERENCES item(item_id),
  tag_id  integer NOT NULL REFERENCES tag(tag_id),
  PRIMARY KEY (item_id, tag_id)
);

CREATE TABLE IF NOT EXISTS media_asset (
  asset_id    bigserial PRIMARY KEY,
  storage     text NOT NULL,
  path        text NOT NULL,
  legacy_path text NULL,
  sha256      char(64) NULL,
  bytes       bigint NULL,
  mime        text NULL,
  CONSTRAINT media_asset_storage_path_unique UNIQUE (storage, path)
);
CREATE TABLE IF NOT EXISTS item_media (
  item_id    integer NOT NULL REFERENCES item(item_id),
  asset_id   bigint  NOT NULL REFERENCES media_asset(asset_id),
  role       text NOT NULL CHECK (role IN ('main','lightbox','extra')),
  field_uuid char(36) NULL,
  leaf_path  text NULL,
  PRIMARY KEY (item_id, asset_id, role)
);

CREATE TABLE IF NOT EXISTS cms_page (
  page_id        serial PRIMARY KEY,
  slug           text NOT NULL UNIQUE,
  title          text NOT NULL,
  body_md        text NOT NULL DEFAULT '',
  body_format    text NOT NULL DEFAULT 'legacy-html',
  source_item_id integer NULL REFERENCES item(item_id),
  legacy_alias   text NULL,
  published      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- complete mapping: one row per (type, element uuid) declared on a migrated item
CREATE TABLE IF NOT EXISTS field_definition (
  legacy_type text NOT NULL,
  field_uuid  text NOT NULL,
  field_name  text NOT NULL,
  field_type  text NOT NULL,
  disposition text NOT NULL CHECK (disposition IN ('display','media','media-reference','widget','legacy-relation')),
  logical_key text NULL,
  CHECK ((disposition = 'display') = (logical_key IS NOT NULL)),
  PRIMARY KEY (legacy_type, field_uuid)
);
CREATE TABLE IF NOT EXISTS select_option (
  legacy_type text NOT NULL,
  field_uuid  text NOT NULL,
  value       text NOT NULL,
  label       text NOT NULL,
  PRIMARY KEY (legacy_type, field_uuid, value)
);

-- localization layer: additive, never overwrites item.fields. locale 'und' = language-neutral.
CREATE TABLE IF NOT EXISTS item_localization (
  item_id       integer NOT NULL REFERENCES item(item_id),
  field_uuid    text NOT NULL,
  leaf_path     text NOT NULL,
  ordinal       integer NOT NULL,
  logical_key   text NOT NULL,
  locale        text NOT NULL CHECK (locale IN ('th','en','und')),
  value         text NOT NULL,
  review_status text NOT NULL CHECK (review_status IN ('source','in-review','approved')),
  provenance    text NOT NULL,
  raw_hash      char(64) NOT NULL,
  PRIMARY KEY (item_id, field_uuid, leaf_path)
);

CREATE TABLE IF NOT EXISTS legacy_source (
  source_id        text PRIMARY KEY,
  snapshot_root    text NOT NULL,
  sha256sums_self  char(64) NOT NULL,
  manifest_verdict text NOT NULL,
  imported_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS migration_run (
  run_id          bigserial PRIMARY KEY,
  source_id       text NOT NULL REFERENCES legacy_source(source_id),
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz NULL,
  stage           text NOT NULL,
  row_counts      jsonb NOT NULL DEFAULT '{}'::jsonb,
  checks          jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary         jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key text NOT NULL,
  CONSTRAINT migration_run_key_unique UNIQUE (idempotency_key)
);

-- same visibility rule as the legacy site
CREATE OR REPLACE VIEW v_item_public AS
SELECT i.* FROM item i
WHERE i.state = 1
  AND (i.publish_up IS NULL OR i.publish_up <= now())
  AND (i.publish_down IS NULL OR i.publish_down > now())
  AND i.access = 1;
