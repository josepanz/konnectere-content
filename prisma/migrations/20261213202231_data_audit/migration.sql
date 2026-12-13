-- Auditoría de datos por trigger (generado por `knx-audit migration`).
-- Es compatible hacia atrás: agrega columnas con default o nulables, tablas, funciones y triggers.
-- La integridad es una cadena de SHA-256 verificable sin clave (fn_knx_data_audit_verify).

-- ---------------------------------------------------------------- 1) tablas de soporte

CREATE SEQUENCE IF NOT EXISTS "data_audit_log_seq_seq";

-- Log append-only: una fila por INSERT/UPDATE/DELETE de una tabla auditada.
CREATE TABLE IF NOT EXISTS "data_audit_log" (
  "seq"              BIGINT         NOT NULL DEFAULT nextval('data_audit_log_seq_seq'),
  "table_name"       TEXT           NOT NULL,
  "record_id"        TEXT           NOT NULL,
  "operation"        CHAR(1)        NOT NULL,
  "aud_version"      INTEGER,
  "changed_columns"  TEXT[]         NOT NULL,
  "old_data"         JSONB,
  "new_data"         JSONB,
  "checksum"         TEXT,
  "prev_signature"   TEXT,
  "change_signature" TEXT,
  "actor"            TEXT           NOT NULL,
  "reason"           TEXT,
  "trace_id"         TEXT,
  "ip"               TEXT,
  "user_agent"       TEXT,
  "source"           TEXT,
  "at"               TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Transacción que escribió la fila: el relay y el anclaje avanzan por (tx_id, seq) porque seq no
  -- sigue el orden de commit (no hay lock global).
  "tx_id"            BIGINT         NOT NULL DEFAULT (pg_current_xact_id()::TEXT::BIGINT),
  -- Cadena por registro: hash de la fila anterior del mismo registro ('000..0' en la primera).
  "prev_row_hash"    TEXT           NOT NULL,
  "row_hash"         TEXT           NOT NULL,
  CONSTRAINT "data_audit_log_pkey" PRIMARY KEY ("seq"),
  CONSTRAINT "data_audit_log_operation_check" CHECK ("operation" IN ('I', 'U', 'D'))
);
ALTER SEQUENCE "data_audit_log_seq_seq" OWNED BY "data_audit_log"."seq";

CREATE INDEX IF NOT EXISTS "data_audit_log_table_record_seq_idx" ON "data_audit_log" ("table_name", "record_id", "seq");
CREATE INDEX IF NOT EXISTS "data_audit_log_actor_seq_idx" ON "data_audit_log" ("actor", "seq");
CREATE INDEX IF NOT EXISTS "data_audit_log_trace_id_idx" ON "data_audit_log" ("trace_id") WHERE "trace_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "data_audit_log_at_idx" ON "data_audit_log" ("at");
CREATE INDEX IF NOT EXISTS "data_audit_log_tx_id_seq_idx" ON "data_audit_log" ("tx_id", "seq");

-- Opt-in: solo las tablas listadas acá reciben columnas de control y trigger (ver fn_knx_data_audit_sync).
CREATE TABLE IF NOT EXISTS "data_audit_table" (
  "table_name"       TEXT   NOT NULL,
  -- Clave del registro (se completa desde el catálogo si es NULL). Las claves compuestas se unen con ':'.
  "pk_columns"       TEXT[],
  -- Columnas de alta frecuencia: un cambio solo en ellas, sin actor explícito, no genera versión.
  "volatile_columns" TEXT[] NOT NULL DEFAULT '{}',
  CONSTRAINT "data_audit_table_pkey" PRIMARY KEY ("table_name")
);

-- Columnas que NUNCA van a old_data/new_data, además de la convención por nombre
-- (`*_hash`, `*_encrypted`, `*secret*`, `password*`, `token*`, `*_password*`, `*_token*`).
CREATE TABLE IF NOT EXISTS "data_audit_redaction" (
  "table_name"  TEXT NOT NULL,
  "column_name" TEXT NOT NULL,
  CONSTRAINT "data_audit_redaction_pkey" PRIMARY KEY ("table_name", "column_name")
);

