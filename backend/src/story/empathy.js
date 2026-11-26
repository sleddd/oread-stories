// How a character takes the person's own feelings. When the newest message is about the person
// themselves ("I'm furious, my weekend was wasted") or sets a boundary ("no", "stop telling me
// what to do") rather than attacking the character, the
// scene isn't something done to the character, so it shouldn't land on them as an attack. How
// much they feel for the person instead comes from how they feel about them (`regard`, from
// despising −2 to in love +2) and from their temperament (warmth, steadiness, closeness). A
// character in love takes a hard day as concern and closeness; one who despises the person takes
// it much as it was said. Messages aimed at the character are appraised as they are.
// Being pushed away ("I want to be alone", "go away") is different: it is done to the character,
// and it hurts more the more they care. The emotion model can't tell, since it hears the
// speaker's feelings (often "desire" or "approval"), not what the words mean to the one sent
// away, so those messages are recognised here and read as rejection. Tuning lives in
// storyEngine.json, "empathy"; without that section nothing changes. Pure.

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

// Pushing the character away: asking to be alone, or telling them to go.
const PUSHING_AWAY_PHRASE = new RegExp(
  "\\b(want to be alone|wanna be alone|need to be alone|want some time alone|" +
    "need some time alone|want to be by myself|need to be by myself|leave me alone|leave me be|" +
    "go away|just go|please go|please leave|just leave|you should go|you should leave|" +
    "need space|need some space|want space|want some space|i want you to leave|" +
    "i want you to go|i need you to leave|i need you to go|don't want you here|" +
    "dont want you here|get out of my (room|house|face|sight))\\b",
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

// True when the message pushes the character away, such as "I want to be alone" or "go away".
export function pushesAway(eventText) {
  return PUSHING_AWAY_PHRASE.test(String(eventText ?? ""));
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

// Being sent away, as this character takes it: a hurt that grows with how much they care, a
// little agitation, less say in what happens, and no sense of safety. It reads as rejection.
export function appraisalWhenPushedAway(empathyConfig, appraisal, empathy) {
  const pushedAwayConfig = empathyConfig.pushedAway;
  const hurt = pushedAwayConfig.baseHurt + empathy * pushedAwayConfig.hurtPerCare;
  return {
    ...appraisal,
    goal_impact: rounded(-clampBetween(hurt, 0, 1)),
    control: -pushedAwayConfig.controlLoss,
    threat: rounded(empathy * pushedAwayConfig.threatPerCare),
    safety: 0,
    social: "rejection",
    empathy,
  };
}

// The appraisal for one character. Being pushed away lands on them; the person's own feelings
// or boundaries are felt through empathy; anything else is appraised as it is. Unchanged when
// the config has no empathy section.
export function appraisalForCharacter({ storyConfig, appraisal, eventText, character, values }) {
  const empathyConfig = storyConfig.empathy;
  if (!empathyConfig) {
    return appraisal;
  }
  const empathy = empathyOf(empathyConfig, values, character.regard ?? 0);
  if (empathyConfig.pushedAway && pushesAway(eventText)) {
    return appraisalWhenPushedAway(empathyConfig, appraisal, empathy);
  }
  if (!isAboutThemselves(eventText, character.name)) {
    return appraisal;
  }
  return appraisalAsFelt(empathyConfig, appraisal, empathy);
}
