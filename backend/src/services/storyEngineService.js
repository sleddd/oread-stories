// The story engine as the chat flow uses it: read the scene before a reply, read the character's
// own reply after it, work out the personality a character is operating from right now, describe
// a character's engine for the interface, and reset a chat's engine state.
// The engine only ever moves the characters; the person decides for themselves. Before a reply,
// the local emotion model reads the scene's newest event once, and it is played for every AI
// character present as that character takes it (story/empathy.js). After the reply, the speaker
// is treated like a person: what they said is read the same way, and what they expressed moves
// their mood too.
import { runScene } from "../story/runScene.js";
import { appraisalForCharacter } from "../story/empathy.js";
import { effectivePersonality } from "../story/effectivePersonality.js";
import { describeEngine } from "../story/describeEngine.js";
import { clamp } from "../lore/dials.js";
import { FROM_REPLY } from "../story/engineState.js";
import { engineStateOf, setEngineState } from "../stories/chatEngines.js";
import { presentAiCharacters } from "../stories/predictSpeaker.js";

const DRIFT_DECIMALS = 2;

// Takes one scene's trait drift back out of the values.
function valuesWithoutDrift(values, drift) {
  const restored = { ...values };
  for (const [axisId, change] of Object.entries(drift ?? {})) {
    if (restored[axisId] === undefined) {
      continue;
    }
    restored[axisId] = Number(clamp(restored[axisId] - change).toFixed(DRIFT_DECIMALS));
  }
  return restored;
}

function findMessage(chat, messageId) {
  return chat.messages.find((message) => message.id === messageId);
}

export function createStoryEngineService({
  lore,
  storyConfig,
  appraiser,
  settings,
  repository,
  storyRepository,
  characterPersonalities,
  now,
}) {
  async function isEnabled() {
    const savedSettings = await settings.load();
    return Boolean(savedSettings.engine?.enabled) && Boolean(appraiser);
  }

  function describe(basePersonality, engineState) {
    return describeEngine({ lore, storyConfig, personality: basePersonality, engineState });
  }

  // Runs the scene for one character and saves its moved personality. Returns its outcome.
  // The scene is taken the way this character takes it: the person's own hard feelings become
  // concern in one who loves them, a blow lands as one, and an apology eases a hurt they are
  // carrying (story/empathy.js).
  async function playSceneFor({ chat, storyId, character, appraisal, eventText }) {
    const personality = characterPersonalities.forCharacter(storyId, character.id);
    const currentPersonality = await personality.get();
    const engineState = engineStateOf(chat, character.id);
    const outcome = runScene({
      lore,
      storyConfig,
      personality: currentPersonality,
      engineState,
      appraisal: appraisalForCharacter({
        storyConfig,
        appraisal,
        eventText,
        character,
        values: currentPersonality.values,
        carriesHurt: Boolean(engineState.hurt),
      }),
      timestamp: now(),
    });
    const personalityView = await personality.set(outcome.personality);
    return {
      characterId: character.id,
      name: character.name,
      personality: personalityView.personality,
      personalityView,
      engineState: outcome.engineState,
      engine: describe(personalityView.personality, outcome.engineState),
    };
  }

  // Appraises the scene's newest event and applies it to every AI character present. Throws if
  // appraisal fails; the caller decides what a failed scene means for the reply.
  // Returns [{ characterId, name, personality, personalityView, engine }].
  async function playScene({ chatId, eventText }) {
    const appraisal = await appraiser.appraise(eventText);
    const chat = await repository.findChat(chatId);
    const story = await storyRepository.findStory(chat.storyId);
    const played = [];
    for (const character of presentAiCharacters(story, chat)) {
      played.push(
        await playSceneFor({ chat, storyId: story.id, character, appraisal, eventText }),
      );
    }
    await repository.updateChat(chatId, (chatToChange) => {
      for (const { characterId, engineState } of played) {
        setEngineState(chatToChange, characterId, engineState);
      }
    });
    return played.map(({ engineState, ...result }) => result);
  }

  // A regenerated reply replaces the old one, so the old reply's effect on its speaker is undone
  // first: their mood and engine state go back to before it, and its trait drift comes out.
  async function undoReplyScene(chatId, replyId) {
    const chat = await repository.findChat(chatId);
    const sceneBefore = findMessage(chat, replyId)?.sceneBefore;
    if (!sceneBefore) {
      return;
    }
    const personality = characterPersonalities.forCharacter(chat.storyId, sceneBefore.characterId);
    const currentPersonality = await personality.get();
    await personality.set({
      ...currentPersonality,
      mood: sceneBefore.mood,
      values: valuesWithoutDrift(currentPersonality.values, sceneBefore.drift),
    });
    await repository.updateChat(chatId, (chatToChange) => {
      setEngineState(chatToChange, sceneBefore.characterId, sceneBefore.engineState);
      delete findMessage(chatToChange, replyId).sceneBefore;
    });
  }

  // The drift a scene added, per trait.
  function driftAdded(driftBefore, driftAfter) {
    const added = {};
    for (const [axisId, total] of Object.entries(driftAfter ?? {})) {
      const change = total - (driftBefore?.[axisId] ?? 0);
      if (change !== 0) {
        added[axisId] = Number(change.toFixed(DRIFT_DECIMALS));
      }
    }
    return added;
  }

  // Reads what the character said in their reply and moves their mood from it. Remembers on the
  // reply what it changed, so regenerating can undo it. Throws if the reading fails; the caller
  // decides what a skipped scene means.
  // Returns [{ characterId, name, personality, personalityView, engine }].
  async function playReply({ chatId, replyId, characterId, replyText }) {
    await undoReplyScene(chatId, replyId);
    const appraisal = await appraiser.appraise(replyText);
    const chat = await repository.findChat(chatId);
    const story = await storyRepository.findStory(chat.storyId);
    const character = story.characters.find((candidate) => candidate.id === characterId);
    const personality = characterPersonalities.forCharacter(story.id, characterId);
    const currentPersonality = await personality.get();
    const engineState = engineStateOf(chat, characterId);
    const outcome = runScene({
      lore,
      storyConfig,
      personality: currentPersonality,
      engineState,
      appraisal,
      timestamp: now(),
      from: FROM_REPLY,
    });
    const personalityView = await personality.set(outcome.personality);
    await repository.updateChat(chatId, (chatToChange) => {
      setEngineState(chatToChange, characterId, outcome.engineState);
      findMessage(chatToChange, replyId).sceneBefore = {
        characterId,
        mood: currentPersonality.mood,
        drift: driftAdded(engineState.drift, outcome.engineState.drift),
        engineState,
      };
    });
    return [
      {
        characterId,
        name: character?.name ?? "",
        personality: personalityView.personality,
        personalityView,
        engine: describe(personalityView.personality, outcome.engineState),
      },
    ];
  }

  function effectiveFor(chat, characterId, basePersonality) {
    const engineState = engineStateOf(chat, characterId);
    return effectivePersonality(lore, storyConfig, basePersonality, engineState);
  }

  // Clears every character's stress and scene ledger in the chat. Drift that already happened
  // stays in the dials.
  async function reset(chatId) {
    return repository.updateChat(chatId, (chatToChange) => {
      chatToChange.engines = {};
    });
  }

  return { isEnabled, playScene, playReply, effectiveFor, describe, reset };
}
