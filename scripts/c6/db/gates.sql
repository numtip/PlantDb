-- Integrity gates (C4 migration plan §7, numbers from the frozen evidence) plus provenance gates.
-- Runs inside the load transaction: any failure rolls the whole load back.
CREATE TEMP TABLE gate (n int, name text, expected text, actual text) ON COMMIT DROP;

INSERT INTO gate VALUES
 (1,'applications','3',(SELECT count(*)::text FROM application)),
 (1,'categories','33',(SELECT count(*)::text FROM category)),
 (1,'items','166',(SELECT count(*)::text FROM item)),
 (1,'item_category','192',(SELECT count(*)::text FROM item_category)),
 (1,'distinct tags','68',(SELECT count(*)::text FROM tag)),
 (1,'item_tag','76',(SELECT count(*)::text FROM item_tag)),
 (1,'media_asset','162',(SELECT count(*)::text FROM media_asset)),
 (1,'cms_page','1',(SELECT count(*)::text FROM cms_page)),
 (2,'state counts','0:2,1:164',(SELECT string_agg(state||':'||c, ',' ORDER BY state) FROM (SELECT state, count(*) c FROM item GROUP BY state) s)),
 (2,'unpublished ids','101,111',(SELECT string_agg(item_id::text, ',' ORDER BY item_id) FROM item WHERE state = 0)),
 (3,'orphan relations','27',(SELECT count(*)::text FROM item_category WHERE is_orphan_reference)),
 (3,'orphans keep category_id 0 and NULL target','27',(SELECT count(*)::text FROM item_category WHERE legacy_category_id = 0 AND category_id IS NULL)),
 (3,'non-zero unresolved relations','0',(SELECT count(*)::text FROM item_category WHERE legacy_category_id <> 0 AND category_id IS NULL));

-- 4: two-way no-drop audit, C3 leaves vs item.fields
CREATE TEMP VIEW src_leaf AS
  SELECT (doc->>'item_id')::int item_id, f->>'field_uuid' uuid, l->>'path' path, l->>'value' value
  FROM stage, jsonb_array_elements(doc->'fields') f, jsonb_array_elements(f->'leaves_nonempty') l WHERE kind = 'c3';
CREATE TEMP VIEW db_leaf AS
  SELECT i.item_id, f.key uuid, l->>'path' path, l->>'value' value
  FROM item i, jsonb_each(i.fields) f, jsonb_array_elements(f.value->'values') l;
INSERT INTO gate VALUES
 (4,'leaves in database','2504',(SELECT count(*)::text FROM db_leaf)),
 (4,'in C3 but not database','0',(SELECT count(*)::text FROM (SELECT * FROM src_leaf EXCEPT ALL SELECT * FROM db_leaf) x)),
 (4,'in database but not C3','0',(SELECT count(*)::text FROM (SELECT * FROM db_leaf EXCEPT ALL SELECT * FROM src_leaf) x)),
 (5,'media leaves','166',(SELECT count(*)::text FROM item_media)),
 (5,'items with main image','165',(SELECT count(DISTINCT item_id)::text FROM item_media WHERE role = 'main')),
 (5,'media paths differ from C3 classification','0',(
    WITH src AS (SELECT DISTINCT (doc->>'item_id')::int item_id, doc->>'value' path FROM stage WHERE kind = 'mediaref' AND (doc->>'is_file_path')::int = 1),
         got AS (SELECT DISTINCT m.item_id, a.legacy_path path FROM item_media m JOIN media_asset a USING (asset_id))
    SELECT count(*)::text FROM ((SELECT * FROM src EXCEPT SELECT * FROM got) UNION ALL (SELECT * FROM got EXCEPT SELECT * FROM src)) d)),
 (6,'101/111 unpublished','2',(SELECT count(*)::text FROM item WHERE item_id IN (101,111) AND state = 0)),
 (6,'101/111 hidden from public view','0',(SELECT count(*)::text FROM v_item_public WHERE item_id IN (101,111))),
 (6,'198 published without category','1',(SELECT count(*)::text FROM item i WHERE item_id = 198 AND state = 1 AND NOT EXISTS (SELECT 1 FROM item_category c WHERE c.item_id = i.item_id AND c.category_id IS NOT NULL))),
 (6,'about page projects item 198','198',(SELECT source_item_id::text FROM cms_page WHERE slug = 'about-project'));

-- 7: public subtree counts
CREATE TEMP VIEW subtree AS
  WITH RECURSIVE t AS (
    SELECT category_id root, category_id FROM category
    UNION ALL SELECT t.root, c.category_id FROM t JOIN category c ON c.parent_id = t.category_id)
  SELECT c.alias, count(DISTINCT p.item_id) n FROM t
  JOIN category c ON c.category_id = t.root
  LEFT JOIN item_category ic ON ic.category_id = t.category_id
  LEFT JOIN v_item_public p ON p.item_id = ic.item_id
  GROUP BY c.alias;
INSERT INTO gate VALUES
 (7,'horticulture subtree','133',(SELECT n::text FROM subtree WHERE alias = 'horticulture')),
 (7,'crops subtree','9',(SELECT n::text FROM subtree WHERE alias = 'crops')),
 (7,'wildlife subtree','9',(SELECT n::text FROM subtree WHERE alias = 'wildlife')),
 (7,'insect subtree','1',(SELECT n::text FROM subtree WHERE alias = 'insect')),
 (7,'research public items','11',(SELECT count(*)::text FROM v_item_public WHERE application_id = 3)),
 (7,'categorised public plants','142',(SELECT count(*)::text FROM v_item_public p WHERE application_id = 1 AND EXISTS (SELECT 1 FROM item_category c WHERE c.item_id = p.item_id AND c.category_id IS NOT NULL))),
 (8,'raw payload hash matches item','166',(SELECT count(*)::text FROM item i JOIN item_legacy_raw r USING (item_id) WHERE encode(sha256(convert_to(r.elements_raw,'UTF8')),'hex') = i.elements_sha256)),
 (9,'field definitions','57',(SELECT count(*)::text FROM field_definition)),
 (9,'fields without a mapping','0',(SELECT count(*)::text FROM (SELECT DISTINCT i.legacy_type, f.key FROM item i, jsonb_each(i.fields) f EXCEPT SELECT legacy_type, field_uuid FROM field_definition) x)),
 (10,'items with more than one category','0',(SELECT count(*)::text FROM (SELECT item_id FROM item_category WHERE category_id IS NOT NULL GROUP BY item_id HAVING count(*) > 1) x));

SELECT 'GATE', n, name, expected, coalesce(actual,'<null>'), CASE WHEN actual = expected THEN 'PASS' ELSE 'FAIL' END FROM gate ORDER BY n, name;

DO $$
DECLARE failed text;
BEGIN
  SELECT string_agg(n||':'||name||' expected '||expected||' got '||coalesce(actual,'<null>'), '; ') INTO failed
  FROM gate WHERE actual IS DISTINCT FROM expected;
  IF failed IS NOT NULL THEN RAISE EXCEPTION 'integrity gates failed: %', failed; END IF;
END $$;
