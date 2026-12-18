import { skillCheck, type CheckResult, type Edge, type Rng } from "@ash/engine";
import type { World } from "@ash/worlds";
import { narratorSystemPrompt, narratorUserPrompt, promptVersion, rollCheckTool, ROLL_CHECK, type SceneContext } from "./prompts/gm";
import { completedBeats, gmResponseSchema, parseGmResponse, partialBeats, partialSpeaker, type Beat, type GmResponse, type Speaker } from "./schema";
import { addUsage, emptyUsage, type ChatMessage, type CompletionRequest, type CompletionResult, type LlmProvider, type Usage } from "./types";

export const MAX_CHECKS_PER_TURN = 2;

export interface ModelCallTiming {
  provider: string;
  model: string;
  reason: "initial" | "after_check" | "retry_invalid_response" | "utility";
  outcome: "ok" | "check_requested" | "invalid_response" | "error";
  durationMs: number;
  firstTextMs: number | null;
  finishReason?: string;
  reasoningEffortOverride?: CompletionRequest["reasoningEffort"];
  responseError?: string;
  usage?: Usage;
}

export async function timedCompletion(
  provider: LlmProvider,
  request: CompletionRequest,
  reason: ModelCallTiming["reason"],
  report?: (timing: ModelCallTiming) => void,
  classify?: (result: CompletionResult) => Pick<ModelCallTiming, "outcome" | "responseError">,
): Promise<CompletionResult> {
  if (!report) return provider.complete(request);
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  let firstTextMs: number | null = null;
  const base = { provider: provider.name, model: request.model, reason, reasoningEffortOverride: request.reasoningEffort };
  let result: CompletionResult;
  try {
    result = await provider.complete({
      ...request,
      onText: (delta, full) => {
        if (delta) firstTextMs ??= elapsed();
        request.onText?.(delta, full);
      },
    });
  } catch (error) {
    report({ ...base, outcome: "error", durationMs: elapsed(), firstTextMs });
    throw error;
  }
  const durationMs = elapsed();
  report({
    ...base, ...(classify?.(result) ?? { outcome: "ok" }),
    model: result.model, durationMs, firstTextMs, finishReason: result.finishReason, usage: result.usage,
  });
  return result;
}

export interface NarratorTurnOptions {
  provider: LlmProvider;
  model: string;
  world: World;
  worldBible: string;
  scene: SceneContext;
  rng: Rng;
  signal?: AbortSignal;
  onModelCall?: (timing: ModelCallTiming) => void;
  initialReasoningEffort?: CompletionRequest["reasoningEffort"];
  /** Реплики по мере генерации (последняя может быть недописана). */
  onBeats?: (beats: Beat[]) => void;
  /** Карточка NPC дописана — можно ставить портрет в очередь, не дожидаясь конца хода. */
  onSpeaker?: (speaker: Speaker) => void;
  /** false — модели не даётся roll_check (например, проверка уже брошена игрой). */
  allowChecks?: boolean;
  /** Причина отклонения ответа до выдачи текста и применения результата. */
  validateResponse?: (response: GmResponse) => string | undefined;
  /** В Аркхэме инструмент предлагает бросок. null — предложение принято, строка — причина отказа. */
  offerCheck?: (args: Record<string, unknown>) => string | null;
  /** Бросок сделан — клиент показывает анимацию до продолжения текста. */
  onRoll?: (roll: CheckResult) => void | Promise<void>;
}

export interface NarratorTurnResult {
  response: GmResponse;
  offeredCheck?: true;
  rolls: CheckResult[];
  usage: Usage;
  model: string;
  promptVersion: string;
  /** Сколько запросов к модели ушло (проверки и повтор увеличивают). */
  requests: number;
  /** JSON так и не разобрался — использовано повествование из сырого текста. */
  degraded: boolean;
  rawText: string;
}

