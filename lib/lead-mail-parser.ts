// Leest een geplakte lead-mail (website, AutoScout24, Views/Meta, later ook 2dehands en Gocar)
// en haalt er de gegevens uit die in het leadformulier passen.
// Pure functies zonder database of React, zodat de latere automatische mailkoppeling dezelfde code kan gebruiken.

export type LeadMailSource = "views" | "autoscout24" | "website" | "2dehands" | "gocar";

export type ParsedLeadMail = {
  source: LeadMailSource | null;
  sourceLabel: string;
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  city: string;
  interestedBrand: string;
  interestedModel: string;
  // Volledige omschrijving van de wagen zoals in de mail, om te vergelijken met je stock.
  vehicleText: string;
  customerMessage: string;
  internalNotes: string;
  // Dingen waar Jannick even naar moet kijken voor hij opslaat.
  warnings: string[];
};

export const sourceLabels: Record<LeadMailSource, string> = {
  views: "Views",
  autoscout24: "AutoScout24",
  website: "Website",
  "2dehands": "2dehands",
  gocar: "Gocar"
};

// Woorden waarmee een bron in de keuzelijst herkend wordt (zonder hoofdletters, spaties en leestekens).
export const sourceMatchKeys: Record<LeadMailSource, string[]> = {
  views: ["views"],
  autoscout24: ["autoscout"],
  website: ["website", "webformulier", "martensexclusivebe"],
  "2dehands": ["2dehands", "2ememain"],
  gocar: ["gocar"]
};

export function normalizeKey(value: string) {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

const KNOWN_BRANDS = [
  "Mercedes-Benz",
  "Mercedes",
  "Porsche",
  "BMW",
  "Audi",
  "Range Rover",
  "Land Rover",
  "Alfa Romeo",
  "Aston Martin",
  "Rolls-Royce",
  "Mini",
  "Volkswagen",
  "Volvo",
  "Ferrari",
  "Lamborghini",
  "Maserati",
  "Bentley",
  "McLaren",
  "Lexus",
  "Tesla",
  "Cupra",
  "Skoda",
  "Seat",
  "Jaguar",
  "Ford",
  "Toyota",
  "Opel",
  "Peugeot",
  "Renault",
  "Citroën",
  "Fiat",
  "Hyundai",
  "Kia",
  "Mazda",
  "Nissan",
  "Honda",
  "Smart",
  "Lotus",
  "Jeep",
  "Dacia",
  "DS"
].sort((a, b) => b.length - a.length);

const OWN_DOMAINS = ["martens-exclusive.be", "viewsvideomarketing.be", "autoscout24.com", "autoscout24.be"];

export function splitBrandModel(text: string) {
  const clean = text.replace(/\s+/g, " ").trim();

  if (!clean) {
    return { brand: "", model: "" };
  }

  const lower = clean.toLowerCase();

  for (const brand of KNOWN_BRANDS) {
    const b = brand.toLowerCase();

    if (lower === b) {
      return { brand, model: "" };
    }

    if (lower.startsWith(`${b} `)) {
      return { brand, model: clean.slice(brand.length).trim() };
    }
  }

  const [first, ...rest] = clean.split(" ");

  return { brand: first, model: rest.join(" ") };
}

export function normalizePhone(raw: string) {
  const compact = raw.replace(/[^\d+]/g, "");

  if (!compact) {
    return "";
  }

  let digits = compact;

  if (digits.startsWith("00")) {
    digits = `+${digits.slice(2)}`;
  } else if (digits.startsWith("0") && digits.length >= 9) {
    digits = `+32${digits.slice(1)}`;
  }

  return digits;
}

function cleanLines(text: string) {
  return text
    .replace(/\r/g, "")
    .replace(/ /g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim());
}

// Zoekt "Label: waarde" (ook met een tab) en valt terug op de volgende lijn als de waarde daar staat.
function getField(lines: string[], labels: string[]) {
  const pattern = new RegExp(`^(?:${labels.join("|")})\\s*[:\\t]\\s*(.*)$`, "i");

  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(pattern);

    if (!match) {
      continue;
    }

    if (match[1]) {
      return match[1].trim();
    }

    const next = lines.slice(i + 1).find((line) => line.length > 0);

    return next ?? "";
  }

  return "";
}

