type ArchiveRow = Record<string, unknown>;

export type ClosingArchiveData = {
  entries: ArchiveRow[];
  referenceEntries: ArchiveRow[];
} & Record<string, unknown>;

export type RomaneioArchiveData = {
  entries: ArchiveRow[];
} & Record<string, unknown>;

export type StoredRomaneioStatus = {
  item_key: string;
  payload: ArchiveRow;
};

const isoDay = (value: unknown) => String(value ?? "").match(/^\d{4}-\d{2}-\d{2}(?=$|[T ])/u)?.[0] || "";
const normalize = (value: unknown) => String(value ?? "").normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const documentNumber = (value: unknown) => String(value ?? "").trim()
  .match(/^(?:[MC]\s*-\s*)?0*(\d+)(?:\s*[-/]\s*\d+)?$/i)?.[1] || "";
const cteFromKey = (value: unknown) => {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length === 44 ? documentNumber(digits.slice(25, 34)) : "";
};

const operationalDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" });

export function archiveWindow(now: Date) {
  const today = operationalDay.format(now);
  const [year, month, day] = today.split("-").map(Number);
  const firstDay = new Date(Date.UTC(year, month - 3, 1));
  const lastDay = new Date(Date.UTC(year, month - 2, 0)).getUTCDate();
  firstDay.setUTCDate(Math.min(day, lastDay));
  return { today, cutoff: firstDay.toISOString().slice(0, 10) };
}

function documentReference(value: unknown) {
  const match = String(value ?? "").trim().match(/^([MC])\s*-\s*0*(\d+)(?:\s*-\s*\d+)?$/i);
  return match ? `${match[1].toUpperCase()}-${match[2]}` : "";
}

function tripKey(day: string, driver: unknown, number: unknown) {
  return JSON.stringify([day, normalize(driver), normalize(number)]);
}

function split<T>(rows: T[], isHistorical: (row: T) => boolean) {
  const active: T[] = [];
  const archived: T[] = [];
  for (const row of rows) (isHistorical(row) ? archived : active).push(row);
  return { active, archived };
}

export function planArchive(
  closing: ClosingArchiveData,
  romaneios: RomaneioArchiveData,
  statuses: StoredRomaneioStatus[],
  cutoff: string,
) {
  const routing = planRomaneioArchive(romaneios, statuses, cutoff);
  const entries = split(closing.entries, routing.isOldClosing);
  const references = split(closing.referenceEntries, routing.isOldClosing);
  return {
    closing: { ...closing, entries: entries.active, referenceEntries: references.active },
    romaneios: routing.romaneios,
    archived: {
      entries: entries.archived,
      referenceEntries: references.archived,
      romaneios: routing.archivedRomaneios,
    },
    archivedStatusKeys: routing.archivedStatusKeys,
  };
}

export function planRomaneioArchive(
  romaneios: RomaneioArchiveData,
  statuses: StoredRomaneioStatus[],
  cutoff: string,
) {
  const statusesByTrip = new Map<string, Map<string, StoredRomaneioStatus[]>>();
  for (const status of statuses) {
    const payload = status.payload;
    const reference = documentReference(payload.document) || (
      payload.referenceType === "MD-e" ? documentReference(`M-${payload.referenceNumber}`)
        : payload.referenceType === "CT-e" ? documentReference(`C-${payload.referenceNumber}`) : ""
    );
    if (!reference || !Array.isArray(payload.romaneios)) continue;
    for (const number of payload.romaneios) {
      const key = tripKey(isoDay(payload.day), payload.driver, number);
      const documents = statusesByTrip.get(key) || new Map<string, StoredRomaneioStatus[]>();
      const saved = documents.get(reference) || [];
      saved.push(status);
      documents.set(reference, saved);
      statusesByTrip.set(key, documents);
    }
  }
  const terminal = new Set(["delivered", "back", "return", "not-followed", "vehicle-breakdown"]);
  const isClosedRomaneio = (row: ArchiveRow) => {
    const day = isoDay(row.emissionDate);
    if (!day || day >= cutoff || !Array.isArray(row.documents) || !row.documents.length) return false;
    const confirmations = statusesByTrip.get(tripKey(day, row.driver, row.romaneio));
    return row.documents.every((reference) => {
      const matched = confirmations?.get(documentReference(reference));
      return matched?.length && matched.every(({ payload }) =>
        terminal.has(String(payload.situation)) && Boolean(isoDay(payload.savedAt)) && isoDay(payload.savedAt) < cutoff,
      );
    });
  };
  const driverDayKey = (row: ArchiveRow) => JSON.stringify([isoDay(row.emissionDate), normalize(row.driver)]);
  const activeDriverDays = new Set(romaneios.entries.filter((row) => !isClosedRomaneio(row)).map(driverDayKey));
  const romaneioPartition = split(romaneios.entries, (row) => !activeDriverDays.has(driverDayKey(row)));

  const activeTrips = new Set<string>();
  const activeDocuments = new Set<string>();
  for (const row of romaneioPartition.active) {
    activeTrips.add(tripKey(isoDay(row.emissionDate), row.driver, row.romaneio));
    if (!Array.isArray(row.documents)) continue;
    for (const document of row.documents) {
      const reference = documentReference(document);
      if (reference) activeDocuments.add(reference);
      const invoice = String(document).match(/^NF\s+0*(\d+)(?:\s*[-/]\s*\d+)?$/i)?.[1];
      if (invoice) activeDocuments.add(`NF-${invoice}`);
    }
  }
  const archivedTrips = new Set(romaneioPartition.archived.map((row) =>
    tripKey(isoDay(row.emissionDate), row.driver, row.romaneio),
  ));
  const archivedStatusKeys = statuses.filter(({ payload }) =>
    terminal.has(String(payload.situation)) && Array.isArray(payload.romaneios) && payload.romaneios.length &&
    Boolean(isoDay(payload.savedAt)) && isoDay(payload.savedAt) < cutoff &&
    payload.romaneios.every((number) => {
      const key = tripKey(isoDay(payload.day), payload.driver, number);
      return archivedTrips.has(key) && !activeTrips.has(key);
    }),
  ).map(({ item_key }) => item_key);

  const isOldClosing = (entry: ArchiveRow) => {
    const emission = isoDay(entry.date);
    const delivery = isoDay(entry.deliveryDate);
    if (!emission || emission >= cutoff || delivery >= cutoff) return false;
    const status = normalize(entry.status || entry.sourceStatus);
    if (!["re", "cf", "reentrega", "complemento de frete"].includes(status) &&
      (!delivery || ["lt", "rm"].includes(status))) return false;
    if (entry.partnerId === "maex") return false;
    const observation = String(entry.observation ?? "");
    const linkedCtes = Array.from(observation.matchAll(/\b\d{44}\b|documento\s*:\s*(\d{3,})/gi), (match) =>
      match[1] ? documentNumber(match[1]) : cteFromKey(match[0]),
    );
    return !activeDocuments.has(`M-${documentNumber(entry.mde)}`) &&
      !activeDocuments.has(`C-${documentNumber(entry.cte)}`) &&
      !activeDocuments.has(`C-${cteFromKey(entry.cteKey)}`) &&
      !linkedCtes.some((cte) => activeDocuments.has(`C-${cte}`)) &&
      !activeDocuments.has(`NF-${documentNumber(entry.invoice)}`);
  };
  return {
    romaneios: { ...romaneios, entries: romaneioPartition.active },
    archivedRomaneios: romaneioPartition.archived,
    archivedStatusKeys,
    isOldClosing,
  };
}
