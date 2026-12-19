import { afterAll, describe, expect, it } from "vitest";
import { CASE_HUB_ID, createCharacter, mulberry32, neighbors, publicCampaign, sameName, startCombat, type CharacterDraft } from "@ash/engine";
import { getWorld } from "@ash/worlds";
import { createRouter, type CompletionRequest, type CompletionResult, type LlmProvider } from "@ash/llm";
import { createDb, images, npcs } from "@ash/db";
import { eq } from "drizzle-orm";
import {
  campaignTurns, ConflictError, createCampaign, ensureUser, GameError, loadCampaign, newGame, playTurn, publicSuggestions, reserveCaseRoll, saveTurn,
  type GameEvent, type TurnDeps,
} from "../src/index";

import { generatedEntity, horrorAddressEvidence } from "../src/arkham-horror";
import { ARKHAM_CONTROL_CASES } from "../src/arkham-control";

const draft: CharacterDraft = { name: "Альдрик", gender: "m", race: "human", cls: "fighter", base: { ...getWorld("fantasy").rules.recommended.fighter! }, skills: ["Внимательность", "Убеждение"] };
const fakeRouter = () => createRouter({ fake: true, models: { narratorPaid: "p", narratorFree: "f", utility: "u" } });

/** Провайдер с заготовленными ответами — для сценариев, которые фейковая модель не покрывает. */
class Scripted implements LlmProvider {
  name = "scripted";
  constructor(private readonly replies: object[]) {}
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const text = JSON.stringify({ beats: [{ speaker: null, text: "…" }], ...(this.replies.shift() ?? {}) });
    req.onText?.(text, text);
    return { text, toolCalls: [], usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0, costUsd: 0.001 }, model: "s", finishReason: "stop" };
  }
}
const scriptedRouter = (replies: object[]) => {
  const p = new Scripted(replies);
  return { isFake: true, route: () => ({ provider: p, model: "s" }), direct: () => ({ provider: p, model: "s" }) } as any;
};

async function freshGame(seed = "t") {
  return newGame({ router: fakeRouter(), tier: "free", draft, rng: mulberry32(1), seed });
}
const deps = (over: Partial<TurnDeps> = {}): TurnDeps => ({ router: fakeRouter(), tier: "free", worldBible: "", rng: mulberry32(5), ...over });
const dpsFake = () => deps();
const deps0 = deps;

describe("новая игра", () => {
  function editedProof(text?: string) {
    const seed = getWorld("arkham").fallbackCase!;
    return {
      sources: [text ?? "Показание Лорейн", "Письмо Корделии", "Пометка Хоу", "Протокол Маллоя"].map((name) => ({ kind: "document", name })),
      twist: seed.twist,
    };
  }
  it("запрашивает новое дело, если модель не связала ответ с ключевой уликой", async () => {
    const arkham = getWorld("arkham");
    const seed = arkham.fallbackCase!;
    const router = scriptedRouter([{ ...seed, questions: [{ text: "Кто?", answer: "Ответ" }] }, editedProof()]);
    const g = await newGame({
      router, tier: "free", rng: mulberry32(1), seed: Array.from({ length: 20 }, (_, index) => `evidence-${index}`).find((seed) => !generatedEntity(seed))!,
      draft: { world: "arkham", name: "Агнес", gender: "f", race: "human", cls: "journalist", phobia: "Темнота", base: { ...arkham.rules.recommended.journalist! }, skills: ["Обман", "Архивы"] },
    });
    expect(g.usedFallback).toBe(false);
    expect(g.campaign.case!.questions[0]!.evidence).toEqual(["c1"]);
    expect(g.usage.outputTokens).toBe(2);
  });
  it("редактор меняет текст улик без переноса между адресами", async () => {
    const arkham = getWorld("arkham");
    const seed = arkham.fallbackCase!;
    const router = { ...scriptedRouter([seed, editedProof("Уточнённое показание.")]), isFake: false };
    const g = await newGame({
      router, tier: "free", rng: mulberry32(1), seed: Array.from({ length: 20 }, (_, index) => `proof-edit-${index}`).find((seed) => !generatedEntity(seed))!,
      draft: { world: "arkham", name: "Агнес", gender: "f", race: "human", cls: "journalist", phobia: "Темнота", base: { ...arkham.rules.recommended.journalist! }, skills: ["Обман", "Архивы"] },
    });
    expect(g.usedFallback).toBe(false);
    expect(g.campaign.case!.clues[0]).toMatchObject({ id: "c1", at: "L1", text: "В документе записано (Уточнённое показание): «Кит Ларкин подал тёте чай с наперстянкой»." });
    expect(g.campaign.case!.questions[2]!.evidence).toEqual(["c5", "c7"]);
    expect(g.usage.outputTokens).toBe(2);
  });
  it("герой и квест от фейковой модели", async () => {
    const g = await freshGame();
    expect(g.usedFallback).toBe(false);
    expect(g.campaign.locations).toHaveLength(6);
    expect(g.character.hp).toBe(g.character.hpMax);
  });
  it("битый ответ модели — запасной квест", async () => {
    const g = await newGame({ router: scriptedRouter([{}, {}]), tier: "free", draft, rng: mulberry32(1), seed: "x" });
    expect(g.usedFallback).toBe(true);
    expect(g.campaign.questTitle).toBe("Пепел над Чернолесьем");
  });
  it("неверный черновик — понятная ошибка", async () => {
    await expect(newGame({ router: fakeRouter(), tier: "free", draft: { ...draft, name: "" }, rng: mulberry32(1), seed: "x" })).rejects.toBeInstanceOf(GameError);
  });
  it("неизвестный мир — понятная ошибка; герой помнит свой мир", async () => {
    await expect(newGame({ router: fakeRouter(), tier: "free", draft: { ...draft, world: "mars" }, rng: mulberry32(1), seed: "x" })).rejects.toBeInstanceOf(GameError);
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: { ...draft, world: "fantasy" }, rng: mulberry32(1), seed: "x" });
    expect(g.character.world).toBe("fantasy");
  });
});

