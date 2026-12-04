// How a memory entry reads in the prompt: its short id (so the character can rewrite or remove
// it), then its text, what it is about and how the character felt when it formed. Memories were
// written by the model on earlier turns, so their text is neutralized here (memory search keeps
// reading the original entries).
import { neutralizePromptText } from "./promptSafety.js";

export function describeMemoryLine(shortId, entry) {
  const details = [];
  if (entry.about.length > 0) {
    details.push(`about ${entry.about.join(", ")}`);
  }
  if (entry.feeling) {
    details.push(`felt ${entry.feeling} at the time`);
  }
  let detailText = "";
  if (details.length > 0) {
    detailText = ` (${details.join("; ")})`;
  }
  return neutralizePromptText(`[${shortId}] ${entry.text}${detailText}`);
}

// Gives each entry a short id ("m1", "m2", …) for this turn. `shortIds` maps short id → entry
// id and is shared across the turn, so recalled memories continue the numbering.
export function assignShortIds(entries, shortIds) {
  return entries.map((entry) => {
    const existing = Object.entries(shortIds).find(([, entryId]) => entryId === entry.id);
    if (existing) {
      return { shortId: existing[0], entry };
    }
    const shortId = `m${Object.keys(shortIds).length + 1}`;
    shortIds[shortId] = entry.id;
    return { shortId, entry };
  });
}
