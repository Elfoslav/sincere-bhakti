ALTER TABLE "BlogPost"
ADD COLUMN "translationGroupId" TEXT,
ADD COLUMN "imageUrls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE UNIQUE INDEX "BlogPost_translationGroupId_language_key"
ON "BlogPost" ("translationGroupId", "language");

-- Older articles can contain plain text or malformed JSON. Their cover must
-- still be tracked. Walk only Tiptap document children, as the editor does.
CREATE FUNCTION blog_image_urls(body TEXT, cover TEXT) RETURNS TEXT[]
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  document JSONB;
BEGIN
  IF left(ltrim(body), 1) = '{' THEN
    BEGIN
      document := body::JSONB;
    EXCEPTION WHEN data_exception THEN
      document := NULL;
    END;
  END IF;

  RETURN ARRAY(
    WITH RECURSIVE nodes(node, depth) AS (
      SELECT document, 0
      WHERE document->>'type' = 'doc' AND jsonb_typeof(document->'content') = 'array'
      UNION ALL
      SELECT child, nodes.depth + 1
      FROM nodes
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(node->'content') = 'array' THEN node->'content' ELSE '[]'::JSONB END
      ) AS child
      WHERE nodes.depth < 100
    ),
    urls(url) AS (
      SELECT cover
      UNION ALL
      SELECT node#>>'{attrs,src}' FROM nodes
      WHERE node->>'type' = 'image' AND jsonb_typeof(node#>'{attrs,src}') = 'string'
    )
    SELECT DISTINCT regexp_replace(url, '[?#].*$', '')
    FROM urls WHERE url IS NOT NULL AND url <> ''
  );
END;
$$;

CREATE FUNCTION sync_blog_image_urls() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  NEW."imageUrls" := blog_image_urls(NEW."content", NEW."coverUrl");
  RETURN NEW;
END;
$$;

CREATE TRIGGER blog_image_urls_on_write
BEFORE INSERT OR UPDATE OF "content", "coverUrl" ON "BlogPost"
FOR EACH ROW EXECUTE FUNCTION sync_blog_image_urls();

UPDATE "BlogPost" SET "imageUrls" = blog_image_urls("content", "coverUrl");

CREATE INDEX "BlogPost_imageUrls_idx" ON "BlogPost" USING GIN ("imageUrls");