-- Cursor del relay hacia admin-bff: último (tx_id, seq) entregado por fuente.
CREATE TABLE IF NOT EXISTS "data_audit_relay_cursor" (
  "source"     TEXT           NOT NULL,
  "last_tx_id" BIGINT         NOT NULL DEFAULT 0,
  "last_seq"   BIGINT         NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "data_audit_relay_cursor_pkey" PRIMARY KEY ("source")
);

-- Ancla global periódica (fn_knx_data_audit_anchor): digest encadenado de las filas del log por
-- tramos de transacciones ya cerradas. Detecta borrados de filas que las cadenas por registro no ven.
CREATE TABLE IF NOT EXISTS "data_audit_anchor" (
  "id"          BIGSERIAL      NOT NULL,
  "from_tx"     BIGINT         NOT NULL,
  "to_tx"       BIGINT         NOT NULL,
  "rows"        BIGINT         NOT NULL,
  "prev_digest" TEXT           NOT NULL,
  "digest"      TEXT           NOT NULL,
  "at"          TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "data_audit_anchor_pkey" PRIMARY KEY ("id")
);

-- Outbox de eventos de auditoría: se inserta en la transacción del negocio (o en una propia) y un
-- despachador con FOR UPDATE SKIP LOCKED lo envía a admin-bff. Idempotente por event_id.
CREATE TABLE IF NOT EXISTS "audit_event_outbox" (
  "event_id"        TEXT           NOT NULL,
  "payload"         JSONB          NOT NULL,
  "attempts"        INTEGER        NOT NULL DEFAULT 0,
  "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_error"      TEXT,
  "dead"            BOOLEAN        NOT NULL DEFAULT false,
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "audit_event_outbox_pkey" PRIMARY KEY ("event_id")
);
CREATE INDEX IF NOT EXISTS "audit_event_outbox_due_idx" ON "audit_event_outbox" ("next_attempt_at") WHERE NOT "dead";

-- ---------------------------------------------------------------- 2) funciones auxiliares

-- Columnas de control: no cuentan como cambio ni entran en el checksum.
CREATE OR REPLACE FUNCTION "fn_knx_data_audit_control_columns"() RETURNS TEXT[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['created_at', 'created_by', 'last_changed_at', 'last_changed_by', 'changed_reason',
    'aud_version', 'checksum', 'change_signature', 'updated_at']
$$;

-- Hash de la fila del log (cadena por registro): commitea al hash previo del registro y al contenido.
CREATE OR REPLACE FUNCTION "fn_knx_data_audit_row_hash"(
  p_prev TEXT, p_seq BIGINT, p_table TEXT, p_record TEXT, p_op TEXT, p_signature TEXT,
  p_old JSONB, p_new JSONB, p_actor TEXT, p_reason TEXT, p_trace TEXT, p_source TEXT, p_at TIMESTAMPTZ
) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(
    'KDA1|' || p_prev || '|' || p_seq::text || '|' || p_table || '|' || p_record || '|' || p_op
    || '|' || coalesce(p_signature, '') || '|' || coalesce(p_old::text, '') || '|' || coalesce(p_new::text, '')
    || '|' || p_actor || '|' || coalesce(p_reason, '') || '|' || coalesce(p_trace, '') || '|' || coalesce(p_source, '')
    || '|' || (floor(extract(epoch FROM p_at) * 1000))::bigint::text,
    'UTF8')), 'hex')
$$;

-- Firma del registro: encadena con la firma previa (vacía en el alta).
CREATE OR REPLACE FUNCTION "fn_knx_data_audit_signature"(
  p_prev TEXT, p_record TEXT, p_checksum TEXT, p_version INTEGER
) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(
    coalesce(p_prev, '') || '|' || p_record || '|' || p_checksum || '|' || p_version::text, 'UTF8')), 'hex')
$$;

-- Clave del registro según data_audit_table.pk_columns (por defecto, la columna id).
CREATE OR REPLACE FUNCTION "fn_knx_data_audit_record_id"(p_table TEXT, p_row JSONB) RETURNS TEXT
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT string_agg(p_row->>u.c, ':' ORDER BY u.ord)
       FROM "data_audit_table" t, unnest(coalesce(t.pk_columns, ARRAY['id'])) WITH ORDINALITY AS u(c, ord)
      WHERE t.table_name = p_table),
    p_row->>'id')
