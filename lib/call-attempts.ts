// Belpogingen bij leads die je niet aan de lijn krijgt: elke dag opnieuw, tot een maximum.
// "Niet bereikt" plant zelf de volgende poging in. Na de laatste poging gaat de lead naar Verloren.

export const MAX_CALL_ATTEMPTS = 7;

// Weekends overslaan? Zet op false als je ook op zaterdag en zondag belt.
export const SKIP_WEEKENDS = true;

// Statussen waarin "Niet bereikt" getoond wordt: de lead is nog niet aan de lijn gehad.
export const CALL_ATTEMPT_STATUSES = ["NEW", "CONTACT_ATTEMPTED"];

// Uur waarop de volgende poging valt, per pogingnummer. Het moment wisselt (avond, middag, voormiddag),
// want wie overdag niet opneemt, neemt vaak 's avonds of tijdens de middag wel op.
const ATTEMPT_SLOTS: Record<number, [number, number]> = {
  2: [18, 0],
  3: [12, 30],
  4: [10, 0],
  5: [18, 0],
  6: [12, 30],
  7: [10, 0]
};

export function isCallAttemptStatus(status: string): boolean {
  return CALL_ATTEMPT_STATUSES.includes(status);
}

// Is er na deze mislukte poging nog een volgende? Zo niet, dan is de lead uitgeput.
export function hasAttemptsLeft(failedAttempts: number): boolean {
  return failedAttempts < MAX_CALL_ATTEMPTS;
}

// Tijdstip van de volgende poging, als "muurklok" (net als taken). `now` is de Brusselse muurklok.
// Na 1 mislukte poging is de volgende poging nr. 2, enz.
export function getNextAttemptDueAt(failedAttempts: number, now: Date): Date {
  const attemptNumber = Math.min(failedAttempts + 1, MAX_CALL_ATTEMPTS);
  const [hours, minutes] = ATTEMPT_SLOTS[attemptNumber] ?? [10, 0];

  const due = new Date(now.getTime());
  due.setUTCDate(due.getUTCDate() + 1);

  if (SKIP_WEEKENDS) {
    while (due.getUTCDay() === 6 || due.getUTCDay() === 0) {
      due.setUTCDate(due.getUTCDate() + 1);
    }
  }

  due.setUTCHours(hours, minutes, 0, 0);
  return due;
}

// Alle belpoging-taken beginnen hiermee, zodat ze herkend en samen afgesloten kunnen worden.
export const ATTEMPT_TASK_PREFIX = "Terugbellen (poging";

export function getAttemptTaskTitle(attemptNumber: number): string {
  return `${ATTEMPT_TASK_PREFIX} ${attemptNumber} van ${MAX_CALL_ATTEMPTS})`;
}

// Bericht dat je zelf kan kopiëren en via WhatsApp of mail versturen. Er vertrekt niets automatisch.
export function getNotReachedMessage(input: { firstName: string; vehicle?: string | null; sender?: string | null }): string {
  const reference = input.vehicle ? `de ${input.vehicle}` : "uw aanvraag";
  const sender = input.sender?.trim() || "Jannick";

  return `Dag ${input.firstName.trim()}, ik probeerde u net te bereiken i.v.m. ${reference}. Wanneer komt het u het best uit dat ik u bel? Groeten, ${sender} - Martens Exclusive`;
}