function detectSource(text: string): LeadMailSource | null {
  const lower = text.toLowerCase();

  if (lower.includes("autoscout24") || lower.includes("koper beantwoorden") || lower.includes("boodschap van de koper")) {
    return "autoscout24";
  }

  if (
    lower.includes("viewsvideomarketing") ||
    lower.includes("views x martens") ||
    lower.includes("via uw advertenties") ||
    lower.includes("tips om uw lead succesvol")
  ) {
    return "views";
  }

  if (lower.includes("2dehands") || lower.includes("2ememain")) {
    return "2dehands";
  }

  if (lower.includes("gocar")) {
    return "gocar";
  }

  if (/voornaam\s*[:\t]/i.test(text) && /(woonplaats|martens-exclusive\.be\/wagens)/i.test(text)) {
    return "website";
  }

  return null;
}

function findEmail(lines: string[]) {
  const labelled = getField(lines, ["e-?mail(?:adres)?", "email address"]);
  const fromLabel = labelled.match(/[^\s<>;,()]+@[^\s<>;,()]+\.[a-z]{2,}/i);

  if (fromLabel) {
    return fromLabel[0].toLowerCase();
  }

  const all = lines.join("\n").match(/[^\s<>;,()]+@[^\s<>;,()]+\.[a-z]{2,}/gi) ?? [];
  const other = all.find((address) => !OWN_DOMAINS.some((domain) => address.toLowerCase().endsWith(domain)));

  return other ? other.toLowerCase() : "";
}

function findPhone(lines: string[]) {
  const labelled = getField(lines, ["telefoon(?:nummer)?", "phone number", "phone", "tel", "gsm", "mobiel"]);

  if (labelled) {
    return normalizePhone(labelled);
  }

  const fallback = lines.join("\n").match(/(?:\+|00)\d[\d ./-]{8,16}\d/);

  return fallback ? normalizePhone(fallback[0]) : "";
}