$$;

-- sha256 de la fila sin columnas de control ni volátiles.
CREATE OR REPLACE FUNCTION "fn_knx_data_audit_checksum"(p_table TEXT, p_row JSONB) RETURNS TEXT
LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(
    ((p_row - fn_knx_data_audit_control_columns())
      - coalesce((SELECT t.volatile_columns FROM "data_audit_table" t WHERE t.table_name = p_table), '{}'::TEXT[])
    )::text, 'UTF8')), 'hex')
$$;

-- Quita del JSON las columnas con secretos o derivados de secretos.
CREATE OR REPLACE FUNCTION "fn_knx_data_audit_redact"(p_table TEXT, p_row JSONB) RETURNS JSONB
LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
  FROM jsonb_each(p_row) AS e
  WHERE e.key !~* '(_hash|_encrypted)$'
    AND e.key !~* 'secret'
    AND e.key !~* '(^|_)(password|passwd|token)'
    AND NOT EXISTS (
      SELECT 1 FROM "data_audit_redaction" r WHERE r.table_name = p_table AND r.column_name = e.key
    )
$$;

-- ---------------------------------------------------------------- 3) append-only del log

CREATE OR REPLACE FUNCTION "fn_knx_data_audit_log_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Única excepción: la purga por retención (fn_knx_data_audit_purge) dentro de su transacción.
  IF TG_OP = 'DELETE' AND current_setting('knx.purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'data_audit_log es append-only' USING ERRCODE = 'restrict_violation';
END;
$$;

DROP TRIGGER IF EXISTS "data_audit_log_no_update_delete" ON "data_audit_log";
CREATE TRIGGER "data_audit_log_no_update_delete"
  BEFORE UPDATE OR DELETE ON "data_audit_log"
  FOR EACH ROW EXECUTE FUNCTION "fn_knx_data_audit_log_guard"();
DROP TRIGGER IF EXISTS "data_audit_log_no_truncate" ON "data_audit_log";
CREATE TRIGGER "data_audit_log_no_truncate"
  BEFORE TRUNCATE ON "data_audit_log"
  FOR EACH STATEMENT EXECUTE FUNCTION "fn_knx_data_audit_log_guard"();

DROP TRIGGER IF EXISTS "data_audit_anchor_no_update_delete" ON "data_audit_anchor";
CREATE TRIGGER "data_audit_anchor_no_update_delete"
  BEFORE UPDATE OR DELETE ON "data_audit_anchor"
  FOR EACH ROW EXECUTE FUNCTION "fn_knx_data_audit_log_guard"();
DROP TRIGGER IF EXISTS "data_audit_anchor_no_truncate" ON "data_audit_anchor";
CREATE TRIGGER "data_audit_anchor_no_truncate"
  BEFORE TRUNCATE ON "data_audit_anchor"
  FOR EACH STATEMENT EXECUTE FUNCTION "fn_knx_data_audit_log_guard"();

-- Purga por retención: borra filas anteriores a p_before y devuelve cuántas. Conserva la última
-- versión de cada registro vivo (la fila "cabeza" contra la que verify compara la fila viva) y
-- elimina los anclas que cubren filas purgadas. La primera fila que sobrevive de cada registro y el
-- primer ancla actúan de ancla de sus cadenas.
CREATE OR REPLACE FUNCTION "fn_knx_data_audit_purge"(p_before TIMESTAMPTZ) RETURNS BIGINT
LANGUAGE plpgsql AS $$
DECLARE
  v_n  BIGINT;
  v_tx BIGINT;
BEGIN
  PERFORM set_config('knx.purge', 'on', true);
  WITH d AS (
    DELETE FROM "data_audit_log" l
     WHERE l."at" < p_before
       AND (l.operation = 'D' OR EXISTS (
         SELECT 1 FROM "data_audit_log" n
          WHERE n.table_name = l.table_name AND n.record_id = l.record_id AND n.seq > l.seq))
    RETURNING l.tx_id
  )
  SELECT count(*), max(tx_id) INTO v_n, v_tx FROM d;
  IF v_tx IS NOT NULL THEN
    DELETE FROM "data_audit_anchor" WHERE "from_tx" < v_tx;
  END IF;
  PERFORM set_config('knx.purge', 'off', true);
  RETURN v_n;
END;
$$;

-- ---------------------------------------------------------------- 4) función de auditoría

