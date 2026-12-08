import { describe, expect, it } from "vitest";
import { getWorld } from "@ash/worlds";
import {
  applyCaseChanges, CASE_HUB_ID, caseSolved, checkTwist, closeCase, deductionCandidates, effect, ensureCaseHub, leaveCase, presentClue, layoutCase, lookup, markDeduction, mulberry32, publicCampaign, travelCase, type CaseSeed,
} from "../src/index";

const W = getWorld("arkham");
const R = W.rules;
const seed = W.fallbackCase!;
const fresh = () => layoutCase(R, seed, "s");

describe("дело: раскладка", () => {
  it("улики, выводы, вопросы, известные места и путь наставника", () => {
    const w = fresh();
    const c = w.case!;
    expect(c.clues.filter((x) => !x.requires)).toHaveLength(8);
    expect(c.clues.filter((x) => x.requires).map((x) => x.requires)).toEqual([["c1", "c2", "c4"], ["c5", "c7", "c8"]]);
    expect(c.questions.map((q) => q.points)).toEqual([20, 10, 10]);
    // Старт, общественные (участок, морг, библиотека), дом Вейлов и служебная улица; бар, особняк Хоу и подвал — нет.
    expect(c.known.sort()).toEqual([CASE_HUB_ID, "L0", "L1", "L2", "L3", "L6"]);
    expect(w.locations.find((l) => l.id === CASE_HUB_ID)).toMatchObject({ name: "Улицы Аркхэма", type: "street" });
    expect(c.par).toBe(4); // Дом Вейлов, морг, особняк Хоу, мельница
    expect(c.limit).toBe(10);
    expect(w.target).toBe("");
  });
  it("считает доказательствами только существующие ключевые улики и скрывает ссылки от игрока", () => {
    const questions = [
      { text: "Кто?", answer: "Ответ", evidence: [2, 4] },
      { text: "Что?", answer: "Ответ", evidence: [3] },
      { text: "Где?", answer: "Ответ", evidence: [1, 2] },
    ];
    const [_, ...rest] = seed.clues as unknown[];
    const campaign = layoutCase(R, { ...seed, clues: [null, ...rest], questions }, "proof");
    expect(campaign.case!.questions.map((question) => question.evidence)).toEqual([["c1", "c3"], undefined, undefined]);
    expect(publicCampaign(campaign).case!.questions[0]).not.toHaveProperty("evidence");
  });
  it("жители: пол и внешность — для портретов заранее; битые поля отбрасываются", () => {
    const people = [
      { name: "Эзра Кроу", role: "могильщик", gender: "m", look: "старик с лопатой", at: 1 },
      { name: "Мод", role: "вдова", gender: "?", look: 42, at: 1 },
    ];
    const c = layoutCase(R, { ...seed, people } as CaseSeed, "s").case!;
    expect(c.people[0]).toMatchObject({ name: "Эзра Кроу", gender: "m", look: "старик с лопатой" });
    expect(c.people[1]!.gender).toBeUndefined();
    expect(c.people[1]!.look).toBeUndefined();
  });
  it("битое дело не собирается, битые улики отбрасываются", () => {
    expect(() => layoutCase(R, { ...seed, truth: "" }, "s")).toThrow();
    expect(() => layoutCase(R, { ...seed, questions: [] }, "s")).toThrow();
    const w = layoutCase(R, { ...seed, clues: [...(seed.clues as any[]), { text: "мимо", at: 99 }, { at: 1 }] } as CaseSeed, "s");
    expect(w.case!.clues.filter((x) => !x.requires)).toHaveLength(8);
  });
  it("без ключевых улик ключевыми становятся первые три", () => {
    const w = layoutCase(R, { ...seed, clues: (seed.clues as any[]).map((x) => ({ ...x, key: false })) }, "s");
    expect(w.case!.clues.filter((x) => x.key).map((x) => x.id)).toEqual(["c1", "c2", "c3"]);
  });
});

