import { hashStr, type Campaign, type CaseSeed } from "@ash/engine";
import { ARKHAM_CONTROL_CASES, arkhamControlCase, type ArkhamControlCase } from "./arkham-control";

const entities = {
  "last-lantern": {
    anomaly: "в портовом районе нечто преследует только движущийся свет, оставляя одинаковые борозды",
    constraint: "Канон: крылатое существо преследует движущийся свет и оставляет борозды; человек не оставляет и не подделывает эти борозды. Виновник воспользовался правилом, например отвёл существо сигнальным фонарём, чтобы совершить человеческое преступление. Покажи, зачем ему понадобилось отвлечение. Скрытый настил добавит движок.",
    sign: "Крылатая тень следует за движущимся светом и оставляет борозды",
    trace: "У цепи фонаря борозды следуют за дугой его качания и обрываются перед неподвижным железным навесом.",
    lead: (number: string) => ["В записи отмечен северный ряд настилов.", `В журнале сигналов сохранился номер навеса над этим настилом: ${number}.`],
  },
  "borrowed-reflection": {
    anomaly: "чёрное стекло в библиотеке дублирует проходы, пока настоящий выход исчезает",
    constraint: "Канон: пока чёрное стекло ОТКРЫТО, отражение вытесняет настоящий выход. Перекрытие отражения ВОЗВРАЩАЕТ выход. Виновник мог снять чехол, чтобы выход исчез, или временно скрыть проход от свидетеля, но перекрытие стекла никогда не запирает выход. Покажи, как виновник воспользовался этим. Скрытый читальный зал добавит движок.",
    sign: "Настоящий проход возвращается, когда отражение в чёрном стекле перекрывают",
    trace: "На карточке из задника рамы отмечено, что настоящий проход возвращается сразу после того, как стекло перестаёт отражать зал.",
    lead: (number: string) => ["У записи об этом проходе стоит штамп восточного крыла библиотеки.", `На обороте выкройки чехла для рамы отмечен читальный зал № ${number}.`],
  },
} satisfies Record<ArkhamControlCase, { anomaly: string; constraint: string; sign: string; trace: string; lead: (number: string) => string[] }>;

export function generatedEntity(seed: string): ArkhamControlCase | undefined {
  // Не каждое дело выводит героя на непосредственный контакт.
  return (["last-lantern", "borrowed-reflection"] as const)[hashStr(`horror:${seed}`) % 4];
}

export const entityPremise = (entity: ArkhamControlCase) => entities[entity];

/** Контакт использует готовую сцену сущности, а адрес и улики принадлежат новому делу. */
export function generatedHorrorSeed(draft: CaseSeed, entity: ArkhamControlCase, seed: string) {
  if (!Array.isArray(draft.locations) || draft.locations.length !== 8 || !Array.isArray(draft.clues)) return null;
  const number = String(5 + hashStr(`address:${seed}`) % 21);
  const template = ARKHAM_CONTROL_CASES[entity].seed.locations[3]!;
  const location = { ...template, name: template.name.replace(/\d+$/, number) };
  return {
    location: `L${draft.locations.length}`, number,
    seed: { ...draft, locations: [...draft.locations, location] },
  };
}

export function attachGeneratedHorror(w: Campaign, entity: ArkhamControlCase, site: { location: string; number: string }) {
  const cs = w.case;
  const question = cs?.questions[2];
  if (!cs || question?.evidence?.length !== 2 || !w.locations.some((loc) => loc.id === site.location)) return false;
  const leads = question.evidence.map((id) => cs.clues.find((clue) => clue.id === id));
  const [first, second] = leads;
  if (!first || !second || first.at === second.at || leads.some((clue) => !clue || !cs.known.includes(clue.at))) return false;
  const entityInfo = entities[entity];
  const [area, number] = entityInfo.lead(site.number);
  first.text += ` ${area}`;
  second.text += ` ${number}`;
  const clue = `c${cs.clues.length + 1}`;
  cs.clues.push({ id: clue, at: site.location, title: "Подтверждение на месте", text: entityInfo.trace, key: true, found: false });
  question.evidence = [...question.evidence, clue];
  question.text = "Какое правило аномалии подтверждается уликами и следами на месте?";
  cs.known = cs.known.filter((id) => id !== site.location);
  cs.horror = {
    stage: "approach", access: { location: site.location, found: false },
    generated: { entity, number: site.number, leads: [first.id, second.id], clue },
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
    address: { ...template.address, number: horror.generated?.number ?? template.address.number },
    leads: horror.generated?.leads ?? ["c1", "c2"],
    clue: horror.generated?.clue ?? "c3",
    backgrounds: control?.backgrounds ?? { [location]: template.backgrounds.L3! },
  };
}
