import { publicCampaign, secureRng, type CombatMove } from "@ash/engine";
import { arrivalView, ensureBackground, ensureEmotion, ensureNpc, GameError, loadCampaign, playTurn, prepareVisuals, publicSuggestions, reserveCaseRoll, saveTurn, sceneView, type TurnInput } from "@ash/game";
import { worldOf } from "@ash/worlds";
import { currentUser, errorResponse, getDb, getRouter, getWorldBible, sseStream, withCampaignLock } from "@/lib/server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MOVES: CombatMove[] = ["attack", "ability", "potion", "dodge", "flee"];

/** Вход от клиента проверяется здесь: клиенту не доверяем ничего, кроме намерения. */
function parseInput(body: any): TurnInput {
  switch (body?.kind) {
    case "start":
    case "rest":
    case "leave":
      return { kind: body.kind };
    case "useKit":
      if (!Number.isSafeInteger(body.turnNo)) throw new GameError("Обнови сцену.");
      return { kind: "useKit", turnNo: body.turnNo };
    case "action":
      return { kind: "action", text: String(body.text ?? "") };
    case "confirmCheck":
    case "cancelCheck":
      return { kind: body.kind, id: String(body.id ?? "").slice(0, 36) };
    case "travel":
      return { kind: "travel", to: String(body.to ?? "") };
    case "choice":
      if (!Number.isInteger(body.index) || body.index < 0 || body.index > 5) throw new GameError("Неизвестный вариант.");
      return { kind: "choice", index: body.index, turnNo: Number.isSafeInteger(body.turnNo) ? body.turnNo : undefined };
    case "combat":
      if (!MOVES.includes(body.move)) throw new GameError("Неизвестное действие в бою.");
      return { kind: "combat", move: body.move, target: Number.isInteger(body.target) ? body.target : undefined };
    case "lookup":
      return { kind: "lookup", query: String(body.query ?? "") };
    case "reconstruct":
      return { kind: "reconstruct", text: String(body.text ?? "") };
    case "present":
      return { kind: "present", clue: String(body.clue ?? "").slice(0, 8), text: typeof body.text === "string" ? body.text.slice(0, 300) : undefined };
    case "close": {
      const raw = body.answers && typeof body.answers === "object" ? body.answers : {};
      const answers = Object.fromEntries(Object.entries(raw).slice(0, 6).map(([k, v]) => [String(k).slice(0, 8), String(v ?? "")]));
      return { kind: "close", answers };
    }
    default:
      throw new GameError("Неизвестный тип хода.");
  }
}

/**
 * Ход по SSE: beats (реплики по мере генерации), roll (бросок), combat (раунд боя),
 * done (новое состояние и записи журнала) или error.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  let input: TurnInput;
  let userId: string;
  let tier: "free" | "paid";
  const { id } = await params;
  try {
    input = parseInput(await req.json());
    ({ id: userId, tier } = await currentUser());
  } catch (e) {
    return errorResponse(e);
  }
  return sseStream((send) =>
    withCampaignLock(id, async () => {
      const db = getDb();
      const c = await loadCampaign(db, userId, id);
      const world = worldOf(c.state.character);
      const previousCheck = c.state.campaign.case?.pendingCheck?.id ?? null;
      if ((input.kind === "choice" || input.kind === "useKit") && input.turnNo !== undefined && input.turnNo !== c.turnNo) {
        throw new GameError("Этот вариант уже неактуален. Обнови страницу.", 409);
      }
      const rollKey = input.kind === "choice" ? `choice:${input.index}`
        : input.kind === "confirmCheck" ? `confirm:${input.id}` : null;
      const reserved = c.state.campaign.case?.rolledCheck;
      let expectedRoll = reserved?.key ?? null;
      if (reserved && reserved.key !== rollKey) {
        throw new GameError("Заверши начатую проверку, чтобы продолжить расследование.", 409);
      }
      const requestId = crypto.randomUUID();
      let modelCall = 0;
      const out = await playTurn(
        {
          router: getRouter(), tier, worldBible: getWorldBible(world), rng: secureRng, signal: req.signal,
          onModelCall: (timing) => console.info("[turn:model]", JSON.stringify({
            requestId, campaignId: c.id, turnNo: c.turnNo + 1, inputKind: input.kind, call: ++modelCall, ...timing,
          })),
          emit: (event) => send(event.type, event),
          commitCaseRoll: world.id === "arkham" && rollKey ? async (roll) => {
            if (reserved) return reserved.roll;
            const result = roll();
            await reserveCaseRoll(db, c, previousCheck, { key: rollKey, roll: result });
            expectedRoll = rollKey;
            return result;
          } : undefined,
          // Портрет нового NPC начинает рисоваться, пока мастер ещё дописывает ход.
          onSpeaker: (s) => void ensureNpc(db, c.id, world, s, { people: c.state.campaign.case?.people }).catch((e) => console.error("[images] early npc", e)),
          // Лицо с эмоцией — тоже пока мастер пишет; для нового NPC (портрета ещё нет) — после хода.
          onEmotion: (name, emotion) => void ensureEmotion(db, c.id, world, name, emotion).catch((e) => console.error("[images] early emotion", e)),
          // Фон новой локации — в очередь до рассказа; клиент показывает его, как только он готов.
          onArrive: async () => {
            try {
              await ensureBackground(db, c.id, world, c.state.campaign, { retryFailed: true });
              send("arrive", await arrivalView(db, c.state.campaign));
            } catch (e) {
              console.error("[images] arrive", e);
            }
          },
        },
        c.state, c.recent, input,
      );
      // Картинки — в очередь до сохранения: фон локации записывается в состояние кампании.
      if (out.records.some((r) => r.kind !== "checkOffer")) {
        await prepareVisuals(db, c.id, out.state, out.records).catch((e) => console.error("[images] prepare", e));
      }
      if (out.state.campaign.case) delete out.state.campaign.case.rolledCheck;
      const turnNo = await saveTurn(db, c, out.state, out.records, previousCheck, expectedRoll);
      send("done", {
        // Клиенту — без разгадки, ответов и ненайденных улик.
        turnNo, character: out.state.character, campaign: publicCampaign(out.state.campaign),
        turns: out.records.flatMap((r, i) => r.kind === "checkOffer" ? [] : [{
          turnNo: c.turnNo + i + 1, kind: r.kind, action: r.action, narration: r.narration, beats: r.beats, speaker: r.speaker, line: r.line,
          sceneExhausted: r.response?.sceneExhausted, rolls: r.rolls, suggestions: publicSuggestions(r.suggestions, world.id === "arkham"), combatEvents: r.combatEvents, effects: r.applied?.effects ?? [],
        }]),
        costUsd: out.records.reduce((s, r) => s + r.usage.costUsd, 0),
        scene: await sceneView(db, c.id, c.characterId, out.state.campaign),
      });
    }),
  );
}
