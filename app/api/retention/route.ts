import { gzipSync, gunzipSync } from "node:zlib";
import { neon } from "@neondatabase/serverless";
import { authenticatedUsername } from "../../auth";
import { partitionClosingSnapshot } from "../../archive-closing-stream";
import { archiveWindow, planRomaneioArchive, type RomaneioArchiveData, type StoredRomaneioStatus } from "../../archive-retention";

export const runtime = "nodejs";
export const maxDuration = 240;

const OWNER = "shared:fechamentos-gmobs";
const PART_SIZE = 700_000;
const STATUS_PAGE_SIZE = 4_000;
const PRIVATE = { "cache-control": "no-store" };

type Database = ReturnType<typeof neon<false, false>>;
type Snapshot = { version: string; encoding: string; size: number };

class SnapshotChanged extends Error {}

async function* readSnapshotParts(sql: Database, key: string, snapshot: Snapshot) {
  for (let start = 0; start < snapshot.size; start += PART_SIZE) {
    const rows = await sql.query(
      `SELECT substr(payload, $4, $5) AS part FROM cloud_state_records
       WHERE owner_id = $1 AND state_key = $2 AND version = $3`,
      [OWNER, key, snapshot.version, start + 1, PART_SIZE],
    );
    if (!rows.length) throw new SnapshotChanged();
    yield String(rows[0].part);
  }
}

async function readSnapshot<T>(sql: Database, key: string, snapshot: Snapshot) {
  const parts: string[] = [];
  for await (const part of readSnapshotParts(sql, key, snapshot)) parts.push(part);
  const payload = parts.join("");
  if (snapshot.encoding === "gzip-base64") return JSON.parse(gunzipSync(Buffer.from(payload, "base64")).toString("utf8")) as T;
  if (snapshot.encoding === "json") return JSON.parse(payload) as T;
  throw new Error("Formato desconhecido para leitura histórica.");
}

async function readStatuses(sql: Database, version: string, cutoff: string) {
  const statuses: StoredRomaneioStatus[] = [];
  let after = "";
  for (;;) {
    const rows = await sql.query(
      `SELECT item.item_key, jsonb_build_object(
         'document', item.payload->'document', 'referenceType', item.payload->'referenceType',
         'referenceNumber', item.payload->'referenceNumber', 'romaneios', item.payload->'romaneios',
         'day', item.payload->'day', 'driver', item.payload->'driver', 'savedAt', item.payload->'savedAt',
         'situation', item.payload->'situation') AS payload
       FROM cloud_state_live_items_v3 item
       JOIN cloud_state_live_v3 state USING (owner_id, state_key)
       WHERE item.owner_id = $1 AND item.state_key = 'romaneio-ops' AND item.collection = 'documentStatuses'
         AND state.version = $2 AND state.status = 'ready' AND NOT item.payload_encoded AND item.item_key > $3
         AND left(item.payload->>'day', 10) < $5
       ORDER BY item.item_key LIMIT $4`,
      [OWNER, version, after, STATUS_PAGE_SIZE, cutoff],
    ) as StoredRomaneioStatus[];
    statuses.push(...rows);
    if (rows.length < STATUS_PAGE_SIZE) return statuses;
    after = rows[rows.length - 1].item_key;
  }
}

