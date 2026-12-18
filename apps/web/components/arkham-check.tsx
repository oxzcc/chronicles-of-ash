"use client";

import { useEffect, useRef, useState } from "react";

type Die = {
  numberPosition: () => {x:number;y:number};
  stopBounce: () => void;
  play: (value: number, options: {reduced:boolean}) => Promise<void>;
  hover: (active:boolean, options:{reduced:boolean})=>void;
  bounce: ()=>void;
  showOutcome: (success:boolean, options:{reduced:boolean})=>void;
  setDisplayedValue: (value:number)=>void;
  dispose: ()=>void;
};
declare global {
  interface Window {
    createCheckDie?: (host:HTMLElement)=>Die|null;
    checkDieFontReady?: Promise<unknown>;
  }
}
let loading: Promise<unknown> | undefined;
function load(name:string) {
  return new Promise<void>((resolve,reject)=>{
    const script=document.createElement("script");
    script.src="/assets/novel/"+name;
    const fail = () => { clearTimeout(timeout); script.remove(); reject(new Error(`Не удалось загрузить ${name}`)); };
    const timeout = window.setTimeout(fail, 5000);
    script.onload = () => { clearTimeout(timeout); resolve(); };
    script.onerror = fail;
    document.head.appendChild(script);
  });
}
function loadCheckDie() {
  return loading ??= (window.createCheckDie ? Promise.resolve() :
    ("THREE" in window ? Promise.resolve() : load("three.min.js")).then(() => load("dice.js")))
    .then(() => Promise.race([
      window.checkDieFontReady?.catch(() => undefined) ?? Promise.resolve(),
      new Promise<void>((resolve) => window.setTimeout(resolve, 800)),
    ]))
    .catch((error) => { loading = undefined; throw error; });
}

export function CheckDie({value,success,total}: {value:number|null;success?:boolean;total?:number}) {
  const host=useRef<HTMLDivElement>(null);
  const [rendered,setRendered]=useState(false);
  useEffect(()=>{
    let stopped=false;
    let die:Die|null=null;
    let timer:number|undefined;
    const node=host.current!;
    const reduced=document.documentElement.classList.contains("still")||matchMedia("(prefers-reduced-motion:reduce)").matches;
    const enter=()=>die?.hover(true,{reduced});
    const leave=()=>die?.hover(false,{reduced});
    loadCheckDie().then(async()=>{
      if(stopped)return;
      die=window.createCheckDie?.(node)??null;
      if(!die)return;
      setRendered(true);
      if(value!==null){
        await die.play(value,{reduced});
        if(stopped)return;
        die.showOutcome(!!success,{reduced});
        if(total!==undefined)timer=window.setTimeout(()=>die?.setDisplayedValue(total),550);
      }else if(!reduced){
        node.addEventListener("pointerenter",enter);
        node.addEventListener("pointerleave",leave);
        const idle=()=>{
          if(!node.matches(":hover")&&!document.hidden)die?.bounce();
          timer=window.setTimeout(idle,3000+Math.random()*7000);
        };
        timer=window.setTimeout(idle,4300);
      }
    }).catch(()=>{if(!stopped)setRendered(false)});
    return ()=>{
      stopped=true;
      clearTimeout(timer);
      node.removeEventListener("pointerenter",enter);
      node.removeEventListener("pointerleave",leave);
      die?.dispose();
    };
  },[value,success,total]);
  return <div className="novel-die" ref={host}>{!rendered && <span>{value??"d20"}</span>}</div>;
}

import * as Dialog from "@radix-ui/react-dialog";
import { abilityMod, proficiency, resolveSkill, STATS, type Character, type CheckResult } from "@ash/engine";
import { worldOf } from "@ash/worlds";
import { CheckArt, MistArt, BadgeArt } from "./novel-art";

const signed = (n:number) => n >= 0 ? "+" + n : String(n);
const reducedMotion = () => document.documentElement.classList.contains("still") || matchMedia("(prefers-reduced-motion:reduce)").matches;