function titleCaseSlug(slug: string) {
  return slug
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export function parseLeadMail(rawText: string): ParsedLeadMail {
  const text = rawText.trim();
  const lines = cleanLines(text);
  const source = detectSource(text);

  const result: ParsedLeadMail = {
    source,
    sourceLabel: source ? sourceLabels[source] : "",
    firstName: "",
    lastName: "",
    phone: findPhone(lines),
    email: findEmail(lines),
    city: "",
    interestedBrand: "",
    interestedModel: "",
    vehicleText: "",
    customerMessage: "",
    internalNotes: "",
    warnings: []
  };

  if (!text) {
    return result;
  }

  if (source === "website") {
    result.firstName = getField(lines, ["voornaam"]);
    result.lastName = getField(lines, ["naam", "achternaam"]);
    result.city = getField(lines, ["woonplaats", "gemeente", "plaats"]);

    const subject = text.match(/Aanvraag voor wagen\s*[-–]\s*([^\n]+)/i);
    const url = text.match(/https?:\/\/[^\s)>\]]*martens-exclusive\.be\/wagens\/([^\s)>\]/]+)[^\s)>\]]*/i);

    if (subject) {
      result.vehicleText = subject[1].trim();
    } else if (url) {
      result.vehicleText = titleCaseSlug(url[1]);
      result.warnings.push("De wagen is uit de link afgeleid. Kopieer de onderwerpregel mee voor een betere herkenning.");
    }

    if (url) {
      result.internalNotes = `Aanvraag via de website: ${url[0]}`;
    }
  } else if (source === "views") {
    const fullName = getField(lines, ["full name", "volledige naam", "naam"]);
    const parts = fullName.split(" ").filter(Boolean);

    result.firstName = parts[0] ?? "";
    result.lastName = parts.slice(1).join(" ");
    const brandLine = lines.map((line) => line.match(/^in welk merk heeft u interesse\??\s*[:\t]?\s*(.*)$/i)).find(Boolean);

    result.vehicleText = brandLine ? brandLine[1].trim() : "";

    // Alle andere vragen uit het formulier komen als bericht van de klant mee.
    const answers = lines.filter(
      (line) => /\?\s*\S/.test(line) && !/in welk merk/i.test(line) && !/^(enkele tips|tips)/i.test(line)
    );

    result.customerMessage = answers.join("\n");
    result.internalNotes = "Aanvraag via de Views-campagne (Meta).";
  } else if (source === "autoscout24") {
    const fullName = getField(lines, ["naam"]);
    const parts = fullName.split(" ").filter(Boolean);

    // AutoScout24 zet de achternaam eerst ("Laureyns Antoine"): het laatste woord is de voornaam.
    if (parts.length >= 2) {
      result.firstName = parts[parts.length - 1];
      result.lastName = parts.slice(0, -1).join(" ");
      result.warnings.push("Bij AutoScout24 staat de achternaam meestal eerst. Controleer even of voor- en achternaam kloppen.");
    } else {
      result.firstName = fullName;
    }

    const subject = text.match(/Potenti[eë]le koper(?:\s*&\s*Overname)?\s+(.+?)\s+€\s*([\d.,]+)/i);
    const customerNr = text.match(/Klantnr\.?\s*:?\s*(\d+)/i);
    const adNr = text.match(/Advertentienum(?:mer)?\.?\s*:?\s*([\w-]+)/i);

    if (subject) {
      result.vehicleText = subject[1].trim();
    }

    // De boodschap staat tussen de kop "Boodschap van de koper" en het Lead+-blok.
    const start = lines.findIndex((line) => /^boodschap van de koper/i.test(line));

    if (start >= 0) {
      const body: string[] = [];

      for (const line of lines.slice(start + 1)) {
        if (/lead\+|^voertuig zoeken|^zoekgedrag/i.test(line)) {
          break;
        }

        body.push(line);
      }

      result.customerMessage = body.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    }

    const notes = ["AutoScout24"];

    if (customerNr) notes.push(`klantnr ${customerNr[1]}`);
    if (adNr) notes.push(`advertentie ${adNr[1]}`);
    if (subject) notes.push(`€ ${subject[2].replace(/[,.-]+$/, "")}`);

    result.internalNotes = notes.join(" · ");

    const preferred = getField(lines, ["gewenste contactmethode"]);

    if (preferred) {
      result.internalNotes += `\nGewenste contactmethode: ${preferred}`;
    }
  } else {
    // Onbekende bron (of 2dehands/Gocar zolang ik daar geen voorbeeld van heb): enkel algemene velden.
    const first = getField(lines, ["voornaam", "first name"]);
    const last = getField(lines, ["achternaam", "last name"]);
    const full = getField(lines, ["naam", "name", "full name"]);

    if (first || last) {
      result.firstName = first;
      result.lastName = last;
    } else if (full) {
      const parts = full.split(" ").filter(Boolean);

      result.firstName = parts[0] ?? "";
      result.lastName = parts.slice(1).join(" ");
    }

    result.city = getField(lines, ["woonplaats", "gemeente", "plaats", "stad"]);
    result.warnings.push(
      source
        ? `Voor ${sourceLabels[source]} heb ik nog geen voorbeeld gezien. Controleer alle velden.`
        : "De bron van deze mail is niet herkend. Kies de bron zelf en controleer de velden."
    );
  }

  if (result.vehicleText) {
    const { brand, model } = splitBrandModel(result.vehicleText);

    result.interestedBrand = brand;
    result.interestedModel = model;
  }

  if (!result.firstName && !result.lastName) {
    result.warnings.push("Geen naam gevonden.");
  }

  if (!result.phone && !result.email) {
    result.warnings.push("Geen telefoon of e-mail gevonden.");
  }

  return result;
}