describe("дело: ходы", () => {
  it("адреса выбираются с улицы-хаба; выход бесплатен, каждый визит на счету, время кончается", () => {
    const w = fresh();
    expect(() => travelCase(R, w, "L4", mulberry32(1))).toThrow(/не знаешь/);
    expect(() => travelCase(R, w, "L0", mulberry32(1))).toThrow(/и так здесь/);
    expect(() => travelCase(R, w, "L1", mulberry32(1))).toThrow(/Сначала выйди на улицу/);
    const left = leaveCase(w);
    expect([left.from.id, left.to.id, w.current, w.npc]).toEqual(["L0", CASE_HUB_ID, CASE_HUB_ID, null]);
    expect(w.case!.visits).toBe(0);
    expect(() => leaveCase(w)).toThrow(/уже на улице/);
    travelCase(R, w, "L1", mulberry32(1));
    expect(w.case!.visits).toBe(1);
    leaveCase(w);
    expect(w.case!.visits).toBe(1);
    w.case!.visits = w.case!.limit - 1;
    expect(travelCase(R, w, "L2", mulberry32(1)).timeUp).toBe(true);
    expect(() => travelCase(R, w, "L3", mulberry32(1))).toThrow(/Время вышло/);
    // Даже после лимита можно выйти на улицу и закрыть дело, но не посетить новый адрес.
    leaveCase(w);
    expect(w.current).toBe(CASE_HUB_ID);
    expect(() => travelCase(R, w, "L3", mulberry32(1))).toThrow(/Время вышло/);
  });
  it("старая кампания получает улицу-хаб автоматически и без дублирования", () => {
    const w = fresh();
    w.locations = w.locations.filter((l) => l.id !== CASE_HUB_ID);
    w.case!.known = w.case!.known.filter((id) => id !== CASE_HUB_ID);
    expect(ensureCaseHub(w).id).toBe(CASE_HUB_ID);
    expect(ensureCaseHub(w).id).toBe(CASE_HUB_ID);
    expect(w.locations.filter((l) => l.id === CASE_HUB_ID)).toHaveLength(1);
    expect(w.case!.known.filter((id) => id === CASE_HUB_ID)).toHaveLength(1);
  });
  it("улика находится только там, где лежит, не больше двух за ход; вывод так не находится", () => {
    const w = fresh();
    w.current = "L1";
    const r = applyCaseChanges(w, { clues: ["c1", "c2", "c4", "c9", "c99"], reveal: ["L5", "L77"] });
    expect(r.clues).toEqual(["c1", "c4"]);
    expect(r.rejected.join()).toMatch(/c2 лежит не здесь/);
    expect(r.rejected.join()).toMatch(/c9 — вывод/);
    expect(r.rejected.join()).toMatch(/неизвестная улика c99/);
    expect(r.revealed).toEqual(["L5"]);
    expect(r.rejected.join()).toMatch(/нет места L77/);
    // Плашки — только принятое: две улики этого места и новый адрес.
    expect(r.effects.map((e) => [e.kind, e.ref])).toEqual([["clue", "c1"], ["clue", "c4"], ["address", "L5"]]);
    // Плашка — короткое название улики, полный текст — в detail.
    expect(r.effects[0]).toMatchObject({ text: "Осадок в чайной чашке", detail: w.case!.clues.find((x) => x.id === "c1")!.text });
    expect(publicCampaign(w).case!.clues.find((x) => x.id === "c1")!.title).toBe("Осадок в чайной чашке");
    // Без названия (старые дела) — весь текст.
    expect(effect.clue("c2", "Текст улики")).toEqual({ kind: "clue", text: "Текст улики", good: true, ref: "c2" });
  });
  it("reveal по названию: мастер написал «Бакалея» вместо L4 — место открывается, если подходит ровно одно", () => {
    const w = fresh();
    const r = applyCaseChanges(w, { reveal: ["Бакалея ", "особняк доктора Хоу", "Ки", "Ратуша"] });
    expect(r.revealed).toEqual(["L4", "L5"]);
    expect(r.rejected).toEqual(["reveal: нет места Ки", "reveal: нет места Ратуша"]);
  });
  it("справочник: по фамилии, имени или названию; открывает адрес", () => {
    const w = fresh();
    expect(lookup(w, "Финнеган")).toMatchObject({ person: { name: "Тео Финнеган" }, place: "L4", revealed: true });
    expect(lookup(w, "финнеган")!.revealed).toBe(false);
    expect(lookup(w, "доктор Хоу")?.place).toBe("L5");
    expect(lookup(w, "Подвал под старой мельницей")?.place).toBe("L7");
    expect(lookup(w, "Ктулху")).toBeNull();
    expect(lookup(w, "Ки")).toBeNull();
    // Общими словами место не угадать — только по названию или имени владельца.
    expect(lookup(w, "подвал")).toBeNull();
    expect(lookup(w, "особняк")).toBeNull();
    expect(lookup(w, "Бакалея Финнегана")?.place).toBe("L4");
    expect(lookup(w, "Ларкина")?.person?.name).toBe("Кит Ларкин");
  });
  it("вывод доступен, когда найдены все его улики", () => {
    const w = fresh();
    expect(deductionCandidates(w)).toHaveLength(0);
    for (const id of ["c1", "c2", "c4"]) w.case!.clues.find((x) => x.id === id)!.found = true;
    expect(deductionCandidates(w).map((d) => d.id)).toEqual(["c9"]);
    markDeduction(w, "c9");
    expect(deductionCandidates(w)).toHaveLength(0);
    expect(() => markDeduction(w, "c10")).toThrow();
    for (const id of ["c5", "c7", "c8"]) w.case!.clues.find((x) => x.id === id)!.found = true;
    expect(deductionCandidates(w).map((d) => d.id)).toEqual(["c10"]);
  });
  it("потерянный рассудок стоит очков", () => {
    const w = fresh();
    w.case!.sanityLost = 3;
    expect(closeCase(w, [{ id: "a1", answer: "Кит", verdict: "right" }])).toMatchObject({ points: 20, sanityPenalty: 6, score: 14 });
  });
  it("счёт: очки за ответы, штраф за лишние визиты, наставник — максимум", () => {
    const w = fresh();
    w.case!.visits = 6; // путь наставника — 4
    const r = closeCase(w, [{ id: "a1", answer: "Кит", verdict: "right" }, { id: "a2", answer: "?", verdict: "partial" }]);
    expect(r).toMatchObject({ points: 25, max: 40, penalty: 6, sanityPenalty: 0, score: 19, mentor: 40, timeUp: false });
    // Исход зависит от ответов, а не от итогового счёта после штрафов.
    expect(caseSolved(r)).toBe(true);
    expect(caseSolved({ points: 20, max: 40 })).toBe(true);
    expect(caseSolved({ points: 19, max: 40 })).toBe(false);
    expect(caseSolved({ points: 0, max: 0 })).toBe(false);
    expect(r.answers[2]).toMatchObject({ id: "a3", verdict: "wrong" });
    expect(w.complete).toBe(true);
    expect(() => closeCase(w, [])).toThrow(/закрыто/);
  });
});

