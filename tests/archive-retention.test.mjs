import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync, gunzipSync } from "node:zlib";
import { partitionClosingSnapshot } from "../app/archive-closing-stream.ts";
import { archiveWindow, planArchive } from "../app/archive-retention.ts";

test("particiona o fechamento comprimido em lotes, preservando todos os dados", async () => {
  const active = { id: "recente", observation: 'Conferência com ç e "aspas"' };
  const old = { id: "antigo", notes: [{ customer: "João", pieces: 4 }] };
  const trip = { romaneio: "91" };
  const closing = {
    generalImportInfo: { date: "2026-05-23" },
    entries: [active, old], flags: { names: ["a", "b"] }, referenceEntries: [old], overrides: {},
  };
  async function* parts() {
    const data = gzipSync(JSON.stringify(closing)).toString("base64");
    for (let index = 0; index < data.length; index += 12) yield data.slice(index, index + 12);
  }
  const decode = (value) => JSON.parse(gunzipSync(Buffer.from(value, "base64")));
  const result = await partitionClosingSnapshot(parts(), true, (row) => row.id === old.id, [trip], false);
  assert.deepEqual(result.counts, { entries: 1, referenceEntries: 1 });
  assert.deepEqual(decode(result.active), { ...closing, entries: [active], referenceEntries: [] });
  assert.deepEqual(decode(result.historical), { entries: [old], referenceEntries: [old], romaneios: [trip] });
  const preview = await partitionClosingSnapshot(parts(), true, (row) => row.id === old.id, [trip], true);
  assert.deepEqual(preview.counts, result.counts);
  assert.equal(preview.active, undefined);
  assert.equal(preview.historical, undefined);
});

test("a janela usa o dia de São Paulo e ajusta meses mais curtos", () => {
  assert.deepEqual(archiveWindow(new Date("2026-05-01T02:59:00Z")), {
    today: "2026-04-30", cutoff: "2026-02-28",
  });
  assert.deepEqual(archiveWindow(new Date("2026-05-01T03:00:00Z")), {
    today: "2026-05-01", cutoff: "2026-03-01",
  });
  assert.equal(archiveWindow(new Date("2026-01-31T15:00:00Z")).cutoff, "2025-11-30");
});

test("arquiva dados concluídos e protege pendências e vínculos ativos", () => {
  const day = "2026-02-03";
  const cutoff = "2026-03-01";
  const rows = [
    { id: "old", mde: "1", date: day, deliveryDate: day, status: "ET" },
    { id: "linked", mde: "2", date: day, deliveryDate: day, status: "ET" },
    { id: "retained", mde: "3", date: day, deliveryDate: day, status: "ET" },
    { id: "maex", partnerId: "maex", mde: "4", date: day, deliveryDate: day, status: "ET" },
    { id: "pending", mde: "5", date: day, status: "LT" },
    { id: "recent-delivery", mde: "6", date: day, deliveryDate: cutoff, status: "ET" },
    { id: "reentrega", mde: "7", date: day, status: "RE" },
  ];
  const romaneios = [
    { id: "first", driver: "José", romaneio: "01", emissionDate: day, documents: ["M-0001-1"] },
    { id: "second", driver: "José", romaneio: "02", emissionDate: cutoff, documents: ["M-2-1"] },
    { id: "third", driver: "Ana", romaneio: "03", emissionDate: day, documents: ["M-3-1"] },
  ];
  const status = (number, mde, situation, driver = "Jose") => ({
    item_key: number,
    payload: {
      driver, day, romaneios: [number], document: `M-${mde}`, situation,
      savedAt: "2026-02-03T15:00:00Z",
    },
  });
  const result = planArchive(
    { entries: rows, referenceEntries: rows, importInfo: { imported: rows.length } },
    { entries: romaneios },
    [status("01", 1, "delivered"), status("03", 3, "retained", "Ana")],
    cutoff,
  );
  assert.deepEqual(result.archived.entries.map((row) => row.id), ["old", "reentrega"]);
  assert.deepEqual(result.archived.referenceEntries.map((row) => row.id), ["old", "reentrega"]);
  assert.deepEqual(result.archived.romaneios.map((row) => row.id), ["first"]);
  assert.deepEqual(result.archivedStatusKeys, ["01"]);
  assert.equal(result.closing.entries.length, 5);
  assert.equal(result.romaneios.entries.length, 2);
  assert.deepEqual(result.closing.importInfo, { imported: 7 });
  assert.equal(rows.length, 7);

  const oldDayWithPendingTrip = planArchive(
    { entries: rows, referenceEntries: [] },
    { entries: [romaneios[0], { ...romaneios[1], emissionDate: day }] },
    [status("01", 1, "delivered")],
    cutoff,
  );
  assert.equal(oldDayWithPendingTrip.archived.romaneios.length, 0);
  assert.equal(oldDayWithPendingTrip.archivedStatusKeys.length, 0);
});
