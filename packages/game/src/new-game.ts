import { createCharacter, hashStr, layoutCampaign, layoutCase, validateDraft, type Campaign, type CaseSeed, type CharacterDraft, type QuestSeed, type Rng } from "@ash/engine";
import { addUsage, backstoryPrompt, caseEvidencePrompt, casePrompt, emptyUsage, extractJson, questPrompt, type ModelRouter, type Tier, type Usage } from "@ash/llm";
import { isWorldId, worldOf, type World } from "@ash/worlds";
import { arkhamControlCase, prepareControlAddress } from "./arkham-control";
import { attachGeneratedHorror, entityPremise, generatedEntity, generatedHorrorSeed, horrorAddressEvidence } from "./arkham-horror";
import { progressTracker, type GenProgress } from "./progress";
import { GameError, type GameState } from "./types";

/** Мир черновика от клиента: неизвестный id — понятная ошибка, а не падение. */
export function draftWorld(d: Pick<CharacterDraft, "world">): World {
  if (d.world !== undefined && !isWorldId(d.world)) throw new GameError("Неизвестный мир.");
  return worldOf(d);
}

export interface NewGameResult extends GameState {
  /** В этом деле замешан кто-то из своих (редкий поворот). */
  insider: boolean;
  usage: Usage;
  model: string;
  usedFallback: boolean;
}

const caseAnomalies = ["сбой времени", "невозможная геометрия", "общий сон", "исчезновение воспоминаний", "голос без источника", "изменение свойства вещи"];

/** Выбирает четыре разных адреса, в первую очередь из ключевых улик черновика. */
function caseEvidenceSlots(draft: CaseSeed, known: string[]): number[] {
  if (!Array.isArray(draft.clues)) return [];
  const choices = new Map<number, { index: number; key: boolean }>();
  draft.clues.forEach((clue, index) => {
    if (!Number.isInteger(clue?.at) || clue.at <= 0 || !known.includes(`L${clue.at}`)) return;
    const previous = choices.get(clue.at);
    if (!previous || (!previous.key && clue.key === true)) choices.set(clue.at, { index, key: clue.key === true });
  });
  return [...choices.values()].sort((a, b) => Number(b.key) - Number(a.key)).slice(0, 4).map(({ index }) => index);
}

/** Редактор заменяет четыре улики, сохраняя их номера и адреса. */
function reviseCaseEvidence(draft: CaseSeed, slots: number[], revision: { sources?: unknown; twist?: unknown }): CaseSeed | null {
  if (!Array.isArray(draft.clues) || !draft.facts || typeof draft.facts !== "object") return null;
  const facts = draft.facts as { culprit?: unknown; action?: unknown; motive?: unknown; sign?: unknown };
  const sentence = (value: unknown, max: number) => typeof value === "string" && value.trim().length <= max ? value.trim().replace(/[.!?:]+$/, "").trim() : "";
  const culprit = sentence(facts.culprit, 40);
  const action = sentence(facts.action, 90);
  const motive = sentence(facts.motive, 105);
  const sign = sentence(facts.sign, 115);
  if (!culprit || !action || !motive || !sign || !Array.isArray(revision.sources) || revision.sources.length !== 4) return null;
  const sourceKinds = { document: "В документе записано", witness: "Очевидец сообщает", recording: "В записи слышно" } as const;
  const sources = revision.sources.map((source) => {
    const name = sentence(source?.name, 100);
    const kind = source?.kind;
    return name && typeof kind === "string" && Object.hasOwn(sourceKinds, kind)
      ? `${sourceKinds[kind as keyof typeof sourceKinds]} (${name})`
      : "";
  });
  const twist = sentence(revision.twist, 500);
  if (!twist || sources.some((source) => !source) || new Set(sources).size !== 4) return null;
  const statements = [`${culprit} ${action}`, motive, sign, sign];
  const titles = ["Свидетельство о происшествии", "Свидетельство о мотиве", "Первое наблюдение", "Независимое наблюдение"];
  const edits = new Map(slots.map((index, i) => [index, { title: titles[i], text: `${sources[i]}: «${statements[i]}».`, key: true }]));
  const [personRef, motiveRef, firstSign, secondSign] = slots.map((index) => index + 1);
  const asSentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
  return {
    ...draft,
    truth: `${[statements[0]!, motive, sign].map(asSentence).join(" ")} ${draft.truth}`,
    clues: draft.clues.map((clue, i) => ({ ...clue, key: false, ...edits.get(i) })),
    questions: [
      { text: "Кто устроил происшествие?", answer: culprit, evidence: [personRef] },
      { text: "Что побудило виновника к этому поступку?", answer: motive, evidence: [motiveRef] },
      { text: "Какой странный факт подтвердился в двух разных местах?", answer: sign, evidence: [firstSign, secondSign] },
    ],
    twist,
  };
}

