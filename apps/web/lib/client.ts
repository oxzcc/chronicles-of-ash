"use client";

import type { Character, CheckResult, CombatEvent, CombatOutcome, CombatState, LocationType, PublicCampaign, TurnEffect } from "@ash/engine";
import type { Beat, Suggestion } from "@ash/llm";
import type { SceneView } from "@ash/game";

export type { SceneView };

export type { Beat, Suggestion };

export interface TurnView {
  turnNo: number;
  kind: string;
  action: string;
  narration: string;
  beats: Beat[];
  speaker: string | null;
  line: string;
  rolls: CheckResult[];
  suggestions: Suggestion[];
  sceneExhausted?: boolean;
  combatEvents: CombatEvent[];
  /** Что изменил ход: улики, адреса, рассудок, деньги, предметы — плашки в сцене и в истории. */
  effects: TurnEffect[];
}

export type { TurnEffect };

export interface CampaignView {
  id: string;
  turnNo: number;
  character: Character;
  /** Кампания без секретов дела — см. publicCampaign. */
  campaign: PublicCampaign;
  turns: TurnView[];
  costUsd: number;
  scene: SceneView;
}

export type TurnStreamEvent =
  | { type: "beats"; beats: Beat[] }
  /** Герой вошёл в локацию (ещё до рассказа): фон уже в очереди или готов. */
  | { type: "arrive"; location: string; name: string; locType: LocationType; imageId: string | null; image: SceneView["locations"][string] | null }
  | { type: "roll"; roll: CheckResult }
  | { type: "combat"; events: CombatEvent[]; combat: CombatState | null; outcome: CombatOutcome }
  | { type: "done"; turnNo: number; character: Character; campaign: PublicCampaign; turns: TurnView[]; costUsd: number; scene: SceneView }
  | { type: "error"; message: string };

export async function api<T>(url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, body === undefined ? { signal } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Ошибка ${res.status}`);
  return data as T;
}

/** Полоса загрузки при создании кампании — см. genProgress в @ash/game. */
export type CreateStreamEvent =
  | { type: "progress"; value: number; phase: "thinking" | "writing" | "retry"; label: string; etaSec: number | null }
  | { type: "done"; id: string; usedFallback: boolean; costUsd: number }
  | { type: "error"; message: string };

/** POST с ответом по SSE: каждое событие отдаётся в onEvent по мере прихода. */
export async function streamTurn(url: string, body: unknown, onEvent: (e: TurnStreamEvent) => void): Promise<void> {
  let terminal = false;
  await streamSse<TurnStreamEvent>(url, body, (event) => {
    if (event.type === "done" || event.type === "error") terminal = true;
    onEvent(event);
  }, AbortSignal.timeout(125_000));
  if (!terminal) throw new Error("Связь прервалась до завершения хода. Можно повторить действие.");
}

export async function streamSse<E extends { type: string }>(url: string, body: unknown, onEvent: (e: E) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream" }, body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    onEvent({ type: "error", message: data.error ?? `Ошибка ${res.status}` } as unknown as E);
    return;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const type = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (!type || !data) continue;
      let event: E;
      try {
        event = { ...JSON.parse(data), type } as E;
      } catch { continue; }
      onEvent(event);
    }
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
