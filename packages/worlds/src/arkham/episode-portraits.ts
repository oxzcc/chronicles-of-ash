/** Нейтральные портреты для второстепенных персонажей Аркхэма. */
export const ARKHAM_EPISODE_PORTRAITS = {
  "night-nurse": { gender: "f", look: "молодая медсестра с рыжей косой в синей форме и белом переднике" },
  "hospital-orderly": { gender: "m", look: "молодой темнокожий санитар с короткими кудрями в светлой рубашке и переднике" },
  dockworker: { gender: "m", look: "крепкий бородатый грузчик в кепке и тёмном бушлате" },
  "ferry-deckhand": { gender: "f", look: "молодая работница парома в тёмной вязаной шапке и рабочей куртке" },
  "patrol-officer": { gender: "m", look: "темнокожий патрульный с короткой стрижкой в тёмно-синей форме" },
  "precinct-clerk": { gender: "f", look: "молодая делопроизводительница с каштановым каре в коричневом жакете" },
  "manuscript-librarian": { gender: "m", look: "пожилой хранитель рукописей с седой бородой в коричневом костюме" },
  "map-archivist": { gender: "f", look: "темноволосая архивистка в тёмно-зелёном жакете" },
  "city-desk-reporter": { gender: "m", look: "темнокожий репортёр в синем жилете и светлой рубашке" },
  waitress: { gender: "f", look: "молодая официантка со светлыми локонами в красном платье и переднике" },
  "hotel-clerk": { gender: "m", look: "молодой темнокожий гостиничный служащий в тёмном жилете и галстуке" },
  landlady: { gender: "f", look: "пожилая хозяйка пансиона с седым пучком в коричневом платье и переднике" },
  "laboratory-aide": { gender: "f", look: "темноволосая лаборантка в светлом халате поверх синей рубашки" },
  mechanic: { gender: "f", look: "молодая механик с короткими тёмными волосами в рабочем комбинезоне" },
  grocer: { gender: "f", look: "бакалейщица с тёмными кудрями, косынкой и зелёным передником" },
} as const;

export type ArkhamEpisodePortrait = keyof typeof ARKHAM_EPISODE_PORTRAITS;

export function isArkhamEpisodePortrait(id: string): id is ArkhamEpisodePortrait {
  return Object.hasOwn(ARKHAM_EPISODE_PORTRAITS, id);
}
