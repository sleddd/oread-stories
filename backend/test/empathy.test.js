// How characters take the person's own feelings: a message about themselves (not aimed at the
// character) lands as concern in one who loves them and much as it was said in one who despises
// them; a message aimed at the character is appraised as it is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp, drain } from "./helpers.js";
import { loadStoryConfig } from "../src/story/loadStoryConfig.js";
import {
  appraisalAsFelt,
  appraisalForCharacter,
  empathyOf,
  isAboutThemselves,
  pushesAway,
  setsBoundary,
} from "../src/story/empathy.js";

const storyConfig = loadStoryConfig();
const empathyConfig = storyConfig.empathy;
const ANGRY_DAY = { anger: 0.8, annoyance: 0.5, disappointment: 0.4, neutral: 0.1 };
const VENTING = "I'm so angry, I spent all weekend on my portfolio and it's still bad.";
const AIMED_AT_HIM = "I'm so angry at you, Liam.";

test("a message is about the person themselves only when it isn't aimed at the character", () => {
  assert.equal(isAboutThemselves(VENTING, "Liam"), true);
  assert.equal(isAboutThemselves(AIMED_AT_HIM, "Liam"), false);
  assert.equal(isAboutThemselves("I can't stand your attitude", "Liam"), false);
  assert.equal(isAboutThemselves("Liam, my day was awful", "Liam"), false);
  assert.equal(isAboutThemselves("*draws a knife* Hand it over.", "Mara"), false);
});

test("saying no or setting a limit is the person's own, never an attack on the character", () => {
  for (const boundary of [
    "no",
    "No.",
    "no I am working.",
    "I don't want to talk about it right now",
    "stop telling me what to do",
    "Please don't cook for me, Liam.",
    "not now",
  ]) {
    assert.equal(setsBoundary(boundary), true, boundary);
    assert.equal(isAboutThemselves(boundary, "Liam"), true, boundary);
  }
  assert.equal(setsBoundary("I know a great place for noodles"), false);
  assert.equal(setsBoundary("Nobody came to the party"), false);
});

test("how much a character feels for the person follows regard first, then temperament", () => {
  const warm = { communion: 2, reactivity: -1, attach_avoidance: -1 };
  const cold = { communion: -2, reactivity: 2, attach_avoidance: 2 };
  const inLove = empathyOf(empathyConfig, warm, 2);
  const neutral = empathyOf(empathyConfig, {}, 0);
  const despising = empathyOf(empathyConfig, cold, -2);
  assert.ok(inLove > 0.9, `in love and warm: ${inLove}`);
  assert.ok(neutral > 0.3 && neutral < 0.5, `neutral: ${neutral}`);
  assert.equal(despising, 0);
  assert.ok(empathyOf(empathyConfig, cold, 2) < inLove, "a volatile lover still bristles a bit");
});

test("the more a character feels for the person, the more a hard moment becomes concern", () => {
  const hurt = {
    goal_impact: -0.9,
    novelty: 0.1,
    control: -0.6,
    threat: 0.8,
    safety: 0,
    social: "hostility",
  };
  const felt = appraisalAsFelt(empathyConfig, hurt, 1);
  assert.equal(felt.threat, 0);
  assert.equal(felt.control, 0);
  assert.ok(felt.goal_impact > hurt.goal_impact && felt.goal_impact < 0, "concern, not hurt");
  assert.equal(felt.social, "intimacy");
  const asSaid = appraisalAsFelt(empathyConfig, hurt, 0);
  assert.equal(asSaid.threat, hurt.threat);
  assert.equal(asSaid.social, "hostility");
  const character = { name: "Liam", regard: 2 };
  const aimed = appraisalForCharacter({
    storyConfig,
    appraisal: hurt,
    eventText: AIMED_AT_HIM,
    character,
    values: {},
  });
  assert.equal(aimed, hurt, "a message aimed at him is appraised as it is");
});

