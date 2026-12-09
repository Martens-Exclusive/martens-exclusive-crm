"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import { requireUser } from "@/lib/auth";
import { linkLeadToCustomer } from "@/lib/customers";
import { formatPhone } from "@/lib/phone";
import { leadPriorities, leadStatusLabels, leadStatuses, type LeadStatus } from "@/lib/lead-status";
import {
  hasNeedsAnalysisContent,
  needsAnalysisToData,
  readNeedsAnalysisFromForm
} from "@/lib/needs-analysis";
import { readProfileFromForm } from "@/lib/needs-profile";
import {
  ATTEMPT_TASK_PREFIX,
  MAX_CALL_ATTEMPTS,
  getAttemptTaskTitle,
  getNextAttemptDueAt,
  hasAttemptsLeft,
  isCallAttemptStatus
} from "@/lib/call-attempts";
import { wallClockNow } from "@/lib/lead-tasks";
import { prisma } from "@/lib/prisma";

const optionalText = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((value) => (typeof value === "string" ? value.trim() : ""));

const createLeadSchema = z.object({
  firstName: z.string().trim().min(1, "Voornaam is verplicht."),
  lastName: z.string().trim().min(1, "Achternaam is verplicht."),
  phone: optionalText,
  email: z.string().trim().email("Ongeldig e-mailadres.").or(z.literal("")),
  street: optionalText,
  houseNumber: optionalText,
  postalCode: optionalText,
  city: optionalText,
  country: optionalText,
  sourceId: z.string().trim().min(1, "Bron is verplicht."),
  assignedUserId: z.string().trim().min(1, "Verkoper is verplicht."),
  primaryVehicleId: optionalText,
  interestedBrand: optionalText,
  interestedModel: optionalText,
  status: z.enum(leadStatuses).default("NEW"),
  priority: z.enum(leadPriorities).default("NORMAL"),
  // De eerste stap is optioneel: zonder titel en datum wordt er geen taak aangemaakt.
  taskTitle: optionalText.refine((value) => value.length <= 200, "De titel is te lang."),
  nextFollowUpAt: optionalText,
  financeInterest: z
    .union([z.literal("on"), z.null(), z.undefined()])
    .transform((value) => value === "on"),
  tradeInInterest: z
    .union([z.literal("on"), z.null(), z.undefined()])
    .transform((value) => value === "on"),
  storageInterest: z
    .union([z.literal("on"), z.null(), z.undefined()])
    .transform((value) => value === "on"),
  customerMessage: optionalText,
  internalNotes: optionalText
});

const updateLeadSchema = z
  .object({
    leadId: z.string().trim().min(1),
    status: z.enum(leadStatuses),
    internalNotes: optionalText,
    nextFollowUpAt: optionalText,
    lostNotes: optionalText
  })
  .refine((data) => data.status !== "LOST" || data.lostNotes.length > 0, {
    message: "Geef een reden op waarom deze lead verloren is.",
    path: ["lostNotes"]
  });

const updateLeadDetailsSchema = z.object({
  leadId: z.string().trim().min(1),
  firstName: z.string().trim().min(1, "Voornaam is verplicht."),
  lastName: z.string().trim().min(1, "Achternaam is verplicht."),
  companyName: optionalText,
  vatNumber: optionalText,
  phone: optionalText,
  email: z.string().trim().email("Ongeldig e-mailadres.").or(z.literal("")),
  street: optionalText,
  houseNumber: optionalText,
  postalCode: optionalText,
  city: optionalText,
  country: optionalText
});

// Vanuit deze fases schuift een lead vanzelf naar "Afspraak ingepland" zodra je een afspraak plant.
const AUTO_APPOINTMENT_FROM_STATUSES: string[] = ["NEW", "CONTACT_ATTEMPTED", "CONTACTED", "QUALIFIED", "NURTURE"];

const createAppointmentSchema = z.object({
  leadId: z.string().trim().min(1),
  type: z.enum(["SHOWROOM_VISIT", "TEST_DRIVE", "PHONE_CALL", "DELIVERY"]),
  scheduledAt: z.string().trim().min(1, "Datum en tijd zijn verplicht."),
  vehicleId: optionalText,
  notes: optionalText
});

const updateAppointmentSchema = z.object({
  appointmentId: z.string().trim().min(1),
  type: z.enum(["SHOWROOM_VISIT", "TEST_DRIVE", "PHONE_CALL", "DELIVERY"]),
  scheduledAt: z.string().trim().min(1, "Datum en tijd zijn verplicht."),
  vehicleId: optionalText,
  notes: optionalText
});

const createTaskSchema = z.object({
  leadId: z.string().trim().min(1),
  title: z.string().trim().min(1, "Titel is verplicht."),
  dueAt: z.string().trim().min(1, "Vervaldatum is verplicht."),
  notes: optionalText,
  assignedUserId: z.string().trim().min(1, "Verkoper is verplicht.")
});

const updateTaskSchema = z.object({
  taskId: z.string().trim().min(1),
  title: z.string().trim().min(1, "Titel is verplicht.").max(200, "De titel is te lang."),
  dueAt: z.string().trim().min(1, "Vervaldatum is verplicht."),
  notes: optionalText,
  assignedUserId: z.string().trim().min(1, "Verkoper is verplicht.")
});

const createActivitySchema = z.object({
  leadId: z.string().trim().min(1),
  occurredAt: z.string().trim().min(1, "Datum en uur zijn verplicht."),
  type: z.enum([
    "PHONE_CALL",
    "EMAIL",
    "SMS",
    "WHATSAPP",
    "SHOWROOM_VISIT",
    "INTERNAL_NOTE"
  ]),
  details: z.string().trim().min(1, "Interne notitie is verplicht.")
});

const updateLeadInfoSchema = z.object({
  leadId: z.string().trim().min(1),
  sourceId: z.string().trim().min(1, "Bron is verplicht."),
  assignedUserId: optionalText,
  priority: z.enum(leadPriorities),
  nextFollowUpAt: optionalText,
  lastContactedAt: optionalText
});

const assignVehicleSchema = z.object({
  leadId: z.string().trim().min(1),
  vehicleId: optionalText
});

export type CreateLeadState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
};

export type UpdateLeadState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  success?: boolean;
};

export type UpdateLeadDetailsState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  success?: boolean;
};

export type UpdateLeadInfoState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  success?: boolean;
};

export type UpdateLeadInterestState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  success?: boolean;
};

export type UpdateNeedsAnalysisState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  success?: boolean;
};

export type UpdateAppointmentState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  success?: boolean;
};

export type UpdateTaskState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  success?: boolean;
};

export type CreateAppointmentState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  success?: boolean;
};

export type CreateTaskState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  success?: boolean;
};

export type DeleteLeadState = {
  message?: string;
  success?: boolean;
};

export type CreateActivityState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  success?: boolean;
};

export type AssignVehicleState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  success?: boolean;
};

