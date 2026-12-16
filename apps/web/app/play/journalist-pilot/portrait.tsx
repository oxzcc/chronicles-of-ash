"use client";

import Script from "next/script";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export const journalistAssets = "/play/journalist-pilot/assets";
export const journalistPortraits = {
  idle: "portrait.png",
  suspicion: "suspicion.webp",
  anger: "anger.webp",
  fright: "fright.webp",
} as const;
export type JournalistMotion = keyof typeof journalistPortraits;

type AmbientMotion = "blink" | "sigh";
type SpineAnimation =
  | "idle"
  | "gestureSuspicion" | "gestureAnger" | "gestureFright"
  | AmbientMotion;

const gestures = {
  suspicion: "gestureSuspicion",
  anger: "gestureAnger",
  fright: "gestureFright",
} as const;

interface SpineTrack {
  mixDuration: number;
}

interface SpinePlayer {
  canvas: HTMLCanvasElement;
  skeleton: { setSkinByName(name: string): void; setToSetupPose(): void };
  animationState: {
    addListener(listener: { complete(entry: SpineTrack): void }): void;
    getCurrent(track: number): SpineTrack | null;
    clearTracks(): void;
    clearTrack(track: number): void;
    setAnimation(track: number, name: SpineAnimation, loop: boolean): SpineTrack;
  };
  drawFrame(requestNextFrame: false): void;
  play(): void;
  dispose(): void;
}

interface SpineOptions {
  jsonUrl: string;
  atlasUrl: string;
  rawDataURIs: Record<string, string>;
  showControls: false;
  showLoading: false;
  alpha: true;
  premultipliedAlpha: false;
  backgroundColor: string;
  defaultMix: number;
  viewport: {
    x: number; y: number; width: number; height: number;
    padLeft: number; padRight: number; padTop: number; padBottom: number; transitionTime: number;
  };
  success(player: SpinePlayer): void;
  error(): void;
}

function showBeat(player: SpinePlayer, motion: JournalistMotion, playGesture: boolean) {
  const state = player.animationState;
  state.clearTracks();
  player.skeleton.setSkinByName(motion === "idle" ? "default" : motion);
  player.skeleton.setToSetupPose();

  state.setAnimation(0, "idle", true);
  if (motion !== "idle" && playGesture) state.setAnimation(1, gestures[motion], false).mixDuration = 0;
  player.play();
  player.drawFrame(false);
}

function scheduleAmbient(player: SpinePlayer, canPlay: () => boolean) {
  let blinkTimer: number;
  let sighTimer: number;
  const chance = (min: number, max: number) => min + Math.random() * (max - min);
  const stopTimers = () => {
    window.clearTimeout(blinkTimer);
    window.clearTimeout(sighTimer);
  };
  const attempt = (motion: AmbientMotion) => {
    if (!canPlay() || document.hidden || player.animationState.getCurrent(1)) return false;
    player.animationState.setAnimation(1, motion, false).mixDuration = 0;
    return true;
  };
  function blink() {
    const played = attempt("blink");
    blinkTimer = window.setTimeout(blink, played ? chance(2800, 6500) : chance(700, 1300));
  }
  function sigh() {
    const played = attempt("sigh");
    sighTimer = window.setTimeout(sigh, played ? chance(16000, 30000) : chance(1100, 1900));
  }
  const updateVisibility = () => {
    stopTimers();
    if (!canPlay() || document.hidden) return;
    blinkTimer = window.setTimeout(blink, chance(1800, 5100));
    sighTimer = window.setTimeout(sigh, chance(14000, 24000));
  };

  updateVisibility();
  document.addEventListener("visibilitychange", updateVisibility);
  return () => {
    stopTimers();
    document.removeEventListener("visibilitychange", updateVisibility);
  };
}

async function downloadAsset(file: string, signal: AbortSignal): Promise<[string, string]> {
  const url = `${journalistAssets}/${file}`;
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Could not load ${file}`);

  const blob = await response.blob();
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return [url, data];
}

export function JournalistSpine({ motion, playGesture, replay }: {
  motion: JournalistMotion;
  playGesture: boolean;
  replay: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<SpinePlayer | null>(null);
  const requested = useRef({ motion, playGesture });
  const [allowed, setAllowed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setAllowed(!preference.matches);
    update();
    preference.addEventListener("change", update);
    return () => preference.removeEventListener("change", update);
  }, []);

  useLayoutEffect(() => {
    requested.current = { motion, playGesture };
    if (player.current) showBeat(player.current, motion, playGesture);
  }, [motion, playGesture, replay]);

  useEffect(() => {
    const active = player.current;
    if (!ready || !active || motion !== "idle") return;
    return scheduleAmbient(active, () => player.current === active && requested.current.motion === "idle");
  }, [motion, ready]);

  useEffect(() => {
    if (!allowed || !loaded || !host.current) return;

    const target = host.current;
    const Spine = (window as Window & {
      spine?: { SpinePlayer: new (target: HTMLElement, options: SpineOptions) => SpinePlayer };
    }).spine;
    if (!Spine) return;

    let reveal = 0;
    const listeners = new AbortController();
    const showStill = () => {
      cancelAnimationFrame(reveal);
      player.current = null;
      setReady(false);
    };

    let instance: SpinePlayer | undefined;
    const required = ["journalist.json", "journalist.atlas", "gasp.png", ...Object.values(journalistPortraits)];
    void Promise.all(required.map((file) => downloadAsset(file, listeners.signal)))
      .then((assets) => {
        if (listeners.signal.aborted) return;

        instance = new Spine.SpinePlayer(target, {
          jsonUrl: `${journalistAssets}/journalist.json`,
          atlasUrl: `${journalistAssets}/journalist.atlas`,
          rawDataURIs: Object.fromEntries(assets),
          showControls: false,
          showLoading: false,
          alpha: true,
          premultipliedAlpha: false,
          backgroundColor: "#00000000",
          defaultMix: .1,
          viewport: {
            x: 0, y: 0, width: 1086, height: 1448,
            padLeft: 0, padRight: 0, padTop: 0, padBottom: 0, transitionTime: 0,
          },
          success(active) {
            player.current = active;
            active.canvas.addEventListener("webglcontextlost", showStill, { signal: listeners.signal });
            active.animationState.addListener({
              complete(entry) {
                if (active.animationState.getCurrent(1) === entry) active.animationState.clearTrack(1);
              },
            });
            // The player calls success from its own draw loop. Paint after that frame has finished.
            reveal = requestAnimationFrame(() => {
              if (player.current !== active) return;
              showBeat(active, requested.current.motion, requested.current.playGesture);
              setReady(true);
            });
          },
          error: showStill,
        });
      })
      .catch(() => {
        if (listeners.signal.aborted) return;
        listeners.abort();
        target.replaceChildren();
        showStill();
      });

    return () => {
      listeners.abort();
      showStill();
      instance?.dispose();
    };
  }, [allowed, loaded]);

  return (
    <>
      {allowed && <Script src={`${journalistAssets}/spine-player.min.js`} onReady={() => setLoaded(true)} />}
      <div ref={host} className="vn-bust left journalist-spine" data-ready={allowed && ready} aria-hidden="true" />
    </>
  );
}
