// Eenmalig: zet alle bestaande telefoonnummers om naar dezelfde schrijfwijze, "+32 484 42 79 08".
// Dit raakt leads, klantfiches (phone en phone2) en car storage-contracten.
//
// Gebruik:  node scripts/format-phones.mjs --dry-run   (toont wat er zou veranderen, wijzigt niets)
//           node scripts/format-phones.mjs             (voert de wijziging uit)
//
// Nummers die al in de juiste schrijfwijze staan, of die ik niet als Belgisch nummer herken, blijven ongewijzigd.
// Opnieuw draaien is veilig. De opmaak volgt exact lib/phone.ts (dit script draait buiten Next.js).
import { PrismaClient } from "@prisma/client";

const DRY_RUN = process.argv.includes("--dry-run");
const prisma = new PrismaClient();

function normalizePhoneKey(value) {
  let digits = (value ?? "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("32") && digits.length >= 10) digits = `0${digits.slice(2).replace(/^0/, "")}`;
  if (!digits.startsWith("0") && digits.length === 9) digits = `0${digits}`;
  return digits.length >= 9 ? digits : null;
}

function formatPhone(value) {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  if (/^(\+|00)(?!\s*32)/.test(raw)) return raw.replace(/^00\s*/, "+");
  const key = normalizePhoneKey(raw);
  if (!key) return raw;
  if (/^04\d{8}$/.test(key)) return `+32 ${key.slice(1, 4)} ${key.slice(4, 6)} ${key.slice(6, 8)} ${key.slice(8)}`;
  if (/^0[2349]\d{7}$/.test(key)) return `+32 ${key.slice(1, 2)} ${key.slice(2, 5)} ${key.slice(5, 7)} ${key.slice(7)}`;
  if (/^0[1-9]\d{7}$/.test(key)) return `+32 ${key.slice(1, 3)} ${key.slice(3, 5)} ${key.slice(5, 7)} ${key.slice(7)}`;
  return raw;
}

async function convert(label, rows, fields, update) {
  let changed = 0;
  const unknown = [];

  for (const row of rows) {
    const data = {};

    for (const field of fields) {
      const current = row[field];
      if (!current) continue;

      const next = formatPhone(current);

      if (next && next !== current) data[field] = next;
      if (next && !/^\+/.test(next)) unknown.push(`${label} ${row.id}: "${current}"`);
    }

    if (Object.keys(data).length > 0) {
      changed += 1;
      if (changed <= 5) console.log(`  voorbeeld ${label}: ${fields.map((f) => `"${row[f] ?? ""}"`).join(" / ")} → ${JSON.stringify(data)}`);
      if (!DRY_RUN) await update(row.id, data);
    }
  }

  console.log(`${label}: ${rows.length} bekeken, ${changed} ${DRY_RUN ? "zouden veranderen" : "aangepast"}.`);

  if (unknown.length > 0) {
    console.log(`  Niet herkend (blijven staan, kijk ze zelf na):`);
    unknown.forEach((line) => console.log(`   - ${line}`));
  }
}

async function main() {
  console.log(DRY_RUN ? "Proefrun: er wordt niets gewijzigd.\n" : "Telefoonnummers worden aangepast.\n");

  await convert("Leads", await prisma.lead.findMany({ select: { id: true, phone: true } }), ["phone"], (id, data) =>
    prisma.lead.update({ where: { id }, data })
  );
  await convert(
    "Klanten",
    await prisma.customer.findMany({ select: { id: true, phone: true, phone2: true } }),
    ["phone", "phone2"],
    (id, data) => prisma.customer.update({ where: { id }, data })
  );
  await convert(
    "Storage",
    await prisma.storageContract.findMany({ select: { id: true, phone: true } }),
    ["phone"],
    (id, data) => prisma.storageContract.update({ where: { id }, data })
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