describe("мир Аркхэма", () => {
  const arkhamDraft: CharacterDraft = { world: "arkham", phobia: "Мертвецы", name: "Агнес", gender: "f", race: "human", cls: "journalist", base: { ...getWorld("arkham").rules.recommended.journalist! }, skills: ["Обман", "Архивы"] };
  it("готовые варианты бросают кубик только при объявленной проверке", async () => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "visible-rolls" });
    const events: GameEvent[] = [];
    const suggestions = [{ text: "Спрашиваю про архив" }, {
      text: "Выдаю себя за архивариуса", skill: "Обман", dc: 13, kind: "risk", obstacle: "доступ в архив",
      approach: "talk", stake: "Могут попросить удостоверение.", failure: "Дежурная задерживает тебя, но называет имя заведующей.",
    }, { text: "Открываю дверь", skill: "Обман", dc: 13 }];
    const started = await playTurn(deps({ router: scriptedRouter([{ suggestions }]) }), g, [], { kind: "start" });
    expect(started.records[0]!.suggestions[2]).toEqual({ text: "Открываю дверь" });
    expect(publicSuggestions(started.records[0]!.suggestions, true)[1]!.check).toEqual({
      skill: "Обман", dc: 13, edge: "none", stake: "Могут попросить удостоверение.",
    });
    const turnDeps = deps({ emit: (event) => events.push(event) });

    const plain = await playTurn(turnDeps, g, started.records, { kind: "choice", index: 0 });
    expect(plain.records[0]!.rolls).toEqual([]);
    expect(events.filter((event) => event.type === "roll")).toEqual([]);

    const nextOptions = await playTurn(deps({ router: scriptedRouter([{ suggestions }]) }), g, [...started.records, ...plain.records], { kind: "action", text: "Подхожу к стойке" });
    const checked = await playTurn(turnDeps, g, [...started.records, ...plain.records, ...nextOptions.records], { kind: "choice", index: 1 });
    expect(checked.records[0]!.rolls).toMatchObject([{ skill: "Обман", dc: 13 }]);
    expect(events.filter((event) => event.type === "roll")).toHaveLength(1);
  });

  it("свободное действие ждёт подтверждения, а провал сохраняет доступную ключевую улику", async () => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "check-approval" });
    const w = g.campaign;
    const clue = w.case!.clues.find((c) => c.id === "c1")!;
    w.current = clue.at;
    const check = {
      kind: "risk", skill: "Скрытность", dc: 13, obstacle: "доступ к чашке", approach: "stealth",
      stake: "Сторож может заметить следы.", failure: "Сторож замечает следы и идёт к окну.", discovery: clue.id,
    };
    const requests: CompletionRequest[] = [];
    const provider: LlmProvider = {
      name: "approval",
      async complete(req) {
        requests.push(req);
        return {
          text: JSON.stringify({ beats: [{ text: "Ты находишь на дне чашки осадок.", speaker: null }] }),
          toolCalls: req.tools?.length ? [{ id: "check", name: "roll_check", arguments: JSON.stringify(check) }] : [],
          usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0, costUsd: 0 }, model: "s", finishReason: "stop",
        };
      },
    };
    const events: GameEvent[] = [];
    let dice = 0;
    const turnDeps = deps({ router: { ...fakeRouter(), route: () => ({ provider, model: "s" }) }, emit: (event) => events.push(event), rng: () => (++dice, 0.1) });
    const first = await playTurn(turnDeps, g, [], { kind: "action", text: "Пробираюсь к чашке" });
    expect(first.records.map((r) => r.kind)).toEqual(["checkOffer"]);
    expect(dice).toBe(0);
    expect(events).toHaveLength(0);
    expect(clue.found).toBe(false);
    const offer = publicCampaign(w).case!.pendingCheck!;
    expect(offer.check).toEqual({ skill: "Скрытность", dc: 13, edge: "none", stake: check.stake });
    await playTurn(turnDeps, g, first.records, { kind: "cancelCheck", id: offer.id });
    await expect(playTurn(turnDeps, g, first.records, { kind: "confirmCheck", id: offer.id })).rejects.toThrow(/неактуальна/);
    const next = await playTurn(turnDeps, g, first.records, { kind: "action", text: "Пробираюсь к чашке" });
    const id = w.case!.pendingCheck!.id;
    const result = await playTurn(turnDeps, g, next.records, { kind: "confirmCheck", id });
    expect(result.records[0]!.rolls[0]!.success).toBe(false);
    expect(requests.at(-1)?.messages[1]?.content).toContain(check.failure);
    expect(clue.found).toBe(true);
    expect(result.records[0]!.narration).toContain(check.failure);
    expect(dice).toBe(1);
    const repeat = await playTurn(turnDeps, g, result.records, { kind: "action", text: "Снова крадусь к чашке" });
    expect(w.case!.pendingCheck).toBeUndefined();
    expect(repeat.records[0]!.rolls).toEqual([]);
    expect(dice).toBe(1);

    // Улика найдена после первой попытки; движок допускает её для того же подхода только один раз.
    Object.assign(check, { evidence: clue.id });
    await playTurn(turnDeps, g, repeat.records, { kind: "action", text: "Использую осадок, пробираясь тем же путём" });
    const retry = w.case!.pendingCheck!;
    expect(retry.check.evidence).toBe(clue.id);
    const retried = await playTurn(turnDeps, g, [], { kind: "confirmCheck", id: retry.id });
    expect(dice).toBe(2);
    await playTurn(turnDeps, g, retried.records, { kind: "action", text: "Снова использую осадок и крадусь к чашке" });
    expect(w.case!.pendingCheck).toBeUndefined();
    expect(dice).toBe(2);
  });
  it.each([0, 0.99])("провал у сторожа открывает служебный вход один раз (rng %s)", async (secondRoll) => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "guard-push" });
    const w = g.campaign;
    const clue = w.case!.clues.find((c) => c.id === "c1")!;
    w.current = clue.at;
    const push = {
      text: "Пробираюсь на склад через служебный вход",
      skill: "Скрытность", dc: 15, approach: "stealth",
      stake: "При провале сторож поднимет тревогу и перекроет вход до утра.",
      failure: "Сторож замечает тебя, поднимает тревогу и запирает вход до утра.",
    };
    const firstOption = {
      text: "Прошу сторожа пропустить меня на склад",
      skill: "Убеждение", dc: 12, approach: "talk", obstacle: "доступ на склад", kind: "risk",
      stake: "Сторож может отказать.", failure: "Сторож отказывает и возвращается к будке.",
      discovery: clue.id, push,
    };
    const setup = await playTurn(deps({ router: scriptedRouter([{ suggestions: [firstOption] }]) }), g, [], { kind: "start" });
    const firstIndex = setup.records[0]!.suggestions.findIndex((option) => option.text === firstOption.text);
    expect(publicSuggestions(setup.records[0]!.suggestions, true)[firstIndex]?.check).not.toHaveProperty("caseCheck");
    const first = await playTurn(deps({ rng: () => 0, router: scriptedRouter([{ suggestions: ["Ищу другой адрес"] }]) }), g, setup.records, { kind: "choice", index: firstIndex });
    expect(first.records[0]!.rolls[0]?.success).toBe(false);
    expect(clue.found).toBe(true);
    const options = publicSuggestions(first.records[0]!.suggestions, true);
    expect(options[0]).toEqual({ text: push.text, check: { skill: push.skill, dc: push.dc, edge: "none", stake: push.stake, raisedStakes: true } });
    expect(JSON.stringify(options)).not.toContain(push.failure);
    expect(options[1]?.text).toBe("Ищу другой адрес");
    let dice = 0;
    const saved = JSON.parse(JSON.stringify(first.records));
    const later = { ...first.records[0]!, kind: "action" as const, suggestions: [] };
    await expect(playTurn(deps(), g, [...saved, later], { kind: "choice", index: 0 })).rejects.toThrow(/неактуальна/);
    const raised = await playTurn(deps({ rng: () => (++dice, secondRoll), router: scriptedRouter([{}]) }), g, saved, { kind: "choice", index: 0 });
    expect(dice).toBe(1);
    expect(raised.records[0]!.rolls[0]?.success).toBe(secondRoll > 0);
    expect(raised.records[0]!.suggestions).toEqual([]);
    if (secondRoll === 0) expect(raised.records[0]!.narration).toContain(push.failure);
    else expect(raised.records[0]!.narration).not.toContain(push.failure);
    await expect(playTurn(deps(), g, saved, { kind: "choice", index: 0 })).rejects.toThrow(/неактуальна/);
  });

  it("при визите в библиотеку служебный вход доступен после отказа без предложения модели", async () => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "library-push" });
    const turnDeps = deps({ rng: () => 0 });
    const started = await playTurn(turnDeps, g, [], { kind: "start" });
    const found = await playTurn(turnDeps, g, started.records, { kind: "lookup", query: "Библиотека Мискатоника" });
    const left = await playTurn(turnDeps, g, [...started.records, ...found.records], { kind: "leave" });
    const library = g.campaign.locations.find((loc) => loc.type === "library")!;
    const arrival = await playTurn(turnDeps, g, [...started.records, ...found.records, ...left.records], { kind: "travel", to: library.id });
    expect(publicSuggestions(arrival.records[0]!.suggestions, true)[0]?.text).toBe("Прошу пропустить меня в закрытый фонд");
    const refused = await playTurn(turnDeps, g, arrival.records, { kind: "choice", index: 0 });
    const next = publicSuggestions(refused.records[0]!.suggestions, true)[0];
    expect(next).toMatchObject({
      text: "Пробираюсь в закрытый фонд через служебный вход",
      check: { raisedStakes: true, stake: "При провале поднимут тревогу и запрут служебный вход до утра." },
    });
    const repeated = await playTurn(turnDeps, g, refused.records, { kind: "choice", index: 0 });
    expect(repeated.records[0]!.narration).toContain("запирает служебный вход до утра");
  });

  it("опасное действие остаётся сценой даже при боевом ответе модели", async () => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "a" });
    expect(g.usedFallback).toBe(false);
    expect(g.character.world).toBe("arkham");
    expect(g.campaign.locations[0]!.type).toBe("office");
    const a = await playTurn(deps(), g, [], { kind: "start" });
    expect(a.records[0]!.promptVersion).toBe("gm-10+arkham-13");
    expect(g.campaign.npc?.name).toBe("Сержант Маллой");
    const b = await playTurn(deps(), g, a.records, { kind: "action", text: "Нападаю на громилу" });
    expect(g.campaign.combat).toBeNull();
    expect(b.records.some((r) => r.kind === "combat")).toBe(false);
    expect(b.records[0]?.response?.combat).toBeNull();
  });
  it("старое сохранение выходит из боя, а прямой боевой ход отклоняется", async () => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "old-combat" });
    g.campaign.combat = startCombat(g.character, [{ name: "Громила", hp: 8, ac: 11, attack: 2, damage: "1d6" }], mulberry32(2)).state;
    const out = await playTurn(deps(), g, [], { kind: "action", text: "Пытаюсь остановить громилу словами" });
    expect(g.campaign.combat).toBeNull();
    expect(out.records[0]?.kind).toBe("action");
    g.campaign.combat = startCombat(g.character, [{ name: "Громила", hp: 8, ac: 11, attack: 2, damage: "1d6" }], mulberry32(2)).state;
    await expect(playTurn(deps(), g, [], { kind: "combat", move: "attack", target: 0 })).rejects.toThrow(/обычные сцены/);
    expect(g.campaign.combat).toBeNull();
  });
  it("дело целиком: справочник, переход, улика, реконструкция, закрытие со счётом", async () => {
    const { publicCampaign } = await import("@ash/engine");
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "case" });
    const w = g.campaign;
    expect(w.case?.truth).toMatch(/Кит Ларкин/);
    expect(JSON.stringify(publicCampaign(w))).not.toMatch(/Кит Ларкин: отравил/);
    let recs = (await playTurn(deps(), g, [], { kind: "start" })).records;
    // Справочник без модели: имя из газеты открывает адрес.
    const look = await playTurn(deps(), g, recs, { kind: "lookup", query: "Финнеган" });
    expect(look.records[0]).toMatchObject({ kind: "lookup", model: "engine" });
    expect(look.records[0]!.narration).toMatch(/Бакалея Финнегана/);
    expect(w.case!.known).toContain("L4");
    expect(look.records[0]!.applied!.effects).toEqual([{ kind: "address", text: "Бакалея Финнегана", good: true, ref: "L4" }]);
    recs = [...recs, ...look.records];
    await expect(playTurn(deps(), g, recs, { kind: "travel", to: "L5" })).rejects.toThrow(/не знаешь/);
    // Из сцены сначала выходим на бесплатную улицу-хаб; следующий адрес выбирается уже оттуда.
    let arrived = 0;
    const left = await playTurn(deps({ onArrive: async () => void arrived++ }), g, recs, { kind: "leave" });
    expect(w.current).toBe(CASE_HUB_ID);
    expect(w.npc).toBeNull();
    expect(w.case!.visits).toBe(0);
    expect(arrived).toBe(1);
    recs = [...recs, ...left.records];
    // Мастер нашёл улику в доме Вейлов — движок принимает её только там.
    const scripted = scriptedRouter([{
      beats: [{ speaker: null, text: "В чашке — горький зеленоватый осадок.", finds: [{ ref: "c1", quote: "горький зеленоватый осадок" }, { ref: "c3", quote: "в чашке" }] }],
      clues: ["c1", "c3"], reveal: ["L5"],
      suggestions: [{ text: "Показываю осадок", present: "c1", skill: "Убеждение", dc: 13 }, { text: "Показываю футляр", present: "c4" }],
    }]);
    const t = await playTurn(deps({ router: scripted }), g, recs, { kind: "travel", to: "L1" });
    expect(w.case!.visits).toBe(1);
    expect(w.case!.clues.find((x) => x.id === "c1")!.found).toBe(true);
    expect(w.case!.clues.find((x) => x.id === "c3")!.found).toBe(false);
    expect(t.records[0]!.applied!.rejected.join()).toMatch(/c3 лежит не здесь/);
    expect(w.case!.known).toContain("L5");
    expect(t.records[0]!.applied!.effects.map((e) => [e.kind, e.ref])).toEqual([["clue", "c1"], ["address", "L5"]]);
    // Подсвечена только принятая улика; адрес без пометки — ярлыком в конце; предъявить можно только найденное.
    expect(t.records[0]!.beats[0]!.marks).toEqual([
      { kind: "clue", quote: "горький зеленоватый осадок", label: "улика", ref: "c1" },
      { kind: "address", quote: null, label: "адрес", ref: "L5" },
    ]);
    expect(t.records[0]!.response!.beats).toBe(t.records[0]!.beats);
    expect(t.records[0]!.suggestions).toEqual([{ text: "Показываю осадок", present: "c1" }, { text: "Показываю футляр" }]);
    expect(t.records[0]!.applied!.effects[0]!.text).toBe("Осадок в чайной чашке");
    // Реконструкция: без нужных улик — понятная ошибка; с ними — вывод от служебной модели.
    await expect(playTurn(deps(), g, recs, { kind: "reconstruct", text: "Кит отравил тётю ради денег" })).rejects.toThrow(/мало/);
    for (const id of ["c2", "c4"]) w.case!.clues.find((x) => x.id === id)!.found = true;
    const rc = await playTurn(deps(), g, recs, { kind: "reconstruct", text: "Кит подал отравленный чай, потому что ему нужны были деньги на долги" });
    expect(rc.records[0]!.kind).toBe("reconstruct");
    expect(w.case!.clues.find((x) => x.id === "c9")!.found).toBe(true);
    expect(rc.records[0]!.applied!.effects[0]).toMatchObject({ kind: "deduction", ref: "c9", good: true });
    // Закрытие: оценка (фейковая модель — по словам), счёт, разбор.
    const close = await playTurn(deps(), g, recs, { kind: "close", answers: { a1: "Племянник Кит Ларкин отравил её наперстянкой ради наследства", a2: "Не знаю" } });
    expect(close.records[0]!.kind).toBe("close");
    const res = w.case!.result!;
    expect(res.answers.map((a) => a.verdict)).toEqual(["right", "wrong", "wrong"]);
    expect(res).toMatchObject({ points: 20, mentor: 40, penalty: 0, score: 20 });
    expect(w.complete).toBe(true);
    expect(close.records[0]!.beats.at(-1)).toMatchObject({ speaker: null });
    expect(close.records[0]!.beats.at(-1)!.text).toContain("Дело раскрыто");
    expect(close.records[0]!.suggestions).toEqual([]);
    await expect(playTurn(deps(), g, recs, { kind: "close", answers: { a1: "x" } })).rejects.toThrow(/закрыто/);
    await expect(playTurn(deps(), g, recs, { kind: "action", text: "Продолжаю расследование" })).rejects.toThrow(/закрыто/);
  });
  it("дополнительная сцена рассудка дописывает реплики после основного хода", async () => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "beat-order" });
    g.character.sanity = 1;
    const seen: string[][] = [];
    const router = scriptedRouter([
      { beats: [{ text: "Первый сегмент." }], changes: { sanity: -1 } },
      { beats: [{ text: "Второй сегмент." }] },
    ]);
    await playTurn(deps({ router, emit: (event) => {
      if (event.type === "beats") seen.push(event.beats.map((beat) => beat.text));
    } }), g, [], { kind: "action", text: "Осматриваюсь" });
    expect(seen).toEqual([["Первый сегмент."], ["Первый сегмент.", "Второй сегмент."]]);
  });

  it("конец разговора не возвращает варианты предыдущего хода", async () => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "conversation-end" });
    const router = scriptedRouter([
      { beats: [{ text: "Новая весть." }], suggestions: [{ text: "Расспрашиваю дальше" }] },
      { beats: [{ text: "Мне больше нечего добавить." }], sceneExhausted: true, suggestions: [{ text: "Снова спрашиваю о том же" }] },
    ]);
    const first = await playTurn(deps({ router }), g, [], { kind: "start" });
    const second = await playTurn(deps({ router }), g, first.records, { kind: "choice", index: 0 });
    expect(second.records[0]?.response?.sceneExhausted).toBe(true);
    expect(second.records[0]?.suggestions).toEqual([]);
    await expect(playTurn(deps(), g, [...first.records, ...second.records], { kind: "choice", index: 0 })).rejects.toThrow(/неактуал/);
  });

  it("ответ мастера после зарезервированного броска восстанавливается при сбое провайдера", async () => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "roll-recovery" });
    const entry = { kind: "start" as const, action: "", narration: "", speaker: null, line: "", rolls: [], suggestions: [{
      text: "Ищу обход", check: { skill: "Скрытность", dc: 12, caseCheck: {
        kind: "risk" as const, skill: "Скрытность", dc: 12, edge: "none" as const, obstacle: "дверь", approach: "stealth" as const,
        stake: "Сторож услышит шаги.", failure: "Сторож закрывает проход.",
      } },
    }] };
    const provider: LlmProvider = { name: "offline", async complete() { throw new Error("offline"); } };
    const router = { isFake: false, route: () => ({ provider, model: "offline" }), vision: () => null, direct: () => ({ provider, model: "offline" }) };
    let rolls = 0;
    const turn = await playTurn(deps({ router, rng: () => 0, emit: (event) => { if (event.type === "roll") rolls++; } }), g, [entry], { kind: "choice", index: 0 });
    expect(rolls).toBe(1);
    expect(turn.records[0]?.narration).toContain("Сторож закрывает проход.");
    expect(turn.records[0]?.suggestions).toEqual([]);
  });

  it("рассказ не переносит героя по делу и не выводит жителя другого адреса", async () => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "confine" });
    const w = g.campaign;
    const from = w.current;
    const other = w.locations.find((l) => l.id !== from && l.id !== CASE_HUB_ID)!;
    const person = w.case!.people.find((p) => p.at !== from)!;
    const visits = w.case!.visits;
    let arrived = 0;
    const speakers: string[] = [];
    const emotions: string[] = [];
    const r = await playTurn(deps({
      router: scriptedRouter([{
        move: other.name,
        speaker: { name: person.name, race: "human", gender: person.gender ?? "m", role: person.role },
        beats: [
          { speaker: null, text: `Герой уже в месте «${other.name}».` },
          { speaker: person.name, emotion: "страх", text: "Что вы здесь делаете?" },
        ],
        npcs: [{ name: person.name, told: ["говорил из другого адреса"] }],
      }]),
      onArrive: async () => void arrived++,
      onSpeaker: (s) => void speakers.push(s.name),
      onEmotion: (name, emotion) => void emotions.push(`${name}|${emotion}`),
    }), g, [], { kind: "action", text: "Слушаю рассказчика" });
    const rec = r.records[0]!;
    expect(w.current).toBe(from);
    expect(w.case!.visits).toBe(visits);
    expect(w.npc).toBeNull();
    expect(arrived).toBe(0);
    expect(speakers).toEqual([]);
    expect(emotions).toEqual([]);
    expect(rec.response!.move).toBeNull();
    expect(rec.response!.speaker).toBeNull();
    expect(rec.narration).not.toContain(other.name);
    expect(rec.narration).not.toContain("Что вы здесь делаете?");
    expect(rec.usage.outputTokens).toBe(2);
    expect(w.memory ?? []).not.toContainEqual(expect.objectContaining({ name: person.name }));
  });
  it("Шёпот в затопленном подвале: выход из бара и визит к мельнице меняют сцену только через движок", async () => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "confine" });
    const w = g.campaign;
    const bar = w.locations.find((l) => l.id === w.current)!;
    bar.name = "Подвал «Синий кальмар»";
    const mill = w.locations.find((l) => l.id !== bar.id && l.id !== CASE_HUB_ID)!;
    mill.name = "Затопленный подвал мельницы Блэквуда";
    w.case!.known.push(mill.id);

    const failedCheck = "Тео зовёт вышибалу и выставляет тебя на улицу.";
    const legacyAction = "Выхожу на улицу и иду в сторону воды";
    const events: string[] = [];
    const context = deps({
      rng: () => 0,
      onArrive: async () => { events.push("arrive:" + w.current); },
      emit: (event) => { if (event.type === "beats") events.push(...event.beats.map(({ text }) => text)); },
      router: scriptedRouter([
        { beats: [{ speaker: null, text: failedCheck }], suggestions: [{ text: legacyAction }] },
        { beats: [{ speaker: null, text: "Тео требует, чтобы ты ушла. Вышибала ждёт у двери." }], suggestions: [{ text: "Спрашиваю Тео про мельницу Блэквуда" }] },
        { beats: [{ speaker: null, text: "Ты прибываешь к мельнице Блэквуда." }], suggestions: [{ text: "Осматриваю затопленный подвал" }] },
      ]),
    });
    const earlier = { kind: "start" as const, action: "", narration: "", speaker: null, line: "", rolls: [], suggestions: [
      { text: "Говорю, что конверты — это подлог", check: { skill: "Убеждение", dc: 15, caseCheck: {
        kind: "risk" as const, skill: "Убеждение", dc: 15, approach: "talk" as const, obstacle: "Тео торгуется",
        edge: "none" as const, stake: "Тео позовёт вышибалу.", failure: failedCheck,
      } } },
      { text: legacyAction },
    ] };
    await expect(playTurn(context, g, [earlier], { kind: "choice", index: 1 })).rejects.toThrow(/воспользуйся выходом/);
    const loss = await playTurn(context, g, [earlier], { kind: "choice", index: 0 });
    expect(w.current).toBe(bar.id);
    expect(loss.records[0]?.rolls).toHaveLength(1);
    expect(loss.records[0]?.narration).toContain("Вышибала ждёт у двери.");
    expect(loss.records[0]?.suggestions).toEqual([{ text: "Спрашиваю Тео про мельницу Блэквуда" }]);
    expect(events.join()).not.toContain(failedCheck);

    events.length = 0;
    const left = await playTurn(context, g, loss.records, { kind: "leave" });
    expect(events[0]).toBe("arrive:" + CASE_HUB_ID);
    expect(left.records[0]).toMatchObject({ kind: "leave", suggestions: [] });
    events.length = 0;
    const arrived = await playTurn(context, g, left.records, { kind: "travel", to: mill.id });
    expect(events[0]).toBe("arrive:" + mill.id);
    expect(arrived.records[0]?.suggestions).toEqual([{ text: "Осматриваю затопленный подвал" }]);
  });

  it("нераскрытое дело: рассказчик получает и называет именно этот кодовый исход", async () => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "unsolved" });
    const close = await playTurn(deps(), g, [], { kind: "close", answers: { a1: "Дворецкий", a2: "Несчастный случай" } });
    expect(g.campaign.case!.result!.points).toBe(0);
    expect(close.records[0]!.beats.at(-1)).toMatchObject({ speaker: null });
    expect(close.records[0]!.beats.at(-1)!.text).toContain("Дело не раскрыто");
    expect(close.records[0]!.beats.at(-1)!.text).not.toMatch(/(?<!не )раскрыто/);
  });
  it("люди и предъявление: карточки говоривших, улика уличает лжеца, метка у его реплики", async () => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "present" });
    const w = g.campaign;
    // Разговор и предъявление происходят там, где этот житель действительно находится.
    w.current = w.case!.people.find((p) => p.name === "Кит Ларкин")!.at;
    const kit = { name: "Кит Ларкин", race: "human", gender: "m", role: "племянник покойной" };
    let r = await playTurn(deps({ router: scriptedRouter([{
      beats: [{ speaker: null, text: "Кит курит у стойки." }, { speaker: "Кит Ларкин", text: "К тёте я в тот вечер не заходил." }],
      speaker: kit, npcs: [{ name: "Кит", voice: "развязно, с усмешкой", attitude: -1, told: ["в тот вечер к тёте не заходил"] }, { name: "Финнеган", told: ["я ничего не видел"] }],
    }]) }), g, [], { kind: "action", text: "Спрашиваю Кита про тот вечер" });
    expect(w.memory).toEqual([expect.objectContaining({ name: "Кит Ларкин", role: "племянник покойной", voice: "развязно, с усмешкой", attitude: -1, told: ["в тот вечер к тёте не заходил"] })]);
    expect(r.records[0]!.applied!.rejected.join()).toMatch(/Финнеган не говорил/);
    expect(r.records[0]!.beats[1]!.marks).toEqual([{ kind: "attitude", quote: null, label: "доверие −1", ref: "Кит Ларкин" }]);
    // Показать можно только найденное и только собеседнику.
    await expect(playTurn(deps(), g, [], { kind: "present", clue: "c1" })).rejects.toThrow(/не найдена/);
    w.case!.clues.find((x) => x.id === "c1")!.found = true;
    r = await playTurn(deps({ router: scriptedRouter([{
      beats: [{ speaker: null, text: "Ты ставишь чашку перед ним." }, { speaker: "Кит Ларкин", text: "Ладно. Я принёс ей чай." }],
      speaker: kit, npcs: [{ name: "Кит Ларкин", attitude: -1, told: ["сам принёс тёте чай"] }],
    }]) }), g, [], { kind: "present", clue: "c1", text: "Показываю Киту осадок" });
    const rec = r.records[0]!;
    expect(rec).toMatchObject({ kind: "present", action: "Показываю Киту осадок" });
    expect(rec.applied!.effects[0]).toMatchObject({ kind: "caught", text: "Кит Ларкин" });
    expect(rec.beats[1]!.marks!.map((m) => m.kind)).toEqual(["attitude", "caught"]);
    expect(w.case!.people.find((p) => p.name === "Кит Ларкин")!.lie!.broken).toBe(true);
    expect(w.memory![0]!.told).toEqual(["в тот вечер к тёте не заходил", "сам принёс тёте чай"]);
    w.npc = null;
    await expect(playTurn(deps(), g, [], { kind: "present", clue: "c1" })).rejects.toThrow(/некому/);
  });
  it("рассудок: потеря в деле копится, на грани — два варианта, на нуле — срыв и потерянное время", async () => {
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: arkhamDraft, rng: mulberry32(1), seed: "san" });
    const c = g.character;
    expect(c.sanity).toBe(c.sanityMax);
    const three = [{ text: "А" }, { text: "Б" }, { text: "В" }];
    let r = await playTurn(deps({ router: scriptedRouter([{ changes: { sanity: -3 }, suggestions: three }]) }), g, [], { kind: "action", text: "Читаю книгу" });
    expect(c.sanity).toBe(c.sanityMax! - 3);
    expect(g.campaign.case!.sanityLost).toBe(3);
    expect(r.records[0]!.suggestions).toHaveLength(3);
    c.sanity = 4;
    r = await playTurn(deps({ router: scriptedRouter([{ changes: { sanity: 0 }, suggestions: three }]) }), g, [], { kind: "action", text: "Смотрю в окно" });
    expect(r.records[0]!.suggestions).toHaveLength(2);
    const visits = g.campaign.case!.visits;
    r = await playTurn(deps({ router: scriptedRouter([{ changes: { sanity: -4 } }, { changes: { sanity: -2 } }]) }), g, [], { kind: "action", text: "Смотрю в круг" });
    expect(r.records.map((x) => x.kind)).toEqual(["action", "breakdown"]);
    expect(r.records[0]!.applied!.effects).toContainEqual({ kind: "sanity", text: "−4", good: false, delta: -4 });
    expect(r.records[1]!.applied!.effects).toContainEqual(expect.objectContaining({ kind: "sanity", good: true }));
    expect(c.sanity).toBe(Math.ceil(c.sanityMax! / 2)); // мастер в срыве рассудок не трогает
    expect(g.campaign.case!.visits).toBe(visits + 2);
    expect(g.campaign.case!.sanityLost).toBe(7);
  });
  it("фоны Аркхэма — в своей библиотеке, фэнтези — в общей; версия библиотеки в теге", async () => {
    const { libraryTag } = await import("../src/visuals");
    expect(libraryTag(getWorld("fantasy"), "city")).toBe("bg2:city");
    expect(libraryTag(getWorld("arkham"), "street")).toBe("bg2:arkham:street");
  });
});

