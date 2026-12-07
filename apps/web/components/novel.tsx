"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Camera, Package, Search, BriefcaseMedical } from "lucide-react";
import Link from "next/link";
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

function equipmentIcon(item: string) {
  const icons = [/револьвер|пистолет/i, /патрон/i, /блокнот|записн|бумаг|дневник/i, /фонар/i, /аптеч|медицинск.*сум/i];
  const index = icons.findIndex(pattern => pattern.test(item));
  return index < 0 ? null : 21 + 2 * index;
}

export function Profile({open, c, portrait, cost, turns, close}: {
  open: boolean; c: Character; portrait?: string | null; cost: number; turns: number; close: () => void;
}) {
  const rules=worldOf(c).rules;
  return <Dialog.Root open={open} onOpenChange={v=>{if(!v)close()}}>
    <Dialog.Portal>
      <Dialog.Overlay className="arkham-overlay profile-veil"/>
      <Dialog.Content className="novel-profile">
        <ProfileArt itemCount={c.items.length} portrait={portrait} {...fills(c,274)} />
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
          <div className="profile-slots">{c.items.map((item,i)=>{
            const icon = equipmentIcon(item);
            const Fallback = /фотоаппарат/i.test(item) ? Camera : /лупа/i.test(item) ? Search : /саквояж/i.test(item) ? BriefcaseMedical : Package;
            return <span key={i} title={item} aria-label={item} tabIndex={0}>
              {icon ? <svg width="78" height="78" aria-hidden="true"><rect width="78" height="78" fill={`url(#pattern${icon}_153_5783)`}/></svg> : <Fallback size={48} strokeWidth={1.3} color="#c2bca2" aria-hidden="true"/>}
              <span>{item}</span>
            </span>;
          })}</div>
          <h3>Деньги</h3><p>{rules.money.sheet(c.gold)}</p>
          <small>Ходов: {turns} · расход: ${cost.toFixed(3)}</small>
        </section>
        <Dialog.Close className="novel-x" aria-label="Закрыть профиль">×</Dialog.Close>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