export async function createLead(_: CreateLeadState, formData: FormData) {
  const currentUser = await requireUser();

  const parsedLead = createLeadSchema.safeParse({
    firstName: formData.get("firstName"),
    lastName: formData.get("lastName"),
    phone: formData.get("phone"),
    email: formData.get("email"),
    street: formData.get("street"),
    houseNumber: formData.get("houseNumber"),
    postalCode: formData.get("postalCode"),
    city: formData.get("city"),
    country: formData.get("country"),
    sourceId: formData.get("sourceId"),
    assignedUserId: formData.get("assignedUserId"),
    primaryVehicleId: formData.get("primaryVehicleId"),
    interestedBrand: formData.get("interestedBrand"),
    interestedModel: formData.get("interestedModel"),
    status: formData.get("status"),
    priority: formData.get("priority"),
    taskTitle: formData.get("taskTitle"),
    nextFollowUpAt: formData.get("nextFollowUpAt"),
    financeInterest: formData.get("financeInterest"),
    tradeInInterest: formData.get("tradeInInterest"),
    storageInterest: formData.get("storageInterest"),
    customerMessage: formData.get("customerMessage"),
    internalNotes: formData.get("internalNotes")
  });

  if (!parsedLead.success) {
    return {
      errors: parsedLead.error.flatten().fieldErrors,
      message: "Controleer de ingevulde gegevens."
    };
  }

  if (!parsedLead.data.phone && !parsedLead.data.email) {
    return {
      errors: {
        phone: ["Telefoon of e-mailadres is verplicht."],
        email: ["Telefoon of e-mailadres is verplicht."]
      },
      message: "Een lead heeft minstens één contactmethode nodig."
    };
  }

  const taskTitle = parsedLead.data.taskTitle;
  const hasFollowUpDate = parsedLead.data.nextFollowUpAt.length > 0;

  if (taskTitle && !hasFollowUpDate) {
    return {
      errors: {
        nextFollowUpAt: ["Kies wanneer de eerste stap moet gebeuren, of laat de titel leeg."]
      },
      message: "Controleer de ingevulde gegevens."
    };
  }

  const nextFollowUpAt = hasFollowUpDate ? new Date(parsedLead.data.nextFollowUpAt) : null;

  if (nextFollowUpAt && Number.isNaN(nextFollowUpAt.getTime())) {
    return {
      errors: {
        nextFollowUpAt: ["Ongeldige datum."]
      },
      message: "Controleer de ingevulde gegevens."
    };
  }

  // Optionele behoefteanalyse uit hetzelfde formulier: enkel opslaan als er iets ingevuld is.
  const needsAnalysis = readNeedsAnalysisFromForm(formData);

  // Lead en klantenbestand in één transactie: de lead wordt meteen aan een bestaande klant
  // gekoppeld (op e-mail of telefoon) of er wordt een nieuwe klant aangemaakt.
  const lead = await prisma.$transaction(async (tx) => {
    const created = await tx.lead.create({
      data: {
        firstName: parsedLead.data.firstName,
        lastName: parsedLead.data.lastName,
        phone: formatPhone(parsedLead.data.phone) || null,
        email: parsedLead.data.email || null,
        street: parsedLead.data.street || null,
        houseNumber: parsedLead.data.houseNumber || null,
        postalCode: parsedLead.data.postalCode || null,
        city: parsedLead.data.city || null,
        country: parsedLead.data.country || "België",
        sourceId: parsedLead.data.sourceId,
        assignedUserId: parsedLead.data.assignedUserId,
        primaryVehicleId: parsedLead.data.primaryVehicleId || null,
        interestedBrand: parsedLead.data.interestedBrand || null,
        interestedModel: parsedLead.data.interestedModel || null,
        status: parsedLead.data.status,
        priority: parsedLead.data.priority,
        nextFollowUpAt,
        financeInterest: parsedLead.data.financeInterest,
        tradeInInterest: parsedLead.data.tradeInInterest,
        storageInterest: parsedLead.data.storageInterest,
        customerMessage: parsedLead.data.customerMessage || null,
        internalNotes: parsedLead.data.internalNotes || null,
        ...(hasNeedsAnalysisContent(needsAnalysis)
          ? { needsAnalysis: { create: needsAnalysisToData(needsAnalysis) } }
          : {}),
        // De eerste stap is optioneel. Is ze ingevuld, dan wordt ze meteen een taak en volgt de opvolgdatum van de lead die taak.
        ...(nextFollowUpAt
          ? {
              tasks: {
                create: {
                  assignedUserId: parsedLead.data.assignedUserId,
                  createdByUserId: currentUser.id,
                  taskType: "FOLLOW_UP",
                  title: taskTitle || "Opvolgen",
                  dueAt: nextFollowUpAt,
                  status: "OPEN"
                }
              }
            }
          : {}),
        activities: {
          create: {
            userId: currentUser.id,
            type: "LEAD_CREATED",
            summary: "Lead aangemaakt",
            details: "Nieuwe lead ingevoerd in het systeem.",
            occurredAt: new Date()
          }
        },
        statusHistory: {
          create: {
            toStatus: parsedLead.data.status,
            changedByUserId: currentUser.id
          }
        },
        assignmentHistory: {
          create: {
            toUserId: parsedLead.data.assignedUserId,
            changedByUserId: currentUser.id
          }
        }
      },
      select: {
        id: true
      }
    });

    await linkLeadToCustomer(tx, created.id);
    return created;
  }, { maxWait: 10_000, timeout: 15_000 });

  revalidatePath("/dashboard");
  revalidatePath("/leads");
  revalidatePath("/customers");
  redirect(`/leads/${lead.id}`);
}

