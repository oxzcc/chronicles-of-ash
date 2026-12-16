"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { CharacterDraft } from "@ash/engine";
import { getWorld } from "@ash/worlds";
import { api } from "@/lib/client";

const cases = [
  { id: "last-lantern", title: "Последний фонарь", description: "На пристани пропал ночной сторож.", cls: "detective", name: "Джеймс Уорд", phobia: "Глубокая вода", skills: ["Внимательность", "Скрытность"] },
  { id: "borrowed-reflection", title: "Чужое отражение", description: "В Мискатонике исчез редкий атлас.", cls: "professor", name: "Эдвард Марш", phobia: "Замкнутые пространства", skills: ["Внимательность", "Оккультизм"] },
] as const;

export default function ControlCases() {
  const router = useRouter();
  const [busy, setBusy] = useState<(typeof cases)[number]["id"]>();
  const [error, setError] = useState("");

  async function start(item: (typeof cases)[number]) {
    setBusy(item.id);
    setError("");
    const draft: CharacterDraft = {
      world: "arkham", name: item.name, cls: item.cls, gender: "m", race: "human", phobia: item.phobia,
      base: { ...getWorld("arkham").rules.recommended[item.cls]! }, skills: [...item.skills],
    };
    try {
      const { id } = await api<{ id: string }>("/api/campaigns", { draft, controlCase: item.id });
      router.push(`/play/${id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(undefined);
    }
  }

  return (
    <main className="wrap">
      <Link className="btn ghost" href="/">← В главное меню</Link>
      <h1>Контрольные дела Аркхэма</h1>
      {cases.map((item) => (
        <section className="panel" key={item.id}>
          <h2>{item.title}</h2>
          <p>{item.description}</p>
          <button className="btn" disabled={!!busy} onClick={() => void start(item)}>
            {busy === item.id ? "Открываем дело…" : "Начать дело"}
          </button>
        </section>
      ))}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