async function ensureArchive(sql: Database) {
  await sql.transaction((tx) => [
    tx.query("SELECT pg_advisory_xact_lock(hashtext('gmobs_retention_schema'))"),
    tx.query(`CREATE TABLE IF NOT EXISTS gmobs_history_runs (
      owner_id TEXT NOT NULL, run_day DATE NOT NULL, cutoff DATE NOT NULL,
      payload TEXT NOT NULL, counts JSONB NOT NULL,
      PRIMARY KEY (owner_id, run_day))`),
    tx.query(`CREATE TABLE IF NOT EXISTS gmobs_history_status (
      owner_id TEXT NOT NULL, run_day DATE NOT NULL, item_key TEXT NOT NULL,
      position INTEGER NOT NULL, payload JSONB NOT NULL, payload_encoded BOOLEAN NOT NULL,
      PRIMARY KEY (owner_id, run_day, item_key),
      FOREIGN KEY (owner_id, run_day) REFERENCES gmobs_history_runs(owner_id, run_day))`),
    tx.query(`CREATE TABLE IF NOT EXISTS gmobs_history_covers (
      owner_id TEXT NOT NULL, run_day DATE NOT NULL, item_key TEXT NOT NULL,
      position INTEGER NOT NULL, payload JSONB NOT NULL,
      PRIMARY KEY (owner_id, run_day, item_key),
      FOREIGN KEY (owner_id, run_day) REFERENCES gmobs_history_runs(owner_id, run_day))`),
    tx.query(`CREATE TABLE IF NOT EXISTS gmobs_history_manual (
      owner_id TEXT NOT NULL, run_day DATE NOT NULL, item_key TEXT NOT NULL,
      position INTEGER NOT NULL, payload JSONB NOT NULL,
      PRIMARY KEY (owner_id, run_day, item_key),
      FOREIGN KEY (owner_id, run_day) REFERENCES gmobs_history_runs(owner_id, run_day))`),
  ]);
}

const compact = (value: unknown) => gzipSync(JSON.stringify(value)).toString("base64");