CREATE OR REPLACE FUNCTION "fn_knx_data_audit"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c_control   CONSTANT TEXT[] := fn_knx_data_audit_control_columns();
  v_cfg       RECORD;
  v_volatile  TEXT[];
  v_pk        TEXT[];
  v_actor     TEXT := nullif(current_setting('knx.actor', true), '');
  v_explicit  BOOLEAN;
  v_reason    TEXT := nullif(current_setting('knx.reason', true), '');
  v_old       JSONB;
  v_new       JSONB;
  v_row       JSONB;
  v_record    TEXT;
  v_changed   TEXT[];
  v_version   INTEGER;
  v_checksum  TEXT;
  v_prev_sig  TEXT;
  v_sig       TEXT;
  v_seq       BIGINT;
  v_prev_hash TEXT;
  v_old_data  JSONB;
  v_new_data  JSONB;
  v_trace     TEXT := nullif(current_setting('knx.trace_id', true), '');
  v_source    TEXT := nullif(current_setting('knx.source', true), '');
  v_now       TIMESTAMPTZ := date_trunc('milliseconds', clock_timestamp());
BEGIN
  SELECT t.pk_columns, t.volatile_columns INTO v_cfg FROM "data_audit_table" t WHERE t.table_name = TG_TABLE_NAME;
  v_pk := coalesce(v_cfg.pk_columns, ARRAY['id']);
  v_volatile := coalesce(v_cfg.volatile_columns, '{}'::TEXT[]);
  v_explicit := v_actor IS NOT NULL;
  IF v_actor IS NULL THEN
    v_actor := 'system:' || coalesce(nullif(current_setting('application_name', true), ''), 'unknown');
  END IF;
  IF TG_OP <> 'INSERT' THEN v_old := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN v_new := to_jsonb(NEW); END IF;
  v_row := coalesce(v_new, v_old);
  v_record := fn_knx_data_audit_record_id(TG_TABLE_NAME, v_row);

  IF TG_OP = 'UPDATE' THEN
    SELECT coalesce(array_agg(k ORDER BY k), ARRAY[]::TEXT[]) INTO v_changed
    FROM jsonb_object_keys(v_new) AS k
    WHERE k <> ALL (c_control) AND (v_new->k) IS DISTINCT FROM (v_old->k);
    -- Sin cambios reales (o solo ruido volátil sin actor): no hay versión nueva ni fila de log.
    IF cardinality(v_changed) = 0 OR (NOT v_explicit AND v_changed <@ v_volatile) THEN
      NEW := jsonb_populate_record(NEW, jsonb_build_object(
        'created_at', v_old->'created_at', 'created_by', v_old->'created_by',
        'last_changed_at', v_old->'last_changed_at', 'last_changed_by', v_old->'last_changed_by',
        'changed_reason', v_old->'changed_reason', 'aud_version', v_old->'aud_version',
        'checksum', v_old->'checksum', 'change_signature', v_old->'change_signature'));
      RETURN NEW;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    SELECT coalesce(array_agg(k ORDER BY k), ARRAY[]::TEXT[]) INTO v_changed
    FROM jsonb_object_keys(v_new) AS k WHERE k <> ALL (c_control);
  ELSE
    SELECT coalesce(array_agg(k ORDER BY k), ARRAY[]::TEXT[]) INTO v_changed
    FROM jsonb_object_keys(v_old) AS k WHERE k <> ALL (c_control);
  END IF;

  v_prev_sig := CASE WHEN TG_OP = 'INSERT' THEN '' ELSE coalesce(v_old->>'change_signature', '') END;
  v_version := CASE WHEN TG_OP = 'INSERT' THEN 1 ELSE coalesce((v_old->>'aud_version')::INTEGER, 0) + 1 END;
  v_checksum := fn_knx_data_audit_checksum(TG_TABLE_NAME, v_row);
  v_sig := fn_knx_data_audit_signature(v_prev_sig, v_record, v_checksum, v_version);
  IF TG_OP <> 'DELETE' THEN
    NEW := jsonb_populate_record(NEW, jsonb_build_object(
      'created_at', CASE WHEN TG_OP = 'INSERT' THEN coalesce(v_new->'created_at', to_jsonb(v_now)) ELSE v_old->'created_at' END,
      'created_by', CASE WHEN TG_OP = 'INSERT' THEN v_actor ELSE v_old->>'created_by' END,
      'last_changed_at', v_now, 'last_changed_by', v_actor, 'changed_reason', v_reason,
      'aud_version', v_version, 'checksum', v_checksum, 'change_signature', v_sig));
  END IF;

  -- UPDATE: solo las columnas cambiadas y la clave. INSERT/DELETE: la fila completa. Siempre redactado.
  IF TG_OP = 'UPDATE' THEN
    SELECT jsonb_object_agg(e.key, e.value) INTO v_old_data FROM jsonb_each(v_old) e
      WHERE e.key = ANY (v_changed) OR e.key = ANY (v_pk);
    SELECT jsonb_object_agg(e.key, e.value) INTO v_new_data FROM jsonb_each(v_new) e
      WHERE e.key = ANY (v_changed) OR e.key = ANY (v_pk);
    v_old_data := fn_knx_data_audit_redact(TG_TABLE_NAME, v_old_data);
    v_new_data := fn_knx_data_audit_redact(TG_TABLE_NAME, v_new_data);
  ELSE
    v_old_data := CASE WHEN v_old IS NULL THEN NULL
      ELSE fn_knx_data_audit_redact(TG_TABLE_NAME, v_old - c_control) END;
    v_new_data := CASE WHEN v_new IS NULL THEN NULL
      ELSE fn_knx_data_audit_redact(TG_TABLE_NAME, v_new - c_control) END;
  END IF;

  -- Cadena por registro: lock solo de este registro hasta el commit (los registros distintos no se
  -- serializan). UPDATE/DELETE ya tienen la fila bloqueada; el lock cubre el INSERT y el
  -- DELETE + INSERT de una misma clave. seq sale de la secuencia y no sigue el orden de commit.
  PERFORM pg_advisory_xact_lock(hashtextextended('knx.data_audit:' || TG_TABLE_NAME || ':' || v_record, 0));
  SELECT l.row_hash INTO v_prev_hash FROM "data_audit_log" l
   WHERE l.table_name = TG_TABLE_NAME AND l.record_id = v_record ORDER BY l.seq DESC LIMIT 1;
  v_prev_hash := coalesce(v_prev_hash, repeat('0', 64));
  v_seq := nextval('data_audit_log_seq_seq');

  INSERT INTO "data_audit_log" (
    "seq", "table_name", "record_id", "operation", "aud_version", "changed_columns", "old_data", "new_data",
    "checksum", "prev_signature", "change_signature", "actor", "reason", "trace_id", "ip", "user_agent",
    "source", "at", "prev_row_hash", "row_hash")
  VALUES (
    v_seq, TG_TABLE_NAME, v_record, substr(TG_OP, 1, 1), v_version, v_changed, v_old_data, v_new_data,
    v_checksum, v_prev_sig, v_sig, v_actor, v_reason, v_trace,
    nullif(current_setting('knx.ip', true), ''),
    nullif(current_setting('knx.user_agent', true), ''),
    v_source, v_now, v_prev_hash,
    fn_knx_data_audit_row_hash(v_prev_hash, v_seq, TG_TABLE_NAME, v_record, substr(TG_OP, 1, 1),
      v_sig, v_old_data, v_new_data, v_actor, v_reason, v_trace, v_source, v_now));

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------- 5) verificación de integridad

