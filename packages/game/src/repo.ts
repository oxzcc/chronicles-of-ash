import { and, asc, desc, eq, sql } from "drizzle-orm";
import { campaigns, characters, turns, users, type Db } from "@ash/db";
import type { Campaign, CaseState, Character, TurnEffect } from "@ash/engine";
import { beatsText, isStructuredNarration, UNAVAILABLE_NARRATION, type Tier } from "@ash/llm";
import { DEFAULT_WORLD } from "@ash/worlds";
import { prepareControlAddress } from "./arkham-control";
import { HISTORY_WINDOW } from "./history";
import { GameError, type GameState, type TurnRecord } from "./types";

/** Временный игрок по cookie — до входа через почту и соцсети (фаза 4). */
export async function ensureUser(db: Db, id: string): Promise<{ id: string; tier: Tier }> {
  await db.insert(users).values({ id }).onConflictDoNothing();
  const [u] = await db.select({ id: users.id, tier: users.tier }).from(users).where(eq(users.id, id));
  if (!u) throw new GameError("Игрок не найден.", 404);
  return u;
}

export async function createCampaign(db: Db, userId: string, s: GameState): Promise<string> {
  return db.transaction(async (tx) => {
    const [ch] = await tx.insert(characters).values({ userId, name: s.character.name, sheet: s.character }).returning({ id: characters.id });
    const [cp] = await tx
      .insert(campaigns)
      .values({ userId, characterId: ch!.id, title: s.campaign.questTitle, state: s.campaign })
      .returning({ id: campaigns.id });
    return cp!.id;
  });
}

/** Состояние новой кампании до первого хода (фоны про запас записались в места). Ход уже сделан — не трогаем. */
export async function saveFreshState(db: Db, id: string, state: Campaign): Promise<void> {
  await db.update(campaigns).set({ state }).where(and(eq(campaigns.id, id), eq(campaigns.turnNo, 0)));
}

export interface LoadedCampaign {
  id: string;
  characterId: string;
  turnNo: number;
  state: GameState;
  /** Последние записи журнала, от старых к новым. */
  recent: TurnRow[];
}

export type TurnRow = Pick<TurnRecord, "kind" | "action" | "narration" | "beats" | "speaker" | "line" | "rolls" | "suggestions"> & {
  turnNo: number;
  combatEvents: TurnRecord["combatEvents"];
  sceneExhausted?: boolean;
  /** Что изменил ход — плашки для игрока. У ходов до плашек — пусто. */
  effects: TurnEffect[];
  createdAt: Date;
};

function toRow(t: typeof turns.$inferSelect): TurnRow {
  const resp = (t.response ?? {}) as { beats?: TurnRecord["beats"]; suggestions?: (string | TurnRecord["suggestions"][number])[]; combatEvents?: TurnRecord["combatEvents"]; sceneExhausted?: boolean };
  // Ходы до gm-2: текст без реплик, варианты строками.
  const originalBeats = resp.beats ?? (t.narration && t.kind !== "combat"
    ? [...t.narration.split(/\n\s*\n/).map((text) => ({ speaker: null, text })), ...(t.line ? [{ speaker: t.speaker ?? "Голос", text: t.line }] : [])]
    : []);
  const corrupted = originalBeats.some((beat) => isStructuredNarration(beat.text)) || isStructuredNarration(t.narration);
  const beats = corrupted ? originalBeats.filter((beat) => !isStructuredNarration(beat.text)) : originalBeats;
  if (corrupted && !beats.length) beats.push({ speaker: null, text: UNAVAILABLE_NARRATION });
  return {
    turnNo: t.turnNo, kind: t.kind as TurnRow["kind"], action: t.action, narration: corrupted ? beatsText(beats) : t.narration,
    sceneExhausted: resp.sceneExhausted,
    beats, speaker: t.speaker, line: t.line ?? "", rolls: t.rolls ?? [],
    suggestions: (resp.suggestions ?? []).map((x) => (typeof x === "string" ? { text: x } : x)), combatEvents: resp.combatEvents ?? [],
    effects: ((t.applied ?? null) as { effects?: TurnEffect[] } | null)?.effects ?? [], createdAt: t.createdAt,
  };
}

export async function loadCampaign(db: Db, userId: string, id: string, limit = HISTORY_WINDOW): Promise<LoadedCampaign> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new GameError("Кампания не найдена.", 404);
  const [row] = await db
    .select({ id: campaigns.id, characterId: campaigns.characterId, turnNo: campaigns.turnNo, state: campaigns.state, sheet: characters.sheet })
    .from(campaigns)
    .innerJoin(characters, eq(characters.id, campaigns.characterId))
    .where(and(eq(campaigns.id, id), eq(campaigns.userId, userId)));
  if (!row) throw new GameError("Кампания не найдена.", 404);
  const recent = (await db.select().from(turns).where(eq(turns.campaignId, id)).orderBy(desc(turns.turnNo)).limit(limit)).reverse().map(toRow);
  // Листы до миров: поля world нет — это фэнтези.
  const character: Character = { ...row.sheet, world: row.sheet.world || DEFAULT_WORLD };
  prepareControlAddress(row.state);
  return { id: row.id, characterId: row.characterId, turnNo: row.turnNo, state: { character, campaign: row.state }, recent };
}