describe("дело: тайны жителей, поворот, предъявление", () => {
  it("мотив, алиби, секрет и ложь с опровергающей уликой; поворот — из дела", () => {
    const c = fresh().case!;
    const kit = c.people.find((p) => p.name === "Кит Ларкин")!;
    expect(kit).toMatchObject({ motive: expect.stringMatching(/бутлегерами/), alibi: expect.any(String), secret: expect.stringMatching(/Отравил/), lie: { text: expect.any(String), breaks: "c1" } });
    expect(c.people.find((p) => p.name === "Хэтти Колдуэлл")!.lie).toBeUndefined();
    expect(c.people.find((p) => p.name === "Арчибальд Хоу")!.lie?.breaks).toBe("c6");
    expect(c.twist).toMatch(/после мельничного звона паромщик услышал .* собственный голос/);
    // Номер улики вне списка — ложь есть, опровергнуть нечем.
    const seed = { ...W.fallbackCase!, people: [{ name: "Икс", role: "?", at: 1, lie: { text: "не был", breaks: 99 } }] } as CaseSeed;
    expect(layoutCase(R, seed, "s").case!.people[0]!.lie).toEqual({ text: "не был" });
  });
  it("предъявление: уличает только своя улика и только раз; ненайденную не показать", () => {
    const w = fresh();
    expect(() => presentClue(w, "c1", "Кит")).toThrow(/не найдена/);
    for (const id of ["c1", "c4"]) w.case!.clues.find((x) => x.id === id)!.found = true;
    expect(presentClue(w, "c4", "Кит").caught).toBe(false);
    const r = presentClue(w, "c1", "Кит");
    expect(r).toMatchObject({ caught: true, person: { name: "Кит Ларкин" } });
    expect(r.person!.lie!.broken).toBe(true);
    expect(presentClue(w, "c1", "Кит Ларкин").caught).toBe(false);
    expect(presentClue(w, "c1", "Хэтти").caught).toBe(false);
    expect(presentClue(w, "c1", "Незнакомец").person).toBeUndefined();
  });
  it("поворот наступает на половине ключевых улик, один раз", () => {
    const w = fresh();
    const keys = w.case!.clues.filter((x) => x.key && !x.requires);
    keys[0]!.found = true;
    expect(checkTwist(w)).toBe(false);
    keys[1]!.found = true;
    keys[2]!.found = true;
    w.turn = 7;
    expect(checkTwist(w)).toBe(true);
    expect(w.case!.twistAt).toBe(7);
    w.turn = 9;
    expect(checkTwist(w)).toBe(false);
    expect(w.case!.twistAt).toBe(7);
  });
});