describe("ход", () => {
  it("начало, затем действие: события, броски, журнал", async () => {
    const g = await freshGame();
    const events: GameEvent[] = [];
    const a = await playTurn(deps({ emit: (e) => events.push(e) }), g, [], { kind: "start" });
    expect(a.records[0]!.kind).toBe("start");
    await expect(playTurn(deps(), g, a.records, { kind: "start" })).rejects.toThrow(/уже началось/);
    const b = await playTurn(deps({ emit: (e) => events.push(e) }), g, a.records, { kind: "action", text: "Расспрашиваю старика" });
    expect(b.records[0]!.rolls).toHaveLength(1);
    expect(events.some((e) => e.type === "roll")).toBe(true);
    expect(events.some((e) => e.type === "beats")).toBe(true);
    expect(g.campaign.npc?.name).toBe("Старый Ведун");
    expect(g.campaign.turn).toBe(2);
  });
  it("вариант с проверкой: кубик бросает игра до рассказа, СЛ берётся из сохранённого варианта", async () => {
    const g = await freshGame();
    const events: GameEvent[] = [];
    const a = await playTurn(deps(), g, [], { kind: "start" });
    expect(a.records[0]!.suggestions[1]).toEqual({ text: "Убеждаю его рассказать правду", check: { skill: "Убеждение", dc: 13 } });
    const b = await playTurn(deps({ emit: (e) => events.push(e) }), g, a.records, { kind: "choice", index: 1 });
    expect(events[0]!.type).toBe("roll");
    expect(b.records[0]!.kind).toBe("choice");
    expect(b.records[0]!.action).toBe("Убеждаю его рассказать правду");
    expect(b.records[0]!.rolls).toHaveLength(1); // фейковая модель не просила второй бросок: инструмент отключён
    expect(b.records[0]!.rolls[0]!.dc).toBe(13);
    const plain = await playTurn(deps(), g, [...a.records, ...b.records], { kind: "choice", index: 0 });
    expect(plain.records[0]!.rolls).toHaveLength(1); // без проверки — мастер может бросить сам
    await expect(playTurn(deps(), g, a.records, { kind: "choice", index: 7 })).rejects.toThrow(/неактуален/);
  });
  it("пустое действие отклоняется", async () => {
    const g = await freshGame();
    await expect(playTurn(deps(), g, [], { kind: "action", text: "   " })).rejects.toBeInstanceOf(GameError);
  });
  it("перемещение только к соседям", async () => {
    const g = await freshGame();
    await expect(playTurn(deps(), g, [], { kind: "travel", to: g.campaign.target })).rejects.toThrow(/нет прямой дороги/);
    const to = neighbors(g.campaign, g.campaign.current)[0]!.id;
    const r = await playTurn(deps(), g, [], { kind: "travel", to });
    expect(g.campaign.current).toBe(to);
    expect(r.records[0]!.action).toMatch(/^Путь в/);
  });
  it("переход по рассказу: мастер довёл до соседнего места — герой там, фон заказан; в чужое место — нет", async () => {
    const g = await freshGame();
    const start = g.campaign.current;
    const nb = neighbors(g.campaign, start)[0]!;
    const far = g.campaign.locations.find((l) => l.id !== start && !neighbors(g.campaign, start).some((n) => n.id === l.id))!;
    let arrived = 0;
    const bad = await playTurn(deps({ router: scriptedRouter([{ move: far.name }]), onArrive: async () => void arrived++ }), g, [], { kind: "action", text: "Иду туда" });
    expect(g.campaign.current).toBe(start);
    expect(arrived).toBe(0);
    expect(bad.records[0]!.applied!.rejected.join()).toMatch(/нет прямой дороги/);
    const ok = await playTurn(deps({ router: scriptedRouter([{ move: nb.name, speaker: { name: "Сторож", race: "human", gender: "m", role: "сторож" } }]), onArrive: async () => void arrived++ }), g, [], { kind: "action", text: "Иду к соседям" });
    expect(g.campaign.current).toBe(nb.id);
    expect(arrived).toBe(1);
    expect(ok.records[0]!.applied!.notes.join()).toMatch(/переход/);
    // Собеседник — уже из нового места.
    expect(g.campaign.npc?.name).toBe("Сторож");
    // Служебные ходы (путь по карте, отдых) не переносят героя по рассказу.
    const back = g.campaign.current;
    await playTurn(deps({ router: scriptedRouter([{ move: g.campaign.locations.find((l) => l.id === start)!.name }]) }), g, [], { kind: "rest" });
    expect(g.campaign.current).toBe(back);
  });
  it("бой: объявлен мастером, идёт по ходам движка, итог рассказывает мастер", async () => {
    const g = await freshGame();
    const r = await playTurn(deps(), g, [], { kind: "action", text: "Нападаю на культиста" });
    expect(r.records.map((x) => x.kind)).toContain("combat");
    let guard = 0;
    while (g.campaign.combat && guard++ < 40) {
      const step = await playTurn(deps({ rng: mulberry32(guard) }), g, [], { kind: "combat", move: "attack" });
      expect(step.records[0]!.model).toBe("engine");
    }
    expect(g.campaign.combat).toBeNull();
    await expect(playTurn(deps(), g, [], { kind: "combat", move: "attack" })).rejects.toThrow(/нет боя/);
  });
  it("во время боя нельзя действовать словами, отдыхать и уходить", async () => {
    const g = await freshGame();
    await playTurn(deps({ rng: mulberry32(99) }), g, [], { kind: "action", text: "Атакую культиста" });
    if (!g.campaign.combat) return; // враги могли победить сразу на инициативе
    await expect(playTurn(deps(), g, [], { kind: "action", text: "Болтаю" })).rejects.toThrow(/Идёт бой/);
    await expect(playTurn(deps(), g, [], { kind: "rest" })).rejects.toThrow();
  });
  it("здоровье до нуля вне боя — герой без сознания, но жив", async () => {
    const g = await freshGame();
    const r = await playTurn(deps({ router: scriptedRouter([{ changes: { hp: -99 } }, { changes: { hp: 50 } }]) }), g, [], { kind: "action", text: "Прыгаю со скалы" });
    expect(r.records.map((x) => x.kind)).toEqual(["action", "knockout"]);
    expect(g.character.hp).toBe(1); // мастер не может «вылечить» в сцене поражения
    expect(r.records[1]!.applied!.effects).toContainEqual(expect.objectContaining({ kind: "gold", good: false }));
  });
  it("удачный отдых возвращает умение", async () => {
    const g = await freshGame();
    g.character.hp = 3;
    g.character.abilityUses = 0;
    await playTurn(deps({ router: scriptedRouter([{ changes: { hp: 99 } }]) }), g, [], { kind: "rest" });
    expect(g.character.hp).toBe(g.character.hpMax);
    expect(g.character.abilityUses).toBe(1);
  });
});

