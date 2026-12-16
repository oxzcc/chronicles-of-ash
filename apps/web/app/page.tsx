"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import "./menu.css";
import { api } from "@/lib/client";


const MOTION_KEY = "arkham-motion";

interface Item {
  id: string;
  title: string;
  hero: string;
  world: string;
  turnNo: number;
  updatedAt: string;
}

export default function Home() {
  const archive = useRef<HTMLDialogElement>(null);
  const records = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<Item[] | null>(null);
  const [llm, setLlm] = useState("");
  const [error, setError] = useState("");
  const [settings, setSettings] = useState(false);
  const [motion, setMotion] = useState(true);

  useEffect(() => {
    api<{ campaigns: Item[]; llm: string }>("/api/campaigns")
      .then((r) => (setItems(r.campaigns.filter((c) => c.world === "arkham")), setLlm(r.llm)))
      .catch((e) => setError(e.message));
    const reduced = window.localStorage.getItem(MOTION_KEY) === "off";
    setMotion(!reduced);
    document.documentElement.classList.toggle("reduce-motion", reduced);
  }, []);

  useEffect(() => {
    if (!settings) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && setSettings(false);
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [settings]);

  const changeMotion = (enabled: boolean) => {
    setMotion(enabled);
    window.localStorage.setItem(MOTION_KEY, enabled ? "on" : "off");
    document.documentElement.classList.toggle("reduce-motion", !enabled);
  };

  return (
    <main className="library">
      <section className="study" aria-label="Город Безумья">
        <nav aria-label="Главное меню">
          <Link href="/new?world=arkham">Новая игра</Link>
          <Link href="/arkham-cases">Контрольные дела</Link>
          <button onClick={() => {
            archive.current?.showModal();
            records.current?.scrollTo(0, 0);
          }}>Продолжить</button>
          <button onClick={() => setSettings(true)}>Настройки</button>
        </nav>
      </section>
      <dialog ref={archive} aria-label="Выбор дела" onClick={e => {
        if (e.target === e.currentTarget) archive.current?.close();
      }}>
        <div className="archive" onClick={e => {
          if (e.target === e.currentTarget) archive.current?.close();
        }}>
          {error ? <p role="alert">{error}</p> : !items ? <p>Загрузка дел…</p> :
            !items.length ? <p>Сохранённых дел пока нет</p> :
            <div className="records" ref={records}>
              {items.map(c => (
                <Link key={c.id} href={`/play/${c.id}`} prefetch={false} title={`${c.title} · ${c.hero}`}>
                  <span>{c.title}</span>
                  <time dateTime={c.updatedAt}>{new Date(c.updatedAt).toLocaleString("ru-RU", {
                    dateStyle: "medium", timeStyle: "short"
                  })}</time>
                </Link>
              ))}
            </div>}
          <button className="dismiss" aria-label="Закрыть" onClick={() => archive.current?.close()} />
        </div>
      </dialog>
      {settings && (
        <div className="settings-veil" onClick={() => setSettings(false)}>
          <section className="settings-card" role="dialog" aria-modal="true" aria-labelledby="settings-title" onClick={(e) => e.stopPropagation()}>
            <h2 id="settings-title">Настройки</h2>
            {llm === "fake" && <p className="small muted">Режим разработки. Ответы модели имитируются.</p>}
            <label className="settings-toggle">
              <input type="checkbox" checked={motion} onChange={(e) => changeMotion(e.target.checked)} />
              <span>Анимация интерфейса</span>
            </label>
            <p className="small muted">Настройка сохраняется в этом браузере.</p>
            <button className="btn ghost" onClick={() => setSettings(false)} autoFocus>Готово</button>
          </section>
        </div>
      )}
    </main>
  );
}
