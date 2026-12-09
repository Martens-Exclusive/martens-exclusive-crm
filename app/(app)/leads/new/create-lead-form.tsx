"use client";

import { useActionState, useRef, useState } from "react";

import { createLead, type CreateLeadState } from "../actions";
import { NeedsAnalysisFields } from "../needs-analysis-fields";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { normalizeKey, parseLeadMail, sourceMatchKeys } from "@/lib/lead-mail-parser";
import { Input } from "@/components/ui/input";
import type { LeadPriority, LeadStatus } from "@/lib/lead-status";
import { dateSuggestions, inDays, suggestionChipClass, titleSuggestions } from "@/lib/task-suggestions";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

type Option = {
  value: string;
  label: string;
};

type CreateLeadFormProps = {
  sources: Option[];
  users: Array<{ id: string; firstName: string; lastName: string }>;
  vehicles: Array<{
    id: string;
    brand: string;
    model: string;
    variant: string | null;
    stockNumber: string;
  }>;
  statuses: Array<{ value: LeadStatus; label: string }>;
  priorities: Array<{ value: LeadPriority; label: string }>;
};

const initialState: CreateLeadState = {};

export function CreateLeadForm({
  sources,
  users,
  vehicles,
  statuses,
  priorities
}: CreateLeadFormProps) {
  const [state, formAction, isPending] = useActionState(createLead, initialState);
  const [showNeeds, setShowNeeds] = useState(false);
  const [taskTitle, setTaskTitle] = useState("");
  const [followUpAt, setFollowUpAt] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  const [mailText, setMailText] = useState("");
  const [mailNote, setMailNote] = useState<{ tone: "ok" | "warn"; lines: string[] } | null>(null);

  function setField(form: HTMLFormElement, name: string, value: string) {
    const element = form.elements.namedItem(name);

    if (
      value &&
      (element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement ||
        element instanceof HTMLSelectElement)
    ) {
      element.value = value;
      return true;
    }

    return false;
  }

  function fillFromMail() {
    const form = formRef.current;

    if (!form || !mailText.trim()) {
      setMailNote({ tone: "warn", lines: ["Plak eerst de tekst van een mail."] });
      return;
    }

    const parsed = parseLeadMail(mailText);
    const filled: string[] = [];
    const lines: string[] = [];

    if (setField(form, "firstName", parsed.firstName) || setField(form, "lastName", parsed.lastName)) {
      setField(form, "firstName", parsed.firstName);
      setField(form, "lastName", parsed.lastName);
      filled.push("naam");
    }

    if (setField(form, "phone", parsed.phone)) filled.push("telefoon");
    if (setField(form, "email", parsed.email)) filled.push("e-mail");
    if (setField(form, "city", parsed.city)) filled.push("gemeente");
    if (setField(form, "interestedBrand", parsed.interestedBrand)) filled.push("merk");
    setField(form, "interestedModel", parsed.interestedModel);
    if (setField(form, "customerMessage", parsed.customerMessage)) filled.push("bericht");
    setField(form, "internalNotes", parsed.internalNotes);

    // Bron kiezen uit de bestaande lijst.
    const sourceSelect = form.elements.namedItem("sourceId");

    if (parsed.source && sourceSelect instanceof HTMLSelectElement) {
      const keys = sourceMatchKeys[parsed.source];
      const option = Array.from(sourceSelect.options).find(
        (item) => item.value && keys.some((key) => normalizeKey(item.text).includes(key))
      );

      if (option) {
        sourceSelect.value = option.value;
        filled.push(`bron ${option.text}`);
      } else {
        lines.push(`De bron ${parsed.sourceLabel} staat niet in je lijst. Kies ze zelf.`);
      }
    }

    // Wagen uit je stock, enkel als er precies één past.
    const haystack = normalizeKey(parsed.vehicleText);
    const matches = haystack
      ? vehicles.filter(
          (vehicle) =>
            haystack.includes(normalizeKey(vehicle.brand)) && haystack.includes(normalizeKey(vehicle.model))
        )
      : [];

    if (matches.length === 1 && setField(form, "primaryVehicleId", matches[0].id)) {
      filled.push(`wagen ${matches[0].stockNumber}`);
    }

    lines.unshift(
      `${parsed.sourceLabel ? `Herkend: ${parsed.sourceLabel}. ` : ""}${
        filled.length ? `Ingevuld: ${filled.join(", ")}.` : "Er is niets ingevuld."
      }`
    );
    lines.push(...parsed.warnings);

    setMailNote({ tone: parsed.warnings.length || !filled.length ? "warn" : "ok", lines });
  }

  return (
    <form ref={formRef} action={formAction} className="grid gap-6 lg:grid-cols-[1.4fr_0.8fr]">
      <section className="rounded-[32px] border border-black/10 bg-card p-5 sm:p-8 shadow-[0_20px_60px_rgba(33,32,29,0.08)] lg:col-span-2">
        <h2 className="text-lg font-semibold text-black">Plak een mail</h2>
        <p className="mt-1 text-xs text-black/50">
          Kopieer de hele mail (met onderwerp) uit je mailprogramma. Het formulier vult zich in en jij
          controleert voor je opslaat. Werkt voor de website, AutoScout24 en Views.
        </p>

        <textarea
          value={mailText}
          onChange={(event) => setMailText(event.target.value)}
          rows={5}
          placeholder="Plak hier de mail..."
          className="mt-4 w-full rounded-xl border border-black/10 bg-white px-4 py-3 text-sm text-black outline-none placeholder:text-black/40 focus:border-black focus:ring-1 focus:ring-black/20"
        />

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={fillFromMail}
            className="rounded-2xl border border-black/15 bg-black px-5 py-3 text-sm font-semibold text-white transition hover:bg-black/80"
          >
            Formulier invullen
          </button>

          {mailText ? (
            <button
              type="button"
              onClick={() => {
                setMailText("");
                setMailNote(null);
              }}
              className="rounded-2xl border border-black/15 px-5 py-3 text-sm font-semibold text-black transition hover:bg-black/5"
            >
              Wissen
            </button>
          ) : null}
        </div>

        {mailNote ? (
          <div
            className={
              mailNote.tone === "ok"
                ? "mt-4 rounded-2xl border border-black/10 bg-hover px-4 py-3 text-sm text-black"
                : "mt-4 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            }
          >
            {mailNote.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        ) : null}
      </section>

      <section className="rounded-[32px] border border-black/10 bg-card p-5 sm:p-8 shadow-[0_20px_60px_rgba(33,32,29,0.08)]">
        <h2 className="text-lg font-semibold text-black">Klantgegevens</h2>

        <div className="mt-6 grid gap-5 md:grid-cols-2">
          <Field label="Voornaam">
            <Input name="firstName" required />
          </Field>

          <Field label="Achternaam">
            <Input name="lastName" required />
          </Field>

          <Field label="Telefoon" hint="Minstens telefoon of e-mail is verplicht.">
            <Input name="phone" />
          </Field>

          <Field label="E-mail" hint="Minstens telefoon of e-mail is verplicht.">
            <Input name="email" type="email" />
          </Field>
        </div>

        <div className="mt-8 border-t border-black/10 pt-6">
          <h3 className="text-sm font-bold uppercase tracking-[0.25em] text-black/45">
            Adresgegevens
          </h3>

          <div className="mt-5 grid gap-5 md:grid-cols-[1fr_0.45fr]">
            <Field label="Straat">
              <Input name="street" />
            </Field>

            <Field label="Huisnummer">
              <Input name="houseNumber" />
            </Field>
          </div>

          <div className="mt-5 grid gap-5 md:grid-cols-[0.45fr_1fr]">
            <Field label="Postcode">
              <Input name="postalCode" />
            </Field>

            <Field label="Gemeente">
              <Input name="city" />
            </Field>
          </div>

          <div className="mt-5">
            <Field label="Land">
              <Input name="country" defaultValue="België" />
            </Field>
          </div>
        </div>

        <div className="mt-6 grid gap-5">
          <Field label="Bericht van klant">
            <Textarea name="customerMessage" rows={4} />
          </Field>

          <Field label="Interne notities">
            <Textarea name="internalNotes" rows={4} />
          </Field>
        </div>

        <div className="mt-8 border-t border-black/10 pt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold uppercase tracking-[0.25em] text-black/45">
                Behoefteanalyse
              </h3>
              <p className="mt-1 text-xs text-black/50">
                Optioneel. Wordt mee opgeslagen met de lead. Je kan ze ook later invullen op de
                leadfiche.
              </p>
            </div>

            <button
              type="button"
              aria-expanded={showNeeds}
              onClick={() => setShowNeeds((value) => !value)}
              className="rounded-2xl border border-black/15 bg-black px-5 py-3 text-sm font-semibold text-white transition hover:bg-black/80"
            >
              {showNeeds ? "– Behoefteanalyse inklappen" : "+ Behoefteanalyse invullen"}
            </button>
          </div>

          {/* Blijft altijd in het formulier staan (alleen verborgen), zodat wat je al typte niet verdwijnt bij inklappen. */}
          <div className={showNeeds ? "mt-6" : "hidden"}>
            <NeedsAnalysisFields />
          </div>
        </div>
      </section>

      <section className="rounded-[32px] border border-black/10 bg-card p-5 sm:p-8 shadow-[0_20px_60px_rgba(33,32,29,0.08)]">
        <h2 className="text-lg font-semibold text-black">Leadinformatie</h2>

        <div className="mt-6 flex flex-col gap-5">
          <Field label="Bron">
            <Select name="sourceId" required defaultValue="">
              <option value="" disabled>
                Kies een bron
              </option>
              {sources.map((source) => (
                <option key={source.value} value={source.value}>
                  {source.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Verkoper">
            <Select name="assignedUserId" required defaultValue="">
              <option value="" disabled>
                Kies een verkoper
              </option>
              {users.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.firstName} {user.lastName}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Geïnteresseerde wagen" hint="Enkel als het om een wagen uit je huidige stock gaat.">
            <Select name="primaryVehicleId" defaultValue="">
              <option value="">Nog niet gekozen</option>
              {vehicles.map((vehicle) => (
                <option key={vehicle.id} value={vehicle.id}>
                  {vehicle.brand} {vehicle.model}
                  {vehicle.variant ? ` ${vehicle.variant}` : ""} ({vehicle.stockNumber})
                </option>
              ))}
            </Select>
          </Field>

          <div className="grid gap-5 md:grid-cols-2">
            <Field label="Merk interesse" hint="Ook als die wagen nu niet in stock staat.">
              <Input name="interestedBrand" />
            </Field>

            <Field label="Model interesse">
              <Input name="interestedModel" />
            </Field>
          </div>

          <Field label="Status">
            <Select name="status" defaultValue="NEW">
              {statuses.map((status) => (
                <option key={status.value} value={status.value}>
                  {status.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Prioriteit">
            <Select name="priority" defaultValue="NORMAL">
              {priorities.map((priority) => (
                <option key={priority.value} value={priority.value}>
                  {priority.label}
                </option>
              ))}
            </Select>
          </Field>

          <div className="flex flex-col gap-5 rounded-2xl border border-black/10 bg-panel p-4 md:col-span-2">
            <p className="text-sm font-semibold text-black">Eerste stap (optioneel)</p>

            <Field
              label="Wat moet er gebeuren?"
              hint="Optioneel. Dit wordt de eerste taak van de lead. Vrij in te vullen, de knoppen zijn enkel voorbeelden."
            >
              <Input
                name="taskTitle"
                value={taskTitle}
                onChange={(event) => setTaskTitle(event.target.value)}
                placeholder="Bv. Terugbellen, offerte opvolgen, ..."
              />
              <div className="mt-2 flex flex-wrap gap-2">
                {titleSuggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => setTaskTitle(suggestion)}
                    className={suggestionChipClass(taskTitle === suggestion)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
              {state.errors?.taskTitle ? (
                <span className="text-xs text-red-700">{state.errors.taskTitle[0]}</span>
              ) : null}
            </Field>

            <Field label="Wanneer?">
              <Input
                name="nextFollowUpAt"
                type="datetime-local"
                value={followUpAt}
                onChange={(event) => setFollowUpAt(event.target.value)}
              />
              <div className="mt-2 flex flex-wrap gap-2">
                {dateSuggestions.map((suggestion) => {
                  const value = inDays(suggestion.days);

                  return (
                    <button
                      key={suggestion.label}
                      type="button"
                      onClick={() => setFollowUpAt(value)}
                      className={suggestionChipClass(followUpAt === value)}
                    >
                      {suggestion.label}
                    </button>
                  );
                })}
              </div>
              {state.errors?.nextFollowUpAt ? (
                <span className="text-xs text-red-700">{state.errors.nextFollowUpAt[0]}</span>
              ) : null}
            </Field>
          </div>

          <label className="flex items-center gap-3 rounded-2xl border border-black/10 bg-hover px-4 py-3 text-sm text-black">
            <input name="financeInterest" type="checkbox" className="h-4 w-4" />
            Interesse in financiering
          </label>

          <label className="flex items-center gap-3 rounded-2xl border border-black/10 bg-hover px-4 py-3 text-sm text-black">
            <input name="tradeInInterest" type="checkbox" className="h-4 w-4" />
            Overname voertuig
          </label>

          <label className="flex items-center gap-3 rounded-2xl border border-black/10 bg-hover px-4 py-3 text-sm text-black">
            <input name="storageInterest" type="checkbox" className="h-4 w-4" />
            Interesse in Car Storage
          </label>
        </div>

        {state.message ? (
          <div className="mt-6 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {state.message}
          </div>
        ) : null}

        <div className="mt-8 flex flex-col gap-3">
          <Button type="submit" disabled={isPending}>
            {isPending ? "Lead wordt opgeslagen..." : "Lead opslaan"}
          </Button>
        </div>
      </section>
    </form>
  );
}