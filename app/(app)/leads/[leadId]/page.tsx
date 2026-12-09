import Link from "next/link";
import { notFound } from "next/navigation";

import { completeTask, markNotReached } from "../actions";
import { createQuote, duplicateAsOrder } from "./quotes/actions";
import { DeleteQuoteButton } from "./quotes/delete-quote-button";

import {
  leadPriorities,
  leadPriorityLabels,
  leadStatuses,
  leadStatusLabels,
  type LeadPriority,
  type LeadStatus
} from "@/lib/lead-status";
import { formatCurrencyFromCents } from "@/lib/utils";
import { calcQuotePricing, formatDateBE, formatEuro } from "@/lib/quote-calc";
import { QUOTE_TYPE_LABELS } from "@/lib/quote-content";
import { toNeedsAnalysisValues } from "@/lib/needs-analysis";
import { ensureLeadSources } from "@/lib/lead-sources";
import { prisma } from "@/lib/prisma";
import { buildTimeline } from "@/lib/activity-timeline";
import { getNextTask, toDateTimeInput, wallClockNow } from "@/lib/lead-tasks";
import { MAX_CALL_ATTEMPTS, getNotReachedMessage, isCallAttemptStatus } from "@/lib/call-attempts";
import { getAppointmentVehicleLabel, getLeadVehicleLabel } from "@/lib/appointment-calendar";
import { getRequestOrigin } from "@/lib/request-origin";

import { AddToCalendar } from "../../appointments/add-to-calendar";
import { AppointmentStatusButtons } from "./appointment-status-buttons";
import { AssignVehicleForm } from "./assign-vehicle-form";
import { CreateActivityForm } from "./create-activity-form";
import { EditContactDetailsForm } from "./edit-contact-details-form";
import { EditInterestForm } from "./edit-interest-form";
import { EditLeadInfoForm } from "./edit-lead-info-form";
import { CreateAppointmentForm } from "./create-appointment-form";
import { ActivityTimeline } from "./activity-timeline";
import { FicheActions, type FichePanel } from "./fiche-actions";
import { EditAppointmentForm } from "./edit-appointment-form";
import { CopyMessageButton } from "./copy-message-button";
import { CreateTaskForm } from "./create-task-form";
import { EditTaskForm } from "./edit-task-form";
import { DeleteLeadButton } from "./delete-lead-button";
import { EditLeadForm } from "./editLeadForm";
import { NeedsAnalysisCard } from "./needs-analysis-card";
import { NeedsAnalysisForm } from "./needs-analysis-form";
import { sanitizeProfile } from "@/lib/needs-profile";

const needsDateFormatter = new Intl.DateTimeFormat("nl-BE", { dateStyle: "long" });

const dateFormatter = new Intl.DateTimeFormat("nl-BE", {
  dateStyle: "medium",
  timeStyle: "short"
});