function parseArgs(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/**
 * Один ход рассказчика: модель может вызвать roll_check (бросает сервер), затем
 * возвращает JSON. Если JSON не разобрался — один повтор с напоминанием о формате.
 */
export async function runNarratorTurn(o: NarratorTurnOptions): Promise<NarratorTurnResult> {
  const messages: ChatMessage[] = [
    { role: "system", content: narratorSystemPrompt(o.world, o.worldBible), cache: true },
    { role: "user", content: narratorUserPrompt(o.world, o.scene) },
  ];
  const rules = o.world.rules;
  const tool = rollCheckTool(rules);
  const canAsk = o.allowChecks !== false && (o.world.id !== "arkham" || !!o.offerCheck);
  const rolls: CheckResult[] = [];
  let usage = emptyUsage();
  let requests = 0;
  let model = o.model;
  let retried = false;
  let offered = false;
  let shown = "";
  let speakerSent = false;
  const onText = (_d: string, full: string) => {
    if (o.onSpeaker && !speakerSent) {
      const s = partialSpeaker(full, rules);
      if (s !== undefined) {
        speakerSent = true;
        if (s) o.onSpeaker(s);
      }
    }
    const beats = o.world.id === "arkham" ? completedBeats(full) : partialBeats(full);
    const key = JSON.stringify(beats);
    if (beats.length && key !== shown) {
      shown = key;
      o.onBeats?.(beats);
    }
  };

  let reason: ModelCallTiming["reason"] = "initial";
  let retryAfterLimit = false;
  for (let step = 0; step < MAX_CHECKS_PER_TURN + 2; step++) {
    const allowTools = canAsk && !offered && rolls.length < MAX_CHECKS_PER_TURN;
    let parsedResponse: ReturnType<typeof parseGmResponse> | undefined;
    const parse = (text: string) => {
      const parsed = parseGmResponse(text, rules);
      const error = o.validateResponse?.(parsed.ok ? parsed.value : parsed.fallback);
      return error ? { ok: false as const, error, fallback: gmResponseSchema(rules).parse({}) } : parsed;
    };
    const reasoningEffort = reason === "initial" ? o.initialReasoningEffort
      : reason === "retry_invalid_response" && retryAfterLimit ? "none" : undefined;
    const res = await timedCompletion(o.provider, {
      model: o.model,
      messages,
      tools: allowTools ? [tool] : undefined,
      // Скрытые рассуждения считаются в выход: на тяжёлых сценах (ужас в подвале) 2000 не хватало и JSON обрывался.
      maxTokens: 3500,
      reasoningEffort,
      signal: o.signal,
      onText: (o.offerCheck && allowTools) || (o.world.id === "arkham" && retried) ? undefined : onText,
    }, reason, o.onModelCall, (result) => {
      if (allowTools && result.toolCalls.some((call) => call.name === ROLL_CHECK)) return { outcome: "check_requested" };
      const parsed = parsedResponse = parse(result.text);
      return parsed.ok ? { outcome: "ok" } : { outcome: "invalid_response", responseError: parsed.error };
    });
    requests++;
    usage = addUsage(usage, res.usage);
    model = res.model;

    const calls = allowTools ? res.toolCalls.filter((c) => c.name === ROLL_CHECK) : [];
    if (calls.length) {
      messages.push({ role: "assistant", content: res.text, toolCalls: calls });
      for (const call of calls) {
        if (o.offerCheck) {
          const reason = offered ? "Опиши исход без дополнительного броска." : o.offerCheck(parseArgs(call.arguments));
          offered = true;
          if (reason === null) return { response: gmResponseSchema(rules).parse({}), offeredCheck: true, rolls, usage, model, promptVersion: promptVersion(o.world), requests, degraded: false, rawText: "" };
          messages.push({ role: "tool", toolCallId: call.id, content: reason });
          continue;
        }
        if (rolls.length >= MAX_CHECKS_PER_TURN) {
          messages.push({ role: "tool", toolCallId: call.id, content: "Лимит проверок за ход исчерпан. Опиши исход без броска." });
          continue;
        }
        const a = parseArgs(call.arguments);
        const edge = (["advantage", "disadvantage"].includes(String(a.edge)) ? a.edge : "none") as Edge;
        const roll = skillCheck(rules, o.scene.character, { skill: String(a.skill ?? "Внимательность"), dc: Number(a.dc), reason: String(a.reason ?? ""), edge }, o.rng);
        rolls.push(roll);
        await o.onRoll?.(roll);
        messages.push({ role: "tool", toolCallId: call.id, content: roll.summary });
      }
      reason = "after_check";
      continue;
    }

    const parsed = parsedResponse ?? parse(res.text);
    if (parsed.ok) {
      return { response: parsed.value, rolls, usage, model, promptVersion: promptVersion(o.world), requests, degraded: false, rawText: res.text };
    }
    if (!retried) {
      retried = true;
      reason = "retry_invalid_response";
      retryAfterLimit = res.finishReason === "length";
      messages.push({ role: "assistant", content: res.text });
      messages.push({
        role: "user",
        content: `Ответ не принят (${parsed.error}). Повтори тот же ход строго одним JSON-объектом по схеме из правил, без текста вокруг, только по-русски.`,
      });
      continue;
    }
    return { response: parsed.fallback, rolls, usage, model, promptVersion: promptVersion(o.world), requests, degraded: true, rawText: res.text };
  }
  throw new Error("Narrator turn exceeded step limit");
}
