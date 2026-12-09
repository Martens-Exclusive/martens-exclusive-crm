// Telefoonnummers: één schrijfwijze in heel de CRM, "+32 484 42 79 08".
// Zuiver (geen database of React), dus bruikbaar in server actions, de zoekbalk en het mail-inleesveld.

// Zet elke schrijfwijze om naar het Belgische nationale formaat, enkel cijfers:
// "+32 474 32 55 04", "0032474325504", "0474/32.55.04", "474325504" → "0474325504".
// Te korte nummers geven null (niet bruikbaar om te koppelen).
export function normalizePhoneKey(value: string | null | undefined): string | null {
  let digits = (value ?? "").replace(/\D/g, "");
  if (!digits) return null;

  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("32") && digits.length >= 10) digits = `0${digits.slice(2).replace(/^0/, "")}`;
  if (!digits.startsWith("0") && digits.length === 9) digits = `0${digits}`;

  return digits.length >= 9 ? digits : null;
}

// Uniforme weergave met landcode:
//   gsm              +32 484 42 79 08
//   vast, zone 2/3/4/9   +32 2 537 86 48
//   andere vaste lijn    +32 53 12 34 56
// Buitenlandse of onbekende nummers blijven zoals ingegeven (enkel 00 wordt +).
export function formatPhone(value: string | null | undefined): string | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;

  const foreign = /^(\+|00)(?!\s*32)/.test(raw);

  if (foreign) {
    return raw.replace(/^00\s*/, "+");
  }

  const key = normalizePhoneKey(raw);
  if (!key) return raw;

  if (/^04\d{8}$/.test(key)) {
    return `+32 ${key.slice(1, 4)} ${key.slice(4, 6)} ${key.slice(6, 8)} ${key.slice(8)}`;
  }

  if (/^0[2349]\d{7}$/.test(key)) {
    return `+32 ${key.slice(1, 2)} ${key.slice(2, 5)} ${key.slice(5, 7)} ${key.slice(7)}`;
  }

  if (/^0[1-9]\d{7}$/.test(key)) {
    return `+32 ${key.slice(1, 3)} ${key.slice(3, 5)} ${key.slice(5, 7)} ${key.slice(7)}`;
  }

  return raw;
}
