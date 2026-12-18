"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import {
  abilityMod, CASE_HUB_ID, isHealing, locationTypeName, neighbors, proficiency, resolveSkill, STATS,
  type Character, type CheckResult, type CombatMove, type DiceShow, type PublicCampaign, type Ruleset,
} from "@ash/engine";
import { worldOf } from "@ash/worlds";
import type { Beat, Suggestion, TurnView } from "@/lib/client";
import { BeatText, EffectChips } from "./vn";
import { CheckArt, MistArt, BadgeArt, HoverArt } from "./novel-art";
import { CheckDie } from "./arkham-check";

/** Кубик на экране — из проверки навыка или из боя. */
export type DiceView = { total?: number; label: string; d20: number; calc: string; verdict: string; tone: "crit" | "ok" | "bad" };

export const diceFromCheck = (r: CheckResult): DiceView => ({
  label: r.skill,
  d20: r.d20, total: r.total,
  calc: `${r.d20s.length > 1 ? `(${r.d20s.join(" и ")}) ` : ""}${r.d20} ${r.modifier >= 0 ? "+" : "−"} ${Math.abs(r.modifier)} = ${r.total} против СЛ ${r.dc}`,
  verdict: r.verdict,
  tone: r.crit === "success" ? "crit" : r.success ? "ok" : "bad",
});
export const diceFromCombat = (d: DiceShow): DiceView => d;

export function Dice({ dice, material = false }: { dice: DiceView; material?: boolean }) {
  if (!material) return (
    <div className="dice-veil" role="status" aria-live="polite">
      <div className="dice">
        <div className="label">{dice.label}</div>
        <div className="d20 spin" key={dice.calc}>{dice.d20}</div>
        <div className="label">{dice.calc}</div>
        <div className={`verdict ${dice.tone}`}>{dice.verdict}</div>
      </div>
    </div>
  );
  return (
    <div className="dice-veil arkham-check-veil" role="status" aria-live="polite">
      <div className="check-panel check-phase-result">
        <CheckArt /><MistArt /><BadgeArt />
        <div className="check-glow" aria-hidden="true" />
        <header className="check-header">
          <span className="eyebrow">Результат проверки</span>
          <h2>{dice.label}</h2>
        </header>
        <div className="check-body">
          <div className="dice-column">
            <CheckDie value={dice.d20} total={dice.total} success={dice.tone !== "bad"} />
            <span className="dice-caption">Бросок учтён движком</span>
          </div>
          <div className={`check-result is-visible ${dice.tone}`}>
            <span className="outcome-kicker">{dice.tone === "bad" ? "Проверка не пройдена" : dice.tone === "crit" ? "Особый результат" : "Проверка пройдена"}</span>
            <strong>{dice.verdict}</strong>
            <div className="result-formula"><b>{dice.calc}</b></div>
          </div>
        </div>
      </div>
    </div>
  );
}

const KIND_LABEL: Record<string, string> = { travel: "Путь", rest: "Привал", knockout: "Поражение", start: "" };

/** Реплики хода: повествование отдельными абзацами, речь NPC — в рамке с именем, как в новелле. */
export function Beats({ beats }: { beats: Beat[] }) {
  return (
    <>
      {beats.map((b, i) =>
        b.speaker ? (
          <div key={i} className="say">
            <div className="say-name">{b.speaker}</div>
            <div className="say-text">
              <BeatText beat={b} />
            </div>
          </div>
        ) : b.marks?.length ? (
          <p key={i} className="narr">
            <BeatText beat={b} />
          </p>
        ) : (
          b.text.split(/\n+/).filter(Boolean).map((p, k) => (
            <p key={`${i}-${k}`} className="narr">
              {p}
            </p>
          ))
        ),
      )}
    </>
  );
}

export function Entry({ t, isCase, combat = true }: { t: Pick<TurnView, "kind" | "action" | "beats" | "rolls" | "combatEvents" | "effects">; isCase?: boolean; combat?: boolean }) {
  const player = t.kind === "action" || t.kind === "choice" || t.kind === "present";
  return (
    <div className="entry">
      {player && <div className="you">{t.action}</div>}
      {!player && t.kind !== "start" && t.kind !== "combat" && <div className="you">{KIND_LABEL[t.kind] ?? ""} · {t.action}</div>}
      {t.rolls.map((r, i) => (
        <span key={i} className={`roll-chip ${r.success ? "" : "fail"}`}>
          🎲 {r.summary}
        </span>
      ))}
      {combat && t.combatEvents.length > 0 && (
        <div className="combat-log">
          {t.combatEvents.map((e, i) => (
            <div key={i} className={e.tone}>
              {e.text}
            </div>
          ))}
        </div>
      )}
      <Beats beats={t.beats} />
      <EffectChips items={t.effects} isCase={isCase} />
    </div>
  );
}

