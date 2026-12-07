import type { Campaign, CaseCheck, Character, CheckResult } from "@ash/engine";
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
  const prior = (cs.checkAttempts ?? []).filter((attempt) => attempt.location === w.current &&
    (normalized(attempt.action) === actionKey || (normalized(attempt.obstacle) === obstacle && attempt.approach === check.approach)));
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
  });
}

/** Варианты с сервера не раскрывают заранее точное последствие или ссылку на скрытую улику. */
export function publicSuggestions(items: Suggestion[], arkham: boolean): Suggestion[] {
  if (!arkham) return items;
  return items.map(({ check, ...rest }) => {
    const offer = check?.caseCheck;
    return offer && !rest.present ? { ...rest, check: { skill: offer.skill, dc: offer.dc, stake: offer.stake, edge: offer.edge } } : rest;
  });
}
