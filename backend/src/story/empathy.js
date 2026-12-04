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
// away, so those messages are recognised here and read as rejection.
// Two more things are done to the character and misheard the same way. Being struck ("*slaps
// you*", "*I stomp on your toe*") is usually written as a flat description, which the emotion
// model calls neutral; it is recognised by its words and lands as hostility. And an apology
// carries the speaker's remorse and sadness, which would land on the character as a loss; to a
// character who is carrying a hurt it is repair instead, the thing that lets the hurt ease.
// Tuning lives in storyEngine.json, "empathy"; without that section nothing changes. Pure.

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

// Striking the character: a violent verb with the character (by name, or as "you") on the end
// of it within a few words. "you hit the nail on the head" has no one on the end of it.
const STRIKING_VERBS =
  "slap|slaps|slapped|slapping|smack|smacks|smacked|smacking|punch|punches|punched|punching|" +
  "hit|hits|hitting|kick|kicks|kicked|kicking|shove|shoves|shoved|shoving|stomp|stomps|" +
  "stomped|stomping|stamp|stamps|stamped|stamping|strike|strikes|struck|striking|headbutt|" +
  "headbutts|headbutted|tackle|tackles|tackled|tackling|barrel|barrels|barrelled|barreled|" +
  "barrelling|barreling";
const MAX_WORDS_BEFORE_TARGET = 3;
const SECOND_PERSON_TARGET = "you|your|yours";
// A blow that is play, that didn't happen, or is only being talked about or apologised for
// isn't one.
const NOT_A_REAL_BLOW = new RegExp(
  "\\b(playful|playfully|gently|lightly|softly|teasing|teasingly|jokingly|mock|pretend|" +
    "pretends|pretending|almost|nearly|never|not|won't|wont|wouldn't|wouldnt|couldn't|couldnt|" +
    "didn't|didnt|don't|dont|accidentally|accident|sorry|apologise|apologize|forgive)\\b|" +
    "\\bhit (you|me) up\\b",
  "i",
);
const REMORSE_LABEL = "remorse";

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

function strikingPattern(target) {
  const wordsBetween = `(?:\\s+\\S+){0,${MAX_WORDS_BEFORE_TARGET}}?`;
  return new RegExp(`\\b(${STRIKING_VERBS})\\b${wordsBetween}\\s+(${target})\\b`, "i");
}

function targetsOf(characterName) {
  const name = String(characterName ?? "").trim();
  if (!name) {
    return SECOND_PERSON_TARGET;
  }
  return `${SECOND_PERSON_TARGET}|${escapedForPattern(name)}`;
}

// True when the message hits, shoves or stamps on the character, such as "*slaps you*" or
// "*I stomp on Liam's toe*". Play, near misses and blows only talked about don't count.
export function strikes(eventText, characterName) {
  const text = String(eventText ?? "");
  if (NOT_A_REAL_BLOW.test(text)) {
    return false;
  }
  return strikingPattern(targetsOf(characterName)).test(text);
}

// How strongly the emotion model heard remorse in the message, 0 when it isn't among the
// strongest emotions.
function remorseIn(appraisal) {
  const emotions = appraisal.emotions ?? [];
  return emotions.find((emotion) => emotion.label === REMORSE_LABEL)?.score ?? 0;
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

// Being struck, as this character takes it: at least this much hurt and threat however flatly
// the act was written, and no sense of safety. Whether it leaves them feeling they can answer
// it follows their agency: someone sure of themselves stands their ground (and is angry),
// someone yielding feels it is out of their hands (and is afraid).
export function appraisalWhenStruck(empathyConfig, appraisal, empathy, agency = 0) {
  const struckConfig = empathyConfig.struck;
  return {
    ...appraisal,
    goal_impact: Math.min(appraisal.goal_impact, -struckConfig.hurt),
    control: rounded(clampBetween(agency * struckConfig.controlPerAgency, -1, 1)),
    threat: Math.max(appraisal.threat, struckConfig.threat),
    safety: 0,
    social: "hostility",
    empathy,
  };
}

// An apology, as a character carrying a hurt takes it: something going right at last, and safe
// ground again. The stronger the remorse, the more it eases. It reads as repair.
export function appraisalWhenApologisedTo(empathyConfig, appraisal, empathy) {
  const apologyConfig = empathyConfig.apology;
  const remorse = remorseIn(appraisal);
  return {
    ...appraisal,
    goal_impact: rounded(remorse * apologyConfig.ease),
    control: Math.max(appraisal.control, 0),
    threat: 0,
    safety: rounded(Math.max(appraisal.safety, remorse * apologyConfig.safety)),
    social: "repair",
    empathy,
  };
}

function isApologyToTheHurt(empathyConfig, appraisal, carriesHurt) {
  const apologyConfig = empathyConfig.apology;
  if (!apologyConfig || !carriesHurt) {
    return false;
  }
  return remorseIn(appraisal) >= apologyConfig.minimumRemorse;
}

// The appraisal for one character. Being struck or pushed away lands on them; an apology eases
// a hurt they are carrying (`carriesHurt`); the person's own feelings or boundaries are felt
// through empathy; anything else is appraised as it is. Unchanged when the config has no
// empathy section.
export function appraisalForCharacter({
  storyConfig,
  appraisal,
  eventText,
  character,
  values,
  carriesHurt = false,
}) {
  const empathyConfig = storyConfig.empathy;
  if (!empathyConfig) {
    return appraisal;
  }
  const empathy = empathyOf(empathyConfig, values, character.regard ?? 0);
  if (empathyConfig.struck && strikes(eventText, character.name)) {
    return appraisalWhenStruck(empathyConfig, appraisal, empathy, values.agency ?? 0);
  }
  if (empathyConfig.pushedAway && pushesAway(eventText)) {
    return appraisalWhenPushedAway(empathyConfig, appraisal, empathy);
  }
  if (isApologyToTheHurt(empathyConfig, appraisal, carriesHurt)) {
    return appraisalWhenApologisedTo(empathyConfig, appraisal, empathy);
  }
  if (!isAboutThemselves(eventText, character.name)) {
    return appraisal;
  }
  return appraisalAsFelt(empathyConfig, appraisal, empathy);
}