/** Модификатор и шанс успеха проверки — игрок видит их до броска, как в BG3. */
export function checkOdds(c: Character, skill: string, dc: number) {
  const r = resolveSkill(worldOf(c).rules, skill) ?? { stat: "wis" as const, skill: null };
  const mod = abilityMod(c.stats[r.stat]) + (r.skill && c.skills.includes(r.skill) ? proficiency(c.level) : 0);
  let wins = 0;
  for (let d = 1; d <= 20; d++) if (d === 20 || (d !== 1 && d + mod >= dc)) wins++;
  return { mod, chance: wins * 5, stat: STATS[r.stat].short, proficient: !!(r.skill && c.skills.includes(r.skill)) };
}

function ChoicePaper() {
  return <svg fill="none" className="original-art HoverArt" viewBox="490 712 941 72" preserveAspectRatio="none" aria-hidden="true"><use href="#choice-highlight" /></svg>;
}

function equipmentTag(name: string) {
  if (name === "Электрический фонарик") return "ФОНАРИК";
  if (name === "Фотоаппарат со вспышкой") return "ФОТОАППАРАТ";
  return name.toLocaleUpperCase("ru");
}

export function Suggestions({ items, c, disabled, onPick, onLeave, material = false }: { onLeave?: () => void; items: Suggestion[]; c: Character; disabled: boolean; onPick: (index: number) => void; material?: boolean }) {
  return (
    <div className={`suggestions ${material ? "quick-actions" : ""}`}>
      {material && <HoverArt />}
      {items.map((s, i) => (
        <button key={i} className={material ? `texture-button ${s.check ? "primary" : ""}` : undefined} disabled={disabled} onClick={() => onPick(i)}>
          {material && <ChoicePaper />}
          {s.present && <span className="check-tag present">Предъявить</span>}
          {s.equipment && <span className="check-tag">[{equipmentTag(s.equipment)}]</span>}
          {s.check && (
            <span className="check-tag">
              {s.check.raisedStakes ? "Повышенная ставка" : material ? `[${s.check.skill}]` : `${s.check.skill} · СЛ ${s.check.dc}`}
            </span>
          )}
          <span>{s.text}</span>
        </button>
      ))}
      {onLeave && <button type="button" className="texture-button street-choice" disabled={disabled} onClick={onLeave}>
        <ChoicePaper /><span>Выйти на улицу</span>
      </button>}
    </div>
  );
}

