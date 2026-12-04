// Where the speaking character's feeling comes from, for their sheet. The lorebook's mood lines
// say what they feel; these say why: what the last thing that happened meant to them, any hurt
// they have been carrying since earlier, how worn they are, and how they feel about the person
// underneath it all. A mood handed over with no cause is only a tone to put on; a mood with its
// reasons is something a character can think about, hold to, or change their mind about.
// These are facts about the character's state. What they do with them is theirs. Pure.
import { FROM_SCENE } from "../story/engineState.js";

const SOCIAL_MEANINGS = {
  acceptance: "being accepted",
  rejection: "being turned away",
  kindness: "a kindness",
  hostility: "an attack",
  praise: "praise",
  criticism: "being found fault with",
  intimacy: "closeness",
  conflict: "a clash",
  abandonment: "being left",
  repair: "an attempt to put things right",
};

// How far an appraisal field must sit from zero before it is worth saying.
const FELT_GOAL_IMPACT = 0.3;
const FELT_THREAT = 0.5;
const FELT_SAFETY = 0.5;
const FELT_NOVELTY = 0.5;
const FELT_LOSS_OF_CONTROL = -0.3;
// A hurt is "carried" once it has outlasted the turn it began in (a turn is two scenes: what
// happened, then the character's own reply).
const SCENES_BEFORE_A_HURT_IS_CARRIED = 2;
const WORN_DOWN_STRESS = 1;
// Scenes looked back over for the last thing that happened to the character.
const RECENT_SCENES_TO_CHECK = 2;

const REGARD_PHRASES = [
  { atLeast: 1.5, phrase: "is in love with" },
  { atLeast: 0.5, phrase: "is fond of" },
  { atLeast: -0.5, phrase: null },
  { atLeast: -1.5, phrase: "dislikes" },
  { atLeast: -Infinity, phrase: "despises" },
];

function joinedWithAnd(parts) {
  if (parts.length <= 1) {
    return parts.join("");
  }
  const allButLast = parts.slice(0, -1);
  return `${allButLast.join(", ")} and ${parts.at(-1)}`;
}

function qualitiesOf(appraisal) {
  const qualities = [];
  if (appraisal.goal_impact <= -FELT_GOAL_IMPACT) {
    qualities.push("it hurt");
  }
  if (appraisal.goal_impact >= FELT_GOAL_IMPACT) {
    qualities.push("it felt good");
  }
  if (appraisal.threat >= FELT_THREAT) {
    qualities.push("it felt like a threat");
  }
  if (appraisal.safety >= FELT_SAFETY) {
    qualities.push("it felt safe");
  }
  if (appraisal.novelty >= FELT_NOVELTY) {
    qualities.push("it came out of nowhere");
  }
  if (appraisal.control <= FELT_LOSS_OF_CONTROL) {
    qualities.push("it was out of their hands");
  }
  return qualities;
}

// The newest scene that happened to the character, as against one that was their own reply.
function lastThingThatHappened(engineState) {
  const recentScenes = engineState.ledger.slice(-RECENT_SCENES_TO_CHECK).reverse();
  return recentScenes.find((entry) => entry.from === FROM_SCENE) ?? null;
}

function describeLastScene(name, engineState) {
  const lastScene = lastThingThatHappened(engineState);
  if (!lastScene) {
    return "";
  }
  const meaning = SOCIAL_MEANINGS[lastScene.appraisal.social];
  const qualities = joinedWithAnd(qualitiesOf(lastScene.appraisal));
  if (meaning && qualities) {
    return `- What just happened reached ${name} as ${meaning}: ${qualities}.`;
  }
  if (meaning) {
    return `- What just happened reached ${name} as ${meaning}.`;
  }
  if (qualities) {
    return `- What just happened mattered to ${name}: ${qualities}.`;
  }
  return "";
}

function describeCarriedHurt(name, engineState) {
  const hurt = engineState.hurt;
  if (!hurt || engineState.scene - hurt.since < SCENES_BEFORE_A_HURT_IS_CARRIED) {
    return "";
  }
  const meaning = SOCIAL_MEANINGS[hurt.social];
  let origin = "";
  if (meaning) {
    origin = `, from ${meaning}`;
  }
  return (
    `- This did not start just now. ${name} has been carrying a hurt since earlier${origin}, ` +
    "and nothing since has settled it."
  );
}

function describeStrain(name, engineState) {
  if (engineState.stress < WORN_DOWN_STRESS) {
    return "";
  }
  return `- ${name} has been under strain for a while and is nearer their edge than usual.`;
}

function regardPhrase(regard) {
  return REGARD_PHRASES.find((entry) => regard >= entry.atLeast).phrase;
}

function describeRegard(name, playerName, regard) {
  const phrase = regardPhrase(regard);
  if (!playerName || !phrase) {
    return "";
  }
  return (
    `- Underneath whatever this moment brings, ${name} ${phrase} ${playerName}. That is a ` +
    "lasting feeling. A mood doesn't undo it, and it doesn't undo the mood: both are true at once."
  );
}

// engineState: the character's story-engine state in this chat (story/engineState.js).
// Returns the lines, heading first, or [] when there is nothing to say.
export function describeFeeling({ name, playerName = "", regard = 0, engineState }) {
  const lines = [
    describeLastScene(name, engineState),
    describeCarriedHurt(name, engineState),
    describeStrain(name, engineState),
    describeRegard(name, playerName, regard),
  ].filter(Boolean);
  if (lines.length === 0) {
    return [];
  }
  return [`Where ${name}'s feeling comes from:`, ...lines];
}
