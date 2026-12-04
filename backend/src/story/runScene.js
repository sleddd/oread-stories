// One step of the story engine. Given the scene's appraisal, it updates stress, moves the mood,
// keeps track of any hurt the character is carrying, logs the scene, and drifts traits when a
// pattern repeats. `from` says whether the event happened to the character or was their own
// reply. Pure: returns new values.
import { baselineMood, moodImpulse, updateMood } from "./moodDynamics.js";
import { updateStress } from "./stress.js";
import { effectiveMetatraits } from "./effectivePersonality.js";
import { detectPatterns, driftValues } from "./traitDrift.js";
import { hurtAfterScene, impulseWhileHurt, settlingShare } from "./lingeringHurt.js";
import { FROM_SCENE, appendToLedger, addDrift, normalizeEngineState } from "./engineState.js";

export function runScene({
  lore,
  storyConfig,
  personality,
  engineState,
  appraisal,
  timestamp,
  from = FROM_SCENE,
}) {
  const previousState = normalizeEngineState(engineState);
  const stress = updateStress(storyConfig, previousState.stress, appraisal);
  const sceneNumber = previousState.scene + 1;
  const ledger = appendToLedger(
    previousState.ledger,
    { scene: sceneNumber, ts: timestamp, from, appraisal },
    storyConfig.ledgerLimit,
  );
  const stateAfterScene = {
    ...previousState,
    scene: sceneNumber,
    stress,
    lastAppraisal: appraisal,
    ledger,
  };

  // The mood responds with the stability the character has right now, frayed by stress.
  const masterDials = effectiveMetatraits(lore, storyConfig, personality.values, stateAfterScene);
  const baseline = baselineMood(lore, personality.values);
  const settling = settlingShare(storyConfig, { mood: personality.mood, baseline, appraisal });
  const mood = updateMood({
    storyConfig,
    mood: personality.mood,
    baseline,
    impulse: impulseWhileHurt(moodImpulse(storyConfig, appraisal), { share: settling, from }),
    stability: masterDials.stability.effective,
    settling,
  });
  const hurt = hurtAfterScene(storyConfig, {
    previousHurt: previousState.hurt,
    mood,
    baseline,
    appraisal,
    scene: sceneNumber,
  });

  const patterns = detectPatterns(storyConfig, ledger);
  const drifted = driftValues(storyConfig, personality.values, patterns);

  return {
    personality: { ...personality, mood, values: drifted.values },
    engineState: {
      ...stateAfterScene,
      hurt,
      drift: addDrift(previousState.drift, drifted.changes),
    },
  };
}
