"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { BookOpen, MessageSquare, Users, X } from "lucide-react";
import { useState, useRef, useLayoutEffect } from "react";
import { attitudeWord, locationById, sameName, type PublicCampaign } from "@ash/engine";
import { Book0, Book1, Book2, Book3 } from "./novel-art";
import { CaseResultView } from "./case";
import { clueIcon } from "./arkham-icons";

export type DossierTab = "clues" | "testimony" | "people" | "places";

const placeName = (w: PublicCampaign, id: string) => locationById(w, id)?.name ?? "Запись следователя";
const two = (n: number) => String(n).padStart(2, "0");

/** Досье Аркхэма: только уже найденные улики, услышанные показания и известные люди. */
export function ArkhamDossier({
  open, portraitFor, onTravel,
  onOpenChange,
  w,
  busy,
  checks, onCheck,
  selectedClue,
  onSelectClue,
  tab,
  onTabChange,
  focus,
  onReconstruct,
  onCloseCase,
  onPresent,
}: {
  open: boolean;
  portraitFor: (name:string) => string | null | undefined;
  onTravel: (id:string) => void;
  onOpenChange: (open: boolean) => void;
  w: PublicCampaign;
  busy: boolean;
  checks: Record<string, boolean>;
  onCheck: (id: string, done: boolean) => void;
  selectedClue: string;
  onSelectClue: (id: string) => void;
  tab: DossierTab;
  onTabChange: (tab: DossierTab) => void;
  focus?: string | null;
  onReconstruct: (text: string) => void;
  onCloseCase: () => void;
  onPresent: (clueId: string) => void;
}) {
  const c = w.case!;
  const Book = {clues:Book0, testimony:Book1, people:Book2, places:Book3}[tab];
  const [version, setVersion] = useState("");
  const memories = [...(w.memory ?? [])].sort((a, b) => b.met - a.met);
  const testimony = memories.filter(m => m.told.length);
  // Memory cards are created only for speakers. Known addresses can precede a meeting.
  const people = memories;
  const selected = c.clues.find((x) => x.id === selectedClue) ?? c.clues[0];
  const tabs: { id: DossierTab; label: string; icon: typeof BookOpen; count: number }[] = [
    { id: "clues", label: "Улики", icon: BookOpen, count: c.clues.length },
    { id: "testimony", label: "Показания", icon: MessageSquare, count: testimony.length },
    { id: "people", label: "Люди", icon: Users, count: people.length },
    { id: "places", label: "Места", icon: BookOpen, count: c.known.length },
  ];

  const sheet = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  const previous = useRef(tab);
  const direction = tabs.findIndex(t => t.id === tab) - tabs.findIndex(t => t.id === previous.current);
  useLayoutEffect(() => {
    previous.current = tab;
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const el = sheet.current;
      if (!el) return;
      el.scrollTop = el.querySelector<HTMLElement>("[data-selected=true]")?.offsetTop ?? 0;
      refresh();
    });
    function refresh() {
      const el = sheet.current, bar = thumb.current;
      if (!el || !bar) return;
      const ratio = el.clientHeight / el.scrollHeight;
      bar.style.height = Math.max(6,ratio * 100) + "%";
      bar.style.top = (100 - Math.max(6,ratio * 100)) * el.scrollTop / Math.max(1,el.scrollHeight-el.clientHeight) + "%";
      bar.parentElement!.hidden = ratio >= 1;
    }
    const observer = new ResizeObserver(refresh);
    let observed: HTMLDivElement | null = null;
    const watch = requestAnimationFrame(() => {
      observed = sheet.current;
      if (sheet.current?.lastElementChild) observer.observe(sheet.current.lastElementChild);
      sheet.current?.addEventListener("scroll",refresh);
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(watch);
      observer.disconnect();
      observed?.removeEventListener("scroll", refresh);
    };
  },[open,tab,selectedClue]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="arkham-overlay book-veil" />
        <Dialog.Content className={`arkham-dossier dossier-${tab}`} onEscapeKeyDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onOpenChange(false);
        }}>
          <div className="book-surface" />
          <Dialog.Close className="icon-button close-button" aria-label="Закрыть досье">
            <X size={22} strokeWidth={1.35} />
          </Dialog.Close>
          <Book />
          <aside className="dossier-rail">
            <section className="journal-summary">
              <h2>{w.questTitle}</h2>
              <p>{w.hook}</p>
              <div className="objective-list">{w.objectives.map(o => <label key={o.id}><input type="checkbox" checked={checks[o.id] ?? !!o.done} onChange={e => onCheck(o.id,e.target.checked)} /><span>{o.text}</span></label>)}</div>
              {!c.result && <button className="novel-paper" disabled={busy || !!c.exitBlocked} onClick={onCloseCase}>Раскрыть дело</button>}
            </section>
            <div className="archive-mark">
              <span>Архив расследования</span>
              <strong>{two(c.visits)}</strong>
              <small>Аркхэм · 1926</small>
            </div>
            <nav className="dossier-tabs" aria-label="Разделы досье">
              {tabs.map(({ id, label, icon: TabIcon, count }) => (
                <button
                  type="button"
                  key={id}
                  className={`dossier-tab ${tab === id ? "is-active" : ""}`}
                  onClick={() => onTabChange(id)}
                  onKeyDown={event => {
                    const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                    if (!delta) return;
                    event.preventDefault();
                    const index = (tabs.findIndex(t=>t.id===id)+delta+tabs.length)%tabs.length;
                    onTabChange(tabs[index]!.id);
                    event.currentTarget.parentElement?.querySelectorAll("button")[index]?.focus();
                  }}
                  aria-pressed={tab === id}
                >
                  <TabIcon size={17} strokeWidth={1.35} aria-hidden="true" />
                  <span>{label}</span>
                  <small>{two(count)}</small>
                </button>
              ))}
            </nav>
            <p className="rail-note">Всё, что нельзя<br />оставить без внимания</p>
          </aside>

          <div className="book-scroll" hidden onPointerDown={e=>{
            const el = sheet.current;
            if (!el) return;
            const bar = e.currentTarget;
            bar.setPointerCapture(e.pointerId);
            const r = bar.getBoundingClientRect();
            const h = thumb.current!.getBoundingClientRect();
            const offset = e.clientY >= h.top && e.clientY <= h.bottom ? e.clientY-h.top : h.height/2;
            const move = (event:PointerEvent) => {el.scrollTop=(event.clientY-r.top-offset)/Math.max(1,r.height-h.height)*(el.scrollHeight-el.clientHeight);};
            bar.onpointermove=move;
            bar.onlostpointercapture=()=>{bar.onpointermove=null;};
            move(e.nativeEvent);
          }}><div ref={thumb}/></div>
          <div className="dossier-content" ref={sheet} tabIndex={0}>
            <header className="dossier-header">
              <div>
                <span className="eyebrow">Материалы дела · визит {c.visits} из {c.limit}</span>
                <Dialog.Title>{w.questTitle}</Dialog.Title>
                <Dialog.Description>Найденное, услышанное и записанное следователем</Dialog.Description>
              </div>
            </header>
            <div className="paper-divider" aria-hidden="true" />

            <div className="dossier-body" key={tab} data-direction={direction < 0 ? "back" : direction > 0 ? "forward" : "open"}>
              {tab === "places" && <section className="address-list">
                {c.known.map(id => <article key={id}>
                  <div><strong>{placeName(w,id)}</strong>
                    {people.filter(p=>p.at===id).map(p=><p key={p.name}>{p.name} — {p.role}</p>)}
                  </div>
                  <button disabled={busy || !!c.result || id === w.current || !!w.combat} onClick={()=>onTravel(id)}>{id === w.current ? "Вы здесь" : "Перейти"}</button>
                </article>)}
                {!c.known.length && <p>Пока нет известных адресов.</p>}
              </section>}
              {tab === "clues" && (
                <>
                  {selected ? (
                    <div className="evidence-list">
                      {c.clues.map(clue => (
                        <article key={clue.id} data-selected={clue.id === selectedClue}>
                          <img className="evidence-icon" src={clueIcon(clue)} width={56} height={56} alt="" />
                          <span>{clue.requires ? "Реконструкция" : placeName(w, clue.at)}</span>
                          <p><strong>{clue.title || "Запись в досье"}</strong>. {clue.text}</p>
                          {w.npc && !clue.requires && !c.result && (
                            <button onClick={() => { onSelectClue(clue.id); onPresent(clue.id); }} disabled={busy}>Показать: {w.npc.name}</button>
                          )}
                        </article>
                      ))}
                    </div>
                  ) : (
                    <div className="dossier-empty">
                      <BookOpen size={30} strokeWidth={1.1} aria-hidden="true" />
                      <h3>Страница пока пуста</h3>
                      <p>Осматривайте вещи и бумаги, расспрашивайте свидетелей. Найденное появится здесь без раскрытия ещё не обнаруженных улик.</p>
                    </div>
                  )}

                  {!c.result && (
                    <section className="case-workbench" aria-label="Реконструкция дела">
                      <div className="case-progress">
                        <span className="eyebrow">Ход расследования</span>
                        <p>{w.objectives.map((o) => `${o.done ? "✓" : "○"} ${o.text}`).join(" · ")}</p>
                      </div>
                      <label htmlFor="case-version">Сложить картину</label>
                      <textarea
                        id="case-version"
                        value={version}
                        onChange={(e) => setVersion(e.target.value)}
                        rows={2}
                        maxLength={500}
                        placeholder={c.canDeduce > 0 ? "Опишите своими словами, что произошло…" : "Нужно найти больше связанных улик"}
                        disabled={busy || c.canDeduce === 0}
                      />
                      <div className="case-workbench-actions">
                        <button className="quiet-button" disabled={busy || c.canDeduce === 0 || version.trim().length < 10} onClick={() => onReconstruct(version.trim())}>
                          Записать вывод
                        </button>

                      </div>
                    </section>
                  )}
                </>
              )}

              {tab === "testimony" && (
                <div className="testimony-view">
                  {testimony.length ? testimony.map(m => (
                    <article key={m.name} data-selected={!!focus && sameName(m.name,focus)}>
                      <strong>{m.name}</strong>
                      <small>{m.role} · {attitudeWord(m.attitude)}</small>
                      <ul>{m.told.map((line,i)=><li key={i}>{line}</li>)}</ul>
                    </article>
                  )) : (
                    <p className="dossier-empty-line">Показаний пока нет. Слова собеседников, которые могут пригодиться расследованию, будут записаны здесь.</p>
                  )}
                </div>
              )}

              {tab === "people" && (
                <div className="people-view">
                  {people.length ? people.map(person => {
                    const portrait = portraitFor(person.name);
                    return <article key={person.name} data-selected={!!focus && sameName(person.name,focus)}>
                      <div className="book-photo">{portrait ? <img alt="" src={portrait}/> : <Users size={48}/>}</div>
                      <strong>{person.name}</strong><small>{person.role}</small>
                      <small>{attitudeWord(person.attitude)}</small>
                    </article>;
                  }) : <p className="dossier-empty-line">Здесь появятся люди, с которыми вы поговорили.</p>}
                </div>
              )}

              {c.result && <CaseResultView c={c} />}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