export async function updateLead(_: UpdateLeadState, formData: FormData) {
  const currentUser = await requireUser();

  const parsedLead = updateLeadSchema.safeParse({
    leadId: formData.get("leadId"),
    status: formData.get("status"),
    internalNotes: formData.get("internalNotes"),
    nextFollowUpAt: formData.get("nextFollowUpAt"),
    lostNotes: formData.get("lostNotes")
  });

  if (!parsedLead.success) {
    return {
      errors: parsedLead.error.flatten().fieldErrors,
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  let nextFollowUpAt: Date | null = null;

  if (parsedLead.data.nextFollowUpAt) {
    nextFollowUpAt = new Date(parsedLead.data.nextFollowUpAt);

    if (Number.isNaN(nextFollowUpAt.getTime())) {
      return {
        errors: {
          nextFollowUpAt: ["Ongeldige datum."]
        },
        message: "Controleer de ingevulde gegevens.",
        success: false
      };
    }
  }

  const existingLead = await prisma.lead.findUnique({
    where: { id: parsedLead.data.leadId },
    select: {
      id: true,
      status: true,
      internalNotes: true,
      nextFollowUpAt: true,
      lostNotes: true
    }
  });

  if (!existingLead) {
    return {
      message: "Lead niet gevonden.",
      success: false
    };
  }

  const nextInternalNotes = parsedLead.data.internalNotes || null;

  const activitiesToCreate: Array<{
    type: string;
    summary: string;
    details?: string;
    occurredAt: Date;
    userId: string;
  }> = [];

  const nextLostNotes =
    parsedLead.data.status === "LOST" ? parsedLead.data.lostNotes || null : null;

  if (existingLead.status !== parsedLead.data.status) {
    activitiesToCreate.push({
      type: "STATUS_CHANGE",
      summary: "Status gewijzigd",
      details:
        parsedLead.data.status === "LOST"
          ? `Status gewijzigd naar LOST. Reden: ${nextLostNotes}`
          : `Status gewijzigd naar ${parsedLead.data.status}.`,
      occurredAt: new Date(),
      userId: currentUser.id
    });
  } else if (
    parsedLead.data.status === "LOST" &&
    (existingLead.lostNotes || null) !== nextLostNotes
  ) {
    activitiesToCreate.push({
      type: "NOTE",
      summary: "Reden verloren bijgewerkt",
      details: `Reden: ${nextLostNotes}`,
      occurredAt: new Date(),
      userId: currentUser.id
    });
  }

  if ((existingLead.internalNotes || null) !== nextInternalNotes) {
    activitiesToCreate.push({
      type: "NOTE",
      summary: "Interne notities bijgewerkt",
      details: nextInternalNotes || "Interne notities werden leeggemaakt.",
      occurredAt: new Date(),
      userId: currentUser.id
    });
  }

  const existingFollowUpTime = existingLead.nextFollowUpAt
    ? existingLead.nextFollowUpAt.getTime()
    : null;
  const nextFollowUpTime = nextFollowUpAt ? nextFollowUpAt.getTime() : null;

  if (existingFollowUpTime !== nextFollowUpTime) {
    activitiesToCreate.push({
      type: "NOTE",
      summary: nextFollowUpAt ? "Opvolging aangepast" : "Opvolging voltooid",
      details: nextFollowUpAt
        ? `Nieuwe opvolgdatum: ${nextFollowUpAt.toLocaleString("nl-BE")}.`
        : "Opvolging werd afgerond. Er staat geen nieuwe opvolgdatum ingepland.",
      occurredAt: new Date(),
      userId: currentUser.id
    });
  }

  await prisma.lead.update({
    where: { id: existingLead.id },
    data: {
      status: parsedLead.data.status,
      callAttempts: isCallAttemptStatus(parsedLead.data.status) ? undefined : 0,
      internalNotes: nextInternalNotes,
      nextFollowUpAt,
      lostNotes: nextLostNotes,
      lostAt:
        parsedLead.data.status === "LOST"
          ? existingLead.status === "LOST"
            ? undefined
            : new Date()
          : null,
      lastContactedAt:
        existingFollowUpTime !== nextFollowUpTime ? new Date() : undefined,
      statusHistory:
        existingLead.status !== parsedLead.data.status
          ? {
              create: {
                fromStatus: existingLead.status,
                toStatus: parsedLead.data.status,
                changedByUserId: currentUser.id
              }
            }
          : undefined,
      activities:
        activitiesToCreate.length > 0
          ? {
              create: activitiesToCreate
            }
          : undefined
    }
  });

  // Gewonnen? Dan wordt de gekoppelde prospect automatisch "Klant" in het klantenbestand.
  if (existingLead.status !== parsedLead.data.status) {
    await linkLeadToCustomer(prisma, existingLead.id);
    revalidatePath("/customers");
  }

  // Aan de lijn geweest: de openstaande belpoging-taken zijn overbodig. De opvolgdatum van de lead
  // herberekenen we enkel als je ze niet zelf in dit formulier aangepast hebt.
  if (
    existingLead.status !== parsedLead.data.status &&
    !isCallAttemptStatus(parsedLead.data.status) &&
    (await closeCallAttemptTasks(existingLead.id)) > 0 &&
    existingFollowUpTime === nextFollowUpTime
  ) {
    await syncLeadFollowUp(existingLead.id);
  }

  revalidatePath("/leads");
  revalidatePath("/tasks");
  revalidatePath(`/leads/${existingLead.id}`);

  return {
    message: "Lead bijgewerkt.",
    success: true
  };
}

// Lead naar een andere fase van de pipeline verplaatsen (slepen of menu op het bord).
// Gewonnen en verloren lopen via de leadfiche, omdat daar een reden/afronding bij hoort.
export async function moveLeadStatus(
  leadId: string,
  status: string
): Promise<{ success: boolean; message?: string }> {
  const currentUser = await requireUser();

  const openStatuses: readonly string[] = leadStatuses.filter(
    (value) => value !== "WON" && value !== "LOST"
  );

  if (!openStatuses.includes(status)) {
    return { success: false, message: "Ongeldige fase." };
  }

  const lead = await prisma.lead.findUnique({
    where: { id: leadId },
    select: { id: true, status: true }
  });

  if (!lead) {
    return { success: false, message: "Lead niet gevonden." };
  }

  if (lead.status === "WON" || lead.status === "LOST") {
    return { success: false, message: "Gewonnen of verloren leads verplaats je via de leadfiche." };
  }

  if (lead.status === status) {
    return { success: true };
  }

  const nextLabel = leadStatusLabels[status as LeadStatus];

  await prisma.lead.update({
    where: { id: lead.id },
    data: {
      status,
      // Staat de lead voorbij "contact geprobeerd", dan is hij aan de lijn geweest: de teller begint opnieuw.
      callAttempts: isCallAttemptStatus(status) ? undefined : 0,
      statusHistory: {
        create: {
          fromStatus: lead.status,
          toStatus: status,
          changedByUserId: currentUser.id
        }
      },
      activities: {
        create: {
          type: "STATUS_CHANGE",
          summary: "Status gewijzigd",
          details: `Status gewijzigd naar ${nextLabel}.`,
          occurredAt: new Date(),
          userId: currentUser.id
        }
      }
    }
  });

  if (!isCallAttemptStatus(status) && (await closeCallAttemptTasks(lead.id)) > 0) {
    await syncLeadFollowUp(lead.id);
  }

  revalidatePath("/leads");
  revalidatePath("/leads/pipeline");
  revalidatePath(`/leads/${lead.id}`);
  revalidatePath("/dashboard");
  revalidatePath("/tasks");

  return { success: true };
}

export async function updateLeadDetails(
  _: UpdateLeadDetailsState,
  formData: FormData
) {
  const currentUser = await requireUser();

  const parsed = updateLeadDetailsSchema.safeParse({
    leadId: formData.get("leadId"),
    firstName: formData.get("firstName"),
    lastName: formData.get("lastName"),
    companyName: formData.get("companyName"),
    vatNumber: formData.get("vatNumber"),
    phone: formData.get("phone"),
    email: formData.get("email"),
    street: formData.get("street"),
    houseNumber: formData.get("houseNumber"),
    postalCode: formData.get("postalCode"),
    city: formData.get("city"),
    country: formData.get("country")
  });

  if (!parsed.success) {
    return {
      errors: parsed.error.flatten().fieldErrors,
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  if (!parsed.data.phone && !parsed.data.email) {
    return {
      errors: {
        phone: ["Telefoon of e-mailadres is verplicht."],
        email: ["Telefoon of e-mailadres is verplicht."]
      },
      message: "Een lead heeft minstens één contactmethode nodig.",
      success: false
    };
  }

  const existingLead = await prisma.lead.findUnique({
    where: { id: parsed.data.leadId },
    select: { id: true }
  });

  if (!existingLead) {
    return {
      message: "Lead niet gevonden.",
      success: false
    };
  }

  await prisma.lead.update({
    where: { id: existingLead.id },
    data: {
      firstName: parsed.data.firstName,
      lastName: parsed.data.lastName,
      companyName: parsed.data.companyName || null,
      vatNumber: parsed.data.vatNumber || null,
      phone: formatPhone(parsed.data.phone) || null,
      email: parsed.data.email || null,
      street: parsed.data.street || null,
      houseNumber: parsed.data.houseNumber || null,
      postalCode: parsed.data.postalCode || null,
      city: parsed.data.city || null,
      country: parsed.data.country || "België",
      activities: {
        create: {
          userId: currentUser.id,
          type: "NOTE",
          summary: "Klantgegevens bijgewerkt",
          details:
            "Persoonlijke gegevens van de klant werden aangepast of aangevuld.",
          occurredAt: new Date()
        }
      }
    }
  });

  // Nieuwe of aangevulde gegevens vullen ook de lege velden van de klantfiche aan.
  await linkLeadToCustomer(prisma, existingLead.id);

  revalidatePath("/leads");
  revalidatePath("/customers");
  revalidatePath(`/leads/${existingLead.id}`);

  return {
    message: "Klantgegevens opgeslagen.",
    success: true
  };
}

const updateLeadInterestSchema = z.object({
  leadId: z.string().trim().min(1),
  interestedBrand: optionalText,
  interestedModel: optionalText,
  financeInterest: z
    .union([z.literal("on"), z.null(), z.undefined()])
    .transform((value) => value === "on"),
  tradeInInterest: z
    .union([z.literal("on"), z.null(), z.undefined()])
    .transform((value) => value === "on"),
  storageInterest: z
    .union([z.literal("on"), z.null(), z.undefined()])
    .transform((value) => value === "on")
});

export async function updateLeadInterest(
  _: UpdateLeadInterestState,
  formData: FormData
) {
  const currentUser = await requireUser();

  const parsed = updateLeadInterestSchema.safeParse({
    leadId: formData.get("leadId"),
    interestedBrand: formData.get("interestedBrand"),
    interestedModel: formData.get("interestedModel"),
    financeInterest: formData.get("financeInterest"),
    tradeInInterest: formData.get("tradeInInterest"),
    storageInterest: formData.get("storageInterest")
  });

  if (!parsed.success) {
    return {
      errors: parsed.error.flatten().fieldErrors,
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  const existingLead = await prisma.lead.findUnique({
    where: { id: parsed.data.leadId },
    select: { id: true }
  });

  if (!existingLead) {
    return {
      message: "Lead niet gevonden.",
      success: false
    };
  }

  await prisma.lead.update({
    where: { id: existingLead.id },
    data: {
      interestedBrand: parsed.data.interestedBrand || null,
      interestedModel: parsed.data.interestedModel || null,
      financeInterest: parsed.data.financeInterest,
      tradeInInterest: parsed.data.tradeInInterest,
      storageInterest: parsed.data.storageInterest,
      activities: {
        create: {
          userId: currentUser.id,
          type: "NOTE",
          summary: "Interesse bijgewerkt",
          details: "Interesse van de klant werd aangepast of aangevuld.",
          occurredAt: new Date()
        }
      }
    }
  });

  revalidatePath("/leads");
  revalidatePath(`/leads/${existingLead.id}`);

  return {
    message: "Interesse opgeslagen.",
    success: true
  };
}

function parseOptionalDate(value: string): Date | null | "invalid" {
  if (!value) return null;

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? "invalid" : date;
}

// Bron, verkoper, prioriteit, volgende opvolging en laatste contact van een lead aanpassen.
export async function updateLeadInfo(_: UpdateLeadInfoState, formData: FormData) {
  const currentUser = await requireUser();

  const parsed = updateLeadInfoSchema.safeParse({
    leadId: formData.get("leadId"),
    sourceId: formData.get("sourceId"),
    assignedUserId: formData.get("assignedUserId"),
    priority: formData.get("priority"),
    nextFollowUpAt: formData.get("nextFollowUpAt"),
    lastContactedAt: formData.get("lastContactedAt")
  });

  if (!parsed.success) {
    return {
      errors: parsed.error.flatten().fieldErrors,
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  const nextFollowUpAt = parseOptionalDate(parsed.data.nextFollowUpAt);
  const lastContactedAt = parseOptionalDate(parsed.data.lastContactedAt);

  if (nextFollowUpAt === "invalid" || lastContactedAt === "invalid") {
    return {
      errors: {
        ...(nextFollowUpAt === "invalid" ? { nextFollowUpAt: ["Ongeldige datum."] } : {}),
        ...(lastContactedAt === "invalid" ? { lastContactedAt: ["Ongeldige datum."] } : {})
      },
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  const existingLead = await prisma.lead.findUnique({
    where: { id: parsed.data.leadId },
    select: {
      id: true,
      sourceId: true,
      assignedUserId: true,
      priority: true,
      nextFollowUpAt: true,
      lastContactedAt: true,
      source: { select: { name: true } },
      assignedUser: { select: { firstName: true, lastName: true } }
    }
  });

  if (!existingLead) {
    return {
      message: "Lead niet gevonden.",
      success: false
    };
  }

  const [source, assignedUser] = await Promise.all([
    prisma.leadSource.findUnique({
      where: { id: parsed.data.sourceId },
      select: { id: true, name: true }
    }),
    parsed.data.assignedUserId
      ? prisma.user.findUnique({
          where: { id: parsed.data.assignedUserId },
          select: { id: true, firstName: true, lastName: true }
        })
      : Promise.resolve(null)
  ]);

  if (!source) {
    return {
      errors: { sourceId: ["Deze bron bestaat niet."] },
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  if (parsed.data.assignedUserId && !assignedUser) {
    return {
      errors: { assignedUserId: ["Deze verkoper bestaat niet."] },
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  const nextAssignedUserId = assignedUser?.id ?? null;
  const changes: string[] = [];

  if (existingLead.sourceId !== source.id) {
    changes.push(`Bron: ${existingLead.source.name} → ${source.name}`);
  }

  if ((existingLead.assignedUserId ?? null) !== nextAssignedUserId) {
    const from = existingLead.assignedUser
      ? `${existingLead.assignedUser.firstName} ${existingLead.assignedUser.lastName}`
      : "niet toegewezen";
    const to = assignedUser
      ? `${assignedUser.firstName} ${assignedUser.lastName}`
      : "niet toegewezen";
    changes.push(`Verkoper: ${from} → ${to}`);
  }

  if (existingLead.priority !== parsed.data.priority) {
    changes.push(`Prioriteit: ${existingLead.priority} → ${parsed.data.priority}`);
  }

  const time = (value: Date | null) => (value ? value.getTime() : null);

  if (time(existingLead.nextFollowUpAt) !== time(nextFollowUpAt)) {
    changes.push(
      nextFollowUpAt
        ? `Volgende opvolging: ${nextFollowUpAt.toLocaleString("nl-BE")}`
        : "Volgende opvolging gewist"
    );
  }

  if (time(existingLead.lastContactedAt) !== time(lastContactedAt)) {
    changes.push(
      lastContactedAt
        ? `Laatste contact: ${lastContactedAt.toLocaleString("nl-BE")}`
        : "Laatste contact gewist"
    );
  }

  await prisma.lead.update({
    where: { id: existingLead.id },
    data: {
      sourceId: source.id,
      assignedUserId: nextAssignedUserId,
      priority: parsed.data.priority,
      nextFollowUpAt,
      lastContactedAt,
      assignmentHistory:
        (existingLead.assignedUserId ?? null) !== nextAssignedUserId
          ? {
              create: {
                fromUserId: existingLead.assignedUserId,
                toUserId: nextAssignedUserId,
                changedByUserId: currentUser.id
              }
            }
          : undefined,
      activities:
        changes.length > 0
          ? {
              create: {
                userId: currentUser.id,
                type: "NOTE",
                summary: "Leadinformatie aangepast",
                details: changes.join("\n"),
                occurredAt: new Date()
              }
            }
          : undefined
    }
  });

  revalidatePath("/leads");
  revalidatePath("/dashboard");
  revalidatePath(`/leads/${existingLead.id}`);

  return {
    message: "Leadinformatie opgeslagen.",
    success: true
  };
}

const updateNeedsAnalysisSchema = z.object({
  leadId: z.string().trim().min(1)
});

export async function updateNeedsAnalysis(
  _: UpdateNeedsAnalysisState,
  formData: FormData
) {
  const currentUser = await requireUser();

  const parsed = updateNeedsAnalysisSchema.safeParse({
    leadId: formData.get("leadId")
  });

  if (!parsed.success) {
    return {
      errors: parsed.error.flatten().fieldErrors,
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  const existingLead = await prisma.lead.findUnique({
    where: { id: parsed.data.leadId },
    select: { id: true, interestedBrand: true, interestedModel: true }
  });

  if (!existingLead) {
    return {
      message: "Lead niet gevonden.",
      success: false
    };
  }

  const profile = readProfileFromForm(formData);

  const data = {
    ...needsAnalysisToData(readNeedsAnalysisFromForm(formData)),
    profile: profile as unknown as Prisma.InputJsonValue
  };

  // Heeft de lead nog geen merk of model, dan wordt de eerste keuze uit de analyse de interesse van de lead.
  // Zo zie je in de pipeline en de leadlijst meteen waar de klant naar zoekt.
  const firstCandidate = profile.candidates.find((candidate) => candidate.brand || candidate.model);
  const interestUpdate =
    firstCandidate && !existingLead.interestedBrand && !existingLead.interestedModel
      ? {
          interestedBrand: firstCandidate.brand || null,
          interestedModel: [firstCandidate.model, firstCandidate.variant].filter(Boolean).join(" ") || null
        }
      : {};

  await prisma.lead.update({
    where: { id: existingLead.id },
    data: {
      ...interestUpdate,
      needsAnalysis: {
        upsert: {
          create: data,
          update: data
        }
      },
      // Bij automatisch bewaren (tijdens het gesprek) komt er geen regel in de activiteiten.
      ...(formData.get("autosave") === "1"
        ? {}
        : {
            activities: {
              create: {
                userId: currentUser.id,
                type: "NOTE",
                summary: "Behoefteanalyse bijgewerkt",
                details: "De behoefteanalyse van de klant werd ingevuld of aangepast.",
                occurredAt: new Date()
              }
            }
          })
    }
  });

  revalidatePath(`/leads/${existingLead.id}`);
  revalidatePath("/leads");
  revalidatePath("/leads/pipeline");

  return {
    message: "Behoefteanalyse opgeslagen.",
    success: true
  };
}

export async function createAppointment(
  _: CreateAppointmentState,
  formData: FormData
) {
  const currentUser = await requireUser();

  const parsedAppointment = createAppointmentSchema.safeParse({
    leadId: formData.get("leadId"),
    type: formData.get("type"),
    scheduledAt: formData.get("scheduledAt"),
    vehicleId: formData.get("vehicleId"),
    notes: formData.get("notes")
  });

  if (!parsedAppointment.success) {
    return {
      errors: parsedAppointment.error.flatten().fieldErrors,
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  const existingLead = await prisma.lead.findUnique({
    where: { id: parsedAppointment.data.leadId },
    select: {
      id: true,
      assignedUserId: true,
      status: true
    }
  });

  if (!existingLead) {
    return {
      message: "Lead niet gevonden.",
      success: false
    };
  }

  if (!existingLead.assignedUserId) {
    return {
      message: "Deze lead heeft geen verkoper.",
      success: false
    };
  }

  const scheduledAt = new Date(parsedAppointment.data.scheduledAt);

  if (Number.isNaN(scheduledAt.getTime())) {
    return {
      errors: {
        scheduledAt: ["Datum en tijd zijn verplicht."]
      },
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  let vehicleId: string | null = null;

  if (parsedAppointment.data.vehicleId) {
    const vehicle = await prisma.vehicle.findUnique({
      where: { id: parsedAppointment.data.vehicleId },
      select: { id: true }
    });

    if (!vehicle) {
      return {
        message: "Deze wagen bestaat niet meer.",
        success: false
      };
    }

    vehicleId = vehicle.id;
  }

  await prisma.appointment.create({
    data: {
      leadId: existingLead.id,
      assignedUserId: existingLead.assignedUserId,
      type: parsedAppointment.data.type,
      scheduledAt,
      vehicleId,
      notes: parsedAppointment.data.notes || null
    }
  });

  // Een afspraak plannen zet de lead automatisch in de fase "Afspraak ingepland", maar enkel vanuit
  // een vroege fase. Zit de lead al verder (showroom bezocht, offerte, ...), dan blijft die fase staan.
  if (AUTO_APPOINTMENT_FROM_STATUSES.includes(existingLead.status)) {
    await prisma.lead.update({
      where: { id: existingLead.id },
      data: {
        status: "APPOINTMENT_SCHEDULED",
        callAttempts: 0,
        statusHistory: {
          create: {
            fromStatus: existingLead.status,
            toStatus: "APPOINTMENT_SCHEDULED",
            changedByUserId: currentUser.id
          }
        }
      }
    });
  }

  // Er is een afspraak: de belpoging-taken zijn overbodig.
  if ((await closeCallAttemptTasks(existingLead.id)) > 0) {
    await syncLeadFollowUp(existingLead.id);
  }

  await prisma.activity.create({
    data: {
      leadId: existingLead.id,
      userId: currentUser.id,
      type: "APPOINTMENT_BOOKED",
      summary: "Afspraak ingepland",
      details:
        parsedAppointment.data.notes ||
        `Nieuwe afspraak van type ${parsedAppointment.data.type}.`,
      occurredAt: new Date()
    }
  });

  revalidatePath(`/leads/${existingLead.id}`);
  revalidatePath("/appointments");
  revalidatePath("/leads");
  revalidatePath("/leads/pipeline");
  revalidatePath("/dashboard");
  revalidatePath("/tasks");

  return {
    message: "Afspraak opgeslagen.",
    success: true
  };
}

// Type, datum/uur, wagen en notities van een bestaande afspraak aanpassen.
export async function updateAppointment(_: UpdateAppointmentState, formData: FormData) {
  const currentUser = await requireUser();

  const parsed = updateAppointmentSchema.safeParse({
    appointmentId: formData.get("appointmentId"),
    type: formData.get("type"),
    scheduledAt: formData.get("scheduledAt"),
    vehicleId: formData.get("vehicleId"),
    notes: formData.get("notes")
  });

  if (!parsed.success) {
    return {
      errors: parsed.error.flatten().fieldErrors,
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  const scheduledAt = new Date(parsed.data.scheduledAt);

  if (Number.isNaN(scheduledAt.getTime())) {
    return {
      errors: { scheduledAt: ["Datum en tijd zijn verplicht."] },
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  const existing = await prisma.appointment.findUnique({
    where: { id: parsed.data.appointmentId },
    select: {
      id: true,
      leadId: true,
      type: true,
      scheduledAt: true,
      vehicleId: true,
      notes: true
    }
  });

  if (!existing) {
    return {
      message: "Afspraak niet gevonden.",
      success: false
    };
  }

  let vehicleId: string | null = null;

  if (parsed.data.vehicleId) {
    const vehicle = await prisma.vehicle.findUnique({
      where: { id: parsed.data.vehicleId },
      select: { id: true }
    });

    if (!vehicle) {
      return {
        message: "Deze wagen bestaat niet meer.",
        success: false
      };
    }

    vehicleId = vehicle.id;
  }

  const notes = parsed.data.notes || null;
  const changes: string[] = [];

  if (existing.type !== parsed.data.type) {
    changes.push("type");
  }

  if (existing.scheduledAt.getTime() !== scheduledAt.getTime()) {
    changes.push("datum/uur");
  }

  if ((existing.vehicleId ?? null) !== vehicleId) {
    changes.push("wagen");
  }

  if ((existing.notes ?? null) !== notes) {
    changes.push("notities");
  }

  if (changes.length === 0) {
    return {
      message: "Geen wijzigingen.",
      success: true
    };
  }

  await prisma.appointment.update({
    where: { id: existing.id },
    data: {
      type: parsed.data.type,
      scheduledAt,
      vehicleId,
      notes
    }
  });

  await prisma.activity.create({
    data: {
      leadId: existing.leadId,
      userId: currentUser.id,
      type: "NOTE",
      summary: "Afspraak gewijzigd",
      details: `Afspraak gewijzigd (${changes.join(", ")}). Nieuwe datum: ${scheduledAt.toLocaleString("nl-BE", { dateStyle: "medium", timeStyle: "short" })}.`,
      occurredAt: new Date()
    }
  });

  revalidatePath(`/leads/${existing.leadId}`);
  revalidatePath("/appointments");
  revalidatePath("/dashboard");

  return {
    message: "Afspraak gewijzigd.",
    success: true
  };
}

export async function completeAppointment(formData: FormData) {
  const currentUser = await requireUser();

  const appointmentId = formData.get("appointmentId");

  if (typeof appointmentId !== "string" || appointmentId.length === 0) {
    return;
  }

  const appointment = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    select: {
      id: true,
      leadId: true,
      type: true,
      status: true
    }
  });

  if (!appointment || appointment.status === "COMPLETED") {
    return;
  }

  await prisma.appointment.update({
    where: { id: appointment.id },
    data: {
      status: "COMPLETED",
      outcome: "Afspraak afgerond"
    }
  });

  await prisma.activity.create({
    data: {
      leadId: appointment.leadId,
      userId: currentUser.id,
      type: "APPOINTMENT_COMPLETED",
      summary: "Afspraak afgerond",
      details: `Afspraak van type ${appointment.type} werd afgerond.`,
      occurredAt: new Date()
    }
  });

  revalidatePath(`/leads/${appointment.leadId}`);
  revalidatePath("/appointments");
}

export async function cancelAppointment(formData: FormData) {
  const currentUser = await requireUser();

  const appointmentId = formData.get("appointmentId");

  if (typeof appointmentId !== "string" || appointmentId.length === 0) {
    return;
  }

  const appointment = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    select: {
      id: true,
      leadId: true,
      type: true,
      status: true
    }
  });

  if (!appointment || appointment.status === "CANCELLED") {
    return;
  }

  await prisma.appointment.update({
    where: { id: appointment.id },
    data: {
      status: "CANCELLED",
      outcome: "Afspraak geannuleerd"
    }
  });

  await prisma.activity.create({
    data: {
      leadId: appointment.leadId,
      userId: currentUser.id,
      type: "APPOINTMENT_CANCELLED",
      summary: "Afspraak geannuleerd",
      details: `Afspraak van type ${appointment.type} werd geannuleerd.`,
      occurredAt: new Date()
    }
  });

  revalidatePath(`/leads/${appointment.leadId}`);
  revalidatePath("/appointments");
}

export async function deleteAppointment(formData: FormData) {
  await requireUser();

  const appointmentId = formData.get("appointmentId");

  if (typeof appointmentId !== "string" || appointmentId.length === 0) {
    return;
  }

  const appointment = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    select: { id: true, leadId: true }
  });

  if (!appointment) {
    return;
  }

  await prisma.appointment.delete({
    where: { id: appointment.id }
  });

  revalidatePath(`/leads/${appointment.leadId}`);
  revalidatePath("/appointments");
}

// De lead is aan de lijn geweest (of heeft een afspraak): de openstaande "Terugbellen (poging n van 7)"-taken
// zijn overbodig en worden afgesloten. Andere taken van de lead blijven staan.
async function closeCallAttemptTasks(leadId: string) {
  const result = await prisma.task.updateMany({
    where: { leadId, status: "OPEN", title: { startsWith: ATTEMPT_TASK_PREFIX } },
    data: { status: "COMPLETED", completedAt: new Date() }
  });

  return result.count;
}

// De eerstvolgende open taak bepaalt de opvolgdatum van de lead. Zo tonen pipeline, leadlijst en
// dashboard altijd dezelfde datum als de taken. Is er geen open taak meer, dan is er geen opvolging gepland.
async function syncLeadFollowUp(leadId: string) {
  const nextOpenTask = await prisma.task.findFirst({
    where: { leadId, status: "OPEN" },
    orderBy: { dueAt: "asc" },
    select: { dueAt: true }
  });

  await prisma.lead.update({
    where: { id: leadId },
    data: { nextFollowUpAt: nextOpenTask?.dueAt ?? null }
  });

  revalidatePath("/dashboard");
  revalidatePath("/leads");
  revalidatePath("/leads/pipeline");
}

export async function createTask(_: CreateTaskState, formData: FormData) {
  const currentUser = await requireUser();

  const parsedTask = createTaskSchema.safeParse({
    leadId: formData.get("leadId"),
    title: formData.get("title"),
    dueAt: formData.get("dueAt"),
    notes: formData.get("notes"),
    assignedUserId: formData.get("assignedUserId")
  });

  if (!parsedTask.success) {
    return {
      errors: parsedTask.error.flatten().fieldErrors,
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  const existingLead = await prisma.lead.findUnique({
    where: { id: parsedTask.data.leadId },
    select: { id: true }
  });

  if (!existingLead) {
    return {
      message: "Lead niet gevonden.",
      success: false
    };
  }

  const dueAt = new Date(parsedTask.data.dueAt);

  if (Number.isNaN(dueAt.getTime())) {
    return {
      errors: {
        dueAt: ["Vervaldatum is verplicht."]
      },
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  await prisma.task.create({
    data: {
      leadId: existingLead.id,
      assignedUserId: parsedTask.data.assignedUserId,
      createdByUserId: currentUser.id,
      taskType: "FOLLOW_UP",
      title: parsedTask.data.title,
      notes: parsedTask.data.notes || null,
      dueAt,
      status: "OPEN"
    }
  });

  await syncLeadFollowUp(existingLead.id);

  await prisma.activity.create({
    data: {
      leadId: existingLead.id,
      userId: currentUser.id,
      type: "NOTE",
      summary: "Taak toegevoegd",
      details: parsedTask.data.notes || `Nieuwe taak: ${parsedTask.data.title}.`,
      occurredAt: new Date()
    }
  });

  revalidatePath(`/leads/${existingLead.id}`);
  revalidatePath("/tasks");

  return {
    message: "Taak opgeslagen.",
    success: true
  };
}

function getActivitySummary(type: string) {
  if (type === "PHONE_CALL") return "Contact gehad via telefoon";
  if (type === "EMAIL") return "Contact gehad via mail";
  if (type === "SMS") return "Contact gehad via sms";
  if (type === "WHATSAPP") return "Contact gehad via WhatsApp";
  if (type === "SHOWROOM_VISIT") return "Showroombezoek";

  return "Interne update";
}

export async function createActivity(
  _: CreateActivityState,
  formData: FormData
) {
  const currentUser = await requireUser();

  const parsed = createActivitySchema.safeParse({
    leadId: formData.get("leadId"),
    occurredAt: formData.get("occurredAt"),
    type: formData.get("type"),
    details: formData.get("details")
  });

  if (!parsed.success) {
    return {
      errors: parsed.error.flatten().fieldErrors,
      message: "Controleer de velden.",
      success: false
    };
  }

  const existingLead = await prisma.lead.findUnique({
    where: { id: parsed.data.leadId },
    select: { id: true }
  });

  if (!existingLead) {
    return {
      message: "Lead niet gevonden.",
      success: false
    };
  }

  const occurredAt = new Date(parsed.data.occurredAt);

  if (Number.isNaN(occurredAt.getTime())) {
    return {
      errors: {
        occurredAt: ["Datum en uur zijn verplicht."]
      },
      message: "Controleer de velden.",
      success: false
    };
  }

  await prisma.lead.update({
    where: { id: existingLead.id },
    data: {
      lastContactedAt:
        parsed.data.type === "INTERNAL_NOTE" ? undefined : occurredAt
    }
  });

  await prisma.activity.create({
    data: {
      leadId: existingLead.id,
      userId: currentUser.id,
      type: parsed.data.type,
      summary: getActivitySummary(parsed.data.type),
      details: parsed.data.details,
      occurredAt
    }
  });

  revalidatePath(`/leads/${existingLead.id}`);

  return {
    message: "Activiteit opgeslagen.",
    success: true
  };
}

export async function assignVehicle(
  _: AssignVehicleState,
  formData: FormData
) {
  const currentUser = await requireUser();

  const parsed = assignVehicleSchema.safeParse({
    leadId: formData.get("leadId"),
    vehicleId: formData.get("vehicleId")
  });

  if (!parsed.success) {
    return {
      errors: parsed.error.flatten().fieldErrors,
      message: "Fout bij koppelen.",
      success: false
    };
  }

  const existingLead = await prisma.lead.findUnique({
    where: { id: parsed.data.leadId },
    select: { id: true }
  });

  if (!existingLead) {
    return {
      message: "Lead niet gevonden.",
      success: false
    };
  }

  const vehicleId = parsed.data.vehicleId || null;

  let vehicleDetails:
    | {
        brand: string;
        model: string;
        variant: string | null;
        stockNumber: string;
      }
    | null = null;

  if (vehicleId) {
    vehicleDetails = await prisma.vehicle.findUnique({
      where: { id: vehicleId },
      select: {
        brand: true,
        model: true,
        variant: true,
        stockNumber: true
      }
    });

    if (!vehicleDetails) {
      return {
        message: "Wagen niet gevonden.",
        success: false
      };
    }
  }

  await prisma.lead.update({
    where: { id: existingLead.id },
    data: {
      primaryVehicleId: vehicleId
    }
  });

  await prisma.activity.create({
    data: {
      leadId: existingLead.id,
      userId: currentUser.id,
      type: vehicleId ? "VEHICLE_LINKED" : "VEHICLE_UNLINKED",
      summary: vehicleId ? "Wagen gekoppeld" : "Wagen ontkoppeld",
      details: vehicleId
        ? `${vehicleDetails?.brand} ${vehicleDetails?.model}${
            vehicleDetails?.variant ? ` ${vehicleDetails.variant}` : ""
          } (${vehicleDetails?.stockNumber}) gekoppeld aan lead.`
        : "Wagenkoppeling verwijderd.",
      occurredAt: new Date()
    }
  });

  revalidatePath(`/leads/${existingLead.id}`);
  revalidatePath("/leads");

  return {
    message: vehicleId ? "Wagen gekoppeld." : "Wagen ontkoppeld.",
    success: true
  };
}

export async function completeFollowUp(formData: FormData) {
  const currentUser = await requireUser();

  const leadId = formData.get("leadId");

  if (typeof leadId !== "string" || leadId.length === 0) {
    return;
  }

  const existingLead = await prisma.lead.findUnique({
    where: { id: leadId },
    select: {
      id: true,
      nextFollowUpAt: true
    }
  });

  if (!existingLead || !existingLead.nextFollowUpAt) {
    return;
  }

  await prisma.lead.update({
    where: { id: existingLead.id },
    data: {
      nextFollowUpAt: null,
      lastContactedAt: new Date()
    }
  });

  await prisma.activity.create({
    data: {
      leadId: existingLead.id,
      userId: currentUser.id,
      type: "NOTE",
      summary: "Opvolging voltooid",
      details:
        "Opvolging werd afgerond. Er staat geen nieuwe opvolgdatum ingepland.",
      occurredAt: new Date()
    }
  });

  revalidatePath("/dashboard");
  revalidatePath("/leads");
  revalidatePath(`/leads/${existingLead.id}`);
}

// "Niet bereikt": de klant nam niet op. De huidige belpoging wordt afgesloten, de volgende wordt
// automatisch ingepland (elke werkdag, op een wisselend uur) en de teller loopt op. Na de laatste
// poging gaat de lead naar Verloren. Opvolging bij leads die je niet aan de lijn krijgt.
export async function markNotReached(formData: FormData) {
  const currentUser = await requireUser();

  const leadId = formData.get("leadId");
  const taskId = formData.get("taskId");

  if (typeof leadId !== "string" || leadId.length === 0) {
    return;
  }

  const lead = await prisma.lead.findUnique({
    where: { id: leadId },
    select: { id: true, status: true, callAttempts: true, assignedUserId: true }
  });

  if (!lead || lead.status === "WON" || lead.status === "LOST") {
    return;
  }

  const failedAttempts = lead.callAttempts + 1;
  const now = new Date();

  // De taak waarvoor je net belde, is afgehandeld. Zonder meegegeven taak sluiten we de eerstvolgende open taak.
  const openTask =
    typeof taskId === "string" && taskId.length > 0
      ? await prisma.task.findFirst({ where: { id: taskId, leadId: lead.id, status: "OPEN" }, select: { id: true } })
      : await prisma.task.findFirst({
          where: { leadId: lead.id, status: "OPEN" },
          orderBy: { dueAt: "asc" },
          select: { id: true }
        });

  if (openTask) {
    await prisma.task.update({
      where: { id: openTask.id },
      data: { status: "COMPLETED", completedAt: now }
    });
  }

  const statusChange = lead.status === "NEW" ? "CONTACT_ATTEMPTED" : lead.status;

  if (!hasAttemptsLeft(failedAttempts)) {
    // Laatste poging mislukt: lead sluit zichzelf af, met de reden erbij zodat je ze altijd kan terugvinden.
    const reason = `Niet bereikt (${MAX_CALL_ATTEMPTS} pogingen)`;

    await prisma.lead.update({
      where: { id: lead.id },
      data: {
        status: "LOST",
        callAttempts: failedAttempts,
        lostAt: now,
        lostNotes: reason,
        statusHistory: {
          create: { fromStatus: lead.status, toStatus: "LOST", changedByUserId: currentUser.id }
        },
        activities: {
          create: [
            {
              type: "NOTE",
              summary: `Niet bereikt (poging ${failedAttempts} van ${MAX_CALL_ATTEMPTS})`,
              details: "Laatste poging. De lead is niet bereikt.",
              occurredAt: now,
              userId: currentUser.id
            },
            {
              type: "STATUS_CHANGE",
              summary: "Status gewijzigd",
              details: `Status gewijzigd naar LOST. Reden: ${reason}`,
              occurredAt: now,
              userId: currentUser.id
            }
          ]
        }
      }
    });

    // Eventuele andere open taken van deze lead zijn nu overbodig.
    await prisma.task.updateMany({
      where: { leadId: lead.id, status: "OPEN" },
      data: { status: "COMPLETED", completedAt: now }
    });

    await syncLeadFollowUp(lead.id);
    revalidatePath(`/leads/${lead.id}`);
    revalidatePath("/tasks");
    revalidatePath("/customers");
    return;
  }

  const nextAttempt = failedAttempts + 1;
  const dueAt = getNextAttemptDueAt(failedAttempts, wallClockNow(now));

  await prisma.lead.update({
    where: { id: lead.id },
    data: {
      status: statusChange,
      callAttempts: failedAttempts,
      statusHistory:
        statusChange !== lead.status
          ? { create: { fromStatus: lead.status, toStatus: statusChange, changedByUserId: currentUser.id } }
          : undefined,
      activities: {
        create: {
          type: "NOTE",
          summary: `Niet bereikt (poging ${failedAttempts} van ${MAX_CALL_ATTEMPTS})`,
          details: `Volgende poging ingepland: ${getAttemptTaskTitle(nextAttempt)}.`,
          occurredAt: now,
          userId: currentUser.id
        }
      }
    }
  });

  await prisma.task.create({
    data: {
      leadId: lead.id,
      assignedUserId: lead.assignedUserId ?? currentUser.id,
      createdByUserId: currentUser.id,
      taskType: "FOLLOW_UP",
      title: getAttemptTaskTitle(nextAttempt),
      dueAt,
      status: "OPEN"
    }
  });

  await syncLeadFollowUp(lead.id);

  revalidatePath(`/leads/${lead.id}`);
  revalidatePath("/tasks");
}

export async function completeTask(formData: FormData) {
  const currentUser = await requireUser();

  const taskId = formData.get("taskId");

  if (typeof taskId !== "string" || taskId.length === 0) {
    return;
  }

  const existingTask = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      title: true,
      leadId: true,
      status: true
    }
  });

  if (!existingTask || existingTask.status === "COMPLETED") {
    return;
  }

  await prisma.task.update({
    where: { id: existingTask.id },
    data: {
      status: "COMPLETED",
      completedAt: new Date()
    }
  });

  await syncLeadFollowUp(existingTask.leadId);

  await prisma.activity.create({
    data: {
      leadId: existingTask.leadId,
      userId: currentUser.id,
      type: "NOTE",
      summary: "Taak voltooid",
      details: `Taak voltooid: ${existingTask.title}.`,
      occurredAt: new Date()
    }
  });

  revalidatePath("/tasks");
  revalidatePath(`/leads/${existingTask.leadId}`);
}

// Titel, datum/uur, notities en verkoper van een bestaande taak aanpassen (bv. bij een tikfout of verkeerde datum).
export async function updateTask(_: UpdateTaskState, formData: FormData): Promise<UpdateTaskState> {
  const currentUser = await requireUser();

  const parsed = updateTaskSchema.safeParse({
    taskId: formData.get("taskId"),
    title: formData.get("title"),
    dueAt: formData.get("dueAt"),
    notes: formData.get("notes"),
    assignedUserId: formData.get("assignedUserId")
  });

  if (!parsed.success) {
    return {
      errors: parsed.error.flatten().fieldErrors,
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  const dueAt = new Date(parsed.data.dueAt);

  if (Number.isNaN(dueAt.getTime())) {
    return {
      errors: { dueAt: ["Vervaldatum is verplicht."] },
      message: "Controleer de ingevulde gegevens.",
      success: false
    };
  }

  const existing = await prisma.task.findUnique({
    where: { id: parsed.data.taskId },
    select: { id: true, leadId: true, title: true, dueAt: true, notes: true, assignedUserId: true, status: true }
  });

  if (!existing) {
    return { message: "Taak niet gevonden.", success: false };
  }

  const notes = parsed.data.notes || null;
  const changes: string[] = [];

  if (existing.title !== parsed.data.title) changes.push("titel");
  if (existing.dueAt.getTime() !== dueAt.getTime()) changes.push("datum/uur");
  if ((existing.notes ?? null) !== notes) changes.push("notities");
  if (existing.assignedUserId !== parsed.data.assignedUserId) changes.push("verkoper");

  if (changes.length === 0) {
    return { message: "Geen wijzigingen.", success: true };
  }

  await prisma.task.update({
    where: { id: existing.id },
    data: {
      title: parsed.data.title,
      dueAt,
      notes,
      assignedUserId: parsed.data.assignedUserId
    }
  });

  if (existing.status === "OPEN") {
    await syncLeadFollowUp(existing.leadId);
  }

  await prisma.activity.create({
    data: {
      leadId: existing.leadId,
      userId: currentUser.id,
      type: "NOTE",
      summary: "Taak aangepast",
      details: `Taak aangepast (${changes.join(", ")}): ${parsed.data.title}.`,
      occurredAt: new Date()
    }
  });

  revalidatePath(`/leads/${existing.leadId}`);
  revalidatePath("/tasks");
  revalidatePath("/dashboard");

  return { message: "Taak aangepast.", success: true };
}

export async function deleteTask(formData: FormData) {
  await requireUser();

  const taskId = formData.get("taskId");

  if (typeof taskId !== "string" || taskId.length === 0) {
    return;
  }

  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: { id: true, leadId: true }
  });

  if (!task) {
    return;
  }

  await prisma.task.delete({
    where: { id: task.id }
  });

  await syncLeadFollowUp(task.leadId);

  revalidatePath("/tasks");
  revalidatePath("/dashboard");
  revalidatePath(`/leads/${task.leadId}`);
}

// Verwijdert enkel taken die al voltooid zijn. De melding "Taak voltooid" in de
// geschiedenis van de lead blijft bestaan.
export async function deleteCompletedTasks() {
  await requireUser();

  await prisma.task.deleteMany({
    where: { status: "COMPLETED" }
  });

  revalidatePath("/tasks");
  revalidatePath("/dashboard");
  revalidatePath("/leads", "layout");
}

export async function deleteCompletedAppointments() {
  await requireUser();

  await prisma.appointment.deleteMany({
    where: { status: "COMPLETED" }
  });

  revalidatePath("/appointments");
  revalidatePath("/dashboard");
  revalidatePath("/leads", "layout");
}

export async function deleteLead(_: DeleteLeadState, formData: FormData) {
  await requireUser();

  const leadId = formData.get("leadId");

  if (typeof leadId !== "string" || leadId.length === 0) {
    return {
      message: "Lead niet gevonden.",
      success: false
    };
  }

  const existingLead = await prisma.lead.findUnique({
    where: { id: leadId },
    select: {
      id: true,
      status: true
    }
  });

  if (!existingLead) {
    return {
      message: "Lead niet gevonden.",
      success: false
    };
  }

  if (existingLead.status !== "LOST") {
    return {
      message: "Alleen verloren leads kunnen verwijderd worden.",
      success: false
    };
  }

  try {
    await prisma.lead.delete({
      where: { id: existingLead.id }
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2003") {
        return {
          message:
            "Deze lead kan niet verwijderd worden omdat er nog gekoppelde gegevens zijn.",
          success: false
        };
      }

      if (error.code === "P2025") {
        return {
          message: "Lead niet gevonden.",
          success: false
        };
      }
    }

    return {
      message: "Er ging iets mis bij het verwijderen van de lead.",
      success: false
    };
  }

  revalidatePath("/dashboard");
  revalidatePath("/leads");
  redirect("/leads");
}