it("обычное дело предлагает только имеющееся снаряжение и оставляет осмотр без него", async () => {
  const rules = getWorld("arkham").rules;
  const state = await newGame({
    router: fakeRouter(), tier: "free", rng: mulberry32(1), seed: "equipment-suggestions",
    draft: { world: "arkham", cls: "professor", race: "human", gender: "f", name: "Агнес", phobia: "Темнота",
      base: { ...rules.recommended.professor! }, skills: ["Внимательность", "Обман"] },
  });
  const key = state.campaign.case!.clues.find((clue) => clue.key)!;
  state.campaign.current = key.at;
  const response = {
    suggestions: [
      { text: "Проверить оттиск через лупу", equipment: "Лупа" },
      { text: "Подсветить оттиск фонариком", equipment: "Электрический фонарик" },
    ],
  };
  const run = deps({ router: scriptedRouter([response, {}]) });
  const action = { kind: "action", text: "Смотрю, что можно проверить" } as const;
  const offered = await playTurn(run, state, [], action);
  const options = offered.records[0]!.suggestions;
  expect(options.map((option) => option.equipment)).toEqual([undefined, "Лупа"]);
  const withItem = structuredClone(state);
  await playTurn(run, withItem, offered.records, { kind: "choice", index: 1 });
  expect(withItem.character.items).toContain("Лупа");
  state.character.items = state.character.items.filter((item) => item !== "Лупа");
  await expect(playTurn(run, state, offered.records, { kind: "choice", index: 1 })).rejects.toThrow(/предмета/);
  await playTurn(run, state, offered.records, { kind: "choice", index: 0 });
  expect(key.found).toBe(true);
  const place = withItem.campaign.locations.find((location) => location.id === key.at)!;
  place.desc = "На столе лежит записка с бледным штампом.";
  const fallback = await playTurn(deps({ router: scriptedRouter([{}]) }), withItem, [], action);
  expect(fallback.records[0]?.suggestions.some((option) => option.equipment === "Лупа")).toBe(true);
});

it.each([
  ["detective", "Электрический фонарик", "темнота в проходе", "investigate"],
  ["journalist", "Редакционное удостоверение", "доверие свидетеля", "talk"],
  ["professor", "Лупа", "неразборчивый оттиск", "investigate"],
  ["doctor", "Докторский саквояж", "осмотр раны", "technical"],
  ["veteran", "Армейский нож", "тугая обвязка", "technical"],
  ["occultist", "Мел и свечи", "смещение символа", "investigate"],
] as const)("%s: снаряжение снижает сложность, улика доступна без него", async (cls, item, obstacle, approach) => {
  const rules = getWorld("arkham").rules;
  const state = await newGame({
    router: fakeRouter(), tier: "free", rng: mulberry32(1), seed: "professional-risk-" + cls,
    draft: { world: "arkham", race: "human", gender: "f", name: "Агнес", phobia: "Темнота", cls,
      base: rules.recommended[cls]!, skills: ["Внимательность", "Обман"] },
  });
  const key = state.campaign.case!.clues.find((clue) => clue.key)!;
  state.campaign.current = key.at;
  const base = { text: "Проверить, что произошло", kind: "risk", skill: "Внимательность", dc: 13, obstacle, approach,
    stake: "Потеряешь время при неудаче.", failure: "Осмотр затянулся, но можно продолжать.", discovery: key.id };
  const offered = await playTurn(deps({ router: scriptedRouter([{ suggestions: [base] }]) }), state, [], { kind: "action", text: "Подхожу ближе" });
  const options = offered.records.at(-1)!.suggestions;
  const ordinary = options.findIndex((option) => option.text === base.text);
  const assisted = options.findIndex((option) => option.equipment === item);
  const safe = options.findIndex((option) => !option.equipment && !option.check);
  expect(options[ordinary]?.check?.dc).toBe(13);
  expect(options[assisted]?.check?.dc).toBe(11);
  expect(safe).toBeGreaterThanOrEqual(0);
  for (const index of [ordinary, assisted, safe]) {
    const branch = structuredClone(state);
    if (index !== assisted) branch.character.items = branch.character.items.filter((name) => name !== item);
    const resolved = await playTurn(deps({ router: scriptedRouter([{}]), rng: () => 0 }), branch, offered.records, { kind: "choice", index });
    expect(resolved.state.campaign.case!.clues.find((clue) => clue.id === key.id)?.found).toBe(true);
    if (index === assisted) expect(resolved.state.character.items).toContain(item);
  }
});