/** Создание героя и кампании: проверка черновика, квест (или дело) от рассказчика, раскладка карты. */
export async function newGame(o: {
  router: ModelRouter;
  tier: Tier;
  draft: CharacterDraft;
  rng: Rng;
  seed: string;
  signal?: AbortSignal;
  controlCase?: string;
  /** Полоса загрузки: прогресс рассказчика, пока он придумывает квест или дело. */
  onProgress?: (p: GenProgress) => void;
}): Promise<NewGameResult> {
  const world = draftWorld(o.draft);
  const errors = validateDraft(world.rules, o.draft);
  if (errors.length) throw new GameError(errors.join(" "));
  const character = createCharacter(world.rules, o.draft, o.rng);
  if (o.controlCase !== undefined) {
    const control = world.id === "arkham" ? arkhamControlCase(o.controlCase) : undefined;
    if (!control) throw new GameError("Неизвестное контрольное дело Аркхэма.");
    const campaign = layoutCase(world.rules, control.seed, o.seed);
    campaign.case!.horror = { control: o.controlCase, stage: "approach" };
    prepareControlAddress(campaign);
    return { character, campaign, insider: false, usage: emptyUsage(), model: "engine", usedFallback: false };
  }
  const { provider, model } = o.router.route("narrator", o.tier);
  let usage = emptyUsage();
  let campaign: Campaign | null = null;
  let caseDraft: { seed: CaseSeed; slots: number[] } | undefined;
  const isCase = !!world.features.case;
  // Замешан ли в деле кто-то из своих (наставник, союзники) — редкий бросок кода, не решение модели.
  const insider = isCase && !!world.cast && o.rng() < world.cast.insiderChance;
  const layout = (seed: object) => (isCase ? layoutCase(world.rules, seed as CaseSeed, o.seed) : layoutCampaign(world.rules, seed as QuestSeed, o.seed));
  const entity = world.id === "arkham" ? generatedEntity(o.seed) : undefined;
  const premise = entity ? entityPremise(entity) : undefined;
  const addressEvidence = entity ? horrorAddressEvidence(entity, o.seed) : undefined;
  const anomaly = premise?.anomaly ?? caseAnomalies[hashStr(o.seed) % caseAnomalies.length];
  const prompt = isCase ? casePrompt(world, character, 8, insider, anomaly, premise?.constraint) : questPrompt(world, character);
  const progress = o.onProgress ? progressTracker({ kind: isCase ? "case" : "quest", thinkingLabel: world.ui.starting, onProgress: o.onProgress }) : null;
  progress?.start();
  // Если провайдер не присылает рассуждения, полоса идёт по времени — её подталкивает таймер.
  const ticker = progress ? setInterval(() => progress.tick(), 500) : null;
  try {
    for (let attempt = 0; (premise ? attempt < 4 : attempt < 2 || (attempt === 2 && caseDraft)) && !campaign; attempt++) {
      const editing = !!caseDraft;
      if (editing) progress?.edit();
      else if (attempt > 0) progress?.retry();
      const r = await provider.complete({
        model, signal: o.signal, maxTokens: caseDraft ? 5500 : isCase ? 8000 : 6000,
        reasoningEffort: isCase ? "none" : undefined,
        temperature: caseDraft ? 0.35 : isCase ? 0.7 : 1,
        onReasoning: progress ? (n) => progress.reasoning(n) : undefined,
        onText: progress ? (_d, full) => progress.text(full) : undefined,
        messages: [{ role: "user", content: caseDraft ? caseEvidencePrompt(caseDraft.seed, caseDraft.slots, premise?.constraint, addressEvidence?.observations) : prompt }],
      });
      usage = addUsage(usage, r.usage);
      const raw = extractJson(r.text);
      try {
        if (raw && typeof raw === "object") {
          const revision = raw as { sources?: unknown; twist?: unknown; verdict?: unknown; inferredNumber?: unknown; exclusion?: unknown };
          const seed = caseDraft
            ? (!premise || (revision.verdict === "accept" && String(revision.inferredNumber) === addressEvidence?.number &&
                typeof revision.exclusion === "string" && !!revision.exclusion.trim())) && reviseCaseEvidence(caseDraft.seed, caseDraft.slots, revision)
            : raw;
          if (!seed) throw new Error("Проверка черновика не пройдена");
          const site = editing && entity ? generatedHorrorSeed(seed as CaseSeed, entity, o.seed) : null;
          if (editing && entity && !site) throw new Error("Не удалось разместить скрытый адрес");
          const candidate = layout(site?.seed ?? seed);
          if (site && entity && !attachGeneratedHorror(candidate, entity, site)) throw new Error("Нет независимых адресных зацепок");
          const questions = candidate.case?.questions;
          const ready = !questions || (questions.length === 3 && questions.every((q) => q.evidence?.length));
          if (candidate.case && !editing && (!o.router.isFake || !ready)) {
            const slots = caseEvidenceSlots(raw as CaseSeed, candidate.case.known);
            if (slots.length === 4) {
              const draft = raw as CaseSeed;
              if (premise && draft.facts && typeof draft.facts === "object") draft.facts = { ...draft.facts, sign: premise.sign };
              caseDraft = { seed: draft, slots };
            }
          } else if (ready) {
            campaign = candidate;
          }
        }
      } catch {
        campaign = null;
      }
      if (editing) {
        if (!premise) break;
        caseDraft = undefined;
      }
    }
  } finally {
    if (ticker) clearInterval(ticker);
  }
  const usedFallback = !campaign;
  return { character, campaign: campaign ?? layout(isCase && world.fallbackCase ? world.fallbackCase : world.fallbackQuest), insider: insider && !usedFallback, usage, model, usedFallback };
}

/** Предыстория по выбору игрока — служебной моделью. */
export async function generateBackstory(o: { router: ModelRouter; draft: CharacterDraft; signal?: AbortSignal }): Promise<{ text: string; usage: Usage }> {
  const { provider, model } = o.router.route("utility");
  // Лимит с запасом: служебная модель тратит до 2000 токенов на скрытые рассуждения.
  const r = await provider.complete({ model, signal: o.signal, maxTokens: 3000, reasoningEffort: "minimal", temperature: 1, messages: [{ role: "user", content: backstoryPrompt(draftWorld(o.draft), o.draft) }] });
  if (!r.text.trim()) throw new GameError("Мастер не успел придумать предысторию — попробуй ещё раз.");
  return { text: r.text.trim().replace(/^["«]|["»]$/g, "").slice(0, 1200), usage: r.usage };
}
