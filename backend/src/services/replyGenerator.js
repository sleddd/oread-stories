// Writes an assistant reply as a stream of events. Sending a message adds a user turn first;
// replying again to an assistant turn regenerates it as a new alternative version.
//
// A turn, in order:
//   1. Guess the speaker (stories/predictSpeaker.js).
//   2. With the story engine on, a new scene is appraised once by the local model and played for
//      every AI character present:  chat, appraising, engine | engine_skipped
//   3. Build the request (cached prefix, working memory, scene note with the speaker's sheet) and
//      stream it:  chat, start, speaker, delta…
//      The hidden header and notes never reach the deltas. If the header names a different AI
//      character, or asks to recall something, the call is cancelled before any text is shown
//      and made again (at most once for each, so at most two extra calls):  start, recall?, …
//   4. Save the reply with its speaker:  done | error
//   5. With the story engine on, the local model reads the reply the way a person's words would
//      be read, and what the speaker expressed moves their mood:  engine | engine_skipped
//   6. Act on the hidden notes:  updates?, memory?, world?, story?, then the saved chat.
// Regenerating replays the same scene: it doesn't appraise it again. It undoes the old version's
// mood change and notes before applying the new ones.
import { badRequest, conflict } from "../http/errors.js";
import { profileOf } from "../lore/shift.js";
import { conversationTurns } from "./context.js";
import { syncShiftMarker } from "./shiftMarker.js";
import { predictSpeaker, presentAiCharacters } from "../stories/predictSpeaker.js";
import { personalityOfCharacter } from "../stories/characterPersonality.js";
import { profileFor, setProfile } from "../stories/chatProfiles.js";
import { sameName } from "../stories/noteValues.js";
import { primaryCharacterOf } from "./characterRecords.js";
import { createHeaderFilter } from "../stream/headerFilter.js";
import { createHiddenNotesFilter } from "../stream/hiddenNotesFilter.js";
import { cleanVisibleText } from "../stream/hiddenNotes.js";
import { buildNotesRequest, createMissingNotesWriter, hasAnyNote } from "./missingNotes.js";
import { playerCharacterOf } from "../prompt/systemPrefix.js";
import { MISSES_MEMORIES, MODEL_MEMORY_SECTION } from "./modelMemoryRecord.js";
import { chooseMemoryModel, usesMemoryPass } from "./memoryModelChoice.js";
import { buildMemoryPassRequest, previousReplyIn } from "./memoryPass.js";

const DEFAULT_CHAT_TITLE = "New chat";
const AUTO_TITLE_LENGTH = 48;
const STOPPED_MESSAGE = "Stopped.";

// A chat still called "New chat" is named after its first message.
function titleFromMessage(content) {
  const title = content.replace(/\s+/g, " ").slice(0, AUTO_TITLE_LENGTH);
  if (content.length > AUTO_TITLE_LENGTH) {
    return title + "…";
  }
  return title;
}

// Shown when a reply reached the length limit before its hidden notes were finished.
export const NO_NOTES_MESSAGE =
  "This reply came without its hidden notes, so nothing was remembered and the scene didn't " +
  "update this turn.";

// Once a model has missed its notes on most of its recent replies (services/modelMemoryRecord.js).
function modelMissesMemoriesMessage(model) {
  return (
    `${model} hasn't been keeping memories: most of its replies come without the hidden notes. ` +
    "To keep memories, choose another model in Settings."
  );
}

// Memories the model wrote for someone who can't keep them: the player's character, or a name
// that isn't an AI character in the scene. Said out loud, because otherwise they vanish.
function rejectedMemoryMessage(rejected) {
  const names = [...new Set(rejected.map((entry) => entry.characterName))];
  return (
    `Memories written for ${names.join(", ")} weren't kept: only the AI characters in this ` +
    "scene keep memories. Check who plays whom in the story's cast."
  );
}

