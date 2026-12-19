"use client";

import { CaseRoll } from "@/components/arkham-check";
import Link from "next/link";
import { use, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { CASE_HUB_ID, emotionAt, heroMood, locationById, locationTypeName, matchName, type CheckResult, type CombatEvent, type CombatState, type LocationType } from "@ash/engine";
import { worldOf } from "@ash/worlds";
import type { TurnInput as Input } from "@ash/game";
import { api, sleep, streamTurn, type Beat, type CampaignView, type SceneView, type Suggestion, type TurnEffect, type TurnStreamEvent, type TurnView } from "@/lib/client";
import { CheckDialog, CombatPanel, Dice, diceFromCheck, diceFromCombat, Entry, Quest, Sheet, Suggestions, WorldMap, type DiceView } from "@/components/game";
import { ArkhamTextFrame, BeatText, beatsOf, Bust, Drawer, heroBeat, Icon, Pips, playerKinds, TextFrame, type Mark, type Shown } from "@/components/vn";
import { CaseFinale, CloseCase, CloseCaseConfirm, Directory, Newspaper, People, StreetHub } from "@/components/case";
import { ArkhamDossier, type DossierTab } from "@/components/arkham-dossier";
import { OfficeLight } from "@/components/novel-art";
import { Profile, SceneTools } from "@/components/novel";

interface Live {
  label: string;
  kind: Input["kind"];
  beats: Beat[];
  waiting: string;
  rolls: CheckResult[];
  combatEvents: CombatEvent[];
  done?: boolean;
}

type Panel = null | "history" | "quest" | "map" | "hero" | "paper" | "directory";
type Closing = null | "confirm" | "answers" | "resolution";

/**
 * Вход в локацию: заставка с названием, затем реплики.
 * В фэнтези отдельная пауза между рассказчиком и появлением NPC.
 */
interface Enter {
  to: string;
  name: string;
  type: LocationType;
  phase: "title" | "story" | "open";
  /** Фон, который рисуется для этой локации, пока ход не сохранён. */
  imageId: string | null;
}

const ARRIVAL_MS = 2600;
const NPC_DELAY_MS = 4000;
/** Сколько держится кадр с действием героя, прежде чем сам уступит ответу мира. */
const HERO_LINE_MS = 1200;
const twoDigits = (n: number) => String(n).padStart(2, "0");

function mergeScene(before: SceneView, next: SceneView): SceneView {
  const locations = { ...before.locations };
  for (const [id, image] of Object.entries(next.locations)) {
    const previous = locations[id];
    if (previous?.status === "ready" && previous.url && image.imageId === previous.imageId && !image.url) continue;
    locations[id] = image;
  }
  return { ...next, locations };
}

/** Портрет NPC по имени: точно или по похожему имени («Эзра» = «Эзра Кроу») — так же, как сервер. */
function npcView(scene: SceneView | undefined, name: string | null | undefined) {
  if (!scene || !name) return undefined;
  const all = Object.values(scene.npcs);
  const i = matchName(name, all.map((n) => n.name));
  return i >= 0 ? all[i] : undefined;
}

/** Портрет с устойчивой эмоцией: наследует её между репликами и ходами, но не между сценами и NPC. */
function StageBust({ name, sceneLocation, beats, index, stage, dim = false }: {
  name: string;
  sceneLocation: string;
  beats: Shown[];
  index: number;
  stage: SceneView["npcs"][string] | undefined;
  dim?: boolean;
}) {
  const carry = useRef<{ key: string; emotion?: string }>({ key: "" });
  const key = `${sceneLocation}|${name}`;
  const initial = carry.current.key === key ? carry.current.emotion : undefined;
  const emotion = emotionAt(beats, index, name, initial);
  useEffect(() => {
    carry.current = { key, ...(emotion ? { emotion } : {}) };
  }, [key, emotion]);
  const over = emotion ? stage?.emotions?.[emotion] : undefined;
  return <Bust url={stage?.url} over={over} name={name} side="left" dim={dim} failed={!stage || stage.status === "failed" || stage.status === "none"} />;
}

/** Противник на сцене: выбранная цель, если жива, иначе первый живой. */
const foeOf = (cb: CombatState) => cb.enemies.find((e) => e.id === cb.target && e.hp > 0) ?? cb.enemies.find((e) => e.hp > 0) ?? cb.enemies[0];

const isArrival = (kind: string) => kind === "start" || kind === "travel" || kind === "leave";

function lastVisitedSpeaker(turns: TurnView[], beforeTurn?: number): string | null {
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index]!;
    if (beforeTurn !== undefined && turn.turnNo >= beforeTurn) continue;
    const speaker = turn.beats.findLast((line) => line.speaker)?.speaker;
    if (speaker) return speaker;
    if (isArrival(turn.kind)) break;
  }
  return null;
}

