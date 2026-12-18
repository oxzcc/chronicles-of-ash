import { CASE_HUB_ID, locationById, type Campaign, type CaseCheck } from "@ash/engine";

const normalize = (text: string) => text.toLowerCase().replaceAll("ё", "е");
const streetExit = /(?:^|[^а-я])(?:выхо(?:жу|дишь|дит|дите)|вы(?:шел|шла|шли|йти)|выбира(?:юсь|ешься|ется)|выстав(?:ляет|ляют|ил[аи]?)|выталк(?:ивает|ивают)|вывод(?:ит|ят)|провожа(?:ет|ют)|выпроваж(?:ивает|ивают)|отступ(?:аю|аешь|ить))[^.!?]{0,60}(?:на улицу|в переулок|наружу)(?:[^а-я]|$)/u;
const travelVerb = /(?:^|[^а-я])(?:иду|идешь|пойду|идти|отправляюсь|отправляешься|направляюсь|направляешься|направиться|добираюсь|добираешься|подхожу|подходишь|захожу|заходишь|вхожу|входишь|прихожу|приходишь|прибыл[аи]?|прибываешь|оказываешься|оказываюсь|уже в месте)(?:[^а-я]|$)/u;
const words = (text: string) => normalize(text).match(/[а-я]{6,}/gu)?.map((word) => word.slice(0, 5)) ?? [];

/** Явный выход или движение к другому адресу. Упоминания адресов без движения допустимы. */
export function crossesCaseBoundary(w: Campaign, text: string): boolean {
  const localWords = new Set(words(locationById(w, w.current)?.name ?? ""));
  const otherWords = new Set(w.locations
    .filter((place) => place.id !== w.current && place.id !== CASE_HUB_ID)
    .flatMap((place) => words(place.name))
    .filter((word) => !localWords.has(word)));

  return normalize(text).split(/[.!?\n]+/u).some((sentence) => {
    if (w.current !== CASE_HUB_ID && streetExit.test(sentence)) return true;
    const movement = travelVerb.exec(sentence);
    if (!movement) return false;
    const destination = sentence.slice(movement.index + movement[0].length);
    return words(destination).some((word) => otherWords.has(word));
  });
}

/** Старые сохранения могут содержать проверку, которая описывает состоявшийся выход. */
export function localCaseCheck(w: Campaign, check: CaseCheck): CaseCheck {
  const failure = crossesCaseBoundary(w, check.failure)
    ? "Попытка не удалась. Герой остаётся на месте, а этот подход больше не сработает."
    : check.failure;
  const push = check.push && !crossesCaseBoundary(w, check.push.text)
    ? { ...check.push, failure: crossesCaseBoundary(w, check.push.failure) ? failure : check.push.failure }
    : undefined;
  return { ...check, failure, push };
}