export const NO_MEMORY_MODEL_MESSAGE =
  "None of the memory models has been keeping notes lately, so nothing was remembered this " +
  "turn.";

// Says which memory model failed and why, so the cause can be seen.
function memoryFailureMessage(memoryOutcome) {
  return (
    `The memory model (${memoryOutcome.model}) ${memoryOutcome.failure}, so nothing was ` +
    "remembered this turn."
  );
}

export const CUT_OFF_NOTES_MESSAGE =
  "The reply hit the length limit, so some hidden notes were lost. Raise Max reply tokens in " +
  "Settings.";

function emptyReplyError(usage) {
  let stopReason = "";
  if (usage?.stop) {
    stopReason = ` (stop reason: ${usage.stop})`;
  }
  return `The model returned an empty reply${stopReason}.`;
}

// Turns the existing reply into a new, empty alternative version.
function startNewVersion(reply) {
  if (!reply.alts) {
    reply.alts = [reply.content];
    reply.alt = 0;
  }
  reply.alts.push("");
  reply.alt = reply.alts.length - 1;
  reply.content = "";
  delete reply.error;
}

// An error is kept on the reply unless the user stopped it after some text arrived.
function shouldKeepError(error, text) {
  if (!error) {
    return false;
  }
  return !(error === STOPPED_MESSAGE && text);
}

function lastTurnOf(chat) {
  const turns = conversationTurns(chat.messages);
  return turns[turns.length - 1];
}

function noOneToReply() {
  return badRequest("No AI character is in this scene. Add one to the chat first.");
}

// The AI character present whom a [[speaker: …]] header names, or null.
function namedSpeaker(story, chat, name) {
  if (!name) {
    return null;
  }
  const present = presentAiCharacters(story, chat);
  return present.find((character) => sameName(character.name, name)) ?? null;
}

// Whether a header marker means the call should stop and be made again.
// Returns { kind: "switch", speaker } | { kind: "recall", query } | null.
function interruptionFor(markers, { story, chat, speaker, canSwitch, canRecall }) {
  for (const marker of markers) {
    if (marker.kind === "speaker" && canSwitch) {
      const named = namedSpeaker(story, chat, marker.value);
      if (named && named.id !== speaker.id) {
        return { kind: "switch", speaker: named };
      }
    }
    if (marker.kind === "recall" && canRecall && marker.value) {
      return { kind: "recall", query: marker.value };
    }
  }
  return null;
}

// Replies have a turn number: their position among the conversation's turns, from 1.
function turnNumberOf(chat, replyId) {
  const turns = conversationTurns(chat.messages);
  return turns.findIndex((message) => message.id === replyId) + 1;
}

