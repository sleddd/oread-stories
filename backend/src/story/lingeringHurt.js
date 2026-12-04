// A hurt and its resolution. Mood decay says how fast a feeling fades when nothing feeds it;
// that suits excitement or surprise, but not a hurt. A character whose mood sits well below
// where it rests is carrying something, and it doesn't lift just because a few turns pass or
// because the talk turns pleasant: it lifts as far as a scene makes them feel safe again (care,
// an apology, being met), and otherwise mostly holds. Until then pleasant things from outside
// reach them only partly. Their own change of heart is never held back: what a character says
// in their reply moves them in full. So a composed character can stay angry until it is
// answered, and a real apology can begin to clear it at once. Tuning lives in storyEngine.json
// under "moodDynamics.lingering"; without that section moods fade as they always did. Pure.
import { FROM_SCENE } from "./engineState.js";

const NO_SOCIAL_MEANING = "none";
const FULL_SETTLING = 1;

function clampToUnit(value) {
  return Math.max(0, Math.min(1, value));
}

// True when the mood's pleasure sits further below the resting mood than the margin allows.
export function isCarryingHurt(storyConfig, mood, baseline) {
  const lingering = storyConfig.moodDynamics.lingering;
  if (!lingering) {
    return false;
  }
  return mood.p < baseline.p - lingering.margin;
}

// 0..1: how much this scene eases a hurt, from how safe the character feels in it. A scene
// that is merely pleasant (a joke, a remark about the weather) doesn't answer anything.
export function reliefIn(appraisal) {
  return clampToUnit(appraisal.safety ?? 0);
}

// The share of the usual settling that happens this scene: all of it when the character isn't
// hurt, and between the configured hold and all of it, by the scene's relief, when they are.
export function settlingShare(storyConfig, { mood, baseline, appraisal }) {
  if (!isCarryingHurt(storyConfig, mood, baseline)) {
    return FULL_SETTLING;
  }
  const hold = storyConfig.moodDynamics.lingering.hold;
  return hold + (FULL_SETTLING - hold) * reliefIn(appraisal);
}

// The scene's push on the mood as a hurt character takes it. Good things that happen to them
// land only as far as the scene relieves the hurt; bad things, and anything in their own reply,
// land in full.
export function impulseWhileHurt(impulse, { share, from }) {
  if (from !== FROM_SCENE || impulse.p <= 0) {
    return impulse;
  }
  return { ...impulse, p: impulse.p * share };
}

function namedSocialMeaning(appraisal) {
  if (!appraisal.social || appraisal.social === NO_SOCIAL_MEANING) {
    return null;
  }
  return appraisal.social;
}

// The record of the hurt a character carries after a scene: when it began and what the scene
// that began it meant to them. Null once their mood is back near where it rests.
export function hurtAfterScene(storyConfig, { previousHurt, mood, baseline, appraisal, scene }) {
  if (!isCarryingHurt(storyConfig, mood, baseline)) {
    return null;
  }
  if (previousHurt) {
    return previousHurt;
  }
  return { since: scene, social: namedSocialMeaning(appraisal) };
}