async function archiveOnce(sql: Database, today: string, cutoff: string, preview: boolean) {
  if (!preview) {
    const [previous] = await sql.query(`SELECT counts || jsonb_build_object(
        'statuses', (SELECT count(*)::int FROM gmobs_history_status WHERE owner_id = $1 AND run_day = $2),
        'covers', (SELECT count(*)::int FROM gmobs_history_covers WHERE owner_id = $1 AND run_day = $2),
        'manual', (SELECT count(*)::int FROM gmobs_history_manual WHERE owner_id = $1 AND run_day = $2)) AS counts
      FROM gmobs_history_runs WHERE owner_id = $1 AND run_day = $2`, [OWNER, today]);
    if (previous) return { alreadyArchived: true, counts: previous.counts };
  }

  const [snapshots, ops] = await Promise.all([
    sql.query(`SELECT state_key, version, encoding, length(payload) AS size FROM cloud_state_records
      WHERE owner_id = $1 AND state_key IN ('closing-data', 'romaneio-data')`, [OWNER]),
    sql.query(`SELECT state_key, version FROM cloud_state_live_v3
      WHERE owner_id = $1 AND state_key IN ('romaneio-ops', 'closing-ops') AND status = 'ready'`, [OWNER]),
  ]);
  const typedSnapshots = snapshots as (Snapshot & { state_key: string })[];
  const closingSnapshot = typedSnapshots.find((snapshot) => snapshot.state_key === "closing-data");
  const romaneioSnapshot = typedSnapshots.find((snapshot) => snapshot.state_key === "romaneio-data");
  const opsVersion = ops.find((record) => record.state_key === "romaneio-ops")?.version;
  const coversVersion = ops.find((record) => record.state_key === "closing-ops")?.version;
  if (!closingSnapshot || !romaneioSnapshot || typeof opsVersion !== "string" || typeof coversVersion !== "string")
    return { skipped: true };

  const [romaneios, statuses, coverCount] = await Promise.all([
    readSnapshot<RomaneioArchiveData>(sql, "romaneio-data", romaneioSnapshot),
    readStatuses(sql, opsVersion, cutoff),
    sql.query(`SELECT count(*)::int AS count FROM cloud_state_live_items_v3
      WHERE owner_id = $1 AND state_key = 'closing-ops' AND collection = 'covers' AND NOT payload_encoded
        AND payload->>'archived' IS DISTINCT FROM 'true'
        AND jsonb_typeof(payload->'documents') = 'array'
        AND left(payload->>'createdAt', 10) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND left(payload->>'createdAt', 10) < $2`, [OWNER, cutoff]),
  ]);
  if (!Array.isArray(romaneios.entries) || !["gzip-base64", "json"].includes(closingSnapshot.encoding))
    throw new Error("Os conjuntos ativos não têm o formato necessário para arquivamento.");

  const plan = planRomaneioArchive(romaneios, statuses, cutoff);
  const closing = await partitionClosingSnapshot(
    readSnapshotParts(sql, "closing-data", closingSnapshot),
    closingSnapshot.encoding === "gzip-base64",
    plan.isOldClosing,
    plan.archivedRomaneios,
    preview,
  );
  const archivedManualTrips = plan.archivedRomaneios.filter((row) => row.sourceFile === "Romaneio manual").map((row) => ({
    number: row.romaneio, driver: row.driver, day: String(row.emissionDate).slice(0, 10),
  }));
  const counts = {
    ...closing.counts,
    romaneios: plan.archivedRomaneios.length,
    statuses: plan.archivedStatusKeys.length,
    covers: Number(coverCount[0]?.count || 0),
  };
  if (preview) return { preview, counts };
  const version = crypto.randomUUID();
  const [result] = await sql.query(
    `WITH operational AS MATERIALIZED (
       SELECT state_key, version FROM cloud_state_live_v3
       WHERE owner_id = $1 AND state_key IN ('romaneio-ops', 'closing-ops') AND status = 'ready'
       ORDER BY state_key
       FOR UPDATE
     ), originals AS MATERIALIZED (
       SELECT state_key, version FROM cloud_state_records
       WHERE owner_id = $1 AND state_key IN ('closing-data', 'romaneio-data')
       ORDER BY state_key FOR UPDATE
     ), archive AS (
       INSERT INTO gmobs_history_runs (owner_id, run_day, cutoff, payload, counts)
       SELECT $1, $2, $3::date, $7, $8::jsonb
       WHERE (SELECT count(*) FROM originals
         WHERE (state_key = 'closing-data' AND version = $4) OR (state_key = 'romaneio-data' AND version = $5)) = 2
         AND (SELECT count(*) FROM operational
           WHERE (state_key = 'romaneio-ops' AND version = $6) OR (state_key = 'closing-ops' AND version = $13)) = 2
       ON CONFLICT DO NOTHING RETURNING owner_id, run_day
     ), copied AS (
       INSERT INTO gmobs_history_status (owner_id, run_day, item_key, position, payload, payload_encoded)
       SELECT item.owner_id, archive.run_day, item.item_key, item.position, item.payload, item.payload_encoded
       FROM archive JOIN cloud_state_live_items_v3 item USING (owner_id)
       WHERE item.state_key = 'romaneio-ops' AND item.collection = 'documentStatuses' AND item.item_key = ANY($12::text[])
       RETURNING owner_id, item_key
     ), moved AS (
       DELETE FROM cloud_state_live_items_v3 item USING copied
       WHERE item.owner_id = copied.owner_id AND item.item_key = copied.item_key
         AND item.state_key = 'romaneio-ops' AND item.collection = 'documentStatuses'
       RETURNING item.item_key
     ), copied_covers AS (
       INSERT INTO gmobs_history_covers (owner_id, run_day, item_key, position, payload)
       SELECT item.owner_id, archive.run_day, item.item_key, item.position, item.payload
       FROM archive JOIN cloud_state_live_items_v3 item USING (owner_id)
       WHERE item.state_key = 'closing-ops' AND item.collection = 'covers' AND NOT item.payload_encoded
         AND item.payload->>'archived' IS DISTINCT FROM 'true'
         AND jsonb_typeof(item.payload->'documents') = 'array'
         AND left(item.payload->>'createdAt', 10) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
         AND left(item.payload->>'createdAt', 10) < $3::date::text
       RETURNING owner_id, item_key, payload
     ), reduced_covers AS (
       UPDATE cloud_state_live_items_v3 item SET payload = jsonb_build_object(
         'id', copied_covers.payload->'id', 'sequenceNumber', copied_covers.payload->'sequenceNumber',
         'createdAt', copied_covers.payload->'createdAt', 'partnerName', copied_covers.payload->'partnerName',
         'kind', copied_covers.payload->'kind', 'generatedBy', copied_covers.payload->'generatedBy', 'archived', true,
         'documents', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'invoice', doc->'invoice', 'cte', doc->'cte', 'cteKey', doc->'cteKey', 'mde', doc->'mde',
           'manualCoverNumber', doc->'manualCoverNumber'))), '[]'::jsonb)
           FROM jsonb_array_elements(copied_covers.payload->'documents') AS documents(doc))
       )
       FROM copied_covers WHERE item.owner_id = copied_covers.owner_id AND item.item_key = copied_covers.item_key
         AND item.state_key = 'closing-ops' AND item.collection = 'covers'
       RETURNING item.item_key
     ), copied_manual AS (
       INSERT INTO gmobs_history_manual (owner_id, run_day, item_key, position, payload)
       SELECT item.owner_id, archive.run_day, item.item_key, item.position, item.payload
       FROM archive JOIN cloud_state_live_items_v3 item USING (owner_id)
       WHERE item.state_key = 'romaneio-ops' AND item.collection = 'manualRomaneios' AND NOT item.payload_encoded
         AND item.payload->>'archived' IS DISTINCT FROM 'true'
         AND EXISTS (SELECT 1 FROM jsonb_to_recordset($14::jsonb) AS trip(number text, driver text, day text)
           WHERE trip.number = item.payload->>'number' AND trip.driver = item.payload->>'driver'
             AND trip.day = left(item.payload->>'createdAt', 10))
       RETURNING owner_id, item_key, payload
     ), reduced_manual AS (
       UPDATE cloud_state_live_items_v3 item SET payload =
         copied_manual.payload || '{"archived":true,"documents":[]}'::jsonb
       FROM copied_manual WHERE item.owner_id = copied_manual.owner_id AND item.item_key = copied_manual.item_key
         AND item.state_key = 'romaneio-ops' AND item.collection = 'manualRomaneios'
       RETURNING item.item_key
     ), changed_ops AS (
       UPDATE cloud_state_live_v3 SET version = $9, updated_at = now()
       WHERE owner_id = $1 AND (
         (state_key = 'romaneio-ops' AND (EXISTS (SELECT 1 FROM moved) OR EXISTS (SELECT 1 FROM reduced_manual)))
         OR (state_key = 'closing-ops' AND EXISTS (SELECT 1 FROM reduced_covers)))
     ), changed_data AS (
       UPDATE cloud_state_records state SET version = $9, encoding = 'gzip-base64',
         updated_at = now(), payload = CASE state.state_key WHEN 'closing-data' THEN $10::text ELSE $11::text END
       FROM archive
       WHERE state.owner_id = archive.owner_id
         AND ((state.state_key = 'closing-data' AND $10::text IS NOT NULL) OR (state.state_key = 'romaneio-data' AND $11::text IS NOT NULL))
     )
     SELECT EXISTS (SELECT 1 FROM archive) AS saved, (SELECT count(*)::int FROM copied_manual) AS manual`,
    [OWNER, today, cutoff, closingSnapshot.version, romaneioSnapshot.version,
      opsVersion, closing.historical, JSON.stringify(counts), version,
      counts.entries + counts.referenceEntries ? closing.active : null,
      counts.romaneios ? compact(plan.romaneios) : null, plan.archivedStatusKeys, coversVersion, JSON.stringify(archivedManualTrips)],
  );
  if (result.saved) {
    const archived = { ...counts, manual: result.manual };
    console.info("Histórico do GMOBS arquivado", { day: today, cutoff, counts: archived });
    return { counts: archived };
  }
}