// A story with one AI character, given a regard, and a classifier that hears anger.
async function moodAfterVenting({ regard, message = VENTING }) {
  const emotionClassifier = { classify: async () => ANGRY_DAY };
  const { services } = makeApp({ storyConfig, emotionClassifier });
  const story = await services.stories.create({ title: "The House" });
  const liam = await services.cast.create(story.id, { name: "Liam", role: "ai", regard });
  const chat = await services.chats.create({ storyId: story.id });
  const events = await drain(services.chats.send(chat.id, message));
  const engineEvent = events.find((event) => event.type === "engine");
  const played = engineEvent.characters.find((entry) => entry.characterId === liam.id);
  return played;
}

test("venting about your day leaves a character in love concerned, not angry", async () => {
  const inLove = await moodAfterVenting({ regard: 2 });
  const despising = await moodAfterVenting({ regard: -2 });
  assert.equal(inLove.engine.lastAppraisal.social, "intimacy");
  assert.ok(inLove.engine.lastAppraisal.threat <= 0.1, "no real threat to him");
  assert.notEqual(despising.engine.lastAppraisal.social, "intimacy");
  assert.ok(
    inLove.engine.stress < despising.engine.stress / 2,
    `her hard day barely stresses him: ${inLove.engine.stress} vs ${despising.engine.stress}`,
  );
  assert.ok(
    inLove.personality.personality.mood.a < despising.personality.personality.mood.a,
    "the one who loves her stays calmer",
  );

  const aimedAtHim = await moodAfterVenting({ regard: 2, message: AIMED_AT_HIM });
  assert.notEqual(aimedAtHim.engine.lastAppraisal.social, "intimacy");
  assert.ok(aimedAtHim.engine.stress > 0, "anger aimed at him still lands on him");
});

// What the emotion model really hears in "I want to be alone": the speaker's desire, not what it
// means to the one sent away.
const WANTING_TO_BE_ALONE = { desire: 0.54, neutral: 0.25, sadness: 0.12 };

test("asking to be alone or telling the character to go is recognised as pushing them away", () => {
  for (const message of [
    "I want to be alone.",
    "I want to be alone, Liam.",
    "Leave me alone.",
    "Please just go.",
    "Go away",
    "I need some space right now",
    "I don't want you here.",
  ]) {
    assert.equal(pushesAway(message), true, message);
  }
  for (const message of [
    "no I am working.",
    "not now",
    "I just got home",
    "Let's go to the market",
    "I was alone all day and it was awful",
  ]) {
    assert.equal(pushesAway(message), false, message);
  }
});

test("being pushed away hurts, and hurts more the more the character cares", () => {
  const reading = { goal_impact: 0.2, novelty: 0, control: 0, threat: 0, safety: 0.3 };
  function felt(regard) {
    return appraisalForCharacter({
      storyConfig,
      appraisal: { ...reading, social: "intimacy" },
      eventText: "I want to be alone.",
      character: { name: "Liam", regard },
      values: {},
    });
  }
  const inLove = felt(2);
  const neutral = felt(0);
  const despising = felt(-2);
  for (const appraisal of [inLove, neutral, despising]) {
    assert.equal(appraisal.social, "rejection");
    assert.ok(appraisal.goal_impact < 0);
    assert.equal(appraisal.safety, 0);
  }
  assert.ok(inLove.goal_impact < neutral.goal_impact, "it hurts the one who loves her most");
  assert.ok(neutral.goal_impact < despising.goal_impact);
});

test("telling a character in love you want to be alone lowers his mood", async () => {
  const emotionClassifier = { classify: async () => WANTING_TO_BE_ALONE };
  const { services } = makeApp({ storyConfig, emotionClassifier });
  const story = await services.stories.create({ title: "The House" });
  const liam = await services.cast.create(story.id, { name: "Liam", role: "ai", regard: 2 });
  const moodBefore = (await services.cast.personalityOf(story.id, liam.id).get()).mood;
  const chat = await services.chats.create({ storyId: story.id });
  const events = await drain(services.chats.send(chat.id, "I want to be alone."));
  const sceneEvent = events.find((event) => event.type === "engine");
  const played = sceneEvent.characters.find((entry) => entry.characterId === liam.id);
  assert.equal(played.engine.lastAppraisal.social, "rejection");
  assert.ok(played.personality.personality.mood.p < moodBefore.p, "he is hurt by it");
});