-- Verifica el log y devuelve {ok, checked, brokenAtSeq, failure, table, recordId}.
--   global (p_table y p_record nulos): cadena de hashes y de firmas de cada registro (filas con
--     seq >= p_from), coherencia de las filas vivas con su última firma y cadena de anclas.
--   por registro (p_table y p_record): hash de cada fila, cadena de firmas y fila viva del registro.
-- La primera fila que sobrevive a una purga (por registro) y el primer ancla actúan de ancla:
-- no se les exige eslabón previo.
CREATE OR REPLACE FUNCTION "fn_knx_data_audit_verify"(
  p_table TEXT DEFAULT NULL, p_record TEXT DEFAULT NULL, p_from BIGINT DEFAULT 0
) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_global  BOOLEAN := p_table IS NULL AND p_record IS NULL;
  v_checked BIGINT;
  b_seq     BIGINT;
  b_table   TEXT;
  b_record  TEXT;
  b_failure TEXT;
  v_live    RECORD;
  v_anchor  BIGINT;
  v_t       RECORD;
BEGIN
  IF (p_table IS NULL) <> (p_record IS NULL) THEN
    RAISE EXCEPTION 'p_table y p_record van juntos' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT count(*) INTO v_checked FROM "data_audit_log" l
   WHERE l.seq >= p_from AND (v_global OR (l.table_name = p_table AND l.record_id = p_record));

  WITH scoped AS (
    SELECT l.*,
      lag(l.row_hash) OVER (PARTITION BY l.table_name, l.record_id ORDER BY l.seq) AS exp_prev_hash,
      lag(l.change_signature) OVER (PARTITION BY l.table_name, l.record_id ORDER BY l.seq) AS exp_prev_sig,
      lag(l.aud_version) OVER (PARTITION BY l.table_name, l.record_id ORDER BY l.seq) AS exp_prev_ver
    FROM "data_audit_log" l
    WHERE l.seq >= p_from AND (v_global OR (l.table_name = p_table AND l.record_id = p_record))
  ), checks AS (
    SELECT s.seq, s.table_name, s.record_id,
      CASE
        WHEN s.row_hash <> fn_knx_data_audit_row_hash(s.prev_row_hash, s.seq, s.table_name, s.record_id,
               s.operation, s.change_signature, s.old_data, s.new_data, s.actor, s.reason, s.trace_id, s.source, s.at)
          THEN 'ROW_HASH_MISMATCH'
        WHEN s.exp_prev_hash IS NOT NULL AND s.prev_row_hash <> s.exp_prev_hash
          THEN 'PREV_HASH_MISMATCH'
        WHEN s.change_signature IS DISTINCT FROM fn_knx_data_audit_signature(
               s.prev_signature, s.record_id, s.checksum, s.aud_version)
          THEN 'SIGNATURE_MISMATCH'
        WHEN s.operation <> 'I' AND s.exp_prev_sig IS NOT NULL
               AND s.prev_signature IS DISTINCT FROM s.exp_prev_sig
          THEN 'SIGNATURE_CHAIN_BROKEN'
        WHEN s.operation <> 'I' AND s.exp_prev_ver IS NOT NULL AND s.aud_version <> s.exp_prev_ver + 1
          THEN 'VERSION_GAP'
      END AS failure
    FROM scoped s
  )
  SELECT c.seq, c.table_name, c.record_id, c.failure INTO b_seq, b_table, b_record, b_failure
    FROM checks c WHERE c.failure IS NOT NULL ORDER BY c.seq LIMIT 1;

  -- Filas vivas: la última firma del log debe ser la de la fila y el checksum debe corresponder a sus datos.
  FOR v_t IN SELECT t.table_name FROM "data_audit_table" t
              WHERE (v_global OR t.table_name = p_table) AND to_regclass(format('%I', t.table_name)) IS NOT NULL
  LOOP
    EXECUTE format($q$
      SELECT x.rid AS record_id, last.seq AS seq,
        CASE WHEN last.sig IS NULL THEN 'LIVE_ROW_UNLOGGED' ELSE 'LIVE_ROW_MISMATCH' END AS failure
      FROM (SELECT fn_knx_data_audit_record_id(%1$L, to_jsonb(t)) AS rid, to_jsonb(t) AS j FROM %2$I t) x
      LEFT JOIN LATERAL (
        SELECT l.change_signature AS sig, l.seq FROM "data_audit_log" l
         WHERE l.table_name = %1$L AND l.record_id = x.rid ORDER BY l.seq DESC LIMIT 1) last ON true
      WHERE (%3$L::TEXT IS NULL OR x.rid = %3$L)
        AND (fn_knx_data_audit_checksum(%1$L, x.j) IS DISTINCT FROM x.j->>'checksum'
          OR (last.sig IS NOT NULL AND last.sig IS DISTINCT FROM x.j->>'change_signature')
          OR (last.sig IS NULL AND NOT (coalesce(x.j->>'created_by', '') = 'system:migration' AND coalesce(x.j->>'aud_version', '') = '1')))
      ORDER BY last.seq NULLS FIRST LIMIT 1$q$, v_t.table_name, v_t.table_name, p_record) INTO v_live;
    IF v_live.record_id IS NOT NULL THEN
      IF b_failure IS NULL OR coalesce(v_live.seq, 0) < b_seq THEN
        b_seq := v_live.seq; b_table := v_t.table_name; b_record := v_live.record_id; b_failure := v_live.failure;
      END IF;
      EXIT;
    END IF;
  END LOOP;

  -- Anclas globales: cada digest debe coincidir con el recálculo de su tramo y encadenar con el anterior.
  IF v_global AND b_failure IS NULL THEN
    SELECT a.id INTO v_anchor FROM (
      SELECT x.id, x.digest, x.prev_digest, x.rows,
        lag(x.digest) OVER (ORDER BY x.id) AS exp_prev,
        (SELECT encode(sha256(convert_to('KDA-ANCHOR1|' || x.prev_digest || '|' || x.to_tx::text || '|' || count(*)::text
            || '|' || coalesce(string_agg(l.row_hash, '|' ORDER BY l.tx_id, l.seq), ''), 'UTF8')), 'hex')
           FROM "data_audit_log" l WHERE l.tx_id > x.from_tx AND l.tx_id <= x.to_tx) AS recomputed
      FROM "data_audit_anchor" x) a
     WHERE a.recomputed IS DISTINCT FROM a.digest OR (a.exp_prev IS NOT NULL AND a.prev_digest <> a.exp_prev)
     ORDER BY a.id LIMIT 1;
    IF v_anchor IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'checked', v_checked, 'failure', 'ANCHOR_MISMATCH', 'anchorId', v_anchor);
    END IF;
  END IF;

  IF b_failure IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'checked', v_checked);
  END IF;
  RETURN jsonb_build_object('ok', false, 'checked', v_checked, 'brokenAtSeq', b_seq,
    'failure', b_failure, 'table', b_table, 'recordId', b_record);
