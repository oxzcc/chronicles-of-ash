import { DC_MIN, type CaseCheck, type Character } from "@ash/engine";
import type { Suggestion } from "@ash/llm";

interface GearUse {
  item: string;
  action: string;
  approach: CaseCheck["approach"];
  obstacle: RegExp;
  contact?: string;
}

const gearByProfession: Record<string, GearUse[]> = {
  detective: [{
    item: "Электрический фонарик", action: "Неподвижным лучом отметить край прохода",
    approach: "investigate", obstacle: /темнот|полумрак|неосвещ|освещени/iu,
    contact: "Ты упираешь фонарик в опору и держишь луч неподвижно, отмечая границу безопасного шага.",
  }],
  journalist: [{
    item: "Фотоаппарат со вспышкой", action: "Сверить положение деталей через видоискатель, без вспышки",
    approach: "investigate", obstacle: /след|отпечат|борозд|подвижн|неустойчив/iu,
    contact: "Ты держишь в видоискателе край неподвижной балки и сверяешь с ним движение, не включая вспышку.",
  }, {
    item: "Редакционное удостоверение", action: "Предъявить редакционное удостоверение и объяснить цель разговора",
    approach: "talk", obstacle: /доступ (?:на склад|в закрытый фонд)|довер|расспрос|свидетел|дежурн/iu,
  }],
  professor: [{
    item: "Лупа", action: "Сверить мелкую отметку через лупу, не трогая поверхность",
    approach: "investigate", obstacle: /отмет|надпис|оттиск|печат|штамп|почерк|букв/iu,
    contact: "Ты через лупу различаешь, где старая царапина на опоре продолжается, а где она только кажется продолженной.",
  }, {
    item: "Пропуск в библиотеку университета", action: "Предъявить библиотечный пропуск дежурному",
    approach: "talk", obstacle: /доступ.*закрытый фонд/iu,
  }],
  doctor: [{
    item: "Докторский саквояж", action: "Подготовить перевязочный материал из саквояжа",
    approach: "technical", obstacle: /ран[ауыен]|кров|пострадав|перевяз|осмотр тела/iu,
    contact: "Ты достаёшь из саквояжа полоску марли и привязываешь её у порога. По метке проще держать путь отхода в поле зрения.",
  }],
  veteran: [{
    item: "Армейский нож", action: "Высвободить крепление армейским ножом, без рывка",
    approach: "technical", obstacle: /креплен|беч[её]вк|обвязк|вер[её]вк|упаковк|рем[её]н/iu,
    contact: "Ты срезаешь свисающую обвязку на своём пути, не раскачивая опору. Теперь при отходе за неё не зацепиться.",
  }],
  occultist: [{
    item: "Мел и свечи", action: "Мелом отметить исходное положение деталей, не зажигая свечей",
    approach: "investigate", obstacle: /аномали|символ|знак|рун[ауы]|отражени|смещени/iu,
    contact: "Ты мелом отмечаешь порог и линию отхода, оставляя свечи незажжёнными. Даже когда зрение обманывает, есть с чем сверить положение.",
  }],
};

export function contactGear(c: Character) {
  return gearByProfession[c.cls]?.find(({ item, contact }) => contact && c.items.includes(item));
}

/** Та же проверка и та же ставка при провале, но шанс избежать провала выше. */
export function supportedCaseOption(c: Character, option: Suggestion): Suggestion | undefined {
  const { check: offered } = option;
  const check = offered?.caseCheck;
  if (!offered || !check || check.dc <= DC_MIN || check.kind !== "risk" || option.equipment || option.present) return;
  const use = gearByProfession[c.cls]?.find(({ item, obstacle, approach }) =>
    c.items.includes(item) && approach === check.approach && obstacle.test(check.obstacle));
  if (!use) return;
  const dc = Math.max(DC_MIN, check.dc - 2);
  const stake = `Снаряжение снижает сложность с ${check.dc} до ${dc}. ${check.stake}`;
  return {
    text: use.action,
    equipment: use.item,
    check: { ...offered, dc, stake, caseCheck: { ...check, dc, stake, item: use.item } },
  };
}
