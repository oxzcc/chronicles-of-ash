import { hashStr, type Campaign, type CaseSeed } from "@ash/engine";
import { ARKHAM_CONTROL_CASES, arkhamControlCase, type ArkhamControlCase } from "./arkham-control";

const entities = {
  "last-lantern": {
    anomaly: "в портовом районе нечто преследует только движущийся свет, оставляя одинаковые борозды",
    constraint: "Канон: крылатое существо преследует движущийся свет и оставляет борозды; человек не оставляет и не подделывает эти борозды. Виновник воспользовался правилом, например отвёл существо сигнальным фонарём, чтобы совершить человеческое преступление. Покажи, зачем ему понадобилось отвлечение. Скрытый настил добавит движок.",
    sign: "Крылатая тень следует за движущимся светом и оставляет борозды",
    trace: "Борозды у цепи повторяют дугу подвижного фонаря и обрываются у неподвижного огня. Значит, тень привлекло движение света.",
    approach: "Над неподвижными фонарями тихо. Здесь цепь скрипит даже в затишье, а свежее дерево под ней вспарывает ещё одна борозда.",
    lead: (number: string, other: string) => [
      "Смотритель северного ряда заметил, что борозды появляются только там, где свет качается над водой. Под неподвижным огнём дерево цело.",
      `В ведомости северного ряда у навесов № ${other} и № ${number} отмечены одинаковые фонари. У первого кронштейн закрепили наглухо, у второго фонарь висит на свободной цепи.`,
    ],
  },
  "borrowed-reflection": {
    anomaly: "чёрное стекло в библиотеке дублирует проходы, пока настоящий выход исчезает",
    constraint: "Канон: пока чёрное стекло ОТКРЫТО, отражение вытесняет настоящий выход. Перекрытие отражения ВОЗВРАЩАЕТ выход. Виновник мог снять чехол, чтобы выход исчез, или временно скрыть проход от свидетеля, но перекрытие стекла никогда не запирает выход. Покажи, как виновник воспользовался этим. Скрытый читальный зал добавит движок.",
    sign: "Настоящий проход возвращается, когда отражение в чёрном стекле перекрывают",
    trace: "Тёмное стекло стоит напротив двери. Как только отражение перекрыто, исчезнувший выход возвращается на то же место.",
    approach: "На пороге ты видишь, как отражение дверной ручки шевелится первым. Настоящая ручка остаётся неподвижной.",
    lead: (number: string, other: string) => [
      "Служительница восточного крыла заметила: проход пропадал, только когда открытое чёрное стекло отражало сам дверной проём. Отражение стеллажей ничего не меняло.",
      `По плану расстановки в восточном крыле чёрное стекло есть в залах № ${number} и № ${other}. На первом плане рама напротив выхода, на втором — напротив глухих стеллажей.`,
    ],
  },
} satisfies Record<ArkhamControlCase, { anomaly: string; constraint: string; sign: string; trace: string; approach: string; lead: (number: string, other: string) => string[] }>;

export function generatedEntity(seed: string): ArkhamControlCase | undefined {
  // Не каждое дело выводит героя на непосредственный контакт.
  return (["last-lantern", "borrowed-reflection"] as const)[hashStr(`horror:${seed}`) % 4];
}

export const entityPremise = (entity: ArkhamControlCase) => entities[entity];

export function horrorAddressEvidence(entity: ArkhamControlCase, seed: string) {
  const offset = hashStr(`address:${seed}`) % 21;
  const number = String(5 + offset);
  return { number, observations: entities[entity].lead(number, String(5 + (offset + 7) % 21)) };
}

/** Контакт использует готовую сцену сущности, а адрес и улики принадлежат новому делу. */
export function generatedHorrorSeed(draft: CaseSeed, entity: ArkhamControlCase, seed: string) {
  if (!Array.isArray(draft.locations) || draft.locations.length !== 8 || !Array.isArray(draft.clues)) return null;
  const { number, observations } = horrorAddressEvidence(entity, seed);
  const template = ARKHAM_CONTROL_CASES[entity].seed.locations[3]!;
  const location = { ...template, name: template.name.replace(/\d+$/, number) };
  return {
    location: `L${draft.locations.length}`, number, observations,
    seed: { ...draft, locations: [...draft.locations, location] },
  };
}

export function attachGeneratedHorror(w: Campaign, entity: ArkhamControlCase, site: { location: string; number: string; observations: string[] }) {
  const cs = w.case;
  const question = cs?.questions[2];
  if (!cs || question?.evidence?.length !== 2 || !w.locations.some((loc) => loc.id === site.location)) return false;
  const leads = question.evidence.map((id) => cs.clues.find((clue) => clue.id === id));
  const [first, second] = leads;
  if (!first || !second || first.at === second.at || leads.some((clue) => !clue || !cs.known.includes(clue.at))) return false;
  const entityInfo = entities[entity];
  const [area, number] = site.observations;
  first.title = "Наблюдение о следах аномалии";
  first.text = area!;
  second.title = "Сведения о двух возможных местах";
  second.text = number!;
  const clue = `c${cs.clues.length + 1}`;
  cs.clues.push({ id: clue, at: site.location, title: "Подтверждение на месте", text: entityInfo.trace, key: true, found: false });
  question.evidence = [...question.evidence, clue];
  question.text = "Какое правило аномалии подтверждается уликами и следами на месте?";
  cs.known = cs.known.filter((id) => id !== site.location);
  cs.horror = {
    stage: "approach", access: { location: site.location, found: false },
    generated: { entity, number: site.number, leads: [first.id, second.id], clue, deduction: true },
  };
  cs.par++;
  cs.limit++;
  return true;
}

export function horrorScene(w: Campaign) {
  const horror = w.case?.horror;
  const control = arkhamControlCase(horror?.control);
  const template = control ?? arkhamControlCase(horror?.generated?.entity);
  if (!horror || !template || !horror.access) return;
  const location = horror.access.location;
  return {
    template, location,
    approach: horror.generated?.deduction ? entities[horror.generated.entity as ArkhamControlCase]?.approach : undefined,
    address: { ...template.address, number: horror.generated?.number ?? template.address.number },
    leads: horror.generated?.leads ?? ["c1", "c2"],
    clue: horror.generated?.clue ?? "c3",
    backgrounds: control?.backgrounds ?? { [location]: template.backgrounds.L3! },
  };
}

/** Неполный адрес получает подсказку после проверки известных признаков. */
export function incompleteHorrorAddress(address: NonNullable<ReturnType<typeof horrorScene>>["address"], query: string): string | undefined {
  const tokens: string[] = query.toLowerCase().match(/[а-яё]+|[0-9]+/gu) ?? [];
  const numbers = tokens.filter((word) => /^\d+$/.test(word));
  const areas = tokens.filter((word) => /^(?:север|юж|юг|восточ|запад|централ)/u.test(word));
  if (numbers.some((word) => word !== address.number) || areas.some((word) => !address.area.test(word))) return;
  const hasPlace = tokens.some((word) => address.words.test(word));
  const hasArea = areas.length > 0;
  const hasNumber = numbers.length > 0;
  if (Number(hasPlace) + Number(hasArea) + Number(hasNumber) !== 2) return;
  return !hasArea ? "Уточни район или крыло по найденным записям."
    : !hasNumber ? "Сопоставь наблюдение со схемой и уточни номер."
    : "Уточни, какое место ты ищешь.";
}