END;
$$;

-- Ancla global: resume en un digest encadenado las filas del log de las transacciones ya cerradas
-- desde el último ancla. Pensado para un job periódico (no corre en cada escritura). Devuelve el
-- ancla creada o NULL si no hay filas nuevas.
CREATE OR REPLACE FUNCTION "fn_knx_data_audit_anchor"() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_last   RECORD;
  v_from   BIGINT;
  v_to     BIGINT;
  v_n      BIGINT;
  v_agg    TEXT;
  v_prev   TEXT;
  v_digest TEXT;
  v_xmin   BIGINT := pg_snapshot_xmin(pg_current_snapshot())::TEXT::BIGINT;
  v_id     BIGINT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('knx.data_audit_anchor', 0));
  SELECT a.to_tx, a.digest INTO v_last FROM "data_audit_anchor" a ORDER BY a.id DESC LIMIT 1;
  v_from := coalesce(v_last.to_tx, 0);
  v_prev := coalesce(v_last.digest, repeat('0', 64));
  SELECT count(*), max(l.tx_id), coalesce(string_agg(l.row_hash, '|' ORDER BY l.tx_id, l.seq), '')
    INTO v_n, v_to, v_agg
    FROM "data_audit_log" l WHERE l.tx_id > v_from AND l.tx_id < v_xmin;
  IF v_n = 0 THEN RETURN NULL; END IF;
  v_digest := encode(sha256(convert_to('KDA-ANCHOR1|' || v_prev || '|' || v_to::text || '|' || v_n::text || '|' || v_agg, 'UTF8')), 'hex');
  INSERT INTO "data_audit_anchor" ("from_tx", "to_tx", "rows", "prev_digest", "digest")
    VALUES (v_from, v_to, v_n, v_prev, v_digest) RETURNING "id" INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'fromTx', v_from, 'toTx', v_to, 'rows', v_n, 'digest', v_digest);