describe("дело: что видит клиент", () => {
  it("без разгадки, ответов, ненайденных улик и неизвестных мест", () => {
    const w = fresh();
    w.case!.clues[0]!.found = true;
    const pub = publicCampaign(w);
    const json = JSON.stringify(pub);
    expect(json).not.toContain("наперстянкой ради наследства"); // разгадка и ответы
    expect(json).not.toContain("Особняк доктора Хоу"); // неизвестное место
    expect(json).not.toContain("пустой футляр"); // ненайденная улика
    expect(json).toContain("горький зеленоватый осадок"); // найденная
    expect(pub.case!.questions[0]).toEqual({ id: "a1", text: "Кто виновен в смерти миссис Вейл и зачем?", points: 20 });
    expect(pub.case!.people.map((p) => p.name)).not.toContain("Арчибальд Хоу");
    expect(pub.locations.map((l) => l.id).sort()).toEqual([CASE_HUB_ID, "L0", "L1", "L2", "L3", "L6"]);
    // Тайны жителей и поворот — только у мастера.
    expect(json).not.toMatch(/motive|alibi|secret|"lie"|twist/);
    expect(json).not.toContain("подписал «сердечный приступ»");
  });
  it("после закрытия — разбор целиком", () => {
    const w = fresh();
    closeCase(w, [{ id: "a1", answer: "Кит", verdict: "right" }]);
    const pub = publicCampaign(w);
    expect(pub.case!.reveal?.truth).toMatch(/Кит Ларкин/);
    expect(pub.case!.reveal?.answers.a2).toMatch(/Хоу/);
  });
  it("у фэнтези кампания не меняется", async () => {
    const { layoutCampaign } = await import("../src/index");
    const f = getWorld("fantasy");
    const w = layoutCampaign(f.rules, f.fallbackQuest, "s");
    expect(publicCampaign(w)).toBe(w);
  });
});
