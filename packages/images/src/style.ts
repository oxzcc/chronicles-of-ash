import type { TimeOfDay, World } from "@ash/worlds";
import type { ImageProvider } from "./provider";

export type { TimeOfDay } from "@ash/worlds";

/**
 * Промпты картинок. Стиль, эпоха и словарь (расы, классы, места) — из мира (world.art),
 * здесь — только кадр, общий для всех миров. FLUX лучше понимает английский,
 * поэтому промпты картинок — на английском, а тексты игроку — на русском.
 */

/**
 * Портреты рисуются на светлом ровном фоне и с ярким светом на лице:
 * так фон чисто вырезается, а персонаж потом читается на тёмной сцене.
 * Один кадр для всех: по пояс, голова в верхней трети и не касается края — тогда портреты одного масштаба и не обрезаны.
 * Позу и поворот («looking over her shoulder») даёт описание персонажа, как в подписях датасета LoRA:
 * без «centered» и пустоты над головой герои не стоят навытяжку, как в каталоге.
 * Свет — тёплый и сбоку: лицо читается на тёмной сцене, но без глянца фронтального света.
 */
const PORTRAIT_LIGHT =
  "waist-up portrait of a single character, head in the upper third not touching the top edge, shoulders and elbows fully inside the frame, cut at the waist, warm directional side light on the face, matte shading, plain flat light grey studio background";

/**
 * Начало промпта фона: стиль мира. С LoRA — триггер из датасета и короткий префикс (эпоха и запреты),
 * технику и палитру держит сама LoRA; без LoRA — полный stylePrefix. У портретов с LoRA префикса нет.
 */
export const stylePart = (world: World, lora = false) =>
  lora && world.art.lora ? `${world.art.lora.trigger}, ${world.art.lora.stylePrefix}` : world.art.stylePrefix;

/**
 * Портрет с LoRA — строго по образцу подписей датасета: «<триггер>, waist-up portrait of <кто это,
 * телосложение, внешность, одежда, поза, выражение>, plain light grey background». Любые лишние слова
 * (техника, свет, кадр) разбавляют триггер: на подписях из датасета LoRA повторяет оригиналы почти один в один,
 * а с прежним префиксом рисовала сдержанно и «по каталогу» (data/lora/captest). Кадр — 2:3, как в датасете.
 */
// «waist-up» — как 23 из 38 портретов датасета: с «three-quarter» масштаб скакал от крупного плана до фигуры по бёдра.
export const LORA_PORTRAIT_FRAME = "waist-up portrait of";
export const LORA_PORTRAIT_BACKGROUND = "plain light grey background";

const DIALOGUE_POSE = "nearly frontal torso, head turned only slightly toward image right, looking toward an unseen conversation partner on image right at eye level, both eyes and brows visible, level chin";

export function portraitPrompt(world: World, description: string, lora = false, options?: { dedicated?: boolean; dialogue?: boolean }) {
  const dedicatedTrigger = options?.dedicated ? world.art.lora?.portraitTrigger : undefined;
  const trigger = dedicatedTrigger ?? world.art.lora?.trigger;
  if (lora && trigger) {
    const pose = dedicatedTrigger && options?.dialogue ? `, ${DIALOGUE_POSE}` : "";
    return `${trigger}, ${LORA_PORTRAIT_FRAME} ${description}${pose}, ${LORA_PORTRAIT_BACKGROUND}`;
  }
  return `${stylePart(world, lora)}, ${PORTRAIT_LIGHT}, ${description}`;
}

export const backgroundPrompt = (world: World, description: string, time: TimeOfDay, lora = false) =>
  `${stylePart(world, lora)}, ${world.art.backgroundLight}, ${description}, ${world.art.timeEn[time]}`;

/** LoRA, которую провайдер даст этому миру, — только если у мира есть триггер. */
export const worldLora = (world: World, provider: Pick<ImageProvider, "loraFor">) =>
  world.art.lora ? provider.loraFor?.(world.id) : undefined;

