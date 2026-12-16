"use client";

import { useState } from "react";
import { preload } from "react-dom";
import { ArkhamTextFrame, BeatText, Bust } from "@/components/vn";
import type { Beat } from "@/lib/client";
import { JournalistSpine, journalistAssets, journalistPortraits, type JournalistMotion } from "./portrait";
import "./scene.css";

const speaker = "Журналистка";
const beats: (Beat & { suspicion?: true })[] = [
  { speaker, text: "Кладите снимок на стол. Если это история для газеты, я выслушаю вас." },
  { speaker, suspicion: true, text: "Постойте. Откуда у вас этот отпечаток? Я ещё никому его не показывала." },
  { speaker, emotion: "anger", text: "Вы уже второй раз спрашиваете, где негатив. Сначала скажите, кто вас послал." },
  { speaker, emotion: "fear", text: "Подождите… Это моё окно. Я сделала снимок с улицы. Кто тогда стоит за моей спиной?" },
];

function motionFor(beat: (typeof beats)[number]): JournalistMotion {
  if (beat.suspicion) return "suspicion";
  if (beat.emotion === "anger") return "anger";
  if (beat.emotion === "fear") return "fright";
  return "idle";
}

export function JournalistScene() {
  const [cursor, setCursor] = useState(0);
  const [comparison, setComparison] = useState({ animate: true, replay: 0 });
  const beat = beats[cursor]!;
  const motion = motionFor(beat);
  const compareReaction = motion === "anger";
  const chooseComparison = (animate: boolean) => {
    setComparison((current) => ({ animate, replay: current.replay + 1 }));
  };
  for (const portrait of Object.values(journalistPortraits)) {
    preload(`${journalistAssets}/${portrait}`, { as: "image" });
  }
  const hasNext = cursor + 1 < beats.length;
  const advance = () => setCursor((current) => Math.min(current + 1, beats.length - 1));

  return (
    <main className="vn arkham-ui journalist-pilot">
      <div className="vn-bg vn-bg-empty" />
      <div className="vn-shade" />
      <div className="scene-fog" aria-hidden="true" />
      <div className="scene-vignette" aria-hidden="true" />
      <header className="case-caption">
        <span className="case-kicker">Аркхэмский вестник</span>
        <h1>Снимок из редакции</h1>
      </header>
      <Bust
        name={speaker}
        url={`${journalistAssets}/${journalistPortraits[motion]}`}
        animation={<JournalistSpine
          motion={motion}
          playGesture={!compareReaction || comparison.animate}
          replay={compareReaction ? comparison.replay : 0}
        />}
      />
      <section className="vn-dock interaction-dock" aria-label="Разговор о снимке">
        <ArkhamTextFrame
          speaker={beat.speaker}
          sequence={cursor + 1}
          emotion={compareReaction ? undefined : beat.emotion}
          onAdvance={hasNext ? advance : undefined}
          hint={hasNext ? "Пробел" : undefined}
        >
          <BeatText beat={beat} />
        </ArkhamTextFrame>
        {compareReaction && (
          <div className="journalist-comparison" role="group" aria-label="Сравнение движения на этой реплике">
            <button type="button" aria-pressed={!comparison.animate} onClick={() => chooseComparison(false)}>
              Статика
            </button>
            <button type="button" aria-pressed={comparison.animate} onClick={() => chooseComparison(true)}>
              С движением
            </button>
          </div>
        )}
        {!hasNext && (
          <button type="button" className="journalist-restart" onClick={() => setCursor(0)}>
            Повторить сцену
          </button>
        )}
      </section>
    </main>
  );
}
