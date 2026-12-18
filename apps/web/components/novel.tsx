"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Package } from "lucide-react";
import { equipmentHint, equipmentIcon } from "./arkham-icons";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { type Character, STAT_KEYS, STATS } from "@ash/engine";
import { DialogueArt, ProfileArt } from "./novel-art";
import { worldOf } from "@ash/worlds";

function fills(c: Character, width = 273) {
  return {
    health: 310 * Math.min(1, Math.max(0, c.hp / Math.max(1,c.hpMax))),
    sanity: width * Math.min(1, Math.max(0,(c.sanity ?? 0) / Math.max(1,c.sanityMax ?? 1))),
  };
}

function Meters({c}: {c: Character}) {
  return <div className="novel-meters">
    {([["Здоровье", c.hp, c.hpMax], ["Рассудок", c.sanity ?? 0, c.sanityMax ?? 0]] as const).map(([name,value,max]) =>
      <div key={name} aria-label={name} title={name}>
        <i style={{width: Math.max(0, Math.min(100, value * 100 / (max || 1))) + "%"}} />
        <span className="meter-label">{name}</span><span>{value}/{max}</span>
      </div>)}
  </div>;
}

export function SceneTools({c, tools, toggle, open, locked}: {
  c: Character; tools: boolean; toggle: () => void; locked: boolean;
  open: (target: "quest" | "hero" | "paper" | "directory" | "map" | "history") => void;
}) {
  return <>
    <DialogueArt {...fills(c)} />
    <nav aria-label="Материалы и переходы" className="novel-tools">
      <button aria-label="Журнал" title="Журнал" onClick={()=>open("quest")} />
      <button aria-label="Персонаж" title="Персонаж" onClick={()=>open("hero")} />
      <button aria-label="Настройки" title="Настройки" aria-expanded={tools} onClick={toggle} />
      {tools && <div>
        <button onClick={()=>open("history")}>История</button>
        <button onClick={()=>open("paper")}>Газета</button>
        <button disabled={locked} onClick={()=>open("directory")}>Справочник</button>
        <button disabled={locked} onClick={()=>open("map")}>Карта</button>
        <button onClick={()=>{
          const off=document.documentElement.classList.toggle("still");
          localStorage.setItem("arkham-motion",off?"off":"on");
          toggle();
        }}>Переключить анимацию</button>
        <Link href="/">На главный экран</Link>
      </div>}
    </nav>
    <Meters c={c}/>
  </>;
}