async function readArchive(request: Request, sql: Database, params: URLSearchParams) {
  if (!(await authenticatedUsername(request)))
    return Response.json({ error: "Entre no sistema para consultar o arquivo." }, { status: 401, headers: PRIVATE });
  const [schema] = await sql.query("SELECT to_regclass('gmobs_history_runs') IS NOT NULL AS ready");
  if (!schema.ready) return Response.json({ runs: [] }, { headers: PRIVATE });
  const day = params.get("day");
  if (!day) {
    const runs = await sql.query(`SELECT run_day::text AS day, cutoff::text,
        counts || jsonb_build_object('manual', (SELECT count(*)::int FROM gmobs_history_manual manual
          WHERE manual.owner_id = run.owner_id AND manual.run_day = run.run_day)) AS counts,
        ceil(length(payload)::numeric / $2)::int AS parts
      FROM gmobs_history_runs run WHERE owner_id = $1
        AND (counts->>'entries')::int + (counts->>'referenceEntries')::int + (counts->>'romaneios')::int
          + (counts->>'statuses')::int + coalesce((counts->>'covers')::int, 0) > 0
      ORDER BY run_day DESC`, [OWNER, PART_SIZE]);
    return Response.json({ runs }, { headers: PRIVATE });
  }
  const index = Number(params.get("index"));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isSafeInteger(index) || index < 0 || index > 10_000)
    return Response.json({ error: "Parte do arquivo inválida." }, { status: 400, headers: PRIVATE });
  if (params.get("collection") === "covers") {
    const rows = await sql.query(`SELECT payload
      FROM gmobs_history_covers WHERE owner_id = $1 AND run_day = $2 ORDER BY item_key LIMIT 20 OFFSET $3`,
      [OWNER, day, index * 20]);
    return Response.json(rows.map((row) => row.payload), { headers: PRIVATE });
  }
  if (params.get("collection") === "manual") {
    const rows = await sql.query(`SELECT payload
      FROM gmobs_history_manual WHERE owner_id = $1 AND run_day = $2 ORDER BY item_key LIMIT 20 OFFSET $3`,
      [OWNER, day, index * 20]);
    return Response.json(rows.map((row) => row.payload), { headers: PRIVATE });
  }
  if (params.get("collection") === "statuses") {
    const rows = await sql.query(`SELECT item_key, position, payload, payload_encoded
      FROM gmobs_history_status WHERE owner_id = $1 AND run_day = $2 ORDER BY item_key LIMIT 500 OFFSET $3`,
      [OWNER, day, index * 500]);
    return Response.json(rows, { headers: PRIVATE });
  }
  const [row] = await sql.query(
    "SELECT substr(payload, $3, $4) AS part FROM gmobs_history_runs WHERE owner_id = $1 AND run_day = $2",
    [OWNER, day, index * PART_SIZE + 1, PART_SIZE],
  );
  return row ? new Response(String(row.part), { headers: PRIVATE }) : new Response(null, { status: 404, headers: PRIVATE });
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const db = process.env.DATABASE_URL;
  const params = new URL(request.url).searchParams;
  const history = params.get("history") === "1";
  if (!history && (!secret || request.headers.get("authorization") !== `Bearer ${secret}`))
    return Response.json({ error: "Acesso restrito à rotina de arquivamento." }, { status: 401, headers: PRIVATE });
  if (!db) return Response.json({ error: "Banco indisponível." }, { status: 503, headers: PRIVATE });
  const sql = neon(db);
  const { today, cutoff } = archiveWindow(new Date());
  try {
    if (history) return await readArchive(request, sql, params);
    const preview = params.get("preview") === "1";
    if (!preview) await ensureArchive(sql);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await archiveOnce(sql, today, cutoff, preview);
        if (result) return Response.json({ cutoff, ...result }, { headers: PRIVATE });
      } catch (error) {
        if (!(error instanceof SnapshotChanged)) throw error;
      }
    }
    return Response.json({ error: "Dados alterados durante a leitura. O arquivamento não foi aplicado." }, { status: 409, headers: PRIVATE });
  } catch (error) {
    console.error("Falha no arquivamento dos dados históricos", error);
    return Response.json({ error: "Não foi possível arquivar os dados." }, { status: 500, headers: PRIVATE });
  }
}
