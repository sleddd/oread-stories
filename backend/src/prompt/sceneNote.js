// The per-turn scene note, added after the newest user message. It carries everything about this
// moment: the real-world time, the scene snapshot, who is here and how they feel, what each AI character is in the
// middle of, the world facts and notes that came up, the main speaker's full sheet and anything
// they recalled. It changes every turn, so it stays out of the cached prefix.
import { describeScene } from "./describeScene.js";
import { describeWorldNote } from "./worldNotes.js";
import { describeWorldFact } from "./worldState.js";

const NOTE_OPENING = "[Scene note: for you only. Never quote it or mention it.]";

function describePresent({ presentCharacters, playerName }) {
  const descriptions = presentCharacters.map(({ character, moodLabel }) => {
    return `${character.name} (feeling ${moodLabel})`;
  });
  let line = `Characters you play in this scene: ${descriptions.join(", ")}.`;
  if (playerName) {
    line += ` ${playerName} is here too.`;
  }
  return line;
}

function describeThreads(presentCharacters) {
  const lines = [];
  for (const { character } of presentCharacters) {
    const thread = character.memory.find((entry) => entry.kind === "thread");
    if (thread) {
      lines.push(`- ${character.name}: ${thread.text}`);
    }
  }
  if (lines.length === 0) {
    return "";
  }
  return ["What each of them is in the middle of:", ...lines].join("\n");
}

function describeList(heading, items, describeItem) {
  if (items.length === 0) {
    return "";
  }
  return [heading, ...items.map(describeItem)].join("\n");
}

function describeRecall(recall) {
  if (!recall) {
    return "";
  }
  const heading = `What ${recall.characterName} finds when reaching for "${recall.query}":`;
  if (recall.memoryLines.length === 0) {
    return `${heading}\nNothing comes back. Don't write a recall line again this turn.`;
  }
  return [heading, ...recall.memoryLines, "Don't write a recall line again this turn."].join("\n");
}

// Phrases the writer can't stand. Stated every turn, next to the instruction to write, because
// a rule buried in the system prompt is the first thing a model forgets.
function describeBannedPhrases(bannedPhrases) {
  if (bannedPhrases.length === 0) {
    return "";
  }
  const quotedPhrases = bannedPhrases.map((phrase) => `"${phrase}"`);
  return (
    `Never write any of these words or phrases, or close variations of them: ` +
    `${quotedPhrases.join(", ")}. Say what you mean another way.`
  );
}

// The story's own rules, from the system prompt, restated every turn for the same reason.
function describeStoryRules(storyRules) {
  if (storyRules.length === 0) {
    return "";
  }
  const bulletedRules = storyRules.map((rule) => `- ${rule}`);
  return ["Keep to the rules of this story in this reply:", ...bulletedRules].join("\n");
}

// The scene note's last line. The notes-only request (services/missingNotes.js) leaves it out,
// since there the reply is already written.
export function replyInstruction(speakerName) {
  return `Write this reply as ${speakerName}. Begin with [[speaker: ${speakerName}]].`;
}

// presentCharacters: [{ character, moodLabel }] for the AI characters in the scene.
// recall: { characterName, query, memoryLines } or null.
// timeNote: the real-world time line (prompt/describeTime.js), or "" to leave it out.
// bannedPhrases: words and phrases from Settings that no reply may use.
// storyRules: the story's own rules, restated so they aren't forgotten.
export function buildSceneNote({
  scene,
  timeNote = "",
  presentCharacters,
  playerName,
  worldFacts,
  worldNotes,
  characterSheet,
  speakerName,
  recall = null,
  bannedPhrases = [],
  storyRules = [],
}) {
  const sections = [
    NOTE_OPENING,
    timeNote,
    describeScene(scene),
    describePresent({ presentCharacters, playerName }),
    describeThreads(presentCharacters),
    describeList("How the world stands:", worldFacts, describeWorldFact),
    describeList("From the world notes:", worldNotes, describeWorldNote),
    characterSheet,
    describeRecall(recall),
    describeStoryRules(storyRules),
    describeBannedPhrases(bannedPhrases),
    replyInstruction(speakerName),
  ];
  return sections.filter(Boolean).join("\n\n");
}