export const worldPortraitLora = (world: World, provider: Pick<ImageProvider, "portraitLoraFor">) =>
  world.art.lora?.portraitTrigger ? provider.portraitLoraFor?.(world.id) : undefined;

export const isDedicatedPortrait = (world: World, prompt: string) => {
  const trigger = world.art.lora?.portraitTrigger;
  return !!trigger && prompt.startsWith(`${trigger}, ${LORA_PORTRAIT_FRAME} `);
};

/** Раса с учётом пола — словами мира. */
export const raceEn = (world: World, race: string, gender: "m" | "f") => world.art.raceEn(race, gender);

/** Места, которые рисуются изнутри. */
export const isInterior = (world: World, type: string) => world.art.interiorTypes.includes(type);

/**
 * Промпт правки портрета. В Аркхэме внешность берётся из изображения, а текст задаёт мимику.
 */
export const editPrompt = (world: World, look: string, change: string, dedicated = false) => {
  if (world.id === "arkham") {
    return [
      (dedicated ? world.art.lora?.portraitTrigger : undefined) ?? world.art.lora?.trigger,
      `Edit the supplied reference portrait. Apply only this change: ${change.trim().replace(/[.!?]+$/, "")}.`,
      "Use the supplied image as the visual source for the person's identity, age and facial proportions. Keep the original head angle, pose, crop and background.",
      "Match the reference complexion, skin texture, colours, lighting and brushwork. Outside the requested edit, keep all visible details as shown, including their position, shape, colour and contrast. Leave areas with no detail as they appear in the reference.",
    ].filter(Boolean).join("\n\n");
  }
  const portraitTrigger = dedicated && world.art.lora?.portraitTrigger;
  if (portraitTrigger) {
    return `${portraitTrigger}, Edit the supplied portrait. Change only the expression to ${change}. Preserve the same identity${look ? ` (${look})` : ""}, hair, visible accessories, head angle, gaze, lighting and framing.`;
  }
  const referenceLook = look.trim();
  return [
    world.art.lora?.trigger,
    `Edit the supplied reference portrait. Apply only this change: ${change.trim().replace(/[.!?]+$/, "")}.`,
    `Preserve the person's identity, age and recognizable facial features.${referenceLook ? ` Reference appearance: ${referenceLook.replace(/[.!?]+$/, "")}.` : ""}`,
    "Keep the original hairstyle, clothing, visible accessories and their placement, body pose, head angle, gaze, framing and background wherever the requested edit does not affect them.",
    "Match the reference skin tone, hair and clothing colors, highlights, shadows, white balance and painted texture outside the requested change.",
  ].filter(Boolean).join("\n\n");
};

/** Облик из промпта готового портрета: без триггера, кадра и фона — для промпта правки. */
export function lookFromPrompt(world: World, prompt: string): string {
  let s = prompt.trim();
  for (const trigger of [world.art.lora?.portraitTrigger, world.art.lora?.trigger]) {
    if (trigger && s.startsWith(`${trigger}, `)) s = s.slice(trigger.length + 2);
  }
  if (s.startsWith(`${LORA_PORTRAIT_FRAME} `)) s = s.slice(LORA_PORTRAIT_FRAME.length + 1);
  s = s.replace(new RegExp(`,\\s*${LORA_PORTRAIT_BACKGROUND}\\s*$`), "");
  if (s.endsWith(`, ${DIALOGUE_POSE}`)) s = s.slice(0, -DIALOGUE_POSE.length - 2);
  // Без LoRA впереди стоят техника и свет мира — они длинные и не про человека.
  for (const head of [world.art.stylePrefix, PORTRAIT_LIGHT]) if (s.startsWith(head)) s = s.slice(head.length).replace(/^,\s*/, "");
  return s.slice(0, 600);
}