END;
$$;

-- ---------------------------------------------------------------- 6) sincronización de triggers

-- Idempotente: para cada tabla de data_audit_table agrega las columnas de control, hace el backfill
-- (created_by/last_changed_by = 'system:migration', aud_version = 1, checksum y firma inicial) y
-- (re)crea el trigger. Las migraciones que auditen tablas nuevas terminan con
-- SELECT fn_knx_data_audit_sync();
CREATE OR REPLACE FUNCTION "fn_knx_data_audit_sync"() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  r RECORD;
  v_oid OID;
BEGIN
  FOR r IN SELECT t.table_name FROM "data_audit_table" t ORDER BY t.table_name LOOP
    v_oid := to_regclass(format('%I', r.table_name));
    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'data_audit_table: la tabla % no existe', r.table_name;
    END IF;

    UPDATE "data_audit_table" t SET "pk_columns" = (
      SELECT array_agg(a.attname::TEXT ORDER BY k.ord)
        FROM pg_index i
        CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
       WHERE i.indrelid = v_oid AND i.indisprimary)
     WHERE t.table_name = r.table_name AND t.pk_columns IS NULL;

    EXECUTE format('ALTER TABLE %I '
      'ADD COLUMN IF NOT EXISTS "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, '
      'ADD COLUMN IF NOT EXISTS "created_by" TEXT, '
      'ADD COLUMN IF NOT EXISTS "last_changed_at" TIMESTAMPTZ(3), '
      'ADD COLUMN IF NOT EXISTS "last_changed_by" TEXT, '
      'ADD COLUMN IF NOT EXISTS "changed_reason" TEXT, '
      'ADD COLUMN IF NOT EXISTS "aud_version" INTEGER NOT NULL DEFAULT 1, '
      'ADD COLUMN IF NOT EXISTS "checksum" TEXT, '
      'ADD COLUMN IF NOT EXISTS "change_signature" TEXT', r.table_name);

    EXECUTE format('DROP TRIGGER IF EXISTS "knx_data_audit" ON %I', r.table_name);

    -- Línea base de las filas sin firma (no genera filas de log: el trigger no existe en este momento).
    EXECUTE format('UPDATE %1$I x SET "created_by" = coalesce(x."created_by", ''system:migration''), '
      '"last_changed_at" = coalesce(x."last_changed_at", x."created_at"), '
      '"last_changed_by" = coalesce(x."last_changed_by", ''system:migration''), '
      '"aud_version" = 1, '
      '"checksum" = fn_knx_data_audit_checksum(%2$L, to_jsonb(x)), '
      '"change_signature" = fn_knx_data_audit_signature('''', '
      'fn_knx_data_audit_record_id(%2$L, to_jsonb(x)), fn_knx_data_audit_checksum(%2$L, to_jsonb(x)), 1) '
      'WHERE x."change_signature" IS NULL', r.table_name, r.table_name);

    EXECUTE format('CREATE TRIGGER "knx_data_audit" BEFORE INSERT OR UPDATE OR DELETE ON %I '
      'FOR EACH ROW EXECUTE FUNCTION fn_knx_data_audit()', r.table_name);
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------- 7) tablas auditadas (opt-in)

INSERT INTO "data_audit_table" ("table_name", "pk_columns", "volatile_columns") VALUES
  ('layout', NULL, ARRAY['updatedAt']::TEXT[]),
  ('template', NULL, ARRAY['updatedAt']::TEXT[]),
  ('broadcast', NULL, ARRAY['updatedAt']::TEXT[]),
  ('announcement', NULL, ARRAY['updatedAt']::TEXT[]),
  ('event_definition', NULL, ARRAY['updatedAt']::TEXT[]),
  ('notification_preference', NULL, ARRAY['updatedAt']::TEXT[])
ON CONFLICT ("table_name") DO UPDATE SET
  "pk_columns" = coalesce(EXCLUDED."pk_columns", "data_audit_table"."pk_columns"),
  "volatile_columns" = EXCLUDED."volatile_columns";

SELECT fn_knx_data_audit_sync();
