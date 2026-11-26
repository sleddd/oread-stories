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
