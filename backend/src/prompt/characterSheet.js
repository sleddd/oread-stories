// The main speaker's full sheet for this turn: who they are, their abilities and skills, how they
// speak and act (the lorebook rules for their current, effective dials), where their feeling
// comes from, their identity (and who they were before it changed) and the memories chosen for
// this moment. Only the speaking character gets a sheet, which keeps each request small.
import { promptRules } from "../lore/promptRules.js";
import { ABILITY_NAMES, MAX_ABILITY_SCORE, MAX_SKILL_LEVEL } from "../stories/limits.js";

// How many earlier senses of self are shown, newest last. The rest stay in the record.
const EARLIER_SELVES_SHOWN = 2;

function capitalized(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function describeAbilities(abilities) {
  const scores = ABILITY_NAMES.map((abilityName) => {
    return `${capitalized(abilityName)} ${abilities[abilityName]}`;
  });
  return `Abilities (1 to ${MAX_ABILITY_SCORE}): ${scores.join(", ")}`;
}

function describeSkill(skill) {
  const note = skill.note.trim();
  if (note) {
    return `${skill.name} ${skill.level} (${note})`;
  }
  return `${skill.name} ${skill.level}`;
}

function describeSkills(skills) {
  if (skills.length === 0) {
    return "Skills: none worth naming yet";
  }
  return `Skills (0 to ${MAX_SKILL_LEVEL}): ${skills.map(describeSkill).join(", ")}`;
}

function describeItem(item) {
  if (item.note) {
    return `${item.name} (${item.note})`;
  }
  return item.name;
}

function describeInventory(inventory = []) {
  if (inventory.length === 0) {
    return "Carrying: nothing worth naming";
  }
  return `Carrying: ${inventory.map(describeItem).join(", ")}`;
}

function identityOf(character) {
  return character.memory.find((entry) => entry.kind === "identity") ?? null;
}

function pushSection(lines, heading, text) {
  const trimmed = String(text ?? "").trim();
  if (trimmed) {
    lines.push(`${heading}: ${trimmed}`);
  }
}

// Who the character was before their sense of self last changed, so growth reads as growth
// and not as a character who was always this way.
function earlierSelfLines(name, identity) {
  const earlierSelves = (identity.earlier ?? []).slice(-EARLIER_SELVES_SHOWN);
  if (earlierSelves.length === 0) {
    return [];
  }
  const lines = earlierSelves.map((earlierSelf) => `- ${earlierSelf.text}`);
  return [`Who ${name} was before that changed, oldest first:`, ...lines];
}

// `personality` is the character's effective personality (with the story engine's mood and
// stress applied). `feelingLines` say where their feeling comes from (prompt/describeFeeling.js).
// `memoryLines` are the chosen memories, already described with short ids.
export function buildCharacterSheet({
  lore,
  character,
  personality,
  feelingLines = [],
  memoryLines,
}) {
  const name = character.name;
  const lines = [`Main speaker: ${name}`];
  pushSection(lines, `Who ${name} is`, character.summary);
  pushSection(lines, "Backstory", character.backstory);
  lines.push(describeAbilities(character.abilities));
  lines.push(describeSkills(character.skills));
  lines.push(describeInventory(character.inventory));
  lines.push(`How ${name} speaks, acts and carries themselves:`);
  lines.push(...promptRules(lore, personality));
  lines.push(...feelingLines);
  const identity = identityOf(character);
  if (identity) {
    lines.push(`${name}'s sense of self: ${identity.text}`);
    lines.push(...earlierSelfLines(name, identity));
  }
  if (memoryLines.length > 0) {
    lines.push(`What ${name} remembers right now:`);
    lines.push(...memoryLines);
  }
  return lines.join("\n");
}
