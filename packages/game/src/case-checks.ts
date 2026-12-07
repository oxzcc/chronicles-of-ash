import { locationById, type Campaign, type CaseCheck, type Character, type CheckResult } from "@ash/engine";
import type { Suggestion } from "@ash/llm";

const normalized = (text: string) => text.toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const trustedPeople = (w: Campaign) => (w.memory ?? [])
  .filter((person) => person.attitude >= 2 && person.at === w.current)
  .map((person) => normalized(person.name));

/** Повтор не зависит от номера варианта, навыка, сложности или перефразирования того же подхода. */
export function caseCheckAllowed(w: Campaign, c: Character, check: CaseCheck, action: string): boolean {
  const cs = w.case;
  if (!cs) return false;
  const obstacle = normalized(check.obstacle);
  const actionKey = normalized(action);
  if (!obstacle || !actionKey) return false;
  const local = (cs.checkAttempts ?? []).filter((attempt) => attempt.location === w.current);
  if (check.raisedStakes) {
    const related = local.filter((attempt) => normalized(attempt.obstacle) === obstacle);
    if (!related.some((attempt) => attempt.success === false) ||
        related.some((attempt) => attempt.raisedStakes || attempt.success === true)) return false;
  }
  const prior = local.filter((attempt) =>
    normalized(attempt.action) === actionKey || (normalized(attempt.obstacle) === obstacle && attempt.approach === check.approach));
  if (!prior.length) return true;
  const evidence = check.evidence;
  const support = normalized(check.support ?? "");
  const item = normalized(check.item ?? "");
  return (
    (!!evidence && cs.clues.some((clue) => clue.id === evidence && clue.found) &&
      prior.every((attempt) => !attempt.knownClues.includes(evidence))) ||
    (!!support && trustedPeople(w).includes(support) &&
      prior.every((attempt) => !attempt.trustedPeople?.includes(support))) ||
    (!!item && c.items.map(normalized).includes(item) &&
      prior.every((attempt) => !attempt.items?.includes(item)))
  );
}

export function rememberCaseCheck(w: Campaign, c: Character, check: CaseCheck, action: string, roll: CheckResult): void {
  const cs = w.case!;
  (cs.checkAttempts ??= []).push({
    location: w.current, obstacle: check.obstacle, approach: check.approach, action,
    knownClues: cs.clues.filter((clue) => clue.found).map((clue) => clue.id),
    trustedPeople: trustedPeople(w), items: c.items.map(normalized),
    outcome: roll.success ? roll.verdict : check.failure,
    success: roll.success,
    ...(check.raisedStakes ? { raisedStakes: true } : {}),
  });
}

function checkSuggestion(text: string, check: CaseCheck): Suggestion {
  const { skill, dc, edge, stake, raisedStakes } = check;
  return { text, check: { skill, dc, edge, stake, ...(raisedStakes ? { raisedStakes } : {}), caseCheck: check } };
}

/** В этих локациях проход и служебный вход заданы сценой, поэтому не требуют предложения от модели. */
export function guardedEntrance(w: Campaign, c: Character): { suggestion: Suggestion; scene: string } | undefined {
  const type = locationById(w, w.current)?.type;
  if (type !== "warehouse" && type !== "library") return;
  const warehouse = type === "warehouse";
  const place = warehouse ? "на склад" : "в закрытый фонд";
  const guard = warehouse ? "Сторож" : "Дежурный";
  const text = "Прошу пропустить меня " + place;
  const check: CaseCheck = {
    kind: "risk", skill: "Убеждение", dc: 13, edge: "none",
    obstacle: "доступ " + place, approach: "talk",
    stake: "Если откажут, придётся искать другой путь.",
    failure: guard + " отказывает в доступе и возвращается к своему посту.",
    push: {
      text: "Пробираюсь " + place + " через служебный вход",
      skill: "Скрытность", dc: 15, edge: "none", approach: "stealth",
      stake: "При провале поднимут тревогу и запрут служебный вход до утра.",
      failure: guard + " замечает тебя, поднимает тревогу и запирает служебный вход до утра.",
    },
  };
  if (!caseCheckAllowed(w, c, check, text)) return;
  const scene = "Проход " + place + " контролирует дежурный. Есть служебный вход. Обозначь это в сцене; герой ещё не просил пропустить его и не пробовал обойти пост.";
  return { suggestion: checkSuggestion(text, check), scene };
}

export function pushCaseCheck(w: Campaign, c: Character, check: CaseCheck): Suggestion | undefined {
  if (check.kind !== "risk" || check.raisedStakes || !check.push) return;
  const { text, ...push } = check.push;
  const followUp: CaseCheck = { ...push, kind: "risk", obstacle: check.obstacle, raisedStakes: true };
  if (!caseCheckAllowed(w, c, followUp, text)) return;
  return checkSuggestion(text, followUp);
}

/** Варианты с сервера не раскрывают заранее точное последствие или ссылку на скрытую улику. */
export function publicSuggestions(items: Suggestion[], arkham: boolean): Suggestion[] {
  if (!arkham) return items;
  return items.map(({ check, ...rest }) => {
    const offer = check?.caseCheck;
    return offer && !rest.present ? { ...rest, check: { skill: offer.skill, dc: offer.dc, stake: offer.stake, edge: offer.edge, ...(offer.raisedStakes ? { raisedStakes: true } : {}) } } : rest;
  });
}
