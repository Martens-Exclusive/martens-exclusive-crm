import { prisma } from "@/lib/prisma";

// Bronnen die altijd beschikbaar moeten zijn in de keuzelijst van een lead.
// Ontbreekt er één in de database, dan wordt ze hier automatisch aangemaakt.
const requiredLeadSources = ["Views", "Reeds klant", "Website", "AutoScout24", "2dehands", "Gocar"];

function normalizeName(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export async function ensureLeadSources() {
  try {
    const existingSources = await prisma.leadSource.findMany({ select: { name: true } });
    const existingKeys = existingSources.map((source) => normalizeName(source.name));

    for (const name of requiredLeadSources) {
      // Ook "Autoscout24.be" of "Website Martens" tellen als bestaand: geen dubbele bronnen aanmaken.
      const key = normalizeName(name);

      if (!existingKeys.some((existing) => existing.includes(key))) {
        await prisma.leadSource.create({ data: { name } });
      }
    }
  } catch {
    // Bv. twee pagina's die tegelijk laden: de bron bestaat dan al. Geen reden om de pagina te blokkeren.
  }
}