export async function listCampaigns(db: Db, userId: string) {
  return db
    .select({
      id: campaigns.id, title: campaigns.title, turnNo: campaigns.turnNo, updatedAt: campaigns.updatedAt, hero: characters.name,
      world: sql<string>`coalesce(${characters.sheet}->>'world', ${DEFAULT_WORLD})`,
    })
    .from(campaigns)
    .innerJoin(characters, eq(characters.id, campaigns.characterId))
    .where(eq(campaigns.userId, userId))
    .orderBy(desc(campaigns.updatedAt));
}

export async function campaignTurns(db: Db, campaignId: string): Promise<TurnRow[]> {
  return (await db.select().from(turns).where(eq(turns.campaignId, campaignId)).orderBy(asc(turns.turnNo))).map(toRow);
}

export class ConflictError extends GameError {
  constructor() {
    super("Ход уже сделан в другой вкладке — обнови страницу.", 409);
  }
}

/** Записывает результат броска перед SSE, пока сам ход ещё ожидает рассказчика. */
export async function reserveCaseRoll(
  db: Db,
  campaign: Pick<LoadedCampaign, "id" | "turnNo">,
  previousCheck: string | null,
  result: NonNullable<CaseState["rolledCheck"]>,
): Promise<void> {
  const [saved] = await db.update(campaigns)
    .set({ state: sql`jsonb_set(${campaigns.state}, '{case,rolledCheck}', ${JSON.stringify(result)}::jsonb)` })
    .where(and(
      eq(campaigns.id, campaign.id),
      eq(campaigns.turnNo, campaign.turnNo),
      sql`coalesce(${campaigns.state} #>> '{case,pendingCheck,id}', '') = ${previousCheck ?? ""}`,
      sql`${campaigns.state} #>> '{case,rolledCheck,key}' is null`,
    ))
    .returning({ id: campaigns.id });
  if (!saved) throw new ConflictError();
}

/**
 * Сохраняет ход атомарно. Оптимистичная блокировка: если за время хода кто-то уже
 * сохранил другой ход (turn_no сдвинулся), ничего не пишем и бросаем ConflictError.
 */
export async function saveTurn(
  db: Db, c: { id: string; characterId: string; turnNo: number }, state: GameState, records: TurnRecord[],
  previousCheck?: string | null, expectedRoll?: string | null,
): Promise<number> {
  return db.transaction(async (tx) => {
    const next = c.turnNo + records.length;
    const updated = await tx
      .update(campaigns)
      .set({ state: state.campaign as Campaign, turnNo: next, title: state.campaign.questTitle })
      .where(and(
        eq(campaigns.id, c.id),
        eq(campaigns.turnNo, c.turnNo),
        previousCheck !== undefined ? sql`coalesce(${campaigns.state} #>> '{case,pendingCheck,id}', '') = ${previousCheck ?? ""}` : undefined,
        expectedRoll !== undefined ? sql`coalesce(${campaigns.state} #>> '{case,rolledCheck,key}', '') = ${expectedRoll ?? ""}` : undefined,
      ))
      .returning({ id: campaigns.id });
    if (!updated.length) throw new ConflictError();
    await tx.update(characters).set({ sheet: state.character as Character, name: state.character.name }).where(eq(characters.id, c.characterId));
    if (records.length)
      await tx.insert(turns).values(
        records.map((r, i) => ({
          campaignId: c.id,
          turnNo: c.turnNo + i + 1,
          kind: r.kind,
          action: r.action,
          narration: r.narration,
          speaker: r.speaker,
          line: r.line,
          response: { ...(r.response ?? {}), beats: r.beats, suggestions: r.suggestions, combatEvents: r.combatEvents, ...(r.raw ? { raw: r.raw } : {}) },
          applied: r.applied,
          rolls: r.rolls,
          model: r.model,
          promptVersion: r.promptVersion,
          inputTokens: r.usage.inputTokens,
          outputTokens: r.usage.outputTokens,
          cachedTokens: r.usage.cachedTokens,
          costUsd: r.usage.costUsd.toFixed(6),
          degraded: r.degraded,
        })),
      );
    return next;
  });
}

/** Сумма расходов кампании — для учёта стоимости. */
export async function campaignCost(db: Db, campaignId: string): Promise<number> {
  const [r] = await db.select({ s: sql<string>`coalesce(sum(${turns.costUsd}), 0)` }).from(turns).where(eq(turns.campaignId, campaignId));
  return Number(r?.s ?? 0);
}