describe("сущности в штатной генерации дел", () => {
  it.each(["last-lantern", "borrowed-reflection"] as const)("%s: адрес проверяется после двух независимых улик", async (entity) => {
    const arkham = getWorld("arkham");
    const seed = Array.from({ length: 20 }, (_, index) => `generated-horror-${index}`).find((value) => generatedEntity(value) === entity)!;
    const source = arkham.fallbackCase!;
    const router = { ...scriptedRouter([source, {
      sources: ["протокол", "письмо", "журнал дежурного", "пояснение очевидца"].map((name) => ({ kind: "document", name })),
      twist: "Появилось новое свидетельство.", verdict: "accept",
      inferredNumber: horrorAddressEvidence(entity, seed).number, exclusion: "Наблюдение исключает второе место.",
    }]), isFake: false };
    let state = await newGame({
      router, tier: "free", seed, rng: mulberry32(1),
      draft: { world: "arkham", name: "Агнес", gender: "f", race: "human", cls: "journalist", phobia: ARKHAM_CONTROL_CASES[entity].phobia,
        base: { ...arkham.rules.recommended.journalist! }, skills: ["Обман", "Архивы"] },
    });
    const horror = state.campaign.case!.horror!;
    const { number, leads, clue: finalClue } = horror.generated!;
    const site = horror.access!.location;
    const address = entity === "last-lantern" ? `северный настил ${number}` : `восточный читальный зал ${number}`;
    const districtless = entity === "last-lantern" ? `настил ${number}` : `читальный зал ${number}`;
    expect(state.usedFallback).toBe(false);
    expect(horror.generated!.entity).toBe(entity);
    expect(horror.control).toBeUndefined();
    expect(publicCampaign(state.campaign).locations.some((loc) => loc.id === site)).toBe(false);

    const prior: Awaited<ReturnType<typeof playTurn>>["records"] = [];
    const turnDeps = deps({ router: scriptedRouter([]), rng: () => 0 });
    const step = async (input: Parameters<typeof playTurn>[3]) => {
      const result = await playTurn(turnDeps, state, prior, input);
      prior.push(...result.records);
      return result.records.at(-1)!;
    };
    await step({ kind: "start" });
    await step({ kind: "leave" });
    await expect(step({ kind: "travel", to: site })).rejects.toThrow(/адреса/);
    await step({ kind: "lookup", query: address });
    expect(state.campaign.case!.known).not.toContain(site);
    const proofs = leads.map((id) => state.campaign.case!.clues.find((lead) => lead.id === id)!);
    expect(new Set(proofs.map((lead) => lead.at)).size).toBe(2);
    for (const proof of proofs) {
      const arrival = await step({ kind: "travel", to: proof.at });
      await step({ kind: "choice", index: arrival.suggestions.findIndex((item) => item.text === "Изучить местные записи о происшествии") });
      expect(proof.found).toBe(true);
      await step({ kind: "leave" });
      expect(state.campaign.case!.known).not.toContain(site);
      if (proof === proofs[0]) {
        await step({ kind: "lookup", query: address });
        expect(state.campaign.case!.known).not.toContain(site);
      }
    }
    const alternative = [...proofs[1]!.text.matchAll(/№ (\d+)/gu)].map((match) => match[1]).find((value) => value !== number)!;
    const wrong = await step({ kind: "lookup", query: address.replace(number, alternative) });
    expect(wrong.narration).not.toContain("Уточни");
    expect(state.campaign.case!.known).not.toContain(site);
    const hint = await step({ kind: "lookup", query: districtless });
    expect(hint.narration).toContain("Уточни район");
    expect(state.campaign.case!.known).not.toContain(site);
    await step({ kind: "lookup", query: address });
    expect(state.campaign.case!.known).toContain(site);
    state = JSON.parse(JSON.stringify(state));
    const contact = await step({ kind: "travel", to: site });
    expect(contact.beats[0]?.illustration).toBeUndefined();
    expect(contact.beats[1]?.illustration).toBe(ARKHAM_CONTROL_CASES[entity].illustration);
    expect(contact.suggestions[0]?.text).toBe(ARKHAM_CONTROL_CASES[entity].prepared.choice);
    const professions = [
      ["detective", "Электрический фонарик"], ["journalist", "Фотоаппарат со вспышкой"],
      ["professor", "Лупа"], ["doctor", "Докторский саквояж"],
      ["veteran", "Армейский нож"], ["occultist", "Мел и свечи"],
    ] as const;
    for (const [cls, item] of professions) {
      const branch = structuredClone(state);
      branch.character = createCharacter(arkham.rules, {
        world: "arkham", name: "Агнес", gender: "f", race: "human", cls,
        base: arkham.rules.recommended[cls]!, skills: ["Обман", "Внимательность"], phobia: ARKHAM_CONTROL_CASES[entity].phobia,
      }, mulberry32(1));
      // Отступление и повторный вход пересобирают список вариантов для нового героя.
      const retreatIndex = contact.suggestions.findIndex((option) => option.text === "Отступить на улицу");
      const retreat = await playTurn(turnDeps, branch, prior, { kind: "choice", index: retreatIndex });
      const arrival = await playTurn(turnDeps, retreat.state, [...prior, ...retreat.records], { kind: "travel", to: site });
      const options = arrival.records.at(-1)!.suggestions;
      const assisted = options.findIndex((option) => option.equipment === item);
      const ordinary = options.findIndex((option) => option.check && !option.equipment);
      expect(assisted).toBeGreaterThanOrEqual(0);
      for (const [index, loss] of [[assisted, -1], [ordinary, -2]] as const) {
        const copy = structuredClone(arrival.state);
        if (index === ordinary) copy.character.items = copy.character.items.filter((name) => name !== item);
        const outcome = await playTurn(turnDeps, copy, [...prior, ...retreat.records, ...arrival.records], { kind: "choice", index });
        expect(outcome.records.at(-1)?.applied?.sanity).toBe(loss);
        expect(outcome.state.campaign.case!.clues.find((clue) => clue.id === finalClue)?.found).toBe(true);
        if (index === assisted) expect(outcome.state.character.items).toContain(item);
      }
    }
    await expect(step({ kind: "action", text: "Нападаю" })).rejects.toThrow(/выбери/);
    const result = await step({ kind: "choice", index: entity === "last-lantern" ? 0 : 1 });
    expect(state.campaign.combat).toBeNull();
    expect(result.applied?.sanity).toBe(entity === "last-lantern" ? 0 : -2);
    expect(state.campaign.case?.clues.find((item) => item.id === finalClue)?.found).toBe(true);
    expect(state.campaign.case?.questions[2]?.evidence).toEqual([...leads, finalClue]);
  });
});

it.each([
  ["journalist", "borrowed-reflection", "L1", "Редакционное удостоверение", "Представиться журналистом"],
  ["professor", "borrowed-reflection", "L1", "Лупа", "Рассмотреть штамп через лупу"],
  ["doctor", "last-lantern", "L4", "Докторский саквояж", "Предложить осмотреть сторожа"],
  ["veteran", "last-lantern", "L1", "Армейский нож", "Перерезать бечёвку на пачке ведомостей"],
  ["occultist", "borrowed-reflection", "L2", "Мел и свечи", "Мелом отметить положение рамы на выкройке"],
] as const)("снаряжение профессии %s открывает свой подход", async (cls, controlCase, to, item, action) => {
  const rules = getWorld("arkham").rules;
  const state = await newGame({
    router: fakeRouter(), tier: "free", rng: mulberry32(1), seed: cls, controlCase,
    draft: { world: "arkham", cls, name: "Агнес", race: "human", gender: "f", phobia: "Темнота",
      base: { ...rules.recommended[cls]! }, skills: ["Обман", "Внимательность"] },
  });
  expect(state.character.items).toContain(item);
  expect(state.character.items).not.toContain("Удостоверение читателя");
  await playTurn(deps(), state, [], { kind: "start" });
  await playTurn(deps(), state, [], { kind: "leave" });
  const arrived = await playTurn(deps(), state, [], { kind: "travel", to });
  const options = arrived.records[0]!.suggestions;
  const index = options.findIndex(({ text }) => text === action);
  expect(index).toBeGreaterThanOrEqual(0);
  if (to !== "L4") expect(options[0]?.text).toBe("Осмотреть документы");
  await playTurn(deps(), state, arrived.records, { kind: "choice", index });
  expect(state.character.items).toContain(item);
  if (to !== "L4") expect(state.campaign.case!.clues.find(({ at }) => at === to)?.found).toBe(true);
});