export default function Play({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [view, setView] = useState<CampaignView | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  /** Ходы последнего действия игрока — их реплики листаются в окне. */
  const [batch, setBatch] = useState<TurnView[]>([]);
  const [readThrough, setReadThrough] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [dice, setDice] = useState<DiceView | null>(null);
  const [resolved, setResolved] = useState<CheckResult | null>(null);
  const finishCheck = useRef<() => void>(() => {});
  const sending = useRef(false);
  const [retryCheck, setRetryCheck] = useState(0);
  const pendingCheck = view?.campaign.case?.pendingCheck;
  const [asking, setAsking] = useState<{ index: number; s: Suggestion & { check: { skill: string; dc: number } } } | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [checks, setChecks] = useState<Record<string,boolean>>({});
  const [dossierTab, setDossierTab] = useState<DossierTab>("clues");
  const [selectedClue, setSelectedClue] = useState("");
  const sceneRef = useRef<HTMLDivElement>(null);
  // JournalScreen uses one coordinate space, including the dialogs rendered in portals.
  useEffect(() => {
    const fit = () => document.documentElement.style.setProperty("--novel-scale", String(Math.min(innerWidth / 1920, innerHeight / 1088)));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  /** Куда навести панель: id улики в досье или места в справочнике (клик по подсвеченной находке). */
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (!panel) setFocus(null);
  }, [panel]);
  const [enter, setEnter] = useState<Enter | null>(null);
  const [closing, setClosing] = useState<Closing>(null);
  const [closeAnswers, setCloseAnswers] = useState<Record<string, string>>({});
  const [preparingClose, setPreparingClose] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [failedBackgrounds, setFailedBackgrounds] = useState<ReadonlySet<string>>(() => new Set());
  const warmedImages = useRef(new Map<string, HTMLImageElement>());
  const busy = live !== null || preparingClose;
  const started = useRef(false);
  const [tools, setTools] = useState(false);
  useEffect(() => {
    document.documentElement.classList.toggle("still", localStorage.getItem("arkham-motion") === "off");
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (panel === "hero" || panel === "quest") return;
      else if (tools) setTools(false);
      else if (!panel && !busy && (closing === "confirm" || closing === "answers")) setClosing(null);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [closing, tools, panel, busy]);
  const diceQueue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    api<CampaignView>(`/api/campaigns/${id}`)
      .then((v) => {
        setView(v);
        const last = v.turns.at(-1);
        const shown = v.campaign.case?.result ? ([...v.turns].reverse().find((t) => t.kind === "close") ?? last) : last;
        if (shown) {
          setBatch([shown]);
          setCursor(Math.max(0, beatsOf(shown, v.campaign.case ? undefined : v.character.name, worldOf(v.character).features.combat !== false).length - 1));
          // Закрытое дело всегда открывается на финальном экране, а не на старом диалоге.
          if (v.campaign.case?.result) setClosing("resolution");
        }
      })
      .catch((e) => setError(e.message));
  }, [id]);

  const showDice = (d: DiceView) => {
    diceQueue.current = diceQueue.current.then(async () => {
      setDice(d);
      await sleep(view?.campaign.case ? 4450 : 1600);
      setDice(null);
    });
  };

  const waitingLabel = useCallback(
    (kind: Input["kind"]) => {
      const npc = view?.campaign.case ? null : view?.campaign.npc?.name;
      if (kind === "action" || kind === "choice" || kind === "confirmCheck") return npc ? `${npc} отвечает` : "Мир откликается";
      if (kind === "travel") return "Дорога ведёт дальше";
      if (kind === "leave") return "Выход на улицу";
      if (kind === "rest") return "Привал";
      if (kind === "start") return "История начинается";
      if (kind === "lookup") return "Листаю справочник";
      if (kind === "reconstruct") return "Улики складываются в картину";
      if (kind === "close") return "Дело закрывается";
      return "Пыль оседает";
    },
    [view?.campaign.case, view?.campaign.npc?.name],
  );

  const send = useCallback(
    async (input: Input, label: string) => {
      if (live || sending.current) return false;
      sending.current = true;
      let succeeded = false;
      setError("");
      setPanel(null);
      const manualCheck = input.kind === "confirmCheck" || (!!view?.campaign.case && input.kind === "choice" && !!asking);
      const cancelsCheck = input.kind === "cancelCheck";
      if (!manualCheck && !cancelsCheck) { setReadThrough(0); setCursor(0); }
      // Начало и переход: заставка сразу, ещё до ответа сервера.
      const dest = input.kind === "travel" ? input.to : input.kind === "leave" ? CASE_HUB_ID : input.kind === "start" ? view?.campaign.current : undefined;
      const loc = dest && view ? locationById(view.campaign, dest) : undefined;
      if (loc) setFailedBackgrounds(new Set());
      setEnter(loc ? { to: loc.id, name: loc.name, type: loc.type, phase: "title", imageId: null } : null);
      const begin = () => setLive({ label, kind: input.kind === "confirmCheck" ? "action" : input.kind, beats: [], waiting: waitingLabel(input.kind), rolls: [], combatEvents: [] });
      if (!manualCheck && !cancelsCheck) begin();
      const pending: TurnStreamEvent[] = [];
      const apply: Parameters<typeof streamTurn>[2] = (e) => {
        if (e.type === "beats") setLive((l) => l && { ...l, beats: e.beats });
        else if (e.type === "arrive") {
          // Переход по рассказу (мастер довёл героя до другого места посреди хода): без заставки — сразу новая сцена.
          setEnter((x) => (x ? (x.to === e.location ? { ...x, imageId: e.imageId } : x) : { to: e.location, name: e.name, type: e.locType, phase: "open", imageId: e.imageId }));
          const img = e.image;
          if (img) setView((v) => v && { ...v, scene: { ...v.scene, locations: { ...v.scene.locations, [e.location]: img } } });
        }
        else if (e.type === "roll") {
          if (!view?.campaign.case) showDice(diceFromCheck(e.roll));
          setLive((l) => l && { ...l, rolls: [...l.rolls, e.roll] });
        } else if (e.type === "combat") {
          const d = e.events.find((x) => x.dice)?.dice;
          if (d) showDice(diceFromCombat(d));
          setLive((l) => l && { ...l, combatEvents: [...l.combatEvents, ...e.events] });
          setView((v) => v && { ...v, campaign: { ...v.campaign, combat: e.combat } });
        } else if (e.type === "done") {
          succeeded = true;
          setLive((l) => l && { ...l, done: true });
          if (e.turns.length) setBatch(e.turns);
          else { setReadThrough(readThrough); setCursor(cursor); }
          setView((v) => v && { ...v, turnNo: e.turnNo, character: e.character, campaign: e.campaign, turns: [...v.turns, ...e.turns], costUsd: v.costUsd + e.costUsd, scene: mergeScene(v.scene, e.scene) });
          if (input.kind === "action") setText("");
        } else if (e.type === "error") {
          setError(e.message);
          setEnter(null);
        }
      };
      let holding = manualCheck;
      const resume = () => {
        if (!holding) return;
        holding = false;
        setAsking(null);
        setReadThrough(0);
        setCursor(0);
        begin();
        pending.splice(0).forEach(apply);
      };
      const request = input.kind === "choice" || input.kind === "useKit" ? { ...input, turnNo: view?.turnNo } : input;
      if (input.kind === "travel") {
        const url = view?.scene.illustrations?.[input.to];
        if (url) {
          const image = warmedImages.current.get(url) ?? new Image();
          if (!image.src) image.src = url;
          warmedImages.current.set(url, image);
          await image.decode().catch(() => undefined);
        }
      }
      await streamTurn(`/api/campaigns/${id}/turn`, request, (e) => {
        if (holding) pending.push(e);
        else apply(e);
        if (view?.campaign.case && e.type === "roll") {
          diceQueue.current = diceQueue.current.then(async () => {
            await new Promise<void>(done => {
              finishCheck.current = done;
              setResolved(e.roll);
            });
            setResolved(null);
            resume();
          });
        }
      }).catch((err) => {
        setError(err instanceof Error && err.name === "TimeoutError" ? "Ход не успел завершиться. Можно повторить действие." : (err as Error).message);
        setEnter(null);
      });
      await diceQueue.current;
      resume();
      if (!succeeded && view?.campaign.case) {
        // done мог потеряться после того, как сервер успел сохранить ход.
        const fresh = await api<CampaignView>(`/api/campaigns/${id}`, undefined, AbortSignal.timeout(5000)).catch(() => null);
        if (fresh && (fresh.turnNo > view.turnNo || fresh.campaign.case?.pendingCheck?.id !== view.campaign.case?.pendingCheck?.id)) {
          const newTurns = fresh.turns.filter((turn) => turn.turnNo > view.turnNo);
          setView(fresh);
          if (newTurns.length) {
            setBatch(newTurns);
            setReadThrough(0);
            setCursor(0);
          } else {
            setReadThrough(readThrough);
            setCursor(cursor);
          }
          if (input.kind === "action") setText("");
          setError("");
          succeeded = true;
        }
      }
      setLive(null);
      sending.current = false;
      if (!succeeded && manualCheck) {
        setReadThrough(readThrough);
        setCursor(cursor);
        setRetryCheck((n) => n + 1);
      }
      return succeeded;
    },
    [id, live, view, waitingLabel, asking, readThrough, cursor],
  );

  const beginClosing = async () => {
    if (busy) return;
    setError("");
    setPanel(null);
    setEnter(null);
    setClosing("answers");
    setPreparingClose(true);
    try {
      const prepared = await api<{ scene: SceneView }>(`/api/campaigns/${id}/closing`, {});
      setView((v) => v && { ...v, scene: prepared.scene });
    } catch (e) {
      setClosing(null);
      setError((e as Error).message);
    } finally {
      setPreparingClose(false);
    }
  };

  const submitClose = async (answers: Record<string, string>) => {
    if (busy) return;
    setClosing("resolution");
    setBatch([]);
    const ok = await send({ kind: "close", answers }, "Дело закрыто");
    // Ответы остаются во внешнем состоянии: после сетевой или LLM-ошибки их не нужно вводить заново.
    if (!ok) setClosing("answers");
  };

  // Новая кампания — мастер сразу рассказывает завязку.
  useEffect(() => {
    if (view && view.turns.length === 0 && !started.current) {
      started.current = true;
      send({ kind: "start" }, "Начало приключения");
    }
  }, [view, send]);

  const combatEnabled = view ? worldOf(view.character).features.combat !== false : true;
  const combat = combatEnabled && view ? view.campaign.combat : null;
  // В расследовании выбранное действие видно только до первой реплики ответа.
  const isCase = !!view?.campaign.case;
  const heroName = view?.character.name;
  const all: Shown[] = useMemo(() => {
    if (live && !live.done)
      return [
        ...(heroName && playerKinds.has(live.kind) && (!isCase || !live.beats.length) ? [heroBeat(heroName, live.label)] : []),
        ...live.beats,
        ...(combatEnabled ? live.combatEvents : []).map((e) => ({ speaker: null, text: e.text })),
      ];
    return batch.flatMap((t) => beatsOf(t, isCase ? undefined : heroName, combatEnabled));
  }, [live, batch, heroName, combatEnabled, isCase]);
  const firstSpeaker = all.findIndex((b) => b.speaker && !b.hero);
  const titleShowing = enter?.phase === "title";
  const fantasyIntroduction = !isCase && enter?.phase === "story" && firstSpeaker >= 0;
  const gate = titleShowing ? 0 : fantasyIntroduction ? firstSpeaker : all.length;
  const beats = useMemo(() => all.slice(0, gate), [all, gate]);
  const atEnd = cursor >= beats.length - 1;
  const streaming = !!live && !live.done;

  // Кадр с действием героя сам уступает первой реплике ответа, если игрок ещё на нём.
  const replyArrived = !isCase && streaming && all.length > 1 && !!all[0]?.hero;
  useEffect(() => {
    if (!replyArrived) return;
    const t = setTimeout(() => setCursor((c) => (c === 0 ? 1 : c)), HERO_LINE_MS);
    return () => clearTimeout(t);
  }, [replyArrived]);

  // Заставка → рассказчик.
  useEffect(() => {
    if (enter?.phase !== "title") return;
    const t = setTimeout(() => setEnter((x) => x && { ...x, phase: isCase ? "open" : "story" }), ARRIVAL_MS);
    return () => clearTimeout(t);
  }, [enter?.phase, isCase]);

  // Рассказчик → NPC: через NPC_DELAY_MS после первой реплики; сразу, если рассказчик молчит или NPC в ходе нет.
  const storyShown = enter?.phase === "story" && all.length > 0;
  const npcFirst = firstSpeaker === 0;
  const noNpc = firstSpeaker < 0 && !live;
  useEffect(() => {
    if (!storyShown) return;
    const t = setTimeout(() => setEnter((x) => x && { ...x, phase: "open" }), npcFirst || noNpc ? 0 : NPC_DELAY_MS);
    return () => clearTimeout(t);
  }, [storyShown, npcFirst, noNpc]);

  // В фэнтези вступительная пауза заканчивается репликой NPC. В Аркхэме листает игрок.
  const firstSpeakerRef = useRef(firstSpeaker);
  firstSpeakerRef.current = firstSpeaker;
  useEffect(() => {
    if (enter?.phase !== "open") return;
    const f = firstSpeakerRef.current;
    if (!isCase && f > 0) setCursor((c) => (c === f - 1 ? f : c));
    if (!live) setEnter(null);
  }, [enter?.phase, live, isCase]);

  const advance = useCallback(() => {
    if (cursor + 1 < beats.length) setCursor(cursor + 1);
  }, [cursor, beats.length]);

  // Пробел и Enter листают реплики (кроме полей ввода и открытых панелей).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, button, a, [contenteditable], .vn-mark")) return;
      if (panel || asking || pendingCheck || resolved || closing === "answers" || closing === "confirm") return;
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        if (!e.repeat) advance();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [advance, panel, asking, pendingCheck, resolved, closing]);

  // Пока картинки сцены рисуются — опрашиваем сервер.
  const scene: SceneView | undefined = view?.scene;
  const pending = useMemo(() => {
    if (!view || !scene) return false;
    const bg = scene.locations[enter?.to ?? view.campaign.current];
    const npc = npcView(scene, view.campaign.npc?.name);
    // Все, кто говорит в текущих репликах, — их портреты тоже ждём. И противника в бою.
    const speakers = all.map((b) => npcView(scene, b.speaker));
    const foe = combat ? npcView(scene, foeOf(combat)?.name) : undefined;
    // Варианты лица (эмоции, состояние героя) тоже приходят опросом.
    return (!bg && !!enter?.imageId) || !!scene.variantsPending || [bg, npc, foe, scene.hero, ...speakers].some((x) => x && (x.status === "queued" || x.status === "working"));
  }, [view, scene, all, enter?.to, enter?.imageId, combat]);
  // Пока ход не сохранён, сервер не знает фон новой локации — передаём его явно.
  const sceneUrl = `/api/campaigns/${id}/scene` + (enter?.imageId ? `?loc=${encodeURIComponent(enter.to)}&bg=${enter.imageId}` : "");
  useEffect(() => {
    if (!pending) return;
    let stopped = false;
    let running = false;
    const refresh = async () => {
      if (running) return;
      running = true;
      const next = await api<SceneView>(sceneUrl, undefined, AbortSignal.timeout(5000)).catch(() => null);
      if (!stopped && next) setView((v) => v && { ...v, scene: mergeScene(v.scene, next) });
      running = false;
    };
    void refresh();
    const t = setInterval(refresh, 1000);
    return () => { stopped = true; clearInterval(t); };
  }, [pending, sceneUrl]);

  // Готовые фоны и варианты лиц загружаются в кэш до того, как понадобятся на сцене.
  useEffect(() => {
    if (!scene) return;
    const urls = [
      ...Object.values(scene.locations).flatMap((image) => image.status === "ready" && image.url ? [image.url] : []),
      ...Object.values(scene.heroMoods ?? {}),
      ...Object.values(scene.illustrations ?? {}),
      ...Object.values(scene.npcs).flatMap((n) => Object.values(n.emotions ?? {})),
    ];
    for (const url of urls) {
      if (warmedImages.current.has(url)) continue;
      const image = new Image();
      warmedImages.current.set(url, image);
      image.src = url;
    }
  }, [scene]);

  if (!view) return <main className="wrap">{error ? <p className="error">{error}</p> : <p className="muted">Открываю летопись…</p>}</main>;

  const { character: c, campaign: w } = view;
  const here = locationById(w, w.current)!;
  const closureActive = closing === "answers" || closing === "resolution";
  const office = w.locations.find((l) => l.type === "office" && /Уэйкфилд/i.test(l.name)) ?? w.locations.find((l) => l.type === "office");
  // Ответы и развязка — отдельная сцена в кабинете, а не панель поверх текущего диалога.
  const place = closureActive && office ? office : enter ? { name: enter.name, type: enter.type } : here;
  const sceneLocation = closureActive && office ? office.id : (enter?.to ?? w.current);
  const background = scene?.locations[sceneLocation];
  const availableBackground = background?.status === "ready" ? background.url : null;
  const nearbyBackground = w.case && w.locations
    .filter((location) => location.id !== sceneLocation && location.type === place.type)
    .map((location) => scene?.locations[location.id])
    .find((image) => image?.status === "ready" && image.url && !failedBackgrounds.has(image.url));
  const locationBg = availableBackground && !failedBackgrounds.has(availableBackground) ? availableBackground
    : nearbyBackground ? nearbyBackground.url
    : w.case && sceneLocation === CASE_HUB_ID ? "/assets/novel/street.webp"
    : closureActive || (w.case && place.type === "office") ? "/assets/novel/office.png" : undefined;
  const titleCard = !closureActive && enter?.phase === "title";
  const beat = beats[Math.min(cursor, beats.length - 1)];
  const horrorActive = w.case?.horrorActive;
  const illustration = !closureActive && !titleCard
    ? beat?.illustration ?? (horrorActive && !all.some((line) => line.illustration) ? scene?.illustrations?.[w.current] : undefined)
    : undefined;
  const bgUrl = illustration && !failedBackgrounds.has(illustration) ? illustration : locationBg;
  // Кадр героя: говорит он сам, на сцене остаётся собеседник — приглушённо, как при голосе рассказчика.
  const heroLine = !!beat?.hero;
  const speakerName = heroLine ? null : (beat?.speaker ?? null);
  // Лицо героя — по состоянию движка (ранен, на грани, срыв), если вариант уже нарисован.
  const mood = heroMood(c, w);
  const heroOver = mood ? scene?.heroMoods?.[mood] : undefined;
  // The default portrait in the creator is a local illustration, without a generated image ID.
  const card = ["detective", "journalist", "professor", "doctor", "veteran", "occultist"].indexOf(c.cls);
  const portrait = scene?.hero?.url ?? (w.case && card >= 0 ? `/assets/novel/creator/assets/${card}${c.gender}.png` : undefined);
  const heroFace = heroOver ?? portrait;
  // На сцене — тот, кто говорит; когда звучит голос рассказчика — последний собеседник, приглушённо.
  // При входе в локацию прежний собеседник остался позади: до выхода NPC сцена пуста, потом — тот, кто заговорит.
  let onStage = speakerName;
  if (!closureActive && !combat) {
    if (w.case) {
      // Реплики из полученного пакета ещё могут быть не прочитаны. Видимость NPC
      // определяется текущим кадром и уже пройденными репликами этого визита.
      const arrival = !!enter || (streaming ? isArrival(live.kind) : batch.some((turn) => isArrival(turn.kind)));
      const visibleSpeaker = [...beats.slice(0, cursor + 1)].reverse().find((line) => line.speaker && !line.hero)?.speaker;
      onStage ??= visibleSpeaker ?? (arrival ? null : lastVisitedSpeaker(view.turns, streaming ? undefined : batch[0]?.turnNo));
    } else if (!enter || enter.phase === "open") {
      onStage ??= enter ? (all.find((line) => line.speaker && !line.hero)?.speaker ?? null) : (w.npc?.name ?? null);
    }
  }
  const stage = npcView(scene, onStage);
  // До первой реплики развязки остаётся задумчивый герой; затем на сцене только говорящие NPC.
  const mentor = Object.values(scene?.npcs ?? {}).find(n => /Уэйкфилд/i.test(n.name));
  const role = speakerName && w.npc && matchName(speakerName, [w.npc.name]) === 0
    ? w.npc.role
    : w.case?.people.find(person => speakerName && matchName(speakerName, [person.name]) === 0)?.role;
  const foe = combat ? foeOf(combat) : undefined;
  const foeImg = npcView(scene, foe?.name);
  const latestSceneTurn = w.case
    ? view.turns.findLast((turn) => turn.kind !== "lookup" && turn.kind !== "checkOffer")
    : view.turns.findLast((turn) => turn.suggestions.length);
  const sceneExhausted = !!w.case && !!latestSceneTurn?.sceneExhausted;
  const suggestions = !combat && !sceneExhausted ? latestSceneTurn?.suggestions ?? [] : [];
  const atHub = w.current === CASE_HUB_ID;
  // Перечитывание уже пройденных сегментов не скрывает доступные действия.
  const caseDialogue = !!w.case && !atHub && !combat && !closureActive;
  const furthest = Math.max(cursor, readThrough);
  const showChoices = !busy && !enter && (atEnd || (caseDialogue && furthest >= beats.length - 1)) && !combat && !closureActive;
  const showHub = showChoices && !!w.case && atHub && !w.case.result;
  // Штатная фраза выхода повторяет приглашение выбрать адрес. Результаты поиска остаются в сцене.
  const showStreetText = !showHub || batch.at(-1)?.kind !== "leave";
  const finale = closing === "resolution" && !!w.case?.result && atEnd && !streaming && !live && !!beat && !beat.speaker && !beat.hero;
  const submit = () => text.trim() && send({ kind: "action", text: text.trim() }, text.trim());
  const world = worldOf(c);
  const R = world.rules;
  const ab = R.classes[c.cls]!.ability;
  // Итог последнего действия: полоски здоровья и рассудка вспыхивают при потере.
  const fx = batch.flatMap((t) => t.effects ?? []);
  const hurt = (kind: TurnEffect["kind"]) => fx.some((e) => e.kind === kind && !e.good);
  // Клик по подсвеченной находке: улика — в досье, адрес — в справочник (или на карту), рассудок и здоровье — лист героя.
  const openMark = (m: Mark) => {
    if (closureActive) return;
    setFocus(m.ref ?? null);
    if (m.kind === "address") setPanel(w.case ? "directory" : "map");
    else if (m.kind === "clue" || m.kind === "deduction" || m.kind === "objective" || m.kind === "attitude" || m.kind === "caught") {
      if (m.kind === "clue" || m.kind === "deduction") {
        if (m.ref) setSelectedClue(m.ref);
        setDossierTab("clues");
      } else if (m.kind === "attitude" || m.kind === "caught") setDossierTab("testimony");
      setPanel("quest");
    } else setPanel("hero");
  };

  const moveScene = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (document.documentElement.classList.contains("still") || !w.case || event.pointerType === "touch" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - bounds.left) / bounds.width - 0.5) * -7;
    const y = ((event.clientY - bounds.top) / bounds.height - 0.5) * -4;
    sceneRef.current?.style.setProperty("--scene-x", `${x}px`);
    sceneRef.current?.style.setProperty("--scene-y", `${y}px`);
  };
  const resetScene = () => {
    sceneRef.current?.style.setProperty("--scene-x", "0px");
    sceneRef.current?.style.setProperty("--scene-y", "0px");
  };

  return (
    <div
      className={`vn ${w.case ? "arkham-ui novel-stage" : ""} ${atHub ? "at-hub" : ""} ${closureActive ? "vn-closing" : ""} ${closing === "answers" ? "vn-answering" : ""}`}
      ref={sceneRef}
      onPointerMove={moveScene}
      onPointerLeave={resetScene}
    >
      {bgUrl ? <img className="vn-bg" key={bgUrl} src={bgUrl} alt="" onError={() => setFailedBackgrounds((previous) => previous.has(bgUrl) ? previous : new Set([...previous, bgUrl]))} /> : <div className="vn-bg vn-bg-empty" />}
      <div className="vn-shade" />
      {closing === "answers" && <OfficeLight />}
      {w.case && <><div className="scene-fog" aria-hidden="true" /><div className="scene-glow" aria-hidden="true" /><div className="scene-vignette" aria-hidden="true" /><div className="scene-grime" aria-hidden="true" /></>}
      {w.case && !titleCard && !finale && !combat && <Bust url={portrait} dim={!!speakerName && closing !== "answers"} over={closing === "answers" ? scene?.heroMoods?.thinking : heroOver} name={c.name} side="right" />}
      {titleCard || finale ? null : closureActive ? (
        closing === "answers" || !onStage ? (
          <Bust url={mentor?.url ?? "/assets/novel/mentor.webp"} name="Доктор Уэйкфилд" side="left" />
        ) : (
          <StageBust name={onStage} sceneLocation={sceneLocation} beats={all} index={cursor} stage={stage} />
        )
      ) : combat ? (
        <>
          <Bust url={scene?.hero?.url} over={heroOver} name={c.name} side="left" />
          <Bust url={foeImg?.url} name={foe?.name ?? "Противник"} side="right" failed={!foeImg || foeImg.status === "failed" || foeImg.status === "none"} />
        </>
      ) : (
        onStage && <StageBust name={onStage} sceneLocation={sceneLocation} beats={all} index={cursor} stage={stage} dim={!speakerName} />
      )}

      {w.case ? (
        !finale && <>
          <div className="room-name">{place.name}</div>
          <SceneTools c={c} tools={tools} toggle={() => setTools(!tools)}
            open={target => {
              setTools(false);
              if (target === "quest" && closureActive && (closing !== "answers" || busy)) return;
              setPanel(target);
            }}
            locked={closureActive || busy || !!combat} />
        </>
      ) : (
        <header className="vn-hud">
          <div className="vn-place">
            <div className="name">{place.name}</div>
            <div className="sub">{locationTypeName(R, place.type)}</div>
          </div>
          <div className="vn-hud-right">
            <button className="vn-hero" onClick={() => setPanel("hero")} aria-label="Лист героя">
              {heroFace ? <img key={heroFace} src={heroFace} alt="" /> : <span className="vn-hero-ph">{c.name[0]}</span>}
              <span className="vn-hero-info">
                <span className="n">{c.name}</span>
                <span key={`hp${view.turnNo}`} className={`vn-hp ${hurt("hp") ? "hurt" : ""}`} role="img" aria-label={`Здоровье ${c.hp} из ${c.hpMax}`}>
                  <span style={{ width: `${(100 * c.hp) / c.hpMax}%` }} />
                </span>
                <span className="vn-stat">{c.hp}/{c.hpMax}{combatEnabled ? ` · КД ${c.ac}` : ""} · {R.money.short(c.gold)}</span>
              </span>
            </button>
            <nav className="vn-tools" aria-label="Панели">
              <button className="vn-icon" onClick={() => setPanel("quest")} aria-label={`Журнал: ${worldOf(c).ui.quest.toLowerCase()}`}>{Icon.journal}</button>
              <button className="vn-icon" onClick={() => setPanel("map")} aria-label="Карта" disabled={!!combat}>{Icon.map}</button>
              <Link className="vn-icon" href="/" aria-label="Главный экран">{Icon.home}</Link>
            </nav>
          </div>
        </header>
      )}
      <section data-speech-only={!!beat && !showChoices && !finale && !combat && closing !== "answers"} className={`vn-dock ${w.case && !closureActive ? "interaction-dock" : ""} ${closing === "answers" ? "vn-dock-close" : ""} ${showHub ? "street-dock" : ""}`} hidden={titleCard}>
        {closing === "answers" && w.case ? (
          <CloseCase c={w.case} busy={busy} answers={closeAnswers} onChange={setCloseAnswers} onSubmit={submitClose} onCancel={() => { setClosing(null); setError(""); }} />
        ) : finale && w.case?.result && beat ? (
          <CaseFinale result={w.case.result} text={beat.text} />
        ) : (
          <>
            {showStreetText && (beat || streaming) && (w.case ? (
              <ArkhamTextFrame
                key={cursor}
                speaker={heroLine ? c.name : speakerName}
                role={heroLine ? undefined : role}
                hero={heroLine}
                sequence={cursor + 1}
                emotion={beat?.emotion}
                onAdvance={!atEnd ? advance : undefined}
                hint={!atEnd ? "Пробел" : undefined}
              >
                {beat ? <BeatText beat={beat} onMark={openMark} /> : <span className="vn-writing">{live?.waiting}</span>}
                {heroLine && streaming && atEnd ? <div className="vn-writing vn-after">{live?.waiting}</div> : beat && streaming && atEnd && <span className="vn-caret" aria-hidden="true" />}
              </ArkhamTextFrame>
            ) : (
              <TextFrame
                speaker={heroLine ? c.name : speakerName}
                role={heroLine ? undefined : role}
                hero={heroLine}
                avatar={heroLine ? heroFace : undefined}
                onAdvance={!atEnd ? advance : undefined}
                hint={!atEnd ? "Пробел" : undefined}
              >
                {beat ? <BeatText beat={beat} onMark={openMark} /> : <span className="vn-writing">{live?.waiting}</span>}
                {heroLine && streaming && atEnd ? (
                  <div className="vn-writing vn-after">{live?.waiting}</div>
                ) : (
                  beat && streaming && atEnd && <span className="vn-caret" aria-hidden="true" />
                )}
              </TextFrame>
            ))}
            {showStreetText && closing !== "answers" && <Pips total={beats.length} at={cursor}
              maxSelectable={furthest + 1}
              onSelect={caseDialogue ? index => {
                setReadThrough(furthest);
                setCursor(index);
              } : undefined}
            />}
          </>
        )}
        {error && <p className="error small">{error}</p>}

        {combat && atEnd && !streaming && !enter && <CombatPanel w={w} c={c} disabled={busy} onMove={(move, target) => send({ kind: "combat", move, target }, move)} />}

        {showChoices && !horrorActive && !w.case?.exitBlocked && !w.case?.result && w.case && w.case.visits >= w.case.limit && (
          <button className="btn vn-case-done" onClick={() => setClosing("confirm")}>
            Время вышло — закрыть дело
          </button>
        )}
        {showHub && (
          <StreetHub w={w} busy={busy} onDirectory={w.case?.searchingAddress ? () => setPanel("directory") : undefined} onTravel={(to) => send({ kind: "travel", to }, `Путь в «${locationById(w, to)?.name}»`)} />
        )}
        {showChoices && !atHub && (
          <div className="vn-choices">
            {w.case?.exitBlocked && <p role="status">{w.case.exitBlocked}</p>}
            {(suggestions.length > 0 || (w.case && !w.case.result)) && (
              <Suggestions
                items={suggestions}
                c={c}
                disabled={busy}
                material={!!w.case}
                onLeave={w.case && !w.case.result && !w.case.exitBlocked && !horrorActive ? () => send({ kind: "leave" }, "Выхожу на улицу") : undefined}
                onPick={(index) => {
                  const s = suggestions[index]!;
                  // «Предъявить» — свой ход: уличит ли улика собеседника, решает игра.
                  if (s.present && w.case && w.npc) send({ kind: "present", clue: s.present, text: s.text }, s.text);
                  else if (s.check) setAsking({ index, s: s as typeof s & { check: NonNullable<typeof s.check> } });
                  else send({ kind: "choice", index }, s.text);
                }}
              />
            )}
            {!sceneExhausted && !horrorActive && <form
              className={`vn-free ${w.case ? "action-form" : ""}`}
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              <label htmlFor="free" className="sr-only">
                Свой вариант
              </label>
              <input id="free" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} placeholder={w.case ? "Напишите свой вариант ответа" : "Или напиши, что делаешь сам…"} autoComplete="off" />
              <button className={w.case ? "texture-button primary" : "btn"} disabled={!text.trim()}>
                {w.case ? "Отправить" : "Действовать"}
              </button>
            </form>}
          </div>
        )}
      </section>

      {!closureActive && (
        <button className="vn-history" onClick={() => setPanel("history")}>
          {Icon.history}
          История
        </button>
      )}

      {enter && titleCard && (
        <div className="vn-arrival" aria-live="polite">
          <div className="rule">
            <span />
            Новое место
            <span />
          </div>
          <div className="title">{enter.name}</div>
          <div className="sub">{locationTypeName(R, enter.type)}</div>
        </div>
      )}

      {panel === "history" && (
        <Drawer title="История" onClose={() => setPanel(null)}>
          {view.turns.filter((t) => combatEnabled || t.kind !== "combat" || t.beats.length > 0).map((t) => (
            <Entry key={t.turnNo} t={t} isCase={!!w.case} combat={combatEnabled} />
          ))}
        </Drawer>
      )}
      {w.case ? (
        <ArkhamDossier
          portraitFor={name => npcView(scene, name)?.url}
          onTravel={to => { setPanel(null); send({kind:"travel", to}, `Путь в «${locationById(w,to)?.name}»`); }}
          open={panel === "quest"}
          onOpenChange={(open) => { if (!open) setPanel(null); }}
          w={w}
          busy={busy || horrorActive || closing === "answers"}
          checks={checks} onCheck={(key,done) => setChecks(prev => ({...prev,[key]:done}))}
          selectedClue={selectedClue}
          onSelectClue={setSelectedClue}
          tab={dossierTab}
          onTabChange={setDossierTab}
          focus={focus}
          onPresent={(clue) => {
            const x = w.case?.clues.find((k) => k.id === clue);
            send({ kind: "present", clue }, `Показываю ${w.npc?.name ?? ""}: ${x?.title ?? x?.text ?? "улику"}`);
          }}
          onReconstruct={(t) => send({ kind: "reconstruct", text: t }, `Реконструкция: ${t}`)}
          onCloseCase={() => { setPanel(null); setClosing("confirm"); }}
        />
      ) : panel === "quest" && (
        <Drawer title="Журнал" onClose={() => setPanel(null)}>
          <Quest w={w} doneText={worldOf(c).ui.questDone} />
          <People w={w} focus={focus} title="Знакомые" />
          <p className="small muted" style={{ marginTop: 12 }}>{w.hook}</p>
        </Drawer>
      )}
      {panel === "paper" && w.case && (
        <Drawer title="Газета" onClose={() => setPanel(null)}>
          <Newspaper c={w.case} />
        </Drawer>
      )}
      {panel === "directory" && w.case && (
        <Drawer title="Справочник" onClose={() => setPanel(null)}>
          <Directory
            w={w}
            busy={busy}
            focus={focus}
            onLookup={(q) => send({ kind: "lookup", query: q }, `Справочник: «${q}»`)}
            onTravel={(to) => send({ kind: "travel", to }, `Путь в «${locationById(w, to)?.name}»`)}
          />
        </Drawer>
      )}
      {panel === "map" && (
        <Drawer title="Карта" onClose={() => setPanel(null)}>
          <WorldMap
            w={w}
            rules={R}
            disabled={busy || !!combat}
            onTravel={(to) => send({ kind: "travel", to }, `Путь в «${locationById(w, to)?.name}»`)}
            onRest={() => send({ kind: "rest" }, "Привал")}
          />
        </Drawer>
      )}
      {w.case && <Profile open={panel === "hero"} c={c} portrait={heroFace} cost={view.costUsd} turns={view.turnNo} useKit={() => send({ kind: "useKit", turnNo: view.turnNo }, "Использую аптечку")} kitBlocked={busy || !!horrorActive || !!pendingCheck || !!w.case.result} close={() => setPanel(null)} />}
      {panel === "hero" && !w.case && (
        <Drawer title="Герой" onClose={() => setPanel(null)}>
          {scene?.hero?.url && <img className="vn-sheet-portrait" src={scene.hero.url} alt={c.name} />}
          <Sheet c={c} />
          <p className="small muted" style={{ marginTop: 10 }}>
            {Object.keys(R.races).length > 1 ? `${R.races[c.race]?.name}, ` : ""}
            {R.classes[c.cls]?.name}. {combatEnabled ? `${ab.name}: ${ab.desc}. ` : ""}{c.backstory}
          </p>
          <p className="small muted">
            Ходов: {view.turnNo} · расход: ${view.costUsd.toFixed(3)}
          </p>
        </Drawer>
      )}

      {closing === "confirm" && <CloseCaseConfirm busy={preparingClose} onConfirm={beginClosing} onCancel={() => { setClosing(null); setPanel("quest"); }} />}

      {w.case && (asking || pendingCheck || resolved) && (
        <CaseRoll key={retryCheck} character={c} choice={asking?.s ?? pendingCheck} roll={resolved}
          cancel={() => {
            if (asking) setAsking(null);
            else if (pendingCheck) void send({ kind: "cancelCheck", id: pendingCheck.id }, pendingCheck.text);
          }}
          submit={() => {
            if (asking) void send({ kind: "choice", index: asking.index }, asking.s.text);
            else if (pendingCheck) void send({ kind: "confirmCheck", id: pendingCheck.id }, pendingCheck.text);
          }}
          finish={() => finishCheck.current()} />
      )}
      {!w.case && asking && (
        <CheckDialog
          s={asking.s}
          c={c}
          onCancel={() => setAsking(null)}
          onRoll={() => {
            const a = asking;
            setAsking(null);
            send({ kind: "choice", index: a.index }, a.s.text);
          }}
        />
      )}
      {dice && <Dice dice={dice} material={!!w.case} />}
    </div>
  );
}
