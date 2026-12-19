import { randomUUID } from "node:crypto";
import {
  applyCaseChanges, applyChanges, applyNpcNotes, breakDown, caseExitBlock, caseSolved, checkTwist, effect, emptyApplied, presentClue, CASE_HUB_ID, CASE_LIMITS, closeCase, combatSummary, isUnhinged, deductionCandidates, ensureCaseHub, knockOut, leaveCase, locationById, lookup, markDeduction,
  playerMove, sameName, skillCheck, startCombat, storyMove, travel, travelCase,
  type CaseCheck, type CheckRequest, type CombatEvent, type CombatOutcome, type TurnEffect, type Verdict,
} from "@ash/engine";
import {
  addUsage, beatsText, caseActions, deducePrompt, emptyUsage, gmResponseSchema, gradePrompt, parseCaseCheck, parseDeduction, parseVerdicts, roughVerdict, runNarratorTurn, systemActions, timedCompletion,
  type Beat, type GmResponse, type HistoryEntry, type Usage,
} from "@ash/llm";
import { worldOf } from "@ash/worlds";
import { arkhamControlCase, controlAddressGuess, prepareControlAddress } from "./arkham-control";
import { horrorScene, incompleteHorrorAddress } from "./arkham-horror";
import { GameError, type GameState, type TurnDeps, type TurnInput, type TurnOutcome, type TurnRecord } from "./types";
import { toHistory, type Recordish } from "./history";
import { previewMarks, proposedFromFinds, resolveMarks, tagLast } from "./marks";
import { normalizeEmotions } from "./emotions";
import { caseCheckAllowed, guardedEntrance, pushCaseCheck, rememberCaseCheck } from "./case-checks";
import { crossesCaseBoundary, localCaseCheck } from "./case-scene";
import { contactGear, supportedCaseOption } from "./arkham-gear";

export const MAX_ACTION_LENGTH = 500;
export const MAX_ANSWER_LENGTH = 400;

const MOVE_LABELS = { attack: "Атака", ability: "Умение", dodge: "Защита", flee: "Бегство" } as const;

/**
 * Один ход игры: проверяет, можно ли его сделать, зовёт рассказчика, применяет изменения движком.
 * Состояние меняется на месте — вызывающий сохраняет его вместе с записями.
 * `prior` — уже сохранённые записи журнала (для промпта).
 */
const professionalEquipment = [
  "Электрический фонарик", "Редакционное удостоверение", "Фотоаппарат со вспышкой",
  "Лупа", "Докторский саквояж", "Армейский нож", "Мел и свечи",
];

const equipmentByScene = [
  { equipment: "Лупа", when: /(?:смазан|бледн|мелк)[^.!?]{0,35}(?:штамп|печать|надпис|букв)/iu, text: "Рассмотреть плохо читаемую отметку через лупу" },
  { equipment: "Электрический фонарик", when: /темнота|неосвещ[её]н|в полумраке/iu, text: "Посветить фонариком под ноги и осмотреть проход" },
  { equipment: "Фотоаппарат со вспышкой", when: /свеж(?:ие|ий) след|осыпающ/iu, text: "Зафиксировать свежие следы на снимке" },
  { equipment: "Армейский нож", when: /беч[её]вк|обвязк/iu, text: "Аккуратно снять обвязку армейским ножом" },
];