export default async function LeadDetailPage({
  params
}: {
  params: Promise<{ leadId: string }>;
}) {
  const { leadId } = await params;
  await ensureLeadSources();
  const origin = await getRequestOrigin();

  const lead = await prisma.lead.findUnique({
    where: { id: leadId },
    include: {
      source: true,
      assignedUser: true,
      primaryVehicle: true,
      lostReason: true,
      needsAnalysis: true,
      tasks: {
        orderBy: [{ status: "asc" }, { dueAt: "asc" }],
        take: 8,
        include: { assignedUser: true }
      },
      activities: {
        orderBy: { occurredAt: "desc" },
        take: 100,
        include: { user: true }
      },
      appointments: {
        orderBy: { scheduledAt: "asc" },
        take: 8,
        include: { assignedUser: true, vehicle: true }
      }
    }
  });

  if (!lead) {
    notFound();
  }

  const statuses = leadStatuses.map((value) => ({
    value,
    label: leadStatusLabels[value]
  }));

  const [users, vehicles, quotes, sources] = await Promise.all([
    prisma.user.findMany({
      where: { isActive: true },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
      select: { id: true, firstName: true, lastName: true }
    }),
    prisma.vehicle.findMany({
      where: { status: { not: "SOLD" } },
      orderBy: [{ brand: "asc" }, { model: "asc" }, { stockNumber: "asc" }],
      select: {
        id: true,
        brand: true,
        model: true,
        variant: true,
        stockNumber: true
      }
    }),
    prisma.quote.findMany({
      where: { leadId },
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        type: true,
        date: true,
        vehicleTitle: true,
        vatType: true,
        priceIncludesVat: true,
        salePrice: true,
        tradeIn: true,
        deposit: true
      }
    }),
    prisma.leadSource.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true }
    })
  ]);

  const now = new Date();
  const timeline = buildTimeline(lead.activities, now);

  const clockNow = wallClockNow(now);

  const overdueTasks = lead.tasks.filter(
    (task) => task.status === "OPEN" && task.dueAt < clockNow
  );

  const openTasks = lead.tasks.filter(
    (task) => task.status === "OPEN" && task.dueAt >= clockNow
  );

  const nextTask = getNextTask(
    lead.tasks.filter((task) => task.status === "OPEN"),
    clockNow
  );
  const isClosedLead = ["WON", "LOST"].includes(lead.status);
  // "Niet bereikt" tonen zolang de lead nog niet aan de lijn is geweest.
  const canMarkNotReached = isCallAttemptStatus(lead.status);
  const notReachedVehicle = lead.primaryVehicle
    ? `${lead.primaryVehicle.brand} ${lead.primaryVehicle.model}`
    : [lead.interestedBrand, lead.interestedModel].filter(Boolean).join(" ");

  const completedTasks = lead.tasks.filter((task) => task.status === "COMPLETED");

  const isFollowUpOverdue =
    !!lead.nextFollowUpAt &&
    lead.nextFollowUpAt < now &&
    !["WON", "LOST"].includes(lead.status);

  const openAppointments = lead.appointments.filter(
    (appointment) =>
      appointment.status !== "COMPLETED" && appointment.status !== "CANCELLED"
  );

  const panels: FichePanel[] = [
    {
      key: "contact",
      label: "+ Contactmoment",
      primary: true,
      node: <CreateActivityForm leadId={lead.id} />
    },
    {
      key: "needs",
      label: "Behoefteanalyse",
      wide: true,
      node: (
        <NeedsAnalysisForm
          leadId={lead.id}
          values={toNeedsAnalysisValues(lead.needsAnalysis)}
          profile={sanitizeProfile(lead.needsAnalysis?.profile)}
        />
      )
    },
    {
      key: "task",
      label: "+ Taak",
      node: (
        <CreateTaskForm
          leadId={lead.id}
          users={users}
          defaultAssignedUserId={lead.assignedUserId || users[0]?.id || ""}
        />
      )
    },
    {
      key: "appointment",
      label: "+ Afspraak",
      node: (
        <CreateAppointmentForm
          leadId={lead.id}
          leadVehicleLabel={getLeadVehicleLabel(lead)}
          vehicles={vehicles}
        />
      )
    },
    {
      key: "vehicle",
      label: "Wagen koppelen",
      node: (
        <AssignVehicleForm
          leadId={lead.id}
          currentVehicleId={lead.primaryVehicleId}
          vehicles={vehicles}
        />
      )
    },
    {
      key: "lead",
      label: "Lead bewerken",
      node: (
        <EditLeadForm
          leadId={lead.id}
          currentStatus={lead.status}
          currentNextFollowUpAt={toDateTimeLocalValue(lead.nextFollowUpAt)}
          currentInternalNotes={lead.internalNotes || ""}
          currentLostNotes={lead.lostNotes || ""}
          statuses={statuses}
        />
      )
    }
  ];

  return (
    <main className="flex flex-col gap-6">
      <div className="rounded-[28px] border border-black/10 bg-card p-5 sm:p-8 shadow-[0_20px_60px_rgba(0,0,0,0.08)]">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-sm font-bold uppercase tracking-[0.3em] text-black/55">
                Lead detail
              </p>

              <h1 className="mt-3 text-3xl font-bold text-black">
                {lead.firstName} {lead.lastName}
              </h1>

              <p className="mt-2 text-sm text-black/60">
                {lead.phone || "Geen telefoon"} • {lead.email || "Geen e-mail"}
              </p>

              {lead.customerId ? (
                <Link
                  href={`/customers/${lead.customerId}`}
                  className="mt-2 inline-block text-sm font-semibold text-black/70 underline underline-offset-4 hover:text-black"
                >
                  Klantfiche openen →
                </Link>
              ) : null}
            </div>

            <div className="rounded-2xl border border-black/10 bg-white px-4 py-2 text-sm font-semibold text-black">
              {getLeadStatusLabel(lead.status)}
            </div>
          </div>

          {!isClosedLead ? (
            <div
              className={`mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 ${
                nextTask?.overdue
                  ? "border-red-300 bg-red-50"
                  : nextTask
                    ? "border-black/10 bg-panel"
                    : "border-amber-200 bg-amber-50"
              }`}
            >
              <div className="min-w-0">
                <p
                  className={`text-xs font-bold uppercase tracking-[0.2em] ${
                    nextTask?.overdue ? "text-red-700" : nextTask ? "text-black/45" : "text-amber-700"
                  }`}
                >
                  Volgende stap
                </p>

                {nextTask ? (
                  <>
                    <p className={`mt-1 text-base font-bold ${nextTask.overdue ? "text-red-700" : "text-black"}`}>
                      {nextTask.title}
                    </p>
                    <p className={`mt-0.5 text-sm ${nextTask.overdue ? "font-semibold text-red-700" : "text-black/60"}`}>
                      {nextTask.dueLabel}
                      {nextTask.overdue
                        ? nextTask.overdueDays === 0
                          ? " · vandaag te laat"
                          : ` · ${nextTask.overdueDays} ${nextTask.overdueDays === 1 ? "dag" : "dagen"} te laat`
                        : ""}
                      {nextTask.more > 0
                        ? ` · nog ${nextTask.more} ${nextTask.more === 1 ? "taak" : "taken"} daarna`
                        : ""}
                    </p>
                  </>
                ) : (
                  <p className="mt-1 text-sm font-semibold text-amber-700">
                    Geen taak gepland. Voeg een taak toe, bv. terugbellen of offerte opvolgen.
                  </p>
                )}

                {canMarkNotReached && lead.callAttempts > 0 ? (
                  <p className="mt-1 text-xs font-semibold text-amber-700">
                    Niet bereikt: {lead.callAttempts} van {MAX_CALL_ATTEMPTS} pogingen. Na poging {MAX_CALL_ATTEMPTS} gaat
                    de lead naar Verloren.
                  </p>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {canMarkNotReached ? (
                  <form action={markNotReached}>
                    <input type="hidden" name="leadId" value={lead.id} />
                    {nextTask ? <input type="hidden" name="taskId" value={nextTask.id} /> : null}
                    <button
                      type="submit"
                      className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-800 transition hover:bg-amber-100"
                    >
                      Niet bereikt
                    </button>
                  </form>
                ) : null}

                {canMarkNotReached && lead.callAttempts >= 1 ? (
                  <CopyMessageButton
                    message={getNotReachedMessage({
                      firstName: lead.firstName,
                      vehicle: notReachedVehicle,
                      sender: lead.assignedUser?.firstName
                    })}
                  />
                ) : null}

                {nextTask ? (
                  <form action={completeTask}>
                    <input type="hidden" name="taskId" value={nextTask.id} />
                    <button
                      type="submit"
                      className="rounded-2xl border border-black/15 bg-white px-4 py-2 text-sm font-semibold text-black transition hover:bg-hover"
                    >
                      Afgewerkt
                    </button>
                  </form>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
            <StatCard label="Status" value={getLeadStatusLabel(lead.status)} />
            <StatCard label="Prioriteit" value={getLeadPriorityLabel(lead.priority)} />
            <StatCard label="Open taken" value={String(openTasks.length + overdueTasks.length)} />
            <StatCard label="Open afspraken" value={String(openAppointments.length)} />
          </div>


        <FicheActions panels={panels} />
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-[1.2fr_0.8fr]">
        <section className="flex flex-col gap-6">
        <OverviewBlock title="Taken">
          {lead.tasks.length === 0 ? (
            <EmptyState text="Nog geen taken voor deze lead." />
          ) : (
            <>
              <TaskGroup title="Te laat" tasks={overdueTasks} users={users} highlight="overdue" />
              <TaskGroup title="Open" tasks={openTasks} users={users} />
              <TaskGroup title="Voltooid" tasks={completedTasks} users={users} />
            </>
          )}
        </OverviewBlock>


        <OverviewBlock title="Afspraken">
          {lead.appointments.length === 0 ? (
            <EmptyState text="Nog geen afspraken ingepland." />
          ) : (
            lead.appointments.map((appointment) => (
              <div key={appointment.id} className="rounded-2xl border border-black/10 bg-panel p-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="font-semibold text-black">
                      {formatAppointmentType(appointment.type)}
                    </p>
                    {getAppointmentVehicleLabel({ ...appointment, lead }) ? (
                      <p className="mt-1 text-sm font-semibold text-black/80">
                        {getAppointmentVehicleLabel({ ...appointment, lead })}
                      </p>
                    ) : null}
                    <p className="mt-1 text-sm text-black/60">
                      {appointment.assignedUser.firstName} {appointment.assignedUser.lastName}
                    </p>
                  </div>

                  <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-black/60">
                    {formatAppointmentStatus(appointment.status)}
                  </span>
                </div>

                {appointment.notes ? (
                  <p className="mt-3 text-sm leading-6 text-black/70">
                    {appointment.notes}
                  </p>
                ) : null}

                <p className="mt-3 text-xs text-black/45">
                  {dateFormatter.format(appointment.scheduledAt)}
                </p>

                {appointment.status !== "COMPLETED" && appointment.status !== "CANCELLED" ? (
                  <div className="mt-4 flex flex-wrap items-start gap-2">
                    <AddToCalendar
                      appointment={{ ...appointment, lead }}
                      origin={origin}
                    />

                    <EditAppointmentForm
                      appointmentId={appointment.id}
                      type={appointment.type}
                      scheduledAt={toDateTimeLocalValue(appointment.scheduledAt)}
                      vehicleId={appointment.vehicleId ?? ""}
                      notes={appointment.notes ?? ""}
                      leadVehicleLabel={getLeadVehicleLabel(lead)}
                      vehicles={vehicles}
                    />
                  </div>
                ) : null}

                <AppointmentStatusButtons
                  appointmentId={appointment.id}
                  status={appointment.status}
                />
              </div>
            ))
          )}
        </OverviewBlock>


        <ActivityTimeline data={timeline} />
        </section>

        <section className="flex flex-col gap-6">
          <div className="rounded-[28px] border border-black/10 bg-card p-5 sm:p-8 shadow-[0_20px_60px_rgba(0,0,0,0.08)] [&>*:first-child]:mt-0">
          <EditContactDetailsForm
            leadId={lead.id}
            firstName={lead.firstName}
            lastName={lead.lastName}
            companyName={lead.companyName || ""}
            vatNumber={lead.vatNumber || ""}
            phone={lead.phone || ""}
            email={lead.email || ""}
            street={lead.street || ""}
            houseNumber={lead.houseNumber || ""}
            postalCode={lead.postalCode || ""}
            city={lead.city || ""}
            country={lead.country || ""}
          />


          <EditLeadInfoForm
            leadId={lead.id}
            sourceId={lead.sourceId}
            assignedUserId={lead.assignedUserId || ""}
            priority={lead.priority}
            nextFollowUpAt={toDateTimeLocalValue(lead.nextFollowUpAt)}
            lastContactedAt={toDateTimeLocalValue(lead.lastContactedAt)}
            sources={sources}
            users={users}
            priorities={leadPriorities.map((value) => ({
              value,
              label: leadPriorityLabels[value]
            }))}
            sourceLabel={lead.source.name}
            assignedUserLabel={
              lead.assignedUser
                ? `${lead.assignedUser.firstName} ${lead.assignedUser.lastName}`
                : "Niet toegewezen"
            }
            priorityLabel={getLeadPriorityLabel(lead.priority)}
            nextFollowUpLabel={lead.nextFollowUpAt ? dateFormatter.format(lead.nextFollowUpAt) : "-"}
            lastContactedLabel={lead.lastContactedAt ? dateFormatter.format(lead.lastContactedAt) : "-"}
            isFollowUpOverdue={Boolean(isFollowUpOverdue)}
          />


          <EditInterestForm
            leadId={lead.id}
            interestedBrand={lead.interestedBrand || ""}
            interestedModel={lead.interestedModel || ""}
            financeInterest={lead.financeInterest}
            tradeInInterest={lead.tradeInInterest}
            storageInterest={lead.storageInterest}
          />

          {lead.customerMessage ? (
            <TextBlock title="Bericht van klant" text={lead.customerMessage} />
          ) : null}

          {lead.internalNotes ? (
            <TextBlock title="Interne notities" text={lead.internalNotes} />
          ) : null}
          </div>

        <div className="rounded-[28px] border border-black/10 bg-card p-5 sm:p-8 shadow-[0_20px_60px_rgba(0,0,0,0.08)]">
          <h2 className="text-xl font-bold text-black">Wagen</h2>

          {lead.primaryVehicle ? (
            <div className="mt-6 rounded-2xl border border-black/10 bg-panel p-5">
              <p className="text-lg font-bold text-black">
                {lead.primaryVehicle.brand} {lead.primaryVehicle.model}
              </p>

              <p className="mt-1 text-sm text-black/65">
                {lead.primaryVehicle.variant || "Geen variant"} • {lead.primaryVehicle.stockNumber}
              </p>

              {lead.primaryVehicle.priceCents ? (
                <p className="mt-4 font-semibold text-black">
                  {formatCurrencyFromCents(
                    lead.primaryVehicle.priceCents,
                    lead.primaryVehicle.currency
                  )}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="mt-6">
              <EmptyState text="Nog geen wagen gekoppeld." />
            </div>
          )}
        </div>

        <OverviewBlock title="Offertes & bestelbonnen">
          <div className="flex flex-wrap gap-3">
            <form action={createQuote}>
              <input type="hidden" name="leadId" value={lead.id} />
              <input type="hidden" name="type" value="OFFERTE" />
              <button
                type="submit"
                className="rounded-2xl border border-black/15 bg-black px-5 py-3 text-sm font-semibold text-white transition hover:bg-black/80"
              >
                Offerte maken
              </button>
            </form>

            <form action={createQuote}>
              <input type="hidden" name="leadId" value={lead.id} />
              <input type="hidden" name="type" value="BESTELBON" />
              <button
                type="submit"
                className="rounded-2xl border border-black/15 bg-white px-5 py-3 text-sm font-semibold text-black transition hover:bg-hover"
              >
                Bestelbon maken
              </button>
            </form>
          </div>

          {quotes.length === 0 ? (
            <EmptyState text="Nog geen offertes of bestelbonnen voor deze lead." />
          ) : (
            quotes.map((quote) => {
              const pricing = calcQuotePricing({
                vatType: quote.vatType,
                priceIncludesVat: quote.priceIncludesVat,
                salePrice: quote.salePrice,
                tradeIn: quote.tradeIn,
                deposit: quote.deposit
              });

              return (
                <div
                  key={quote.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-black/10 bg-panel p-5"
                >
                  <div>
                    <span className="inline-flex rounded-full bg-black px-3 py-1 text-xs font-semibold text-white">
                      {QUOTE_TYPE_LABELS[quote.type] ?? quote.type}
                    </span>

                    <p className="mt-2 font-semibold text-black">
                      {quote.vehicleTitle || "Zonder wagen"}
                    </p>

                    <p className="mt-1 text-xs text-black/45">{formatDateBE(quote.date)}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <p className="text-sm font-bold text-black">{formatEuro(pricing.total)}</p>

                    <Link
                      href={`/leads/${lead.id}/quotes/${quote.id}`}
                      className="rounded-xl border border-black/15 bg-white px-3 py-2 text-xs font-semibold text-black transition hover:bg-hover3"
                    >
                      Openen
                    </Link>

                    {quote.type === "OFFERTE" ? (
                      <form action={duplicateAsOrder}>
                        <input type="hidden" name="quoteId" value={quote.id} />
                        <button
                          type="submit"
                          className="rounded-xl border border-black/15 bg-white px-3 py-2 text-xs font-semibold text-black transition hover:bg-hover3"
                        >
                          Naar bestelbon
                        </button>
                      </form>
                    ) : null}

                    <DeleteQuoteButton
                      quoteId={quote.id}
                      leadId={lead.id}
                      typeLabel={QUOTE_TYPE_LABELS[quote.type] ?? quote.type}
                    />
                  </div>
                </div>
              );
            })
          )}
        </OverviewBlock>


        <NeedsAnalysisCard
          values={toNeedsAnalysisValues(lead.needsAnalysis)}
          profile={sanitizeProfile(lead.needsAnalysis?.profile)}
          savedLabel={
            lead.needsAnalysis
              ? `Ingevuld op ${needsDateFormatter.format(lead.needsAnalysis.createdAt)} · laatst gewijzigd ${needsDateFormatter.format(lead.needsAnalysis.updatedAt)}`
              : ""
          }
        />


          {lead.status === "LOST" ? <DeleteLeadButton leadId={lead.id} /> : null}
        </section>
      </div>
    </main>
  );
}

function TaskGroup({
  title,
  tasks,
  users,
  highlight
}: {
  title: string;
  users: Array<{ id: string; firstName: string; lastName: string }>;
  tasks: Array<{
    id: string;
    title: string;
    dueAt: Date;
    notes: string | null;
    status: string;
    assignedUserId: string;
    assignedUser: { firstName: string; lastName: string };
  }>;
  highlight?: "overdue";
}) {
  if (tasks.length === 0) return null;

  return (
    <div>
      <h3 className="mb-3 text-sm font-bold uppercase tracking-[0.2em] text-black/45">
        {title}
      </h3>

      <div className="flex flex-col gap-3">
        {tasks.map((task) => (
          <div
            key={task.id}
            className={`rounded-2xl border p-5 ${
              highlight === "overdue"
                ? "border-red-300 bg-red-50"
                : task.status === "COMPLETED"
                  ? "border-black/10 bg-panel opacity-70"
                  : "border-black/10 bg-panel"
            }`}
          >
            <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
              <div>
                <p className="font-semibold text-black">{task.title}</p>

                <p className="mt-1 text-sm text-black/60">
                  {task.assignedUser.firstName} {task.assignedUser.lastName}
                </p>

                {task.notes ? (
                  <p className="mt-3 text-sm leading-6 text-black/70">
                    {task.notes}
                  </p>
                ) : null}

                <p className="mt-3 text-xs text-black/45">
                  Vervalt op {dateFormatter.format(task.dueAt)} •{" "}
                  {highlight === "overdue" ? "Te laat" : getTaskStatusLabel(task.status)}
                </p>
              </div>

              {task.status === "OPEN" ? (
                <form action={completeTask}>
                  <input type="hidden" name="taskId" value={task.id} />

                  <button
                    type="submit"
                    className="rounded-2xl border border-black/15 bg-white px-4 py-2 text-sm font-semibold text-black transition hover:bg-hover"
                  >
                    Markeer als voltooid
                  </button>
                </form>
              ) : null}
            </div>

            {task.status === "OPEN" ? (
              <div className="mt-4">
                <EditTaskForm
                  taskId={task.id}
                  title={task.title}
                  dueAt={toDateTimeInput(task.dueAt)}
                  notes={task.notes ?? ""}
                  assignedUserId={task.assignedUserId}
                  users={users}
                  formClassName="w-full rounded-2xl border border-black/10 bg-white p-4"
                />
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function getLeadStatusLabel(status: string) {
  return leadStatusLabels[status as LeadStatus] ?? status;
}

function getLeadPriorityLabel(priority: string) {
  return leadPriorityLabels[priority as LeadPriority] ?? priority;
}

function getTaskStatusLabel(status: string) {
  if (status === "OPEN") return "Open";
  if (status === "COMPLETED") return "Voltooid";
  if (status === "CANCELLED") return "Geannuleerd";

  return status;
}

function formatAppointmentType(type: string) {
  if (type === "SHOWROOM_VISIT") return "Showroombezoek";
  if (type === "TEST_DRIVE") return "Testrit";
  if (type === "PHONE_CALL") return "Telefonische afspraak";
  if (type === "DELIVERY") return "Levering";
  return type;
}

function formatAppointmentStatus(status: string) {
  if (status === "SCHEDULED") return "Gepland";
  if (status === "COMPLETED") return "Afgerond";
  if (status === "CANCELLED") return "Geannuleerd";
  if (status === "NO_SHOW") return "Niet komen opdagen";
  return status;
}

function toDateTimeLocalValue(value: Date | null) {
  if (!value) return "";

  const offset = value.getTimezoneOffset();
  const localDate = new Date(value.getTime() - offset * 60_000);

  return localDate.toISOString().slice(0, 16);
}

function SectionTitle({ title }: { title: string }) {
  return <h2 className="text-lg font-bold text-black">{title}</h2>;
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-black/10 bg-panel p-4">
      <p className="text-xs uppercase tracking-[0.2em] text-black/45">{label}</p>
      <p className="mt-2 text-lg font-bold text-black">{value}</p>
    </div>
  );
}

function TextBlock({ title, text }: { title: string; text: string }) {
  return (
    <div className="mt-10">
      <SectionTitle title={title} />
      <div className="mt-4 rounded-2xl border border-black/10 bg-panel p-5">
        <p className="text-sm leading-7 text-black/75">{text}</p>
      </div>
    </div>
  );
}

function OverviewBlock({
  title,
  children
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-[28px] border border-black/10 bg-card p-5 sm:p-8 shadow-[0_20px_60px_rgba(0,0,0,0.08)]">
      <h2 className="text-xl font-bold text-black">{title}</h2>
      <div className="mt-6 flex flex-col gap-4">{children}</div>
    </div>
  );
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="rounded-2xl border border-dashed border-black/12 bg-hover p-4 text-sm text-black/55">
      {text}
    </div>
  );
}