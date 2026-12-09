"use client";

import { useState } from "react";

// Kopieert een kant-en-klaar bericht naar het klembord, om zelf te plakken in WhatsApp of een mail.
export function CopyMessageButton({ message }: { message: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Kopiëren niet toegestaan in deze browser: de tekst staat ook als titel op de knop.
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      title={message}
      className="rounded-2xl border border-black/15 bg-white px-4 py-2 text-sm font-semibold text-black transition hover:bg-hover"
    >
      {copied ? "Bericht gekopieerd" : "Kopieer bericht"}
    </button>
  );
}