export async function playTurn(deps: TurnDeps, state: GameState, prior: Recordish[], input: TurnInput): Promise<TurnOutcome> {
  const { character: c, campaign: w } = state;
  const world = worldOf(c);
  const R = world.rules;
  const combatEnabled = world.features.combat !== false;
  const arkham = world.id === "arkham";
  const records: TurnRecord[] = [];
  if (arkham) prepareControlAddress(w);
  const horror = arkham ? w.case?.horror : undefined;
  const control = arkhamControlCase(horror?.control);
  const contactSupport = horror?.generated ? contactGear(c) : undefined;
  const contact = horrorScene(w);
  const archiveTrial = horror?.control === "borrowed-reflection";
  const credential = "Удостоверение читателя";
  const issueCredential = "Получить временное удостоверение";
  const showCredential = "Показать удостоверение дежурной";
  const equipmentActions = [
    { item: credential, control: "borrowed-reflection", location: "L1", text: showCredential, result: "Дежурная сверяет печать. «Вот лист выдачи. Учти, номера залов повторяются в разных крыльях».", evidence: true },
    { item: "Редакционное удостоверение", control: "borrowed-reflection", location: "L1", text: "Представиться журналистом", result: "Дежурная соглашается рассказать о пропаже для газеты и показывает запись в листе выдачи.", evidence: true },
    { item: "Лупа", control: "borrowed-reflection", location: "L1", text: "Рассмотреть штамп через лупу", result: "Под лупой становится видна надпись на смазанном штампе. Дежурная позволяет сверить её с листом выдачи.", evidence: true },
    { item: "Фотоаппарат со вспышкой", control: "borrowed-reflection", location: "L2", text: "Сфотографировать выкройку чехла", result: "Ты фиксируешь на снимке помету реставратора и переписываешь её в журнал.", evidence: true },
    { item: "Армейский нож", control: "last-lantern", location: "L1", text: "Перерезать бечёвку на пачке ведомостей", result: "Грузчик кивает на перевязанную пачку. Ты срезаешь отсыревшую бечёвку, не задев бумаги. Между ведомостями лежит запись сменщика.", evidence: true },
    { item: "Мел и свечи", control: "borrowed-reflection", location: "L2", text: "Мелом отметить положение рамы на выкройке", result: "Сопоставив меловые отметки на полу с выкройкой, ты понимаешь, как чехол перекрывает отражение, не касаясь стекла. На выкройке видна приписка реставратора.", evidence: true },
    { item: "Докторский саквояж", control: "last-lantern", location: "L4", text: "Предложить осмотреть сторожа", result: "Дежурный врач разрешает осмотр. Сторож приходит в себя и шепчет: «Выключил фонарь — только тогда скрежет прекратился».", evidence: false },
  ];
  const localEquipment = () => equipmentActions.filter((action) =>
    action.control === horror?.control && action.location === w.current && c.items.includes(action.item));
  const torchChoice = "Осветить пол фонариком и повернуть раму";
  const hasTorch = c.items.includes("Электрический фонарик");
  const managedItem = (name: string) => /^(?:аптечка|электрический фонарик|удостоверение читателя)$/iu.test(name.trim());
  const addressCluesFound = () => contact?.leads.every((id) => w.case?.clues.some((clue) => clue.id === id && clue.found));
  const generatedLead = () => horror?.generated && w.case?.clues.find((clue) =>
    clue.at === w.current && !clue.found && horror.generated?.leads.includes(clue.id));
  const ownsEquipment = (name: string) =>
    professionalEquipment.some((item) => sameName(item, name)) && c.items.includes(name);
  const ordinaryKey = () => arkham && !control && w.case?.clues.find((clue) =>
    clue.at === w.current && clue.key && !clue.found && !clue.requires);
  const inspectWithoutItem = "Проверить местные улики обычным осмотром";
  const findExit = "Поискать обход обрушившейся лестницы";
  const searchLead = "Изучить местные записи о происшествии";
  if (contact && horror?.stage === "contact" && input.kind !== "choice") {
    throw new GameError("Сначала выбери, как выйти из контакта. Можно отступить.", 409);
  }
  if (w.case?.result) throw new GameError("Дело уже закрыто. Вернись на главный экран.");
  // Старые сохранения мира без боя не должны остаться запертыми в удалённом режиме.
  if (!combatEnabled) w.combat = null;
  if (w.case) ensureCaseHub(w);
  const pendingCheck = w.case?.pendingCheck;
  if ((input.kind === "confirmCheck" || input.kind === "cancelCheck") && pendingCheck?.id !== input.id) {
    throw new GameError("Эта проверка уже неактуальна.", 409);
  }
  if (w.case && pendingCheck) delete w.case.pendingCheck;
  const rollCheck = (request: CheckRequest) => {
    const roll = () => skillCheck(R, c, request, deps.rng);
    return arkham && deps.commitCaseRoll ? deps.commitCaseRoll(roll) : roll();
  };
  const history = (): HistoryEntry[] => toHistory([...prior, ...records]);
  /** В деле житель другого адреса не может оказаться на сцене без кодового перехода; на улице-хабе NPC нет. */
  const speakerAllowed = (name: string) => {
    if (!w.case) return true;
    if (w.current === CASE_HUB_ID) return false;
    const person = w.case.people.find((p) => sameName(p.name, name));
    return !person || person.at === w.current;
  };
  const confineCaseResponse = (resp: GmResponse) => {
    if (!w.case) return;
    if (resp.speaker && !speakerAllowed(resp.speaker.name)) resp.speaker = null;
    resp.beats = resp.beats.map((b) => b.speaker && !speakerAllowed(b.speaker) ? { ...b, speaker: null, emotion: undefined } : b);
    resp.narration = beatsText(resp.beats);
  };
  const emotionsSent = new Set<string>();
  /** Эмоции реплик — по списку мира; новые пары «имя + эмоция» — сразу в очередь картинок. */
  const withEmotions = (beats: Beat[]) => {
    const normalized = normalizeEmotions(world, beats);
    const out = normalized.map((b) => b.speaker && !speakerAllowed(b.speaker) ? { ...b, speaker: null, emotion: undefined } : b);
    for (const b of out)
      if (b.speaker && b.emotion && !sameName(b.speaker, c.name) && !emotionsSent.has(`${b.speaker}|${b.emotion}`)) {
        emotionsSent.add(`${b.speaker}|${b.emotion}`);
        deps.onEmotion?.(b.speaker, b.emotion);
      }
    return out;
  };

  /** Ход рассказчика: промпт, проверки, применение изменений, бой, если модель его объявила. */
  const narrate = async (kind: TurnRecord["kind"], label: string, action: string, opts: { keepHp?: boolean; keepSanity?: boolean; preRolls?: TurnRecord["rolls"]; extraUsage?: Usage; allowMove?: boolean; caseCheck?: CaseCheck; protectEquipment?: string; offerCheck?: boolean } = {}) => {
    const { provider, model } = deps.router.route("narrator", deps.tier);
    // Готовые действия в Аркхэме используют только проверку, показанную игроку заранее.
    const resolveWithoutRoll = arkham && !opts.preRolls?.length && !opts.offerCheck;
    if (resolveWithoutRoll) action += "\n[Без проверки] Опиши последствия действия без броска. Не выдумывай результат проверки.";

    const cellarExit = w.case?.cellarExits?.[w.current];
    if (cellarExit === "blocked") action += "\n[Выход перекрыт] Лестница обрушилась. Поиск обхода выполняет отдельный вариант игры. Продолжи сцену в подвале.";
    if (cellarExit === "cleared") action += "\n[Выход доступен] Игрок уже нашёл обход обрушившейся лестницы.";
    const entrance = arkham && (kind === "start" || kind === "travel") ? guardedEntrance(w, c) : undefined;
    if (entrance) action += "\n[Устройство места] " + entrance.scene;

    const rolled = opts.preRolls?.[0];
    if (opts.caseCheck?.raisedStakes) {
      action += "\n[Попытка с повышенной ставкой] Опиши только исход нового подхода. Продолжи дело из этого исхода; третьего броска для этой попытки нет.";
    }
    if (opts.caseCheck?.push && rolled && !rolled.success) {
      action += "\n[Путь после провала] Оставь доступным следующий подход, но герой его ещё не выбрал: " + opts.caseCheck.push.text;
    }
    if (opts.caseCheck && rolled && !rolled.success) {
      action += `\n[Последствие провала] ${opts.caseCheck.failure} Продолжи расследование из этой ситуации и дай новый факт или возможность. Само указанное осложнение игра добавит отдельной репликой; если герой ищет доступную ключевую улику, дай её несмотря на провал.`;
    }
    const r = await runNarratorTurn({
      provider, model, world, worldBible: deps.worldBible, rng: deps.rng, signal: deps.signal, onModelCall: deps.onModelCall,
      initialReasoningEffort: arkham && rolled ? "none" : undefined,
      scene: { character: c, campaign: w, history: history(), action, questioned: rolled?.success ? w.npc?.name : undefined },
      // В Аркхэме ответ сначала проходит целиком проверку границ сцены.
      onBeats: !arkham ? (beats) => deps.emit?.({ type: "beats", beats: previewMarks(c, w, withEmotions(beats)) }) : undefined,
      onRoll: (roll) => deps.emit?.({ type: "roll", roll }),
      onSpeaker: !arkham ? (speaker) => deps.onSpeaker?.(speaker) : undefined,
      validateResponse: w.case ? (response) => {
        if (response.move || response.suggestions.some(({ text, check }) =>
          crossesCaseBoundary(w, text) || (check?.caseCheck && (
            crossesCaseBoundary(w, check.caseCheck.failure) ||
            (check.caseCheck.push && [check.caseCheck.push.text, check.caseCheck.push.failure].some((part) => crossesCaseBoundary(w, part)))
          ))) ||
          (kind !== "travel" && response.beats.some((beat) => !beat.speaker && crossesCaseBoundary(w, beat.text)))) {
          return "Смена адреса выполняется игрой. Оставь героя в текущей локации и перепиши реплики, варианты и последствия проверок в её пределах.";
        }
      } : undefined,
      allowChecks: !opts.preRolls?.length && !resolveWithoutRoll,
      offerCheck: opts.offerCheck && w.case ? (args) => {
        const check = parseCaseCheck(args, R);
        if (!check) return "Опиши исход без броска. Для проверки нужны ощутимая ставка и разные последствия.";
        if (!caseCheckAllowed(w, c, check, label)) return "Это препятствие уже разрешено этим подходом. Продолжи из известного исхода без повторного броска.";
        w.case!.pendingCheck = { id: randomUUID(), text: label, check: localCaseCheck(w, check) };
        return null;
      } : undefined,
    }).catch((error: unknown) => {
      if (!arkham || !opts.caseCheck || !rolled || deps.signal?.aborted) throw error;
      const text = rolled.success ? "Проверка пройдена. Можно продолжать расследование." : opts.caseCheck.failure;
      return {
        response: gmResponseSchema(R).parse({ beats: [{ speaker: null, text }], speaker: w.npc }), offeredCheck: undefined,
        rolls: [], usage: emptyUsage(), model, promptVersion: "-", requests: 1, degraded: true, rawText: "",
      };
    });
    const resp = r.response;
    if (r.offeredCheck) {
      // Техническая запись сохраняет расход модели; сцена ещё не разыграна.
      records.push({
        kind: "checkOffer", action: label, narration: "", beats: [], speaker: null, line: "", suggestions: [],
        response: null, applied: null, rolls: [], combatEvents: [], model: r.model, promptVersion: r.promptVersion,
        usage: r.usage, degraded: false,
      });
      return { resp, applied: emptyApplied(), offered: true };
    }
    // Промпт — не граница безопасности: даже ошибочный combat от модели не включает режим мира.
    if (!combatEnabled) resp.combat = null;
    if (arkham && resp.speaker && speakerAllowed(resp.speaker.name)) deps.onSpeaker?.(resp.speaker);
    if (w.case && r.degraded && !r.response.beats.length) {
      resp.beats = [{ speaker: null, text: "Ты остаёшься на месте. Здесь можно продолжить осмотр или воспользоваться выходом." }];
      resp.narration = beatsText(resp.beats);
    }
    resp.beats = withEmotions(resp.beats);
    if (opts.caseCheck && rolled && !rolled.success) {
      const failure = opts.caseCheck.failure;
      if (r.degraded) resp.beats = [{ speaker: null, text: failure }];
      else if (!resp.narration.includes(failure)) resp.beats.unshift({ speaker: null, text: failure });
      resp.narration = beatsText(resp.beats);
    }
    confineCaseResponse(resp);
    const applied = applyChanges(R, c, w, {
      ...resp.changes,
      ...(arkham ? { addItems: resp.changes.addItems?.filter((name) => !managedItem(name)), removeItems: resp.changes.removeItems?.filter((name) => !managedItem(name) && (!opts.protectEquipment || !sameName(name, opts.protectEquipment))) } : {}),
      hp: opts.keepHp ? 0 : resp.changes.hp,
      sanity: opts.keepSanity ? 0 : resp.changes.sanity,
      questDone: resp.questDone,
      // Дело закрывает игрок, а не мастер.
      questComplete: w.case ? false : resp.questComplete,
    });
    if (w.case) {
      // Улики и адреса, помеченные в тексте, — первыми: это то, что игрок уже видел подсвеченным.
      const fromFinds = proposedFromFinds(w, resp.beats);
      const discovery = w.case.clues.find((clue) => clue.id === opts.caseCheck?.discovery && clue.key && clue.at === w.current && !clue.requires);
      const found = applyCaseChanges(w, {
        clues: [...new Set([...(discovery ? [discovery.id] : []), ...fromFinds.clues, ...resp.clues])],
        reveal: [...new Set([...fromFinds.reveal, ...resp.reveal])],
      });
      applied.notes.push(...found.notes);
      applied.effects.push(...found.effects);
      // Поворот дела наступает сам, когда найдена половина ключевых улик: мастер увидит его в следующей сцене.
      if (checkTwist(w)) applied.notes.push("поворот дела наступил");
      applied.rejected.push(...found.rejected);
      if (applied.sanity < 0) w.case.sanityLost += -applied.sanity;
    }
    // В фэнтези мастер может довести героя до соседнего места. В деле смена адреса — только отдельным
    // кодовым переходом с улицы-хаба: текстовый move больше не может рассинхронизировать сцену.
    if (opts.allowMove && !w.case) {
      const m = storyMove(R, w, resp.move, deps.rng);
      if (m && "error" in m) applied.rejected.push(m.error);
      else if (m) {
        applied.notes.push(`переход: ${m.to.name}${m.timeUp ? " (визиты кончились)" : ""}`);
        await deps.onArrive?.();
      }
    }
    // Память о людях: карточки у всех, кто говорил; заметки мастера — только о них.
    const speakers = [...new Set(resp.beats.flatMap((b) => (b.speaker ? [b.speaker] : [])))].map((name) => ({ name, role: resp.speaker && sameName(resp.speaker.name, name) ? resp.speaker.role : "" }));
    const people = applyNpcNotes(w, speakers, resp.npcs);
    applied.effects.push(...people.effects);
    applied.rejected.push(...people.rejected);
    // Подсветка находок в тексте — только принятых движком; «предъявить» — только найденную улику.
    resp.beats = resolveMarks(resp.beats, applied.effects);
    const pushedOption = opts.caseCheck && rolled && !rolled.success ? pushCaseCheck(w, c, opts.caseCheck) : undefined;
    const checkedOption = pushedOption ?? entrance?.suggestion;
    let checkShown = !!checkedOption;
    if (arkham && w.case && !control && w.current !== CASE_HUB_ID &&
        !resp.suggestions.some((item) => item.equipment && ownsEquipment(item.equipment))) {
      const description = locationById(w, w.current)?.desc ?? "";
      const available = equipmentByScene.find((item) => ownsEquipment(item.equipment) && item.when.test(description));
      if (available) resp.suggestions.unshift({ text: available.text, equipment: available.equipment });
    }
    const proposedEquipment = arkham && !!w.case && resp.suggestions.some((item) => item.equipment);
    let equipmentShown = false;
    if (proposedEquipment) resp.suggestions = resp.suggestions.filter((item) => {
      if (!item.equipment) return true;
      if (equipmentShown || w.current === CASE_HUB_ID || !ownsEquipment(item.equipment) || item.present) return false;
      equipmentShown = true;
      return true;
    });
    resp.suggestions = resp.suggestions.map(({ present, check, ...s }) => {
      const canPresent = present && w.case?.clues.some((clue) => clue.id === present && clue.found && !clue.requires);
      if (!arkham) return { ...s, ...(check ? { check } : {}), ...(canPresent ? { present } : {}) };
      if (canPresent) return { ...s, present };
      if (checkShown || !check?.caseCheck || !caseCheckAllowed(w, c, check.caseCheck, s.text)) return s;
      checkShown = true;
      return { ...s, check };
    });
    if (checkedOption) {
      const otherOptions = resp.suggestions.filter(({ text }) => !sameName(text, checkedOption.text));
      const gear = otherOptions.find((item) => item.equipment);
      resp.suggestions = gear
        ? [checkedOption, gear, ...otherOptions.filter((item) => item !== gear).slice(0, 1)]
        : [checkedOption, ...otherOptions.slice(0, 2)];
    }
    if (arkham && w.case) {
      const localKey = w.case.clues.some((clue) => clue.at === w.current && clue.key && !clue.found);
      const previous = [...prior].reverse().find((turn) => turn.kind !== "lookup" && turn.kind !== "checkOffer");
      const canContinue = !!checkedOption || localKey || resp.suggestions.some((s) => s.present || s.equipment);
      const conversational = kind === "action" || kind === "choice";
      const oldBeats = previous?.beats ?? [];
      const repeated = conversational && !!w.npc && !opts.preRolls?.length && !applied.effects.length &&
        resp.beats.length > 0 && resp.beats.every((beat) => oldBeats.some((old) =>
          (old.speaker === beat.speaker || (!!old.speaker && !!beat.speaker && sameName(old.speaker, beat.speaker))) && old.text.trim() === beat.text.trim()));
      if (repeated && !canContinue) {
        resp.beats = [{ speaker: w.npc!.name, text: "Мне больше нечего добавить." }];
        resp.narration = beatsText(resp.beats);
      }
      resp.sceneExhausted = conversational && !canContinue && (resp.sceneExhausted || repeated);
      if (resp.sceneExhausted) resp.suggestions = [];
      else if (conversational && !applied.effects.length && !checkedOption) {
        resp.suggestions = resp.suggestions.filter((item) => item.present || item.text.toLowerCase() !== label.toLowerCase());
      }
    }
    if (proposedEquipment && ordinaryKey() && !generatedLead()) {
      resp.sceneExhausted = false;
      resp.suggestions = [{ text: inspectWithoutItem }, ...resp.suggestions.filter((item) => item.text !== inspectWithoutItem).slice(0, 3)];
    }
    if (generatedLead()) {
      resp.sceneExhausted = false;
      resp.suggestions = [{ text: searchLead }, ...resp.suggestions.filter((item) => item.text !== searchLead).slice(0, 2)];
    }
    if (arkham && w.case && !control) {
      const base = resp.suggestions.find((item) => item.check?.caseCheck);
      const assisted = base && supportedCaseOption(c, base);
      if (assisted) {
        const options = resp.suggestions.filter((item) => !item.equipment);
        if (ordinaryKey() && !generatedLead() && !options.some((item) => item.text === inspectWithoutItem)) {
          options.unshift({ text: inspectWithoutItem });
        }
        // Ключевая находка остаётся первой, если её можно получить прямым осмотром.
        options.splice(options.indexOf(base) + 1, 0, assisted);
        resp.suggestions = options.slice(0, 4);
      }
    }
    if (arkham && w.case && !r.degraded && resp.exitObstacle === "collapsedStairs" &&
        (kind === "action" || kind === "choice") && !cellarExit && locationById(w, w.current)?.type === "cellar") {
      (w.case.cellarExits ??= {})[w.current] = "blocked";
      resp.beats.push({ speaker: null, text: caseExitBlock(w)! });
      resp.narration = beatsText(resp.beats);
    }
    if (caseExitBlock(w)) {
      resp.sceneExhausted = false;
      resp.suggestions = [{ text: findExit }, ...resp.suggestions.filter(({ text }) => text !== findExit).slice(0, 3)];
    }
    w.npc = resp.speaker;
    w.turn++;
    records.push({
      kind, action: label, narration: resp.narration, beats: resp.beats, speaker: resp.speaker?.name ?? null, line: "",
      // На грани безумия мысли путаются: вариантов меньше (как в Call of Cthulhu).
      suggestions: isUnhinged(c) ? resp.suggestions.slice(0, 2) : resp.suggestions, response: resp, applied, rolls: [...(opts.preRolls ?? []), ...r.rolls], combatEvents: [],
      model: r.model, promptVersion: r.promptVersion, usage: opts.extraUsage ? addUsage(r.usage, opts.extraUsage) : r.usage, degraded: r.degraded,
      ...(r.degraded ? { raw: r.rawText.slice(0, 8000) } : {}),
    });
    if (arkham) deps.emit?.({ type: "beats", beats: records.flatMap((record) => record.beats) });
    return { resp, applied };
  };

  /** Запись без модели (справочник): журнал и история для мастера. */
  const engineRecord = (kind: TurnRecord["kind"], label: string, text: string, effects: TurnEffect[] = []) => {
    records.push({
      kind, action: label, narration: text, beats: [{ speaker: null, text }], speaker: null, line: "",
      suggestions: [], response: null, applied: effects.length ? { ...emptyApplied(), notes: effects.map((e) => e.text), effects } : null, rolls: [], combatEvents: [],
      model: "engine", promptVersion: "-", usage: emptyUsage(), degraded: false,
    });
  };

  /** Сценарные ходы записываются в обычную историю кампании. */
  const sceneRecord = (kind: TurnRecord["kind"], label: string, text: string, options: TurnRecord["suggestions"] = [], applied = emptyApplied(), rolls: TurnRecord["rolls"] = [], illustration?: string, approach?: string) => {
    engineRecord(kind, label, approach ? `${approach}\n\n${text}` : text);
    const record = records.at(-1)!;
    record.beats = resolveMarks([...(approach ? [{ speaker: null, text: approach }] : []), { speaker: null, text, ...(illustration ? { illustration } : {}) }], applied.effects);
    record.suggestions = options;
    record.applied = applied;
    record.rolls = rolls;
    w.npc = null;
    w.turn++;
    deps.emit?.({ type: "beats", beats: record.beats });
  };

  const contactChoices = (legacyTorch = false) => {
    const template = contact!.template;
    const frightened = c.phobia === template.phobia;
    const options = [
      ...(addressCluesFound() ? [{ id: "prepared", text: template.prepared.choice }] : []),
      { id: "risk", text: template.risky.choice, check: { skill: "Внимательность", dc: 12, caseCheck: {
        kind: "sanity" as const, approach: "endure" as const, obstacle: "контакт с сущностью", skill: "Внимательность", dc: 12,
        edge: frightened ? "disadvantage" as const : "none" as const,
        stake: frightened ? "Фобия мешает сосредоточиться. Провал отнимет до 2 рассудка." : "При провале потеряешь 1 рассудок.",
        failure: template.risky.failure,
      } } },
      { id: "retreat", text: "Отступить на улицу" },
    ];
    const risk = options.find((option) => option.id === "risk")!;
    if (contactSupport && !legacyTorch && risk.check) {
      options.push({ id: "supported", text: contactSupport.action, check: { ...risk.check, caseCheck: {
        ...risk.check.caseCheck, stake: frightened ? "При провале потеряешь 1 рассудок вместо 2." : "При провале снаряжение предотвратит потерю 1 рассудка.",
      } } });
    } else if (hasTorch && (control || legacyTorch) && template === arkhamControlCase("borrowed-reflection") && risk.check) {
      options.push({ id: "torch", text: torchChoice, check: { ...risk.check, caseCheck: {
        ...risk.check.caseCheck, stake: frightened ? "При провале потеряешь 1 рассудок." : "Фонарик поможет удержать раму при неудаче.",
      } } });
    }
    return options;
  };

  const localClue = () => w.case?.clues.find((clue) => clue.at === w.current && !clue.found && !clue.requires);
  const inspectChoice = "Осмотреть документы";
  const collectControlClue = (id: string, sanity = 0) => {
    const applied = applyChanges(R, c, w, { sanity });
    const found = applyCaseChanges(w, { clues: [id] });
    applied.effects.push(...found.effects);
    applied.notes.push(...found.notes);
    applied.rejected.push(...found.rejected);
    if (applied.sanity < 0) w.case!.sanityLost += -applied.sanity;
    return applied;
  };

  /** Служебная модель для дела: оценка ответов, реконструкция. */
  const utility = async (prompt: string) => {
    const { provider, model } = deps.router.route("utility");
    return timedCompletion(provider, {
      model, signal: deps.signal, maxTokens: 3000, reasoningEffort: "none", temperature: 0, messages: [{ role: "user", content: prompt }],
    }, "utility", deps.onModelCall);
  };

  const needCase = () => {
    if (!w.case) throw new GameError("В этом мире нет дел.");
    if (w.case.result) throw new GameError("Дело уже закрыто.");
    if (combatEnabled && w.combat) throw new GameError("Идёт бой — выбери действие в бою.");
    return w.case;
  };

  const combatRecord = (label: string, events: CombatEvent[], outcome: CombatOutcome) => {
    deps.emit?.({ type: "combat", events, combat: w.combat, outcome });
    records.push({
      kind: "combat", action: label, narration: events.map((e) => e.text).join(" "), beats: [], speaker: null, line: "",
      suggestions: [], response: null, applied: null, rolls: [], combatEvents: events,
      model: "engine", promptVersion: "-", usage: emptyUsage(), degraded: false,
    });
  };

  /** Итог боя: победа, бегство или поражение → рассказ мастера и выход из боя. */
  const finishCombat = async (outcome: CombatOutcome) => {
    if (outcome === "ongoing" || !w.combat) return;
    const foes = combatSummary(w.combat);
    const tail = w.combat.log.slice(-3).map((e) => e.text).join(" ");
    w.combat = null;
    if (outcome === "victory") await narrate("combat", "Бой окончен победой", systemActions.victory(foes, tail));
    else if (outcome === "fled") await narrate("combat", "Герой бежал с поля боя", systemActions.fled(foes));
    else await knockedOut(foes);
  };

  /** Плашка к последней записи: то, что изменил сам движок, а не мастер (поражение, срыв, вывод). */
  const addEffect = (e: TurnEffect, first = false) => {
    const rec = records.at(-1);
    const a = rec?.applied;
    if (!rec || !a) return;
    if (first) a.effects.unshift(e);
    else a.effects.push(e);
    // Вывод и срыв видны и в тексте — ярлыком в конце реплики.
    rec.beats = tagLast(rec.beats, [e]);
    if (rec.response) rec.response.beats = rec.beats;
  };

  const knockedOut = async (foes?: string) => {
    const { goldLost } = knockOut(c);
    await narrate("knockout", "Герой потерял сознание", systemActions.knockedOut(R.money.amount(goldLost), foes), { keepHp: true });
    if (goldLost) addEffect(effect.gold(-goldLost, R.money.amount(goldLost)));
  };

  /** Если ответ мастера объявил бой — начинаем его; враги могут ударить первыми. */
  const maybeStartCombat = async (resp: { combat: { enemies: unknown[] } | null }) => {
    if (!combatEnabled || !resp.combat || w.combat) return;
    const start = startCombat(c, resp.combat.enemies as any[], deps.rng);
    w.combat = start.state;
    combatRecord("Начало боя", start.events, start.outcome);
    await finishCombat(start.outcome);
  };

  /** Здоровье упало до нуля вне боя (ловушка, падение) — тоже поражение. */
  const checkDowned = async () => {
    if (c.hp <= 0 && !w.combat) await knockedOut();
  };

  /** Рассудок кончился — срыв: половина рассудка возвращается, в деле теряется время. */
  const checkBroken = async () => {
    if (c.sanity !== 0 || w.combat) return;
    const { restored } = breakDown(c);
    // Лицо героя — «срыв» на этот ход и ещё один (heroMood).
    w.brokeAt = w.turn;
    let lost = 0;
    if (w.case && !w.case.result) {
      lost = Math.min(CASE_LIMITS.breakdownVisits, Math.max(0, w.case.limit - w.case.visits));
      w.case.visits += lost;
    }
    if (control || (contact && records.at(-1)?.beats.some((beat) => beat.illustration))) {
      const applied = emptyApplied();
      if (restored) applied.effects.push(effect.sanity(restored));
      sceneRecord("breakdown", "Срыв", "Звуки на миг исчезают. Ты опираешься о стену и постепенно снова различаешь улицу. " +
        (lost ? "Когда дыхание выравнивается, часть ночи уже потеряна." : "Приходится остановиться и отдышаться."), [], applied);
    } else {
      await narrate("breakdown", "Срыв", systemActions.breakdown(lost), { keepHp: true, keepSanity: true });
      if (restored) addEffect(effect.sanity(restored));
    }
  };

  switch (input.kind) {
    case "useKit": {
      if (!arkham || pendingCheck || c.hp <= 0 || c.hp >= c.hpMax || !c.items.includes("Аптечка")) {
        throw new GameError("Сейчас аптечку применить нельзя.", 409);
      }
      const previous = prior.findLast((record) => record.kind !== "lookup" && record.kind !== "checkOffer");
      const npc = w.npc;
      const applied = applyChanges(R, c, w, { hp: 3, removeItems: ["Аптечка"] });
      sceneRecord("useKit", "Использую аптечку", "Ты перевязываешь рану и убираешь использованную аптечку.", previous?.suggestions ?? [], applied);
      w.npc = npc;
      break;
    }
    case "start": {
      if (w.turn > 0) throw new GameError("Приключение уже началось.");
      const place = locationById(w, w.current)!;
      await deps.onArrive?.();
      if (control) {
        sceneRecord("start", "Начало дела", w.hook, archiveTrial && !w.case?.archiveCredentialIssued ? [{ text: issueCredential }] : []);
        break;
      }
      const { resp } = await narrate("start", "Начало приключения", systemActions.start(place.name));
      await maybeStartCombat(resp);
      await checkBroken();
      break;
    }
    case "action": {
      if (combatEnabled && w.combat) throw new GameError("Идёт бой — выбери действие в бою.");
      const text = input.text.trim().slice(0, MAX_ACTION_LENGTH);
      if (!text) throw new GameError("Напиши, что делает герой.");
      if (w.case && crossesCaseBoundary(w, text)) throw new GameError("Для смены адреса воспользуйся выходом и выбери место на улице.");
      const { resp, offered } = await narrate("action", text, text, { allowMove: true, offerCheck: arkham && !!w.case && w.current !== CASE_HUB_ID });
      if (offered) break;
      await maybeStartCombat(resp);
      await checkDowned();
      await checkBroken();
      break;
    }
    case "choice": {
      if (combatEnabled && w.combat) throw new GameError("Идёт бой — выбери действие в бою.");
      // В Аркхэме новая сцена заменяет все прежние варианты, даже если новых нет.
      const recent = [...prior, ...records].reverse();
      const last = arkham ? recent.find((r) => r.kind !== "lookup" && r.kind !== "checkOffer") : recent.find((r) => r.suggestions?.length);
      const pick = last?.suggestions?.[input.index];
      if (!pick) throw new GameError(arkham ? "Эта попытка уже неактуальна." : "Этот вариант уже неактуален.", 409);
      if (pick.text === findExit && caseExitBlock(w)) {
        w.case!.cellarExits![w.current] = "cleared";
        const nearby = last?.suggestions?.filter(({ text }) => text !== findExit);
        const npc = w.npc;
        sceneRecord("choice", pick.text, "За кладкой у основания стены ты находишь служебный лаз. Он ведёт наружу. Теперь можно выйти на улицу.", nearby);
        w.npc = npc;
        break;
      }
      if (contact && horror?.stage === "contact") {
        const template = contact.template;
        const option = contactChoices(pick.text === torchChoice)[input.index];
        if (!option || option.text !== pick.text) throw new GameError("Этот вариант уже неактуален.", 409);
        if (option.id === "retreat") {
          horror.stage = "approach";
          leaveCase(w);
          await deps.onArrive?.();
          sceneRecord("leave", option.text, "Ты отступаешь к уличным фонарям. Теперь можно поискать подсказки или снова войти.");
          break;
        }
        let outcome = template.prepared.outcome;
        let sanity = 0;
        const rolls: TurnRecord["rolls"] = [];
        if (option.check) {
          const result = await rollCheck(option.check.caseCheck);
          rolls.push(result);
          deps.emit?.({ type: "roll", roll: result });
          outcome = result.success ? template.risky.success : template.risky.failure;
          sanity = result.success ? 0 : c.phobia === template.phobia ? -2 : -1;
          if (option.id === "supported" && contactSupport) {
            sanity = Math.min(0, sanity + 1);
            outcome = contactSupport.contact + " " + outcome;
          } else if (option.id === "torch") {
            sanity = Math.min(0, sanity + 1);
            outcome = "Ты направляешь луч в пол. Граница настоящего проёма остаётся видна. " + outcome;
          }
        }
        horror.stage = "resolved";
        const clue = w.case!.clues.find((item) => item.id === contact.clue)!;
        const applied = collectControlClue(clue.id, sanity);
        sceneRecord("choice", option.text, `${outcome} ${clue.text}`, [], applied, rolls, template.illustration);
        await checkBroken();
        break;
      }
      if (archiveTrial && pick.text === issueCredential && w.current === "L0" && !w.case!.archiveCredentialIssued) {
        const applied = applyChanges(R, c, w, { addItems: [credential] });
        if (!applied.added.includes(credential)) throw new GameError("В инвентаре нет места.");
        w.case!.archiveCredentialIssued = true;
        sceneRecord("choice", pick.text, "Уэйкфилд выдаёт временное удостоверение для этого дела: «Покажи удостоверение дежурной у каталога».", [], applied);
        break;
      }
      const equipment = localEquipment().find((action) => action.text === pick.text);
      if (equipment) {
        const clue = equipment.evidence ? localClue() : undefined;
        if (equipment.evidence && !clue) throw new GameError("Эта запись уже в журнале.", 409);
        sceneRecord("choice", pick.text, clue ? `${equipment.result} ${clue.text}` : equipment.result,
          [], clue ? collectControlClue(clue.id) : emptyApplied());
        break;
      }
      if (pick.equipment && !c.items.includes(pick.equipment)) {
        throw new GameError("Этого предмета больше нет в снаряжении.", 409);
      }
      const directClue = ordinaryKey();
      if (directClue && pick.text === inspectWithoutItem && !pick.equipment) {
        sceneRecord("choice", pick.text, directClue.text, [], collectControlClue(directClue.id));
        break;
      }
      const lead = generatedLead();
      if (lead && pick.text === searchLead) {
        sceneRecord("choice", pick.text, lead.text, [], collectControlClue(lead.id));
        break;
      }
      if (w.case && crossesCaseBoundary(w, pick.text)) throw new GameError("Для смены адреса воспользуйся выходом и выбери место на улице.");
      if (control && pick.text === inspectChoice) {
        const clue = localClue();
        if (!clue || w.current === "L3") throw new GameError("Эта находка уже неактуальна.", 409);
        sceneRecord("choice", pick.text, clue.text, [], collectControlClue(clue.id));
        break;
      }
      let action = pick.text;
      const preRolls: TurnRecord["rolls"] = [];
      const storedCheck = pick.check?.caseCheck;
      const check = storedCheck && w.case ? localCaseCheck(w, storedCheck) : storedCheck;
      const original = pick.equipment && check && last?.suggestions?.find((item) =>
        !item.equipment && item.check?.caseCheck?.obstacle === check.obstacle);
      const approachText = original ? original.text : pick.text;
      if (pick.equipment && check && !caseCheckAllowed(w, c, check, approachText)) {
        throw new GameError("Эта проверка уже неактуальна.", 409);
      }
      if (arkham && check?.raisedStakes &&
          (last !== recent.find((r) => r.kind !== "checkOffer") || !caseCheckAllowed(w, c, check, approachText))) {
        throw new GameError("Эта повторная попытка уже неактуальна.", 409);
      }
      if (pick.check && (!arkham || (check && !pick.present && caseCheckAllowed(w, c, check, approachText)))) {
        const roll = await rollCheck({ skill: pick.check.skill, dc: pick.check.dc, edge: arkham ? check?.edge : undefined });
        if (arkham && check) rememberCaseCheck(w, c, check, approachText, roll);
        deps.emit?.({ type: "roll", roll });
        preRolls.push(roll);
        action = systemActions.checked(pick.text, roll.summary);
      }
      if (pick.equipment) {
        if (original) action += `\n[Задача исходного действия] ${original.text}`;
        action += `\n[Снаряжение] Герой применяет «${pick.equipment}» именно указанным способом. Покажи конкретную ситуативную пользу с учётом результата проверки. Ключевые улики доступны и обычным осмотром. Не расходуй предмет.`;
      }
      const { resp } = await narrate("choice", pick.text, action, { preRolls, allowMove: true, caseCheck: preRolls.length ? check : undefined, protectEquipment: original ? pick.equipment : undefined });
      await maybeStartCombat(resp);
      await checkDowned();
      await checkBroken();
      break;
    }
    case "confirmCheck": {
      const { text, check: storedCheck } = pendingCheck!;
      if (crossesCaseBoundary(w, text)) throw new GameError("Для смены адреса воспользуйся выходом и выбери место на улице.");
      const check = localCaseCheck(w, storedCheck);
      if (!caseCheckAllowed(w, c, check, text)) throw new GameError("Эта проверка уже неактуальна.", 409);
      const roll = await rollCheck(check);
      rememberCaseCheck(w, c, check, text, roll);
      deps.emit?.({ type: "roll", roll });
      await narrate("action", text, systemActions.checked(text, roll.summary), { preRolls: [roll], caseCheck: check });
      await checkDowned();
      await checkBroken();
      break;
    }
    case "cancelCheck":
      break;
    case "leave": {
      needCase();
      let t;
      try {
        t = leaveCase(w);
      } catch (e) {
        throw new GameError((e as Error).message);
      }
      // Состояние, фон и отсутствие собеседника меняются до первой реплики о выходе.
      await deps.onArrive?.();
      const next = w.case!.visits >= w.case!.limit ? "Время подводить итоги дела." : "Можно выбрать следующий адрес.";
      sceneRecord("leave", `Выход из «${t.from.name}»`, `Ты выходишь на улицу. ${next}`);
      break;
    }
    case "travel": {
      let t;
      try {
        // В деле — в любое известное место, каждый визит на счету; в квесте — по дорогам к соседям.
        t = w.case ? travelCase(R, w, input.to, deps.rng) : travel(R, w, input.to, deps.rng);
      } catch (e) {
        throw new GameError((e as Error).message);
      }
      await deps.onArrive?.();
      if (contact && horror && w.current === contact.location && horror.stage !== "resolved") {
        horror.stage = "contact";
        const template = contact.template;
        const phobia = c.phobia === template.phobia ? ` Здесь тебя настигает твой страх: ${c.phobia.toLowerCase()}.` : "";
        sceneRecord("travel", `Путь в «${t.to.name}»`, template.encounter + phobia,
          contactChoices().map(({ id, ...option }) => ({ ...option, ...(id === "torch" ? { equipment: "Электрический фонарик" } : id === "supported" && contactSupport ? { equipment: contactSupport.item } : {}) })), emptyApplied(), [], template.illustration, contact.approach);
        break;
      }
      if (control) {
        const clue = localClue();
        const options = [
          ...(archiveTrial && w.current === "L0" && !w.case?.archiveCredentialIssued ? [{ text: issueCredential }] : []),
          ...(clue ? [{ text: inspectChoice }] : []),
          ...localEquipment().filter((action) => !action.evidence || clue).map(({ item, text }) => ({ text, equipment: item })),
        ];
        sceneRecord("travel", `Путь в «${t.to.name}»`, t.to.desc || "Ты на месте.", options);
        break;
      }
      const late = "timeUp" in t && t.timeUp ? " Это последний визит: время вышло, после этой сцены герою придётся закрыть дело." : "";
      const { resp } = await narrate("travel", `Путь в «${t.to.name}»`, systemActions.travel(t.from.name, t.to.name, t.encounter, combatEnabled) + late);
      await maybeStartCombat(resp);
      await checkDowned();
      await checkBroken();
      break;
    }
    case "rest": {
      if (combatEnabled && w.combat) throw new GameError("Посреди боя не отдохнуть.");
      const missing = c.hpMax - c.hp;
      const { resp, applied } = await narrate("rest", "Привал", systemActions.rest(missing));
      // Отдых удался, если мастер вернул здоровье (или его и так хватало) и не начался бой.
      if (!resp.combat && (applied.hp > 0 || missing === 0)) c.abilityUses = R.classes[c.cls]?.ability.uses ?? 0;
      await maybeStartCombat(resp);
      await checkBroken();
      break;
    }
    case "lookup": {
      needCase();
      const q = input.query.trim().slice(0, 60);
      if (q.length < 3) throw new GameError("Напиши имя или название — хотя бы три буквы.");
      const hidden = horror?.access;
      if (contact && hidden && !hidden.found && addressCluesFound()) {
        if (controlAddressGuess(contact.address, q)) {
          hidden.found = true;
          const revealed = applyCaseChanges(w, { reveal: [hidden.location] });
          const place = locationById(w, hidden.location)!;
          engineRecord("lookup", `Справочник: «${q}»`, `Записи сходятся. На плане отмечен адрес «${place.name}».`, revealed.effects);
          break;
        }
        const hint = incompleteHorrorAddress(contact.address, q);
        if (hint) {
          engineRecord("lookup", `Справочник: «${q}»`, hint);
          break;
        }
      }
      const hit = lookup(w, q);
      if (!hit) {
        engineRecord("lookup", `Справочник: «${q}»`, `В справочнике Аркхэма нет никого и ничего под именем «${q}».`);
        break;
      }
      const place = locationById(w, hit.place)!;
      const who = hit.person ? `${hit.person.name}, ${hit.person.role}. ` : "";
      engineRecord("lookup", `Справочник: «${q}»`, `${who}Адрес: ${place.name}.${hit.revealed ? " Новый адрес отмечен на карте." : ""}`, hit.revealed ? [effect.address(place.id, place.name)] : []);
      break;
    }
    case "reconstruct": {
      const cs = needCase();
      const text = input.text.trim().slice(0, MAX_ACTION_LENGTH);
      if (text.length < 10) throw new GameError("Опиши свою версию событий хотя бы одним предложением.");
      const candidates = deductionCandidates(w);
      if (!candidates.length) throw new GameError("Улик пока мало, чтобы сложить картину: ищи дальше.");
      const r = await utility(deducePrompt(cs.truth, candidates, text));
      const id = parseDeduction(r.text, candidates.map((d) => d.id));
      const d = id ? markDeduction(w, id) : null;
      await narrate("reconstruct", `Реконструкция: ${text}`, caseActions.reconstruct(text, d?.text ?? null), { extraUsage: r.usage });
      if (d) {
        records.at(-1)!.applied?.notes.unshift(`вывод: ${d.text}`);
        addEffect(effect.deduction(d.id, d.text), true);
      }
      await checkBroken();
      break;
    }
    case "present": {
      const cs = needCase();
      if (!w.npc) throw new GameError("Рядом некому показать улику.");
      let r;
      try {
        r = presentClue(w, input.clue, w.npc.name);
      } catch (e) {
        throw new GameError((e as Error).message);
      }
      void cs;
      const title = r.clue.title ?? r.clue.text;
      const said = (input.text ?? "").trim().slice(0, 300);
      await narrate(
        "present",
        said || `Показываю ${w.npc.name}: ${title}`,
        caseActions.present(r.clue.text, w.npc.name, said, r.caught ? { lie: r.person!.lie!.text, secret: r.person!.secret } : null),
      );
      if (r.caught) addEffect(effect.caught(r.person!.name, r.person!.lie!.text), true);
      await checkBroken();
      break;
    }
    case "close": {
      const cs = needCase();
      const blocked = caseExitBlock(w);
      if (blocked) throw new GameError(blocked);
      const answers = Object.fromEntries(cs.questions.map((q) => [q.id, String(input.answers?.[q.id] ?? "").trim().slice(0, MAX_ANSWER_LENGTH)]));
      if (!Object.values(answers).some(Boolean)) throw new GameError("Ответь хотя бы на один вопрос.");
      let verdicts: Record<string, Verdict> | null = null;
      if (control) {
        const result = closeCase(w, cs.questions.map((q) => ({
          id: q.id, answer: answers[q.id] ?? "", verdict: roughVerdict(answers[q.id] ?? "", q.answer),
        })));
        sceneRecord("close", "Дело закрыто", `${caseSolved(result) ? "Дело раскрыто." : "Дело не раскрыто."} ${cs.truth}`);
        break;
      }
      let extra: Usage | undefined;
      try {
        const r = await utility(gradePrompt(cs.truth, cs.questions, answers));
        extra = r.usage;
        verdicts = parseVerdicts(r.text, cs.questions.map((q) => q.id));
      } catch {
        verdicts = null;
      }
      // Служебная модель не ответила — грубая проверка по словам, чтобы дело всё равно закрылось.
      verdicts ??= Object.fromEntries(cs.questions.map((q) => [q.id, roughVerdict(answers[q.id] ?? "", q.answer)]));
      const timeUp = cs.visits >= cs.limit;
      const result = closeCase(w, cs.questions.map((q) => ({ id: q.id, answer: answers[q.id] ?? "", verdict: verdicts![q.id] ?? "wrong" })));
      const word = { right: "верно", partial: "отчасти верно", wrong: "неверно" } as const;
      const lines = cs.questions.map((q, i) => `${q.text} Ответ героя: «${answers[q.id] || "—"}» — ${word[result.answers[i]!.verdict]}.`);
      await narrate("close", "Дело закрыто", caseActions.close(lines, timeUp, isUnhinged(c), caseSolved(result)), { extraUsage: extra, keepSanity: true });
      break;
    }
    case "combat": {
      if (!combatEnabled) throw new GameError("В этом мире опасные встречи разыгрываются как обычные сцены.");
      if (!w.combat) throw new GameError("Сейчас нет боя.");
      let step;
      try {
        step = playerMove(R, w.combat, c, input.move, deps.rng, input.target);
      } catch (e) {
        throw new GameError((e as Error).message);
      }
      combatRecord(input.move === "potion" ? R.healing.label : MOVE_LABELS[input.move], step.events, step.outcome);
      await finishCombat(step.outcome);
      await checkBroken();
      break;
    }
  }
  return { state, records };
}