export function CaseRoll({character,choice,roll,submit,cancel,finish}:{
  character:Character;
  choice?:{text:string;equipment?:string;check:{skill:string;dc:number;edge?: "none" | "advantage" | "disadvantage";stake?:string;raisedStakes?:true}};
  roll:CheckResult|null;
  submit:()=>void;cancel:()=>void;finish:()=>void;
}) {
  const skill = choice?.check.skill ?? roll!.skill;
  const rule = resolveSkill(worldOf(character).rules,skill);
  const stat = rule?.stat ?? "wis";
  const trained = rule?.skill && character.skills.includes(rule.skill) ? proficiency(character.level) : 0;
  const base = abilityMod(character.stats[stat]);
  const [node,setNode] = useState<HTMLDivElement|null>(null);
  const die = useRef<Die|null>(null);
  const [loaded,setLoaded] = useState(false);
  const [sent,setSent] = useState(false);
  const [phase,setPhase] = useState("ready");
  const locked = sent || !!roll;
  const complete = useRef(finish);
  complete.current = finish;

  useEffect(()=>{
    if(!node)return;
    let disposed=false;
    let timer:number;
    const idle=()=>{
      timer=window.setTimeout(()=>{
        if(!reducedMotion() && !document.hidden && !node.parentElement?.querySelector(".roll-die:hover") && !node.closest("[data-locked=true]")) die.current?.bounce();
        idle();
      },3000+Math.random()*7000);
    }
    loadCheckDie().then(()=>{
      if(disposed)return;
      die.current=window.createCheckDie?.(node)??null;
      idle();
    }).catch(()=>{}).finally(()=>{
      if(disposed)return;
      if(!die.current)node.textContent="20";
      setLoaded(true);
    });
    return ()=>{disposed=true;clearTimeout(timer);die.current?.dispose();die.current=null;};
  },[node]);

  useEffect(()=>{
    if(!loaded || !roll)return;
    let stopped=false;
    if(!node)return;
    const surface=node;
    const model=die.current;
    const reduced=reducedMotion();
    let timer:number;
    const wait=(ms:number)=>new Promise<void>(resolve=>{timer=window.setTimeout(resolve,ms)});
    const show=(n:number)=>{
      if(model)model.setDisplayedValue(n);
      else node.textContent=String(n);
      node.dataset.displayValue=String(n);
    };
    async function play(outcome:CheckResult){
      setPhase("rolling");
      await model?.play(outcome.d20,{reduced});
      if(stopped)return;
      let count=outcome.d20;
      if(!model)show(count);
      setPhase("raw");
      await wait(reduced?180:550);
      // Preserve the server's modifier even when other game rules adjust it.
      const bonuses=[base,trained,outcome.modifier-base-trained];
      for(const [i,bonus] of bonuses.entries()){
        if(!bonus)continue;
        if(!reduced){
          setPhase("add"+i);
          const point=model?.numberPosition()??{x:220,y:200};
          const x=base && trained ? [892,1014,960][i]! : 960;
          const flying=document.createElement("span");
          flying.className="roll-flight";
          flying.textContent=signed(bonus);
          flying.style.left=x+"px";
          surface.parentElement!.append(flying);
          const dx=740+point.x-x,dy=333+point.y-768;
          const animation=flying.animate([[0,0,0,.85,0],[.2,.12,.15,1.15,1],[.8,.8,.85,1.05,1],[1,1,1,.55,0]].map(([offset,u,v,size,opacity])=>({
            offset,opacity,transform:`translate(-50%,-50%) translate(${dx*u!}px,${dy*v!}px) scale(${size})`
          })),{duration:640,easing:"cubic-bezier(.18,.72,.24,1)"});
          await animation.finished.catch(()=>{});
          flying.remove();
          if(stopped)return;
        }
        count+=bonus;show(count);
        setPhase("tally");
        if(!reduced)await wait(180);
      }
      if(count!==outcome.total)show(outcome.total);
      model?.showOutcome(outcome.success,{reduced});
      setPhase(outcome.success?"success":"failure");
      await wait(1500);
    }
    const finish = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      clearTimeout(watchdog);
      surface.parentElement?.querySelectorAll(".roll-flight").forEach((item) => item.remove());
      complete.current();
    };
    // WebGL и requestAnimationFrame могут остановиться при потере контекста или в фоновой вкладке.
    const watchdog = window.setTimeout(finish, 8500);
    play(roll).catch(() => {
      if (stopped) return;
      setPhase(roll.success ? "success" : "failure");
      if (!model) node.textContent = String(roll.total);
      return wait(900);
    }).finally(finish);
    return () => { stopped = true; clearTimeout(timer); clearTimeout(watchdog); };
  },[node,loaded,roll,base,trained]);

  const result=phase==="success"||phase==="failure";
  return <Dialog.Root open onOpenChange={open=>{if(!open&&!locked)cancel()}}>
    <Dialog.Portal>
      <Dialog.Overlay className="roll-shade"/>
      <div className="roll-light" aria-hidden="true"><CheckArt/><MistArt/></div>
      <Dialog.Content className="case-roll" data-phase={phase} data-locked={locked}
        onEscapeKeyDown={e=>{if(locked)e.preventDefault()}} onInteractOutside={e=>{if(locked)e.preventDefault()}}>
        <div className="roll-hit-area" aria-hidden="true"/>
        <BadgeArt/>
        <Dialog.Description className="roll-action"><span>[{skill.toUpperCase()}]</span> {choice?.text}</Dialog.Description>
        <Dialog.Title>{skill}</Dialog.Title>
        <div className="roll-attribute">Проверка на {STATS[stat].full.toLowerCase().replace(/а$/, "у")}
          {choice?.check.edge === "advantage" ? " · Преимущество" : choice?.check.edge === "disadvantage" ? " · Помеха" : ""}
        </div>
        <div className="roll-target">сложность<strong>{choice?.check.dc??roll?.dc}</strong></div>
        <div className="novel-die" ref={setNode}/>
        <button className="roll-die" aria-label="Бросить кубик" aria-disabled={locked||!loaded}
          onPointerEnter={()=>{if(!locked)die.current?.hover(true,{reduced:reducedMotion()})}}
          onPointerLeave={()=>{if(!locked)die.current?.hover(false,{reduced:reducedMotion()})}}
          onClick={()=>{
            if(!loaded||locked)return;
            setSent(true);
            die.current?.stopBounce();
            submit();
          }}/>
        <div className="roll-message" role="status" aria-label={result?`На кубике ${roll?.d20}, итог ${roll?.total}`:undefined}>
          {result?(phase==="success"?"УСПЕХ!":"НЕУДАЧА!") : locked?"Бросок…":"Нажмите на кубик для броска"}
        </div>
        {!locked && (choice?.check.raisedStakes || choice?.equipment) && choice.check.stake && (
          <p className="roll-raised-stakes"><strong>{choice.check.raisedStakes ? "Повышенная ставка" : choice.equipment}</strong>{choice.check.stake}</p>
        )}
        {base !== 0 && <div className="roll-bonus attribute"><strong>{signed(base)}</strong>{STATS[stat].full}</div>}
        {trained !== 0 && <div className="roll-bonus training"><strong>{signed(trained)}</strong>{skill}</div>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
