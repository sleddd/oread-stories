// How a character takes the person's own feelings. When the newest message is about the person
// themselves ("I'm furious, my weekend was wasted") or sets a boundary ("no", "stop telling me
// what to do") rather than attacking the character, the
// scene isn't something done to the character, so it shouldn't land on them as an attack. How
// much they feel for the person instead comes from how they feel about them (`regard`, from
// despising −2 to in love +2) and from their temperament (warmth, steadiness, closeness). A
// character in love takes a hard day as concern and closeness; one who despises the person takes
// it much as it was said. Messages aimed at the character are appraised as they are. Tuning
// lives in storyEngine.json, "empathy"; without that section nothing changes. Pure.

const SECOND_PERSON = /\b(you|your|yours|you're|youre|yourself|u|ur)\b/i;
const FIRST_PERSON = /\b(i|i'm|im|i've|ive|i'd|i'll|me|my|mine|myself)\b/i;
const NUMBER_OF_DECIMALS = 2;

// Saying no or setting a limit: a message that opens with a refusal, or holds a phrase that
// declines or asks the character to stop.
const OPENS_WITH_REFUSAL = new RegExp(
  "^\\W*(no|nope|nah|stop|don't|dont|enough|not now|not right now|leave it|drop it|" +
    "please don't|please stop)\\b",
  "i",
);
const DECLINING_PHRASE = new RegExp(
  "\\b(i don't want|i dont want|i do not want|i'd rather not|id rather not|i don't need|" +
    "i dont need|not right now|not now|leave it|drop it|stop asking|stop telling|" +
    "don't tell me|dont tell me|stop pushing|i said no|i'm working|im working|i'm busy|im busy)\\b",
  "i",
);

function rounded(value) {
  return Number(value.toFixed(NUMBER_OF_DECIMALS));
}

function clampBetween(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function escapedForPattern(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function namesCharacter(text, characterName) {
  const name = String(characterName ?? "").trim();
  if (!name) {
    return false;
  }
  return new RegExp(`\\b${escapedForPattern(name)}\\b`, "i").test(text);
}

// True when the message says no or sets a limit, such as "no", "not now" or "stop telling me
// what to do". Even when it is said to the character, a boundary is the person's own.
export function setsBoundary(eventText) {
  const text = String(eventText ?? "").trim();
  return OPENS_WITH_REFUSAL.test(text) || DECLINING_PHRASE.test(text);
}

// True when the message is the person's own: a boundary they set, or their own feelings aimed at
// no one in the scene.
export function isAboutThemselves(eventText, characterName) {
  const text = String(eventText ?? "");
  if (setsBoundary(text)) {
    return true;
  }
  if (SECOND_PERSON.test(text) || namesCharacter(text, characterName)) {
    return false;
  }
  return FIRST_PERSON.test(text);
}

// 0..1: how much this character feels for the person, from regard and temperament.
export function empathyOf(empathyConfig, personalityValues, regard = 0) {
  let empathy = empathyConfig.baseline + regard * empathyConfig.regardWeight;
  for (const [dial, weight] of Object.entries(empathyConfig.dialWeights)) {
    empathy += (personalityValues[dial] ?? 0) * weight;
  }
  return rounded(clampBetween(empathy, 0, 1));
}

function blended(asSaid, felt, empathy) {
  return rounded(asSaid * (1 - empathy) + felt * empathy);
}

// The appraisal as this character takes it. The more they feel for the person, the more their
// hurt becomes concern (a smaller dip in mood, no threat, no loss of control) and their opening
// up becomes closeness (social "intimacy", which over repeated scenes draws the character nearer
// rather than colder).
export function appraisalAsFelt(empathyConfig, appraisal, empathy) {
  const felt = {
    goal_impact: Math.min(appraisal.goal_impact, 0) * empathyConfig.concernShare,
    novelty: appraisal.novelty,
    control: 0,
    threat: 0,
    safety: Math.max(appraisal.safety, empathyConfig.trustSafety),
  };
  const asFelt = { ...appraisal };
  for (const [field, value] of Object.entries(felt)) {
    asFelt[field] = blended(appraisal[field], value, empathy);
  }
  if (empathy >= empathyConfig.closenessThreshold) {
    asFelt.social = "intimacy";
  }
  asFelt.empathy = empathy;
  return asFelt;
}

// The appraisal for one character: unchanged unless the message is about the person themselves
// and the config has an empathy section.
export function appraisalForCharacter({ storyConfig, appraisal, eventText, character, values }) {
  const empathyConfig = storyConfig.empathy;
  if (!empathyConfig || !isAboutThemselves(eventText, character.name)) {
    return appraisal;
  }
  const empathy = empathyOf(empathyConfig, values, character.regard ?? 0);
  return appraisalAsFelt(empathyConfig, appraisal, empathy);
}