describe("контрольные сцены мистического ужаса", () => {
  it.each(["last-lantern", "borrowed-reflection"] as const)("%s решается без боя и подтверждает разгадку", async (id) => {
    const control = ARKHAM_CONTROL_CASES[id];
    const world = getWorld("arkham");
    const state = await newGame({
      router: fakeRouter(), tier: "free", rng: mulberry32(1), seed: id, controlCase: id,
      draft: { world: "arkham", name: "Агнес", gender: "f", race: "human", cls: "journalist",
        phobia: control.phobia, base: { ...world.rules.recommended.journalist! }, skills: ["Обман", "Архивы"] },
    });
    const prior: Awaited<ReturnType<typeof playTurn>>["records"] = [];
    const events: GameEvent[] = [];
    const turnDeps = deps({ rng: () => 0, emit: (event) => events.push(event) });
    const step = async (input: Parameters<typeof playTurn>[3]) => {
      const result = await playTurn(turnDeps, state, prior, input);
      prior.push(...result.records);
      return result.records.at(-1)!;
    };

    await step({ kind: "start" });
    await step({ kind: "leave" });
    const query = id === "last-lantern" ? "настил №7 в северном ряду" : "восточное крыло, читальный зал 4";
    const partial = id === "last-lantern" ? "настил №7" : "читальный зал 4";
    expect(publicCampaign(state.campaign).locations.some((loc) => loc.id === "L3")).toBe(false);
    await expect(step({ kind: "travel", to: "L3" })).rejects.toThrow(/адреса/);
    await step({ kind: "lookup", query });
    expect(state.campaign.case!.known).not.toContain("L3");
    for (const address of ["L1", "L2"]) {
      await step({ kind: "travel", to: address });
      await step({ kind: "choice", index: 0 });
      await step({ kind: "leave" });
      expect(state.campaign.case!.known).not.toContain("L3");
      if (address === "L1") {
        await step({ kind: "lookup", query });
        expect(state.campaign.case!.known).not.toContain("L3");
      }
    }
    await step({ kind: "lookup", query: partial });
    expect(state.campaign.case!.known).not.toContain("L3");
    const discovery = await step({ kind: "lookup", query });
    expect(discovery.applied?.effects).toEqual([expect.objectContaining({ kind: "address", ref: "L3" })]);
    expect(state.campaign.case!.known).toContain("L3");
    expect(state.campaign.current).toBe(CASE_HUB_ID);
    if (id === "borrowed-reflection") {
      const first = await step({ kind: "travel", to: "L3" });
      expect(first.suggestions.at(-1)?.text).toBe("Отступить на улицу");
      await step({ kind: "choice", index: 2 });
      expect(state.campaign.current).toBe(CASE_HUB_ID);
      expect(publicCampaign(state.campaign).case!.clues).toHaveLength(2);
    }
    const encounter = await step({ kind: "travel", to: "L3" });
    expect(encounter.beats[0]?.illustration).toBe(control.illustration);
    expect(encounter.suggestions[0]?.text).toBe(control.prepared.choice);
    expect(encounter.suggestions[1]?.check?.caseCheck?.edge).toBe("disadvantage");
    expect(publicCampaign(state.campaign).case).toMatchObject({ horrorActive: true });
    expect(publicCampaign(state.campaign).case!.clues).toHaveLength(2);
    await expect(step({ kind: "action", text: "Атакую существо" })).rejects.toThrow(/выбери/);
    await expect(step({ kind: "leave" })).rejects.toThrow(/выбери/);
    const ending = await step({ kind: "choice", index: id === "last-lantern" ? 0 : 1 });
    expect(state.campaign.combat).toBeNull();
    expect(events.some((event) => event.type === "combat")).toBe(false);
    expect(ending.applied?.sanity).toBe(id === "last-lantern" ? 0 : -2);
    expect(publicCampaign(state.campaign).case?.horrorActive).toBeUndefined();
    expect(publicCampaign(state.campaign).case!.clues.map((clue) => clue.id)).toEqual(["c1", "c2", "c3"]);
    await step({ kind: "close", answers: Object.fromEntries(state.campaign.case!.questions.map((q) => [q.id, q.answer])) });
    expect(state.campaign.case!.result).toMatchObject({ points: 40 });
  });
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("база", () => {
  const { db, pool } = url ? createDb(url) : ({} as ReturnType<typeof createDb>);
  afterAll(() => pool?.end());
  it("создание, ход, загрузка и защита от двойного хода", async () => {
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const g = await freshGame("db");
    const id = await createCampaign(db, uid, g);
    const c = await loadCampaign(db, uid, id);
    const r = await playTurn(deps(), c.state, c.recent, { kind: "start" });
    expect(await saveTurn(db, c, r.state, r.records)).toBe(1);
    await expect(saveTurn(db, c, r.state, r.records)).rejects.toBeInstanceOf(ConflictError);
    const again = await loadCampaign(db, uid, id);
    expect(again.turnNo).toBe(1);
    expect(again.recent[0]!.narration).toContain("пепел");
    expect(again.recent[0]!.beats).toHaveLength(3);
    expect(again.recent[0]!.suggestions[2]!.check).toEqual({ skill: "Внимательность", dc: 12 });
    expect((await campaignTurns(db, id))[0]!.suggestions).toHaveLength(3);
    // Плашки хода сохраняются и возвращаются при загрузке.
    const c2 = await loadCampaign(db, uid, id);
    const r2 = await playTurn(deps({ router: scriptedRouter([{ changes: { gold: 3, addItems: ["Ключ"] } }]) }), c2.state, c2.recent, { kind: "action", text: "Обыскиваю стол" });
    await saveTurn(db, c2, r2.state, r2.records);
    expect((await campaignTurns(db, id)).at(-1)!.effects.map((e) => e.kind)).toEqual(["gold", "item"]);
    await expect(loadCampaign(db, crypto.randomUUID(), id)).rejects.toThrow(/не найдена/);
  });

  it("Шёпот в затопленном подвале: требование уйти и обрушение лестницы сохраняются как разные ситуации", async () => {
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const arkham = getWorld("arkham");
    const g = await newGame({
      router: fakeRouter(), tier: "free", rng: mulberry32(1), seed: "confine",
      draft: { ...draft, world: "arkham", cls: "journalist", phobia: "Темнота", base: { ...arkham.rules.recommended.journalist! }, skills: ["Обман", "Архивы"] },
    });
    g.campaign.questTitle = "Шёпот в затопленном подвале";
    const bar = g.campaign.locations.find((l) => l.id === g.campaign.current)!;
    bar.name = "Синий кальмар";
    const mill = g.campaign.locations.find((l) => l.type === "cellar")!;
    mill.name = "Затопленный подвал мельницы Блэквуда";
    g.campaign.case!.known.push(mill.id);
    const id = await createCampaign(db, uid, g);
    const read = () => loadCampaign(db, uid, id);
    const context = deps({ rng: () => 0.9, router: scriptedRouter([
      { beats: [{ speaker: null, text: "Тео требует, чтобы героиня ушла. Вышибала ждёт у двери." }] },
      { beats: [{ speaker: null, text: "Ты спускаешься в затопленный подвал мельницы." }] },
      { beats: [{ speaker: null, text: "Гнилые ступени с треском падают в воду." }], exitObstacle: "collapsedStairs" },
    ]) });
    const step = async (input: Parameters<typeof playTurn>[3]) => {
      const before = await read();
      const out = await playTurn(context, before.state, before.recent, input);
      await saveTurn(db, before, out.state, out.records);
      return read();
    };

    const toldToLeave = await step({ kind: "action", text: "Возражаю Тео" });
    expect(publicCampaign(toldToLeave.state.campaign).case?.exitBlocked).toBeUndefined();
    expect((await step({ kind: "leave" })).state.campaign.current).toBe(CASE_HUB_ID);
    await step({ kind: "travel", to: mill.id });
    const blocked = await step({ kind: "action", text: "Проверяю ступени" });
    expect(publicCampaign(blocked.state.campaign).case?.exitBlocked).toMatch(/Лестница обрушилась/);
    await expect(step({ kind: "leave" })).rejects.toThrow(/Лестница обрушилась/);
    await expect(step({ kind: "travel", to: CASE_HUB_ID })).rejects.toThrow(/Лестница обрушилась/);
    await expect(step({ kind: "close", answers: {} })).rejects.toThrow(/Лестница обрушилась/);
    expect((await read()).turnNo).toBe(blocked.turnNo);
    expect(blocked.recent.at(-1)?.suggestions[0]?.text).toBe("Поискать обход обрушившейся лестницы");

    const found = await step({ kind: "choice", index: 0 });
    expect(found.state.campaign.current).toBe(mill.id);
    expect(found.recent.at(-1)?.narration).toContain("служебный лаз");
    expect(found.recent.at(-1)?.rolls).toEqual([]);
    expect(publicCampaign(found.state.campaign).case?.exitBlocked).toBeUndefined();
    const outside = await step({ kind: "leave" });
    expect(outside.state.campaign.current).toBe(CASE_HUB_ID);
    expect(outside.state.campaign.case?.cellarExits?.[mill.id]).toBe("cleared");
  });

  it("снаряжение: выдача, предъявление, расход и встреча с фонариком и без него", async () => {
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const arkham = getWorld("arkham");
    const state = await newGame({
      router: fakeRouter(), tier: "free", rng: mulberry32(1), seed: "equipment", controlCase: "borrowed-reflection",
      draft: { world: "arkham", name: "Агнес", gender: "f", race: "human", cls: "detective",
        phobia: "Замкнутые пространства", base: { ...arkham.rules.recommended.detective! }, skills: ["Обман", "Внимательность"] },
    });
    expect(state.character.items).toContain("Электрический фонарик");
    expect(state.character.items).not.toContain("Удостоверение читателя");
    state.character.hp -= 3;
    const id = await createCampaign(db, uid, state);
    const step = async (campaignId: string, input: Parameters<typeof playTurn>[3]) => {
      const loaded = await loadCampaign(db, uid, campaignId);
      const result = await playTurn(deps({ rng: () => 0 }), loaded.state, loaded.recent, input);
      await saveTurn(db, loaded, result.state, result.records);
      return loadCampaign(db, uid, campaignId);
    };
    await step(id, { kind: "start" });
    const issued = await step(id, { kind: "choice", index: 0 });
    expect(issued.state.character.items).toContain("Удостоверение читателя");
    expect(issued.state.character.items.filter((item) => item === "Электрический фонарик")).toHaveLength(1);
    await expect(step(id, { kind: "choice", index: 0 })).rejects.toThrow();
    const healed = await step(id, { kind: "useKit", turnNo: issued.turnNo });
    expect(healed.state.character.hp).toBe(state.character.hpMax);
    expect(healed.state.character.items).not.toContain("Аптечка");
    await expect(step(id, { kind: "useKit", turnNo: healed.turnNo })).rejects.toThrow();
    await step(id, { kind: "leave" });
    await step(id, { kind: "travel", to: "L1" });
    const shown = await step(id, { kind: "choice", index: 1 });
    expect(shown.state.campaign.case!.clues[0]!.found).toBe(true);
    expect(shown.state.character.items).toContain("Удостоверение читателя");
    await step(id, { kind: "leave" });
    await step(id, { kind: "travel", to: "L2" });
    await step(id, { kind: "choice", index: 0 });
    await step(id, { kind: "leave" });
    const ready = await step(id, { kind: "lookup", query: "Восточный читальный зал 4" });
    const without = structuredClone(ready.state);
    without.character.items = without.character.items.filter((name) => name !== "Электрический фонарик");
    const unlitId = await createCampaign(db, uid, { ...state, ...without });
    const lit = await step(id, { kind: "travel", to: "L3" });
    const unlit = await step(unlitId, { kind: "travel", to: "L3" });
    const torch = lit.recent.at(-1)!.suggestions.findIndex((choice) => /фонариком/.test(choice.text));
    expect(torch).toBeGreaterThan(-1);
    expect(unlit.recent.at(-1)!.suggestions.some((choice) => /фонариком/.test(choice.text))).toBe(false);
    const safe = await step(id, { kind: "choice", index: torch });
    const risky = await step(unlitId, { kind: "choice", index: 1 });
    expect(safe.state.campaign.case!.sanityLost).toBe(1);
    expect(risky.state.campaign.case!.sanityLost).toBe(2);
    expect(safe.state.character.items).toContain("Электрический фонарик");
    for (const result of [safe, risky]) {
      expect(result.state.campaign.combat).toBeNull();
      expect(result.state.campaign.case!.clues[2]!.found).toBe(true);
    }
  });

  it("сохраняет иллюстрацию и варианты сценарной встречи без ответа модели", async () => {
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const arkham = getWorld("arkham");
    const state = await newGame({
      router: fakeRouter(), tier: "free", rng: mulberry32(1), seed: "saved-horror", controlCase: "last-lantern",
      draft: { world: "arkham", name: "Агнес", gender: "f", race: "human", cls: "journalist", phobia: "Темнота",
        base: { ...arkham.rules.recommended.journalist! }, skills: ["Обман", "Архивы"] },
    });
    const access = state.campaign.case!.horror!.access!;
    access.found = true;
    state.campaign.case!.known.push(access.location);
    state.campaign.current = CASE_HUB_ID;
    const id = await createCampaign(db, uid, state);
    const loaded = await loadCampaign(db, uid, id);
    const encounter = await playTurn(deps(), loaded.state, loaded.recent, { kind: "travel", to: access.location });
    await saveTurn(db, loaded, encounter.state, encounter.records);
    const reopened = await loadCampaign(db, uid, id);
    expect(reopened.state.campaign.case?.horror?.stage).toBe("contact");
    expect(reopened.recent.at(-1)?.beats[0]?.illustration).toBe(ARKHAM_CONTROL_CASES["last-lantern"].illustration);
    expect(reopened.recent.at(-1)?.suggestions).toEqual(encounter.records[0]?.suggestions);
  });

  it("проверка хранится между запросами, отмена защищена от записи из устаревшего состояния", async () => {
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const arkham = getWorld("arkham");
    const surveyor: CharacterDraft = {
      world: "arkham", name: "Агнес", gender: "f", race: "human", cls: "journalist", phobia: "Мертвецы",
      base: { ...arkham.rules.recommended.journalist! }, skills: ["Обман", "Архивы"],
    };
    const state = await newGame({ router: fakeRouter(), tier: "free", draft: surveyor, rng: mulberry32(1), seed: "check-db" });
    const id = await createCampaign(db, uid, state);
    const loaded = await loadCampaign(db, uid, id);
    const offer = await playTurn(deps(), loaded.state, loaded.recent, { kind: "action", text: "Крадусь к закрытому помещению" });
    const checkId = offer.state.campaign.case!.pendingCheck!.id;
    expect(await saveTurn(db, loaded, offer.state, offer.records, null)).toBe(1);
    const stale = await loadCampaign(db, uid, id);
    const other = await loadCampaign(db, uid, id);
    expect(stale.state.campaign.case!.pendingCheck!.id).toBe(checkId);
    const cancelled = await playTurn(deps(), other.state, other.recent, { kind: "cancelCheck", id: checkId });
    expect(await saveTurn(db, other, cancelled.state, cancelled.records, checkId)).toBe(1);
    await expect(saveTurn(db, stale, stale.state, [], checkId)).rejects.toBeInstanceOf(ConflictError);
    const next = await loadCampaign(db, uid, id);
    expect(next.state.campaign.case!.pendingCheck).toBeUndefined();
    const another = await playTurn(deps(), next.state, next.recent, { kind: "action", text: "Крадусь к закрытому помещению" });
    const anotherId = another.state.campaign.case!.pendingCheck!.id;
    await saveTurn(db, next, another.state, another.records, null);
    const rolling = await loadCampaign(db, uid, id);
    const key = `confirm:${anotherId}`;
    const events: GameEvent[] = [];
    const aborted = new AbortController();
    const interrupted = scriptedRouter([]);
    interrupted.route().provider.complete = async () => {
      expect(events[0]?.type).toBe("roll");
      expect((await loadCampaign(db, uid, id)).state.campaign.case!.rolledCheck?.key).toBe(key);
      aborted.abort();
      throw new Error("Ответ мастера прервался");
    };
    await expect(playTurn(deps({
      router: interrupted,
      signal: aborted.signal,
      emit: (event) => events.push(event),
      commitCaseRoll: async (roll) => {
        const saved = roll();
        await reserveCaseRoll(db, rolling, anotherId, { key, roll: saved });
        return saved;
      },
    }), rolling.state, rolling.recent, { kind: "confirmCheck", id: anotherId })).rejects.toThrow("Ответ мастера прервался");

    const retry = await loadCampaign(db, uid, id);
    const saved = retry.state.campaign.case!.rolledCheck!;
    expect(publicCampaign(retry.state.campaign).case).not.toHaveProperty("rolledCheck");
    await expect(reserveCaseRoll(db, retry, anotherId, saved)).rejects.toBeInstanceOf(ConflictError);
    await expect(saveTurn(db, retry, retry.state, [], anotherId, null)).rejects.toBeInstanceOf(ConflictError);
    const done = await playTurn(deps({
      rng: () => { throw new Error("Повторный запрос не бросает кубик"); },
      commitCaseRoll: async () => saved.roll,
    }), retry.state, retry.recent, { kind: "confirmCheck", id: anotherId });
    expect(done.records[0]!.rolls).toEqual([saved.roll]);
    delete done.state.campaign.case!.rolledCheck;
    await saveTurn(db, retry, done.state, done.records, anotherId, key);
    expect((await loadCampaign(db, uid, id)).state.campaign.case!.rolledCheck).toBeUndefined();
  });
});

describe.skipIf(!url)("картинки", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { FakeImageProvider, LocalStorage } = await import("@ash/images");
  const v = await import("../src/visuals");
  const { db, pool } = url ? createDb(url) : ({} as ReturnType<typeof createDb>);
  afterAll(() => pool?.end());
  const deps = async () => ({ db, router: fakeRouter(), provider: new FakeImageProvider(), storage: new LocalStorage(await mkdtemp(join(tmpdir(), "ash-q-"))) });
  const drain = async (d: Awaited<ReturnType<typeof deps>>) => {
    let n = 0;
    while (await v.processOne(d)) n++;
    return n;
  };

  it("первый ход: портрет нового NPC и фон стартовой локации, оба готовы после очереди", async () => {
    const d = await deps();
    await drain(d); // очередь от прошлых тестов
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const g = await freshGame("vis");
    const id = await createCampaign(db, uid, g);
    const c = await loadCampaign(db, uid, id);
    const r = await playTurn(dpsFake(), c.state, c.recent, { kind: "start" });
    await v.prepareVisuals(db, id, r.state, r.records);
    await saveTurn(db, c, r.state, r.records);
    expect(r.state.campaign.locations[0]!.imageId).toBeTruthy();
    let scene = await v.sceneView(db, id, c.characterId, r.state.campaign);
    expect(scene.npcs["старый ведун"]!.status).toBe("queued");
    // Сначала срочное — портрет собеседника и фон, где стоит герой; фоны соседних мест — про запас, потом.
    expect(await v.processOne(d)).toBe(true);
    expect(await v.processOne(d)).toBe(true);
    scene = await v.sceneView(db, id, c.characterId, r.state.campaign);
    expect(scene.npcs["старый ведун"]!.status).toBe("ready");
    expect(scene.locations.L0!.status).toBe("ready");
    await drain(d);
    scene = await v.sceneView(db, id, c.characterId, r.state.campaign);
    expect(scene.npcs["старый ведун"]!.url).toMatch(/^\/api\/images\/npc\/.+\.webp$/);
    expect(scene.locations.L0!.status).toBe("ready");
    // тот же NPC в следующем ходу — портрет не перерисовывается
    const r2 = await playTurn(dpsFake(), r.state, r.records, { kind: "action", text: "Спрашиваю ещё" });
    await v.prepareVisuals(db, id, r2.state, r2.records);
    expect(await drain(d)).toBe(0);
  });

  it("готовый фон того же типа заменяет ожидающий и неудачный фон при входе", async () => {
    const v = await import("../src/visuals");
    const arkham = getWorld("arkham");
    const draftA: CharacterDraft = { world: "arkham", phobia: "Мертвецы", name: "Агнес", gender: "f", race: "human", cls: "journalist", base: { ...arkham.rules.recommended.journalist! }, skills: ["Обман", "Архивы"] };
    const { campaign } = await newGame({ router: fakeRouter(), tier: "free", draft: draftA, rng: mulberry32(1), seed: "reuse-background" });
    const location = campaign.locations.find((place) => place.id === "L1")!;
    campaign.current = location.id;
    location.type = "playtest-background";
    const common = { kind: "background", tags: [v.libraryTag(arkham, location.type)], model: "fixture", prompt: "" };
    const [ready, working, failed] = await db.insert(images).values([
      { ...common, status: "ready", url: "/api/images/bg/playtest-fixture.webp" },
      { ...common, status: "working" },
      { ...common, status: "failed" },
    ]).returning();
    for (const image of [working!, failed!]) {
      location.imageId = image.id;
      await v.ensureBackground(db, crypto.randomUUID(), arkham, campaign, { retryFailed: true });
      expect(location.imageId).toBe(ready!.id);
      expect((await v.arrivalView(db, campaign)).image).toMatchObject({ imageId: ready!.id, url: ready!.url, status: "ready" });
    }
    // Эти строки относятся только к тесту, другие сценарии проверяют собственную очередь.
    for (const image of [ready!, working!, failed!]) await db.delete(images).where(eq(images.id, image.id));
  });

  it("про запас: при создании дела — фоны известных адресов и портреты жителей; срочное и узнанное — вперёд", async () => {
    const d = await deps();
    await drain(d);
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const arkham = getWorld("arkham");
    const draftA: CharacterDraft = { world: "arkham", phobia: "Мертвецы", name: "Агнес", gender: "f", race: "human", cls: "journalist", base: { ...arkham.rules.recommended.journalist! }, skills: ["Обман", "Архивы"] };
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: draftA, rng: mulberry32(1), seed: "pre" });
    const id = await createCampaign(db, uid, g);
    const w = g.campaign;
    expect(await v.prefetchVisuals(db, id, arkham, w)).toBe(true);
    // Фоны: старт и все известные адреса; неизвестные — нет.
    for (const l of w.locations) expect(!!l.imageId).toBe(w.case!.known.includes(l.id));
    const c = await loadCampaign(db, uid, id);
    let scene = await v.sceneView(db, id, c.characterId, w);
    // Свои — все, с общими портретами; жители известных адресов — в очереди, кроме тех, кто и есть свой
    // («Деннис Маллой» = «сержант Деннис Маллой»); жители неизвестных адресов — ещё нет.
    const cast = [arkham.cast!.mentor, ...arkham.cast!.allies];
    const atKnown = w.case!.people.filter((p) => w.case!.known.includes(p.at) && !cast.some((m) => sameName(m.name, p.name))).map((p) => p.name.toLowerCase());
    expect(Object.keys(scene.npcs).sort()).toEqual([...atKnown, ...cast.map((m) => m.name.toLowerCase())].sort());
    // Портреты своих — общие для мира: у второй кампании те же картинки, новых задач на них нет.
    const castImages = async (cid: string) =>
      new Map((await db.select({ name: npcs.name, img: npcs.portraitImageId }).from(npcs).where(eq(npcs.campaignId, cid))).filter((r) => cast.some((m) => m.name === r.name)).map((r) => [r.name, r.img]));
    const id2 = await createCampaign(db, uid, g);
    await v.prefetchVisuals(db, id2, arkham, structuredClone(w));
    const first = await castImages(id);
    expect(first.size).toBe(cast.length);
    expect([...first.values()]).toEqual(cast.map(() => null));
    expect(await castImages(id2)).toEqual(first);
    // Новый собеседник — срочно: его берут сразу после фона, где стоит герой, раньше всех заготовок.
    await v.ensureNpc(db, id, arkham, { name: "Человек в кепке", race: "human", gender: "m", role: "громила", look: "кепка, нож" });
    expect(await v.processOne(d)).toBe(true);
    expect(await v.processOne(d)).toBe(true);
    expect((await v.sceneView(db, id, c.characterId, w)).locations[w.current]!.status).toBe("ready");
    scene = await v.sceneView(db, id, c.characterId, w);
    expect(scene.npcs["человек в кепке"]!.status).toBe("ready");
    // Из динамических портретов кампании готов только он.
    expect(Object.entries(scene.npcs).filter(([k, n]) => n.status === "ready" && !cast.some((m) => m.name.toLowerCase() === k))).toHaveLength(1);
    // Мастер называет жителя коротко — новый портрет не рисуется, заготовка поднимается в начало.
    const lorraine = w.case!.people.find((p) => p.name === "Лорейн Вейл")!;
    expect(w.case!.known).toContain(lorraine.at);
    const before = Object.keys(scene.npcs).length;
    await v.ensureNpc(db, id, arkham, { name: "Лорейн", race: "human", gender: "f", role: "дочь", look: "другое лицо" });
    expect(await v.processOne(d)).toBe(true);
    scene = await v.sceneView(db, id, c.characterId, w);
    expect(Object.keys(scene.npcs)).toHaveLength(before);
    expect(scene.npcs["лорейн вейл"]!.status).toBe("ready");
  });

  it("закрепляет кадр из датасета за одним NPC, а примету-улику отдаёт генератору", async () => {
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const arkham = getWorld("arkham");
    const draft: CharacterDraft = { world: "arkham", name: "Агнес", gender: "f", race: "human", cls: "journalist", phobia: "Мертвецы",
      base: { ...arkham.rules.recommended.journalist! }, skills: ["Обман", "Архивы"] };
    const game = await newGame({ router: fakeRouter(), tier: "free", draft, rng: mulberry32(3), seed: "dataset-npcs" });
    const id = await createCampaign(db, uid, game);
    const campaign = await loadCampaign(db, uid, id);
    const nurse = { name: "Нора Белл", race: "human", gender: "f" as const, role: "медсестра", portraitPreset: "night-nurse" };
    const rival = { ...nurse, name: "Элла Рид" };
    await Promise.all([v.ensureNpc(db, id, arkham, nurse), v.ensureNpc(db, id, arkham, rival)]);
    await v.ensureNpc(db, id, arkham, { ...nurse, name: "Нора", portraitPreset: "waitress" });
    await v.ensureNpc(db, id, arkham, { ...nurse, name: "Эва Хилл", portraitPreset: "waitress", appearanceIsClue: true, look: "фартук с нашивкой из улики" });
    await v.ensureNpc(db, id, arkham, { ...nurse, name: "Марта Кент", portraitPreset: "landlady" }, {
      people: [{ name: "Марта Кент", role: "хозяйка пансиона", at: game.campaign.current, gender: "f", look: "особая примета из старого дела" }],
    });
    const scene = await v.sceneView(db, id, campaign.characterId, game.campaign);
    const neutralUrl = "/assets/arkham-episodic/v1/night-nurse.webp";
    const pair = [scene.npcs["нора белл"]!, scene.npcs["элла рид"]!];
    expect(pair.filter((npc) => npc.url === neutralUrl)).toHaveLength(1);
    expect(pair.filter((npc) => npc.status === "queued")).toHaveLength(1);
    expect(scene.npcs["нора"]).toBeUndefined();
    expect(scene.npcs["эва хилл"]?.status).toBe("queued");
    expect(scene.npcs["марта кент"]?.status).toBe("queued");
    const chosen = pair.find((npc) => npc.url === neutralUrl)!;
    expect(await v.ensureEmotion(db, id, arkham, chosen.name, "fear")).toBeNull();
    const nextId = await createCampaign(db, uid, game);
    const nextCampaign = await loadCampaign(db, uid, nextId);
    await v.ensureNpc(db, nextId, arkham, nurse);
    expect((await v.sceneView(db, nextId, nextCampaign.characterId, game.campaign)).npcs["нора белл"]?.url).toBe(neutralUrl);
    await v.restyleImages(db, "arkham");
    expect((await v.sceneView(db, id, campaign.characterId, game.campaign)).npcs[v.npcKey(chosen.name)]?.status).toBe("ready");
  }, 20_000);

  it("враг в бою получает портрет; знакомый NPC в роли врага — свой прежний", async () => {
    const d = await deps();
    await drain(d);
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const g = await freshGame("foe");
    const id = await createCampaign(db, uid, g);
    const c = await loadCampaign(db, uid, id);
    const r = await playTurn(deps0({ router: scriptedRouter([{ speaker: { name: "Брам Кривой", race: "human", gender: "m", role: "разбойник", look: "шрам" } }]) }), c.state, c.recent, { kind: "start" });
    await v.prepareVisuals(db, id, r.state, r.records);
    const r2 = await playTurn(deps0({ router: scriptedRouter([{ combat: { enemies: [{ name: "Брам", hp: 8, ac: 11, attack: 2, damage: "1d4", look: "шрам" }, { name: "Волк", hp: 6, ac: 11, attack: 2, damage: "1d4", creature: true, look: "серый, худой" }] } }]) }), r.state, r.records, { kind: "action", text: "Бью Брама" });
    await v.prepareVisuals(db, id, r2.state, r2.records);
    const scene = await v.sceneView(db, id, c.characterId, r2.state.campaign);
    expect(Object.keys(scene.npcs).sort()).toEqual(["брам кривой", "волк"]);
    await drain(d);
  });

  it("второй говорящий без карточки тоже получает портрет", async () => {
    const d = await deps();
    await drain(d);
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const g = await freshGame("guess");
    const id = await createCampaign(db, uid, g);
    const c = await loadCampaign(db, uid, id);
    const r = await playTurn(dpsFake(), c.state, c.recent, { kind: "start" });
    r.records[0]!.beats.push({ speaker: "Серый плащ", text: "Выходи, рогатая." }, { speaker: c.state.character.name, text: "Не дождёшься." });
    await v.prepareVisuals(db, id, r.state, r.records);
    let scene = await v.sceneView(db, id, c.characterId, r.state.campaign);
    expect(scene.npcs["серый плащ"]!.status).toBe("queued");
    expect(scene.npcs[c.state.character.name.toLowerCase()]).toBeUndefined(); // герой — не NPC
    await drain(d);
    scene = await v.sceneView(db, id, c.characterId, r.state.campaign);
    expect(scene.npcs["серый плащ"]!.url).toMatch(/^\/api\/images\/npc\/.+\.webp$/);
  });

  it("обычные локации берут фон из общей библиотеки по типу", async () => {
    const d = await deps();
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const g = await freshGame(`lib${i}`);
      const cid = await createCampaign(db, uid, g);
      const w = g.campaign;
      w.current = w.locations.find((l) => l.type === "road")!.id; // тракт — не ключевое место
      await v.prepareVisuals(db, cid, g, []);
      ids.push(w.locations.find((l) => l.id === w.current)!.imageId!);
    }
    await drain(d);
    expect(new Set(ids).size).toBeLessThanOrEqual(v.LIBRARY_PER_TYPE);
  });

  it("облик героя: 4 разных варианта, чужие картинки не видны и не прикрепляются", async () => {
    const d = await deps();
    const uid = crypto.randomUUID();
    const other = crypto.randomUUID();
    await ensureUser(db, uid);
    await ensureUser(db, other);
    const opts = await v.createHeroOptions(db, fakeRouter(), uid, { race: "elf", cls: "rogue", gender: "f" }, "");
    expect(new Set(opts.map((o) => o.label)).size).toBe(4);
    await drain(d);
    const st = await v.imageStatuses(db, uid, opts.map((o) => o.id));
    expect(st.every((s) => s.status === "ready")).toBe(true);
    expect(await v.imageStatuses(db, other, opts.map((o) => o.id))).toHaveLength(0);
    const g = await freshGame("hero");
    const cid = await createCampaign(db, other, g);
    const c = await loadCampaign(db, other, cid);
    await expect(v.attachHeroPortrait(db, other, c.characterId, opts[0]!.id)).rejects.toThrow(/недоступен/);
  });

  it("перерисовка мира: готовые картинки — снова в очередь на месте, под новым ключом; постоянные лица — по нынешнему описанию", async () => {
    const d = await deps();
    await drain(d);
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const arkham = getWorld("arkham");
    const draftA: CharacterDraft = { world: "arkham", phobia: "Мертвецы", name: "Агнес", gender: "f", race: "human", cls: "journalist", base: { ...arkham.rules.recommended.journalist! }, skills: ["Обман", "Архивы"] };
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: draftA, rng: mulberry32(2), seed: "restyle" });
    const id = await createCampaign(db, uid, g);
    await v.prefetchVisuals(db, id, arkham, g.campaign);
    await drain(d);
    const bgId = g.campaign.locations.find((l) => l.imageId)!.imageId!;
    // Портрет Рут из старых данных мира: другой отпечаток описания, книга вместо блокнота.
    const ruth = arkham.cast!.allies.find((m) => m.id === "ashworth")!;
    const [old] = await db
      .insert(images)
      .values({ kind: "npc", job: { world: "arkham", type: "portrait", description: "woman with a book", seed: 1 }, tags: ["cast:arkham:ashworth:old"], prompt: "", model: "", status: "ready", url: "/api/images/npc/old.webp" })
      .returning({ id: images.id });
    const heroOpts = await v.createHeroOptions(db, fakeRouter(), uid, { world: "arkham", race: "human", cls: "journalist", gender: "f" }, "");
    await drain(d);

    expect((await v.restyleImages(db, "arkham", { dryRun: true })).background).toBeGreaterThan(0);
    const counts = await v.restyleImages(db, "arkham");
    expect(counts.npc).toBeGreaterThan(0);
    expect(counts.hero).toBeUndefined();
    const row = async (iid: string) => (await db.select().from(images).where(eq(images.id, iid)))[0]!;
    expect((await row(bgId)).status).toBe("queued");
    expect((await row(bgId)).tags).toContain(v.PREFETCH_TAG);
    expect((await row(heroOpts[0]!.id)).status).toBe("ready");
    const ruthRow = await row(old!.id);
    expect((ruthRow.job as { description: string }).description).toBe(ruth.portrait);
    expect(ruthRow.tags).toContain(v.castTag(arkham, ruth));
    await drain(d);
    const bg = await row(bgId);
    expect(bg.status).toBe("ready");
    expect(bg.url).toMatch(/^\/api\/images\/bg\/.+-r1\.webp$/);
    // Вторая перерисовка — следующий ключ.
    await v.restyleImages(db, "arkham");
    await drain(d);
    expect((await row(bgId)).url).toMatch(/-r2\.webp$/);
  }, 20_000); // дважды прогоняет всю очередь мира — дольше 5 с по умолчанию
  it("эмоции: лицо рисуется правкой готового портрета; ждёт портрет; у жителей лимит, у своих — готовые кадры", async () => {
    const d = await deps();
    await drain(d);
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const arkham = getWorld("arkham");
    const draftA: CharacterDraft = { world: "arkham", phobia: "Мертвецы", name: "Агнес", gender: "f", race: "human", cls: "journalist", base: { ...arkham.rules.recommended.journalist! }, skills: ["Обман", "Архивы"] };
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: draftA, rng: mulberry32(3), seed: "emo" });
    const id = await createCampaign(db, uid, g);
    const c = await loadCampaign(db, uid, id);
    // Новый NPC: портрет ещё в очереди — вариант встаёт за ним и ждёт, попытку не тратит.
    await v.ensureNpc(db, id, arkham, { name: "Кит Ларкин", race: "human", gender: "m", role: "слуга", look: "худой, бледный" });
    const fear = await v.ensureEmotion(db, id, arkham, "Кит", "fear");
    expect(fear).toBeTruthy();
    expect(await v.ensureEmotion(db, id, arkham, "Кит", "fear")).toBe(fear); // тот же вариант, не второй
    const [npc] = await db.select().from(npcs).where(eq(npcs.campaignId, id));
    await db.update(images).set({ status: "working" }).where(eq(images.id, npc!.portraitImageId!));
    expect(await v.processOne(d)).toBe(true); // берёт вариант: портрет «рисуется»
    const row = async (iid: string) => (await db.select().from(images).where(eq(images.id, iid)))[0]!;
    expect((await row(fear!)).status).toBe("queued");
    expect((await row(fear!)).attempts).toBe(0);
    await db.update(images).set({ status: "queued" }).where(eq(images.id, npc!.portraitImageId!));
    let scene = await v.sceneView(db, id, c.characterId, g.campaign);
    expect(scene.variantsPending).toBe(true);
    await drain(d);
    scene = await v.sceneView(db, id, c.characterId, g.campaign);
    expect(scene.npcs["кит ларкин"]!.emotions?.fear).toMatch(/^\/api\/images\/emo\/.+\.webp$/);
    expect(scene.variantsPending).toBeUndefined();
    const fearRow = await row(fear!);
    expect(fearRow.campaignId).toBe(id);
    const { lookFromPrompt } = await import("@ash/images");
    const look = lookFromPrompt(arkham, (await row(npc!.portraitImageId!)).prompt);
    expect(look.length).toBeGreaterThan(5);
    expect(fearRow.prompt).toContain("Use the supplied image as the visual source");
    // Лимит жителя — две разные эмоции; чужое слово — ничего.
    expect(await v.ensureEmotion(db, id, arkham, "Кит Ларкин", "anger")).toBeTruthy();
    expect(await v.ensureEmotion(db, id, arkham, "Кит Ларкин", "joy")).toBeNull();
    expect(await v.ensureEmotion(db, id, arkham, "Кит Ларкин", "ярость")).toBeNull();
    // Чудовищу эмоций нет; незнакомцу без портрета — тоже.
    await v.ensureNpc(db, id, arkham, { name: "Тварь из колодца", race: "human", gender: "m", role: "чудовище", look: "щупальца", creature: true });
    expect(await v.ensureEmotion(db, id, arkham, "Тварь из колодца", "anger")).toBeNull();
    expect(await v.ensureEmotion(db, id, arkham, "Никто", "fear")).toBeNull();
    // Постоянный состав использует готовые кадры в обеих кампаниях.
    const id2 = await createCampaign(db, uid, g);
    const c2 = await loadCampaign(db, uid, id2);
    for (const name of ["Хэтти", "Хэтти Колдуэлл"]) {
      expect(await v.ensureEmotion(db, id, arkham, name, "sorrow")).toBeNull();
    }
    const firstCast = (await v.sceneView(db, id, c.characterId, g.campaign)).npcs["хэтти колдуэлл"];
    const secondCast = (await v.sceneView(db, id2, c2.characterId, g.campaign)).npcs["хэтти колдуэлл"];
    expect(firstCast).toEqual(secondCast);
    expect(firstCast?.url).toBe("/assets/arkham-cast/v1/caldwell/neutral.png");
    expect(firstCast?.emotions?.sorrow).toBe("/assets/arkham-cast/v1/caldwell/sorrow.webp");
    await drain(d);
    // В фэнтези эмоций нет.
    expect(await v.ensureEmotion(db, id, getWorld("fantasy"), "Кит", "fear")).toBeNull();
  }, 20_000);

  it("эмоции после хода: реплики с эмоцией → варианты лица; лицо героя — по состоянию, про запас заранее", async () => {
    const d = await deps();
    await drain(d);
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const arkham = getWorld("arkham");
    const draftA: CharacterDraft = { world: "arkham", phobia: "Мертвецы", name: "Агнес", gender: "f", race: "human", cls: "journalist", base: { ...arkham.rules.recommended.journalist! }, skills: ["Обман", "Архивы"] };
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: draftA, rng: mulberry32(4), seed: "emo2" });
    const id = await createCampaign(db, uid, g);
    const c = await loadCampaign(db, uid, id);
    const opts = await v.createHeroOptions(db, fakeRouter(), uid, { world: "arkham", race: "human", cls: "journalist", gender: "f" }, "");
    await drain(d);
    await v.attachHeroPortrait(db, uid, c.characterId, opts[0]!.id);
    const early: string[] = [];
    const reply = {
      speaker: { name: "Мэри Хоу", race: "human", gender: "f", role: "вдова", look: "чёрное платье" },
      beats: [
        { speaker: null, emotion: "страх", text: "Свеча гаснет." },
        { speaker: "Мэри Хоу", emotion: "Страх", text: "Кто здесь?!" },
        { speaker: "Мэри Хоу", emotion: "ярость", text: "Уходите." },
        { speaker: "Мэри Хоу", emotion: null, text: "Прошу прощения." },
      ],
    };
    const r = await playTurn(deps0({ router: scriptedRouter([reply]), onEmotion: (n, e) => early.push(`${n}|${e}`) }), c.state, c.recent, { kind: "start" });
    expect(r.records[0]!.beats.map((b) => b.emotion)).toEqual([undefined, "fear", undefined, null]);
    expect(early).toEqual(["Мэри Хоу|fear"]);
    r.state.character.hp = Math.floor(r.state.character.hpMax / 3); // ранен
    await v.prepareVisuals(db, id, r.state, r.records);
    await drain(d);
    const scene = await v.sceneView(db, id, c.characterId, r.state.campaign);
    expect(Object.keys(scene.npcs["мэри хоу"]!.emotions ?? {})).toEqual(["fear"]);
    // Ранен сейчас; рассудок цел — «на грани» и «срыв» не рисуются.
    expect(Object.keys(scene.heroMoods ?? {})).toEqual(["wounded"]);
    // Рассудок на половине — «на грани» и «срыв» про запас.
    r.state.character.sanity = Math.floor(r.state.character.sanityMax! / 2);
    await v.prepareVisuals(db, id, r.state, []);
    await drain(d);
    expect(Object.keys((await v.sceneView(db, id, c.characterId, r.state.campaign)).heroMoods ?? {}).sort()).toEqual(["breakdown", "edge", "wounded"]);
    // Перерисовка мира с героями: варианты лица — снова в очередь вместе со своими портретами.
    const counts = await v.restyleImages(db, "arkham", { heroes: true, dryRun: true });
    expect(counts.emotion).toBeGreaterThanOrEqual(4);
  }, 20_000);

  it("закрытие дела: кабинет и задумчивый вариант героя, без отдельной иллюстрации и дублей", async () => {
    const d = await deps();
    await drain(d);
    const uid = crypto.randomUUID();
    await ensureUser(db, uid);
    const arkham = getWorld("arkham");
    const draftA: CharacterDraft = { world: "arkham", phobia: "Мертвецы", name: "Агнес", gender: "f", race: "human", cls: "journalist", base: { ...arkham.rules.recommended.journalist! }, skills: ["Обман", "Архивы"] };
    const g = await newGame({ router: fakeRouter(), tier: "free", draft: draftA, rng: mulberry32(5), seed: "closing" });
    const id = await createCampaign(db, uid, g);
    const c = await loadCampaign(db, uid, id);
    const opts = await v.createHeroOptions(db, fakeRouter(), uid, { world: "arkham", race: "human", cls: "journalist", gender: "f" }, "");
    await drain(d);
    await v.attachHeroPortrait(db, uid, c.characterId, opts[0]!.id);

    const prepared = await v.prepareCaseClosing(db, id, c.characterId, arkham, g.campaign);
    expect(prepared.location.id).toBe("L0");
    expect(prepared.location.type).toBe("office");
    expect(g.campaign.locations.find((l) => l.id === "L0")!.imageId).toBeTruthy();
    const variants = async () => (await db.select().from(images)).filter((r) => r.kind === "emotion" && (r.job as { base?: string; mood?: string }).base === opts[0]!.id && (r.job as { mood?: string }).mood === "thinking");
    const first = await variants();
    expect(first).toHaveLength(1);
    expect(first[0]!.tags).toContain(`emo:${opts[0]!.id}:thinking`);
    expect(prepared.scene.variantsPending).toBe(true);

    await v.prepareCaseClosing(db, id, c.characterId, arkham, g.campaign);
    expect((await variants()).map((r) => r.id)).toEqual(first.map((r) => r.id));
    await drain(d);
    const scene = await v.sceneView(db, id, c.characterId, g.campaign);
    expect(scene.heroMoods?.thinking).toMatch(/^\/api\/images\/emo\/.+\.webp$/);
    expect(scene.locations.L0?.status).toBe("ready");
    expect((await db.select({ kind: images.kind }).from(images)).map((r) => r.kind)).not.toContain("moment");
  }, 20_000);
});