export function Profile({open, c, portrait, cost, turns, close, useKit, kitBlocked}: {
  open: boolean; c: Character; portrait?: string | null; cost: number; turns: number; close: () => void; useKit: () => void; kitBlocked: boolean;
}) {
  const rules=worldOf(c).rules;
  const profile = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function hideHint() {
    clearTimeout(timer.current);
    tooltip.current?.classList.remove("visible");
  }
  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", hideHint);
    window.addEventListener("blur", hideHint);
    return () => {
      hideHint();
      window.removeEventListener("resize", hideHint);
      window.removeEventListener("blur", hideHint);
    };
  }, [open]);
  function showHint(item: HTMLElement, title: string, hint: string) {
    hideHint();
    timer.current = setTimeout(() => {
      const panel = profile.current;
      const tip = tooltip.current;
      if (!tip || !panel || !item.matches(":hover,:focus-visible")) return;
      const heading = document.createElement("strong");
      heading.textContent = title;
      tip.replaceChildren(heading, hint);
      const bounds = panel.getBoundingClientRect();
      const box = item.getBoundingClientRect();
      const scale = bounds.width / panel.offsetWidth;
      const left = (box.left - bounds.left) / scale;
      const below = (box.bottom - bounds.top) / scale + 12;
      const above = (box.top - bounds.top) / scale - tip.offsetHeight - 12;
      tip.style.left = `${Math.max(2, Math.min(left, panel.clientWidth - tip.offsetWidth - 2))}px`;
      const top = below + tip.offsetHeight + 2 <= panel.clientHeight ? below : Math.max(2, above);
      tip.style.top = `${panel.scrollTop + top}px`;
      tip.classList.add("visible");
    }, 600);
  }
  return <Dialog.Root open={open} onOpenChange={v=>{if(!v)close()}}>
    <Dialog.Portal>
      <Dialog.Overlay className="arkham-overlay profile-veil"/>
      <Dialog.Content ref={profile} className="novel-profile" onScrollCapture={hideHint}
        onOpenAutoFocus={e => { e.preventDefault(); profile.current?.focus(); }}>
        <ProfileArt portrait={portrait} {...fills(c,274)} />
        <section className="profile-info">
          <Dialog.Title>{c.name}</Dialog.Title>
          <Dialog.Description>{rules.classes[c.cls]?.name}</Dialog.Description>
          <p>{c.backstory}</p>
          <h3>Характеристики</h3>
          <div className="profile-stats">{STAT_KEYS.map(k=><div key={k} title={STATS[k].full}>{STATS[k].short}<b>{c.stats[k]}</b></div>)}</div>
          <h3>Навыки</h3><p>Добавляют +2 к броску</p>
          <div className="profile-skills">{c.skills.map(skill => <div key={skill}>{skill} <small>{STATS[rules.skills[skill]!]?.short}</small></div>)}</div>
          <h3>Фобия</h3><p>Проверки будут с помехой</p><div className="profile-fear">{c.phobia || "Нет"}</div>
        </section>
        {portrait && <img src={portrait} alt={c.name}/>}
        <Meters c={c}/>
        <section className="profile-items">
          <h3>Снаряжение</h3>
          <div className="profile-slots">{Array.from({ length: Math.max(9, c.items.length) }, (_, i) => {
            const item = c.items[i];
            const frame = <svg className="equipment-frame" viewBox="1437 399 108 106" aria-hidden="true">
              <use href={item ? "#slot-filled" : "#slot-empty"} />
            </svg>;
            if (!item) return <span key={i} className="profile-slot" aria-hidden="true">{frame}</span>;
            const icon = equipmentIcon(item);
            const hint = equipmentHint(item) ?? "Опиши применение предмета своим действием, если он подходит к сцене.";
            return <span key={i} className="profile-slot" aria-label={item} aria-description={hint} tabIndex={0}
              onPointerEnter={e => { if (e.pointerType !== "touch") showHint(e.currentTarget, item, hint); }}
              onFocus={e => showHint(e.currentTarget, item, hint)}
              onPointerLeave={hideHint} onPointerDown={hideHint} onBlur={hideHint}>
              {frame}
              {icon ? <img className="equipment-icon" src={icon} width={88} height={88} alt="" />
                : <Package className="equipment-fallback" size={48} strokeWidth={1.3} color="#c2bca2" aria-hidden="true" />}
            </span>;
          })}</div>
          {c.items.includes("Аптечка") && <div className="profile-equipment-controls">
              <button type="button" className="btn ghost" disabled={kitBlocked || c.hp >= c.hpMax} onClick={useKit}>
                Использовать аптечку · {c.items.filter(item => item === "Аптечка").length}
              </button>
              <small>{c.hp >= c.hpMax ? "Здоровье полное." : kitBlocked ? "Перевязка сейчас недоступна." : "До +3 здоровья. Расходуется 1 аптечка."}</small>
          </div>}
          <div className="profile-equipment-meta">
            <h3>Деньги</h3><p>{rules.money.sheet(c.gold)}</p>
            <small>Ходов: {turns} · расход: ${cost.toFixed(3)}</small>
          </div>
        </section>
        <div className="profile-item-tooltip" ref={tooltip} role="tooltip" />
        <Dialog.Close className="novel-x" aria-label="Закрыть профиль">×</Dialog.Close>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