export function createReplyGenerator({
  lore,
  repository,
  storyRepository,
  settings,
  models,
  storyEngine,
  turnPrompt,
  turnNotes,
  describeChat,
  streamingGuard,
  now,
  newId,
}) {
  const missingNotes = createMissingNotesWriter({ models });

  function addUserMessage(chat, content) {
    chat.messages.push({ id: newId(), role: "user", content, ts: now() });
    if (chat.title === DEFAULT_CHAT_TITLE) {
      chat.title = titleFromMessage(content);
    }
  }

  // Saves the user turn (if any) and the empty reply slot. Returns the chat and reply id.
  async function prepareReply(chatId, content) {
    let replyId;
    let isRegenerating = false;
    const chat = await repository.updateChat(chatId, (chatToChange) => {
      if (content !== undefined) {
        addUserMessage(chatToChange, content);
      }
      const lastTurn = lastTurnOf(chatToChange);
      if (!lastTurn) {
        throw badRequest("There's nothing to reply to yet. Send a message first.");
      }
      if (lastTurn.role === "assistant") {
        isRegenerating = true;
        startNewVersion(lastTurn);
        replyId = lastTurn.id;
        return;
      }
      const reply = { id: newId(), role: "assistant", content: "", ts: now() };
      chatToChange.messages.push(reply);
      replyId = reply.id;
    });
    return { chat, replyId, isRegenerating };
  }

  // The newest event of a new scene: the message being sent, or the unanswered user message a
  // reply was asked for. Null when the reply would regenerate an existing one.
  function newSceneEvent(chat, content) {
    if (content !== undefined) {
      return content;
    }
    const lastTurn = lastTurnOf(chat);
    if (lastTurn?.role === "user") {
      return lastTurn.content;
    }
    return null;
  }

  // The newest user message, for guessing who answers it.
  function newestUserMessage(chat, content) {
    if (content !== undefined) {
      return content;
    }
    const userTurns = conversationTurns(chat.messages).filter((turn) => turn.role === "user");
    return userTurns[userTurns.length - 1]?.content ?? "";
  }

  // Saves the user turn on its own, so it shows while the scene is being appraised.
  async function saveUserTurn(chatId, content) {
    return repository.updateChat(chatId, (chat) => {
      addUserMessage(chat, content);
    });
  }

  // The engine event keeps the single-character interface working: `personality` is the story's
  // primary character when it was played (that is who /personality stands for), `engine` is the
  // expected speaker's. `characters` has every character played.
  function engineEvent(story, played, speakerId) {
    const primary = primaryCharacterOf(story);
    const shown = played.find((result) => result.characterId === primary?.id) ?? played[0];
    const speakerResult = played.find((result) => result.characterId === speakerId) ?? shown;
    const characters = played.map(({ characterId, name, engine, personalityView }) => {
      return { characterId, name, engine, personality: personalityView };
    });
    return {
      type: "engine",
      engine: speakerResult.engine,
      personality: shown.personalityView,
      characters,
    };
  }

  // Runs the story engine on the scene. Yields its events.
  async function* playScene({ chatId, eventText, story, speakerId }) {
    yield { type: "appraising" };
    try {
      const played = await storyEngine.playScene({ chatId, eventText });
      if (played.length > 0) {
        yield engineEvent(story, played, speakerId);
      }
    } catch (error) {
      const message = `The story engine skipped this scene: ${error.message}`;
      yield { type: "engine_skipped", message };
    }
  }

  // Reads the finished reply and moves its speaker's mood. Yields the engine's events.
  async function* playReply({ chatId, replyId, outcome, story }) {
    try {
      const played = await storyEngine.playReply({
        chatId,
        replyId,
        characterId: outcome.speakerId,
        replyText: outcome.text,
      });
      yield engineEvent(story, played, outcome.speakerId);
    } catch (error) {
      const message = `The story engine skipped this scene: ${error.message}`;
      yield { type: "engine_skipped", message };
    }
  }

  async function isEngineOn() {
    if (!storyEngine) {
      return false;
    }
    return storyEngine.isEnabled();
  }

  function errorMessageOf(caughtError, signal) {
    if (signal?.aborted) {
      return STOPPED_MESSAGE;
    }
    return caughtError.message;
  }

  // Streams one call to the model. Returns { kind: "switch" | "recall", … } when the header asks
  // for the call to be made again, or { kind: "finished", text, hiddenText, usage, error,
  // speakerId } when it ran to the end. Never throws for provider failures.
  async function* streamAttempt({ request, replyId, signal, turnState, story, chat }) {
    const attemptController = new AbortController();
    const stopAttempt = () => attemptController.abort();
    signal?.addEventListener("abort", stopAttempt, { once: true });
    const headerFilter = createHeaderFilter();
    const notesFilter = createHiddenNotesFilter();
    let text = "";
    let usage = null;
    let error = null;
    let finalSpeaker = turnState.speaker;
    let isSpeakerAnnounced = false;

    function* announceSpeaker() {
      if (isSpeakerAnnounced) {
        return;
      }
      isSpeakerAnnounced = true;
      finalSpeaker = namedSpeaker(story, chat, headerFilter.header().speaker) ?? turnState.speaker;
      yield {
        type: "speaker",
        characterId: finalSpeaker.id,
        name: finalSpeaker.name,
        switched: turnState.hasSwitched,
      };
    }

    function* showText(visibleChunk) {
      const visibleText = notesFilter.push(visibleChunk);
      if (visibleText) {
        text += visibleText;
        yield { type: "delta", text: visibleText };
      }
    }

    try {
      const run = await models.stream({ ...request, signal: attemptController.signal });
      yield {
        type: "start",
        messageId: replyId,
        provider: run.provider,
        model: run.model,
        request: { system: request.system, messages: request.messages },
      };
      for await (const event of run.events) {
        if (event.usage) {
          usage = event.usage;
        }
        if (!event.text) {
          continue;
        }
        const headerResult = headerFilter.push(event.text);
        const interruption = interruptionFor(headerResult.markers, {
          story,
          chat,
          speaker: turnState.speaker,
          canSwitch: !turnState.hasSwitched,
          canRecall: !turnState.hasRecalled,
        });
        if (interruption) {
          attemptController.abort();
          return interruption;
        }
        if (headerResult.isSettled) {
          yield* announceSpeaker();
          yield* showText(headerResult.text);
        }
      }
      yield* announceSpeaker();
      yield* showText(headerFilter.finish());
      const notesTail = notesFilter.finish();
      yield* showText(notesTail.text);
      text = cleanVisibleText(text);
      if (!text.trim()) {
        error = emptyReplyError(usage);
      }
      return {
        kind: "finished",
        text,
        hiddenText: notesTail.hiddenText,
        usage,
        error,
        speakerId: finalSpeaker.id,
        provider: run.provider,
        model: run.model,
      };
    } catch (caughtError) {
      error = errorMessageOf(caughtError, signal);
      return { kind: "finished", text, hiddenText: "", usage, error, speakerId: finalSpeaker.id };
    } finally {
      signal?.removeEventListener("abort", stopAttempt);
    }
  }

  // Calls the model until the reply is written, switching speaker or recalling at most once each.
  async function* writeReply({
    story,
    chat,
    speaker,
    replyId,
    historyWindow,
    bannedPhrases,
    asksForNotes = true,
    timeZone,
    signal,
  }) {
    const replyIndex = chat.messages.findIndex((message) => message.id === replyId);
    const messages = chat.messages.slice(0, replyIndex);
    const turnState = { speaker, hasSwitched: false, hasRecalled: false, recalled: null };
    const shortIds = {};
    while (true) {
      const request = await turnPrompt.build({
        story,
        chat,
        speaker: turnState.speaker,
        messages,
        historyWindow,
        shortIds,
        recalled: turnState.recalled,
        clock: { now: now(), timeZone },
        bannedPhrases,
        asksForNotes,
      });
      const result = yield* streamAttempt({ request, replyId, signal, turnState, story, chat });
      if (result.kind === "switch") {
        turnState.hasSwitched = true;
        turnState.speaker = result.speaker;
        turnState.recalled = null;
        continue;
      }
      if (result.kind === "recall") {
        turnState.hasRecalled = true;
        turnState.recalled = await turnPrompt.recall({
          speaker: turnState.speaker,
          query: result.query,
          shortIds,
        });
        yield {
          type: "recall",
          characterId: turnState.speaker.id,
          name: turnState.speaker.name,
          query: result.query,
          found: turnState.recalled.memoryLines.length,
        };
        continue;
      }
      // The request is kept so missing notes can be asked for with the same scene note.
      return { ...result, shortIds, request };
    }
  }

  // Inserts or updates the shift marker for how the speaker's dials moved since they last
  // replied in this chat, then remembers the profile they replied with.
  function recordShift({ story, chat, reply, replyIndex, speaker, isRegenerating }) {
    const currentProfile = profileOf(personalityOfCharacter(lore, speaker));
    let before = profileFor(chat, speaker.id) ?? currentProfile;
    if (isRegenerating && reply.speakerId === speaker.id && reply.profileBefore) {
      before = reply.profileBefore;
    }
    const aiCharacters = story.characters.filter((character) => character.role === "ai");
    const showName = aiCharacters.length > 1;
    syncShiftMarker({
      lore,
      chat,
      replyIndex,
      before,
      current: currentProfile,
      createMarker: (summary) => ({
        id: newId(),
        role: "shift",
        content: showName ? `${speaker.name}: ${summary}` : summary,
        ts: now(),
      }),
    });
    reply.profileBefore = before;
    setProfile(chat, speaker.id, currentProfile);
  }

  // Saves the reply text, its speaker and any error. Returns { chat, turn }.
  async function saveOutcome({ chatId, replyId, outcome, isRegenerating, story }) {
    const { text, error } = outcome;
    const speaker = story.characters.find((character) => character.id === outcome.speakerId);
    let turn = 0;
    const chat = await repository.updateChat(chatId, (chatToChange) => {
      const replyIndex = chatToChange.messages.findIndex((message) => message.id === replyId);
      if (replyIndex < 0) {
        return;
      }
      const reply = chatToChange.messages[replyIndex];
      reply.content = text;
      if (reply.alts) {
        reply.alts[reply.alt] = text;
      }
      if (shouldKeepError(error, text)) {
        reply.error = error;
      } else {
        delete reply.error;
      }
      if (text && speaker) {
        recordShift({ story, chat: chatToChange, reply, replyIndex, speaker, isRegenerating });
        reply.speakerId = speaker.id;
        chatToChange.lastSpeakerId = speaker.id;
        turn = turnNumberOf(chatToChange, replyId);
      }
      // A brand-new reply stopped before any text arrived leaves no trace.
      if (!text && error === STOPPED_MESSAGE && !isRegenerating) {
        chatToChange.messages.splice(replyIndex, 1);
      }
    });
    return { chat, turn };
  }

  function finishEvent(outcome) {
    if (outcome.error && outcome.error !== STOPPED_MESSAGE) {
      return { type: "error", message: outcome.error };
    }
    return { type: "done", usage: outcome.usage };
  }

  // A reply that came back without any of its notes gets them from a short request of their
  // own (services/missingNotes.js). Returns the outcome with the notes, or as it was.
  async function withMissingNotes({ outcome, story, signal }) {
    if (hasAnyNote(outcome.hiddenText) || !outcome.request) {
      return outcome;
    }
    const speaker = story.characters.find((character) => character.id === outcome.speakerId);
    const notesRequest = buildNotesRequest({
      playerName: playerCharacterOf(story)?.name ?? "",
      sceneNote: outcome.request.sceneNote ?? "",
      newestMessage: outcome.request.newestMessage ?? "",
      speakerName: speaker?.name ?? "",
      replyText: outcome.text,
    });
    const written = await missingNotes.writeMissingNotes({ request: notesRequest, signal });
    if (!written.hiddenText) {
      return outcome;
    }
    // The reply itself finished normally; a notes note left unfinished is simply not applied.
    return { ...outcome, hiddenText: written.hiddenText };
  }

  // The memory pass (services/memoryPass.js): the chosen memory model writes this turn's notes
  // before the reply. Returns an outcome shaped like a reply's, for recording and applying, or
  // null when no memory model is keeping notes.
  async function runMemoryPass({ story, chat, speaker, replyId, settings: turnSettings, signal }) {
    const target = chooseMemoryModel(turnSettings[MODEL_MEMORY_SECTION] ?? {});
    if (!target) {
      return null;
    }
    const replyIndex = chat.messages.findIndex((message) => message.id === replyId);
    const messages = chat.messages.slice(0, replyIndex);
    const shortIds = {};
    const request = await turnPrompt.build({
      story,
      chat,
      speaker,
      messages,
      historyWindow: turnSettings.memory.historyWindow,
      shortIds,
      asksForNotes: false,
    });
    const notesRequest = buildMemoryPassRequest({
      playerName: playerCharacterOf(story)?.name ?? "",
      sceneNote: request.sceneNote ?? "",
      speakerName: speaker.name,
      previousReply: previousReplyIn(story, messages),
      newestMessage: request.newestMessage ?? "",
    });
    const written = await missingNotes.writeMissingNotes({
      request: notesRequest,
      target,
      signal,
    });
    return {
      hiddenText: written.hiddenText,
      failure: written.failure,
      provider: target.provider,
      model: target.model,
      speakerId: speaker.id,
      shortIds,
      usage: { stop: written.stop },
    };
  }

  // Runs the memory pass and applies its notes under the reply about to be written, so a
  // regenerated reply undoes and redoes them like any other turn's notes.
  async function* rememberFirst({ chatId, story, chat, speaker, replyId, turnSettings, signal }) {
    yield { type: "remembering" };
    const memoryOutcome = await runMemoryPass({
      story,
      chat,
      speaker,
      replyId,
      settings: turnSettings,
      signal,
    });
    if (!memoryOutcome) {
      yield { type: "notes_skipped", message: NO_MEMORY_MODEL_MESSAGE };
      return;
    }
    await recordMemoryOutcome(memoryOutcome);
    yield* actOnNotes({
      chatId,
      replyId,
      outcome: memoryOutcome,
      turn: turnNumberOf(chat, replyId),
      verdict: null,
      noNotesMessage: memoryFailureMessage(memoryOutcome),
    });
  }

  // Counts the reply against its model, and returns that model's verdict so far ("keeps",
  // "misses" or "unknown"). Never fails the turn.
  async function recordMemoryOutcome(outcome) {
    if (!outcome.model) {
      return null;
    }
    const model = { provider: outcome.provider, model: outcome.model };
    try {
      await settings.recordNotesOutcome({ ...model, hasNotes: hasAnyNote(outcome.hiddenText) });
      return await settings.memoryVerdictFor(model);
    } catch {
      return null;
    }
  }

  // Acts on the hidden notes of a finished reply and yields what changed. `verdict` is the
  // model's record of keeping memories; `noNotesMessage` replaces the plain "no notes" message.
  async function* actOnNotes({ chatId, replyId, outcome, turn, verdict, noNotesMessage }) {
    let applied;
    try {
      applied = await turnNotes.apply({
        chatId,
        hiddenText: outcome.hiddenText,
        turn: {
          replyId,
          turn,
          speakerId: outcome.speakerId,
          shortIds: outcome.shortIds,
          stop: outcome.usage?.stop,
        },
      });
    } catch (error) {
      yield { type: "notes_skipped", message: `This turn's notes weren't saved: ${error.message}` };
      return;
    }
    if (applied.isCutOff) {
      yield { type: "notes_skipped", message: CUT_OFF_NOTES_MESSAGE };
    } else if (!applied.hasNotes && verdict === MISSES_MEMORIES) {
      yield { type: "notes_skipped", message: modelMissesMemoriesMessage(outcome.model) };
    } else if (!applied.hasNotes) {
      yield { type: "notes_skipped", message: noNotesMessage ?? NO_NOTES_MESSAGE };
    }
    if (applied.memoryRejected.length > 0) {
      yield { type: "notes_skipped", message: rejectedMemoryMessage(applied.memoryRejected) };
    }
    const hasWorldChange = applied.world.isSceneReplaced || applied.world.changes.length > 0;
    if (applied.updates.length > 0) {
      yield { type: "updates", changes: applied.updates };
    }
    if (applied.memory.length > 0) {
      yield { type: "memory", changes: applied.memory };
    }
    if (hasWorldChange) {
      yield { type: "world", ...applied.world };
    }
    if (applied.updates.length > 0 || applied.memory.length > 0 || hasWorldChange) {
      yield { type: "story", story: applied.story };
    }
  }

  // Loads everything a turn starts from; throws (before anything is saved) if it can't run.
  async function startTurn(chatId, content) {
    const chat = await repository.findChat(chatId);
    const story = await storyRepository.findStory(chat.storyId);
    const predicted = predictSpeaker({
      story,
      chat,
      newestMessage: newestUserMessage(chat, content),
    });
    if (!predicted) {
      throw noOneToReply();
    }
    const savedSettings = await settings.load();
    const sceneEvent = newSceneEvent(chat, content);
    const isEngineEnabled = await isEngineOn();
    const playsScene = isEngineEnabled && sceneEvent !== null;
    return { story, predicted, savedSettings, sceneEvent, playsScene, isEngineEnabled };
  }

  return async function* generateReply(chatId, { content, timeZone, signal }) {
    if (!(await streamingGuard.claim(chatId))) {
      throw conflict("A reply is already being written in this chat.");
    }
    let start;
    try {
      start = await startTurn(chatId, content);
    } catch (error) {
      await streamingGuard.release(chatId);
      throw error;
    }

    let prepared;
    let outcome;
    let story = start.story;
    // Featherless chats: the memory model writes the notes first, the chat model only the reply.
    const isMemoryFirst = usesMemoryPass(start.savedSettings.provider);
    try {
      let contentStillToAdd = content;
      if (start.playsScene) {
        if (content !== undefined) {
          yield { type: "chat", chat: await describeChat(await saveUserTurn(chatId, content)) };
          contentStillToAdd = undefined;
        }
        yield* playScene({
          chatId,
          eventText: start.sceneEvent,
          story,
          speakerId: start.predicted.id,
        });
        story = await storyRepository.findStory(story.id);
      }
      prepared = await prepareReply(chatId, contentStillToAdd);
      yield { type: "chat", chat: await describeChat(prepared.chat) };
      const speaker = story.characters.find((character) => character.id === start.predicted.id);
      let replyChat = prepared.chat;
      if (isMemoryFirst) {
        yield* rememberFirst({
          chatId,
          story,
          chat: prepared.chat,
          speaker,
          replyId: prepared.replyId,
          turnSettings: start.savedSettings,
          signal,
        });
        // The reply reads what was just remembered: the new memories and the updated scene.
        story = await storyRepository.findStory(story.id);
        replyChat = await repository.findChat(chatId);
      }
      outcome = yield* writeReply({
        story,
        chat: replyChat,
        speaker: story.characters.find((character) => character.id === speaker.id) ?? speaker,
        replyId: prepared.replyId,
        historyWindow: start.savedSettings.memory.historyWindow,
        bannedPhrases: start.savedSettings.writing.bannedPhrases,
        asksForNotes: !isMemoryFirst,
        timeZone,
        signal,
      });
    } finally {
      await streamingGuard.release(chatId);
    }
    const { replyId, isRegenerating } = prepared;

    const saved = await saveOutcome({ chatId, replyId, outcome, isRegenerating, story });
    yield finishEvent(outcome);
    let finalChat = saved.chat;
    if (start.isEngineEnabled && outcome.text && !outcome.error) {
      yield* playReply({ chatId, replyId, outcome, story });
      finalChat = await repository.findChat(chatId);
    }
    if (outcome.text && !outcome.error && !isMemoryFirst) {
      const outcomeWithNotes = await withMissingNotes({ outcome, story, signal });
      const verdict = await recordMemoryOutcome(outcomeWithNotes);
      yield* actOnNotes({
        chatId,
        replyId,
        outcome: outcomeWithNotes,
        turn: saved.turn,
        verdict,
      });
      finalChat = await repository.findChat(chatId);
    }
    yield { type: "chat", chat: await describeChat(finalChat) };
  };
}