export function CheckDialog({ s, c, onRoll, onCancel }: { s: Suggestion & { check: { skill: string; dc: number } }; c: Character; onRoll: () => void; onCancel: () => void }) {
  const o = checkOdds(c, s.check.skill, s.check.dc);
  const training = o.proficient ? proficiency(c.level) : 0;
  const signed = (n: number) => n < 0 ? String(n) : "+" + n;
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="arkham-overlay check-overlay" />
        <Dialog.Content className="check-panel check-phase-ready">
          <CheckArt /><MistArt /><BadgeArt />
        <div className="check-glow" aria-hidden="true" />
          <span className="check-case" aria-hidden="true">Проверка · {o.stat}</span>
          <Dialog.Close className="icon-button check-close" aria-label="Закрыть проверку"><X size={22} strokeWidth={1.35} /></Dialog.Close>
          <header className="check-header">
            <span className="eyebrow">Проверка навыка</span>
            <Dialog.Title>{s.check.skill}</Dialog.Title>
            <Dialog.Description><span className="skill-prefix">{s.equipment ? `[${equipmentTag(s.equipment)}] ` : ""}[{s.check.skill}] </span>{s.text}</Dialog.Description>
            <span className="skill-attribute">Проверка на {o.stat}</span>
          </header>
          <div className="check-body">
            <div className="dice-column">
              <button className="roll-die" aria-label="Бросить кубик" onClick={onRoll}><CheckDie value={null} /></button>
              <span className="dice-caption">Один бросок · одно решение</span>
            </div>
            <div className="check-facts">
              <div className="skill-parts"><span><b>{signed(o.mod - training)}</b>{o.stat}</span><span><b>{signed(training)}</b>{s.check.skill}</span></div>
              <div className="fact-line"><span>Сложность</span><strong>{s.check.dc}</strong></div>
              <div className="fact-line"><span>Модификатор</span><strong className="green">{o.mod >= 0 ? "+" : "−"}{Math.abs(o.mod)}</strong></div>
              <div className="fact-line"><span>Характеристика</span><strong>{o.stat}{o.proficient ? " · владение" : ""}</strong></div>
              <div className="fact-line"><span>Шанс успеха</span><strong>{o.chance}%</strong></div>
            </div>
          </div>
          <footer className="check-footer">
            <button type="button" className="quiet-button" onClick={onCancel}>Отложить</button>
            <button type="button" className="texture-button primary" onClick={onRoll} autoFocus>Сделать проверку</button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function Sheet({ c }: { c: Character }) {
  const world = worldOf(c);
  const R = world.rules;
  const combat = world.features.combat !== false;
  const ab = R.classes[c.cls]!.ability;
  return (
    <div className="card">
      <h3>{c.name}</h3>
      <div className="small muted">
        {Object.keys(R.races).length > 1 ? `${R.races[c.race]?.name}, ` : ""}
        {R.classes[c.cls]?.name} {c.level} уровня
      </div>
      <div className="bar" aria-label={`Здоровье ${c.hp} из ${c.hpMax}`}>
        <div style={{ width: `${(100 * c.hp) / c.hpMax}%` }} />
      </div>
      <div className="kv">
        <span>
          Здоровье {c.hp}/{c.hpMax}
        </span>
        {combat && <span>КД {c.ac}</span>}
        <span>{capitalize(R.money.sheet(c.gold))}</span>
      </div>
      {c.sanity !== undefined && c.sanityMax ? (
        <>
          <div className="bar sanity" aria-label={`Рассудок ${c.sanity} из ${c.sanityMax}`} style={{ marginTop: 6 }}>
            <div style={{ width: `${(100 * c.sanity) / c.sanityMax}%` }} />
          </div>
          <div className="kv" style={{ marginTop: 4 }}>
            <span>
              Рассудок {c.sanity}/{c.sanityMax}
              {c.sanity * 3 <= c.sanityMax ? " — на грани" : ""}
            </span>
            <span>Фобия: {c.phobia || "нет"}</span>
          </div>
        </>
      ) : null}
      <div className="kv" style={{ marginTop: 6 }}>
        {combat && (
          <span>
            {ab.name}: {c.abilityUses}/{ab.uses}
          </span>
        )}
        <span>
          {R.healing.countLabel}: {c.items.filter((x) => isHealing(R, x)).length}
        </span>
      </div>
      <h3 style={{ marginTop: 14 }}>Снаряжение</h3>
      <ul className="items">
        {c.items.map((it, i) => (
          <li key={i}>{it}</li>
        ))}
      </ul>
    </div>
  );
}

export function Quest({ w, doneText = "Квест выполнен." }: { w: PublicCampaign; doneText?: string }) {
  return (
    <div className="card">
      <h3>{w.questTitle}</h3>
      {w.objectives.map((o) => (
        <p key={o.id} className={`obj ${o.done ? "done" : ""}`}>
          {o.done ? "✓" : "○"} {o.text}
        </p>
      ))}
      {w.complete && <p className="obj" style={{ color: "var(--gold)" }}>{doneText}</p>}
    </div>
  );
}

export function WorldMap({ w, rules, disabled, onTravel, onRest }: { w: PublicCampaign; rules: Ruleset; disabled: boolean; onTravel: (id: string) => void; onRest: () => void }) {
  // В деле дорог нет: адреса доступны только с улицы-хаба, не прямо из разговора.
  const isCase = !!w.case;
  const atHub = w.current === CASE_HUB_ID;
  const near = new Set(isCase ? w.locations.filter((l) => atHub && l.id !== w.current).map((l) => l.id) : neighbors(w, w.current).map((l) => l.id));
  const W = 300;
  const H = 200;
  // Поля по краям, чтобы подписи крайних точек не обрезались.
  const px = (x: number) => 30 + x * (W - 60);
  const py = (y: number) => 12 + y * (H - 32);
  const pos = (id: string) => {
    const l = w.locations.find((x) => x.id === id)!;
    return [px(l.x), py(l.y)] as const;
  };
  return (
    <div className="card">
      <h3>Карта</h3>
      <svg className="map" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Карта локаций">
        {!isCase && w.edges.map(([a, b]) => {
          const [x1, y1] = pos(a);
          const [x2, y2] = pos(b);
          const active = (a === w.current && near.has(b)) || (b === w.current && near.has(a));
          return <line key={a + b} x1={x1} y1={y1} x2={x2} y2={y2} stroke={active ? "#8a5a33" : "#3a2e24"} strokeWidth={active ? 2 : 1.2} strokeDasharray={active ? "" : "3 3"} />;
        })}
        {w.locations.map((l) => {
          const [x, y] = [px(l.x), py(l.y)];
          const anchor = l.x < 0.15 ? "start" : l.x > 0.85 ? "end" : "middle";
          const here = l.id === w.current;
          const can = near.has(l.id) && !disabled;
          return (
            <g key={l.id} className={`node ${can ? "near" : ""}`} onClick={() => can && onTravel(l.id)}>
              <title>{`${l.name} — ${locationTypeName(rules, l.type)}. ${l.desc}${can ? " Нажми, чтобы отправиться." : ""}`}</title>
              <circle cx={x} cy={y} r={here ? 7 : 5.5} fill={here ? "#d9773a" : l.visited ? "#6b5640" : "#2b2119"} stroke={l.id === w.target ? "#d9b25c" : "#5a4630"} strokeWidth={l.id === w.target ? 2 : 1} />
              <text x={anchor === "start" ? x - 8 : anchor === "end" ? x + 8 : x} y={y + 15} textAnchor={anchor}>
                {l.name.length > 18 ? l.name.slice(0, 17) + "…" : l.name}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="small muted" style={{ marginTop: 8 }}>
        Здесь: {w.locations.find((l) => l.id === w.current)?.name}. {isCase && !atHub ? "Сначала выйди на улицу — следующий адрес выбирается там." : <>{isCase ? "Известные адреса" : "Дороги ведут в"}: {[...near].map((id) => w.locations.find((l) => l.id === id)?.name).join(", ")}.</>}
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        {[...near].map((id) => (
          <button key={id} className="btn ghost small" disabled={disabled} onClick={() => onTravel(id)}>
            → {w.locations.find((l) => l.id === id)?.name}
          </button>
        ))}
        <button className="btn ghost small" disabled={disabled} onClick={onRest}>
          Привал
        </button>
      </div>
    </div>
  );
}

const MOVES: { move: CombatMove; label: string }[] = [
  { move: "attack", label: "Атаковать" },
  { move: "ability", label: "Умение" },
  { move: "potion", label: "Зелье" },
  { move: "dodge", label: "Защита" },
  { move: "flee", label: "Бежать" },
];

export function CombatPanel({ w, c, disabled, onMove }: { w: PublicCampaign; c: Character; disabled: boolean; onMove: (m: CombatMove, target?: number) => void }) {
  const R = worldOf(c).rules;
  const cb = w.combat!;
  return (
    <div className="composer">
      <div className="small muted" style={{ marginBottom: 8 }}>
        Бой · раунд {cb.round}. Выбери цель и действие.
      </div>
      <div className="enemies">
        {cb.enemies.map((e) => (
          <button key={e.id} className={`enemy ${e.id === cb.target ? "target" : ""} ${e.hp <= 0 ? "dead" : ""}`} disabled={disabled || e.hp <= 0} onClick={() => onMove("attack", e.id)}>
            {e.name} — {Math.max(0, e.hp)}/{e.hpMax} HP · КД {e.ac}
          </button>
        ))}
      </div>
      <div className="moves">
        {MOVES.map((m) => (
          <button
            key={m.move}
            className={m.move === "attack" ? "btn" : "btn ghost"}
            disabled={disabled || (m.move === "ability" && c.abilityUses <= 0) || (m.move === "potion" && !c.items.some((x) => isHealing(R, x)))}
            onClick={() => onMove(m.move, cb.target)}
          >
            {m.move === "ability" ? R.classes[c.cls]?.ability.name : m.move === "potion" ? R.healing.label : m.label}
          </button>
        ))}
      </div>
    </div>
  );
}
