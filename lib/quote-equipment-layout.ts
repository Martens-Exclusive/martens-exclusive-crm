// Verdeelt de optielijst van een offerte over zoveel bladen als nodig, in twee kolommen per blad.
// Wordt gebruikt door de PDF (pdfkit, exacte tekstmeting) én door het voorbeeld in de editor,
// zodat beide dezelfde regels volgen. Alle hoogtes zijn in dezelfde eenheid (punten of px).

export type EquipmentLayoutEntry = {
  kind: "category" | "item";
  label: string;
  // true = kop die opnieuw bovenaan een volgende kolom of blad staat omdat de categorie doorloopt.
  continued?: boolean;
};

// Eén blad = [linkerkolom, rechterkolom]. De rechterkolom kan leeg zijn op het laatste blad.
export type EquipmentLayoutPage = EquipmentLayoutEntry[][];

export type EquipmentLayoutMetrics = {
  // Beschikbare hoogte van één kolom.
  columnHeight: number;
  // Hoogte van een categoriekop, inclusief de ruimte eronder.
  headingHeight: number;
  // Extra ruimte boven een categorie die niet bovenaan een kolom staat.
  categoryGap: number;
  // Hoogte van één optie, inclusief de ruimte eronder.
  itemHeight: (label: string) => number;
};

// Een kop blijft altijd samen met minstens de eerste twee opties van zijn categorie.
const KEEP_WITH_HEADING = 2;

export function layoutEquipment(
  entries: Array<{ kind: "category" | "item"; label: string }>,
  metrics: EquipmentLayoutMetrics
): EquipmentLayoutPage[] {
  const columns: EquipmentLayoutEntry[][] = [];
  let current: EquipmentLayoutEntry[] = [];
  let used = 0;
  let category: string | null = null;

  function closeColumn() {
    if (current.length > 0) {
      columns.push(current);
    }

    current = [];
    used = 0;
  }

  entries.forEach((entry, index) => {
    if (entry.kind === "category") {
      category = entry.label;

      // Past de kop met zijn eerste opties niet meer onderaan de kolom, dan begint de kolom opnieuw.
      let needed = metrics.headingHeight;

      for (let next = index + 1, seen = 0; next < entries.length && entries[next].kind === "item" && seen < KEEP_WITH_HEADING; next++, seen++) {
        needed += metrics.itemHeight(entries[next].label);
      }

      if (current.length > 0 && used + metrics.categoryGap + needed > metrics.columnHeight) {
        closeColumn();
      }

      used += (current.length > 0 ? metrics.categoryGap : 0) + metrics.headingHeight;
      current.push({ kind: "category", label: entry.label });
      return;
    }

    const height = metrics.itemHeight(entry.label);

    if (current.length > 0 && used + height > metrics.columnHeight) {
      closeColumn();

      // De categorie loopt door in de volgende kolom: de kop komt daar nog eens terug.
      if (category) {
        current.push({ kind: "category", label: category, continued: true });
        used += metrics.headingHeight;
      }
    }

    current.push({ kind: "item", label: entry.label });
    used += height;
  });

  closeColumn();

  const pages: EquipmentLayoutPage[] = [];

  for (let i = 0; i < columns.length; i += 2) {
    pages.push(columns.slice(i, i + 2));
  }

  return pages;
}
