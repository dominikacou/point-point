"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LOGO_BLACK, LOGO_WHITE } from "@/lib/logos";
import { WOOD_BG } from "@/lib/wood";
import { SUN_ICON } from "@/lib/sun";
import { newGame, maybeStartSequence, applyMove, settle, resign as engineResign, resetForRematch, squaresClosedBy, type GameState } from "@/lib/engine";

type Cadence = "chap" | "rapide" | "classic";
type Color = "blue" | "coral";
interface SeatView { name: string; color: Color; present: boolean; lastSeenAt: number; left: boolean; rematch: boolean }
interface Move { x: number; y: number; player: number }
interface Square { x: number; y: number; player: number; number: number }
interface GameView {
  id: string; code: string | null; cadence: Cadence; status: string;
  seats: (SeatView | null)[]; moves: Move[]; squares: Square[];
  turn: number; clocks: (number | null)[]; starter: number | null;
  sequenceStartAt: number | null; playStartAt: number | null;
  flagged: number | null; winner: number | null; finishReason: string | null;
  version: number; you: number;
}

const CADENCES: { id: Cadence; label: string; sub: string }[] = [
  { id: "chap", label: "Chap chap", sub: "1 min" },
  { id: "rapide", label: "Rapide", sub: "5 min" },
  { id: "classic", label: "Classic", sub: "Temps illimité" },
];
const COLORS: Record<Color, string> = { blue: "#6EA0FF", coral: "#FF7568" };
const CELL = 40, PAD = 30, SIZE = PAD * 2 + CELL * 10;

// ---------- Sons synthétisés (identiques à la version Muse) ----------
let audioCtx: AudioContext | null = null;
let master: GainNode | null = null;
function ctx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!audioCtx) {
    try {
      audioCtx = new AudioContext();
      const comp = audioCtx.createDynamicsCompressor();
      comp.threshold.value = -18; comp.knee.value = 24; comp.ratio.value = 6;
      master = audioCtx.createGain();
      master.gain.value = 1;
      master.connect(comp).connect(audioCtx.destination);
    } catch { return null; }
  }
  if (audioCtx.state === "suspended") void audioCtx.resume();
  return audioCtx;
}
function tone(freq: number, at: number, dur: number, gain: number, type: OscillatorType = "sine", freqEnd?: number) {
  const ac = ctx(); if (!ac) return;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type;
  const t = ac.currentTime + at;
  o.frequency.setValueAtTime(freq, t);
  if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master ?? ac.destination);
  o.start(t); o.stop(t + dur + 0.05);
}
function noiseTap(at: number, gain: number) {
  const ac = ctx(); if (!ac) return;
  const len = Math.floor(ac.sampleRate * 0.045);
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ac.createBufferSource(); src.buffer = buf;
  const f = ac.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = 850;
  const g = ac.createGain(); const t = ac.currentTime + at;
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
  src.connect(f).connect(g).connect(master ?? ac.destination);
  src.start(t);
}
const sounds = {
  poc(mine: boolean) {
    const detune = 0.97 + Math.random() * 0.06;
    if (mine) {
      tone(430 * detune, 0, 0.13, 0.2, "sine", 150);
      tone(860 * detune, 0, 0.07, 0.035, "triangle", 320);
      noiseTap(0, 0.03);
    } else {
      tone(340 * detune, 0, 0.13, 0.13, "sine", 125);
      noiseTap(0, 0.02);
    }
  },
  square(count: number, mine: boolean, delay: number) {
    const notes = mine ? [659.25, 880, 1108.73, 1318.51] : [587.33, 783.99, 987.77, 1174.66];
    const vol = mine ? 0.11 : 0.085;
    const n = Math.min(4, 1 + Math.max(1, count));
    for (let i = 0; i < n; i++) {
      tone(notes[i], delay + i * 0.07, 0.42, vol, "triangle");
      tone(notes[i] * 2, delay + i * 0.07, 0.22, vol * 0.25, "sine");
    }
  },
  win(delay: number) {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      tone(f, delay + i * 0.11, 0.55, 0.13, "triangle");
      tone(f, delay + 0.48, 0.95, 0.045, "sine");
    });
  },
  lose(delay: number) {
    tone(392, delay, 0.5, 0.09, "triangle");
    tone(329.63, delay + 0.2, 0.75, 0.09, "triangle");
  },
  draw(delay: number) {
    tone(440, delay, 0.4, 0.09, "triangle");
    tone(440, delay + 0.22, 0.6, 0.09, "triangle");
  },
  join() {
    // Ding-dong d'arrivée dans le salon, pour alerter l'hôte.
    tone(987.77, 0, 0.5, 0.16, "triangle");
    tone(1975.53, 0, 0.3, 0.05, "sine");
    tone(1318.51, 0.16, 0.65, 0.16, "triangle");
    tone(2637.02, 0.16, 0.4, 0.05, "sine");
    noiseTap(0, 0.02);
  },
  driing() {
    const partials: [number, number, number][] = [
      [1567.98, 0.22, 0.95], [3167.32, 0.11, 0.65],
      [4296.27, 0.06, 0.42], [5895.6, 0.03, 0.28],
    ];
    for (const [at, mul] of [[0, 1], [0.15, 0.85]] as const) {
      partials.forEach(([f, g, d]) => tone(f, at, d, g * mul, "sine"));
      noiseTap(at, 0.035);
    }
  },
};

function fmtClock(ms: number | null): string {
  if (ms === null) return "illimité";
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function GameApp() {
  const [screen, setScreen] = useState<"home" | "searching" | "game">("home");
  const [theme, setTheme] = useState<"day" | "night">("day");
  const [soundOn, setSoundOn] = useState(true);
  const [pseudo, setPseudo] = useState("");
  const [cadence, setCadence] = useState<Cadence>("chap");
  const [joinCode, setJoinCode] = useState("");
  const [error, setError] = useState("");
  const [game, setGame] = useState<GameView | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [confirmResign, setConfirmResign] = useState(false);
  const [welcome, setWelcome] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<any>(null);
  const [installDismissed, setInstallDismissed] = useState(false);
  const [isIos, setIsIos] = useState(false);
  useEffect(() => {
    const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone;
    if (standalone || localStorage.getItem("pp-install-dismissed")) { setInstallDismissed(true); return; }
    setIsIos(/iphone|ipad|ipod/i.test(navigator.userAgent));
    const onPrompt = (e: any) => { e.preventDefault(); setInstallPrompt(e); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);
  useEffect(() => { if (!localStorage.getItem("pp-welcomed")) setWelcome(true); }, []);
  const [invite, setInvite] = useState<{ code: string; host: string } | null>(null);
  const [nowTick, setNowTick] = useState(Date.now());
  const [searchSince, setSearchSince] = useState(0);
  const [waitingSince, setWaitingSince] = useState(0);
  const [stamp, setStamp] = useState(false);
  const [endReadyAt, setEndReadyAt] = useState(0);
  const [endMinimized, setEndMinimized] = useState(false);
  const [predicted, setPredicted] = useState<Move[]>([]);
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 });

  const identity = useRef<{ key: string; secret: string }>({ key: "", secret: "" });
  const serverOffset = useRef(0);
  const sendChain = useRef<Promise<unknown>>(Promise.resolve());
  const prevStatus = useRef("");
  const prevOppPresent = useRef(false);
  const rematchExpandedFor = useRef("");
  const prevMoves = useRef(0);
  const prevSquares = useRef(0);
  const ownPredictedCount = useRef(0);
  const finishedSoundFor = useRef("");
  const resignedRef = useRef(false);
  const receivedAt = useRef(Date.now());
  const dragRef = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ dist: number; scale: number; vx: number; vy: number; cx: number; cy: number } | null>(null);
  const gestureRef = useRef(false);
  const [gesturing, setGesturing] = useState(false);
  const gameRef = useRef<GameView | null>(null);
  gameRef.current = game;
  const soundRef = useRef(soundOn);
  soundRef.current = soundOn;
  const play = useCallback((fn: () => void) => { if (soundRef.current) fn(); }, []);

  useEffect(() => {
    const saved = localStorage.getItem("pp-identity");
    if (saved) identity.current = JSON.parse(saved);
    else {
      identity.current = { key: crypto.randomUUID(), secret: crypto.randomUUID() + crypto.randomUUID() };
      localStorage.setItem("pp-identity", JSON.stringify(identity.current));
    }
    setPseudo(localStorage.getItem("pp-pseudo") || "");
    setTheme((localStorage.getItem("pp-theme") as "day" | "night") || "day");
    setSoundOn(localStorage.getItem("pp-sound") !== "off");
    const params = new URLSearchParams(window.location.search);
    const salon = params.get("salon");
    if (salon) {
      const code = salon.toUpperCase().slice(0, 5);
      setJoinCode(code);
      setInvite({ code, host: params.get("host") || "" });
    }
    const t = setInterval(() => setNowTick(Date.now()), 100);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const unlock = () => { ctx(); };
    window.addEventListener("pointerdown", unlock);
    return () => window.removeEventListener("pointerdown", unlock);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setRulesOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("pp-theme", theme);
    document.body.style.backgroundImage = theme === "night"
      ? `linear-gradient(rgba(5,2,0,.62), rgba(5,2,0,.62)), url(${WOOD_BG})`
      : `url(${WOOD_BG})`;
    document.body.style.backgroundSize = "1600px auto";
    document.body.style.backgroundPosition = "center";
    document.body.style.backgroundAttachment = "fixed";
  }, [theme]);
  useEffect(() => { localStorage.setItem("pp-sound", soundOn ? "on" : "off"); }, [soundOn]);

  const api = useCallback(async (type: string, extra: object = {}) => {
    const res = await fetch("/api/action", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, playerKey: identity.current.key, secret: identity.current.secret, ...extra }),
    });
    const data = await res.json().catch(() => ({ ok: false, error: "Réponse illisible." }));
    if (data.serverNow) serverOffset.current = data.serverNow - Date.now();
    return data;
  }, []);

  const acceptGame = useCallback((g: GameView) => {
    const cur = gameRef.current;
    if (cur && cur.id === g.id && g.version < cur.version) return; // réponse périmée, hors ordre
    receivedAt.current = Date.now();
    setGame(g);
    setScreen("game");
    setPredicted((p) => p.filter((m) => !g.moves.some((gm) => gm.x === m.x && gm.y === m.y)));
  }, []);

  // Mode solo contre l'ordi (moteur local, niveau facile).
  const soloRef = useRef<GameState | null>(null);
  const soloView = useCallback((g: GameState): GameView => ({
    id: g.id, code: null, cadence: g.cadence, status: g.status,
    seats: g.seats.map((seat) => seat ? { name: seat.name, color: seat.color, present: seat.present, lastSeenAt: Date.now(), left: seat.left, rematch: seat.rematch } : null),
    moves: [...g.moves], squares: [...g.squares], turn: g.turn, clocks: [...g.clocks],
    starter: g.starter, sequenceStartAt: g.sequenceStartAt, playStartAt: g.playStartAt,
    flagged: g.flagged, winner: g.winner, finishReason: g.finishReason, version: g.version, you: 0,
  }), []);
  const soloAccept = useCallback(() => { if (soloRef.current) acceptGame(soloView(soloRef.current)); }, [acceptGame, soloView]);
  const aiDelay = () => {
    const g = soloRef.current;
    // Grande avance au temps (ex. +10 s en Chap chap) : l'ordi prend son temps.
    if (g && g.cadence !== "classic" && (g.clocks[1] ?? 0) - (g.clocks[0] ?? 0) > 10_000)
      return 3200 + Math.random() * 2800; // 3,2 à 6 s
    return 1200 + Math.random() * 1600; // réflexion humaine : 1,2 à 2,8 s
  };
  const aiMove = useCallback(() => {
    const g = soloRef.current; if (!g) return;
    settle(g, Date.now());
    if ((g.status !== "playing" && g.status !== "gouassou") || g.turn !== 1) { soloAccept(); return; }
    const free: { x: number; y: number }[] = [];
    for (let x = 0; x <= 10; x++) for (let y = 0; y <= 10; y++)
      if (!g.moves.some((m) => m.x === x && m.y === y)) free.push({ x, y });
    if (!free.length) return;
    // Niveau facile : souvent au hasard, parfois il ferme un carré ou joue près de ses points.
    let pick = free[Math.floor(Math.random() * free.length)];
    const closing = free.filter((c) => squaresClosedBy(g, c.x, c.y, 1).length > 0);
    const nearOwn = free.filter((c) => g.moves.some((m) => m.player === 1 && Math.abs(m.x - c.x) <= 1 && Math.abs(m.y - c.y) <= 1));
    const r = Math.random();
    // Mené de 3 carrés ou plus : l'ordi se met à bloquer les carrés presque
    // fermés du joueur (3 angles à lui, il pose le 4e) et ferme plus souvent.
    const playerSquares = g.squares.filter((sq) => sq.player === 0).length;
    const aiSquares = g.squares.filter((sq) => sq.player === 1).length;
    const blocking = free.filter((c) => squaresClosedBy(g, c.x, c.y, 0).length > 0);
    if (playerSquares - aiSquares >= 3 && blocking.length && r < 0.8)
      pick = blocking[Math.floor(Math.random() * blocking.length)];
    else if (closing.length && r < (playerSquares - aiSquares >= 3 ? 0.8 : 0.55))
      pick = closing[Math.floor(Math.random() * closing.length)];
    else if (nearOwn.length && r < 0.8) pick = nearOwn[Math.floor(Math.random() * nearOwn.length)];
    applyMove(g, 1, pick.x, pick.y, Date.now());
    soloAccept();
    // Gouassou : l'ordi continue seul tant que c'est son tour.
    if (g.status === "gouassou" && g.turn === 1) setTimeout(aiMove, aiDelay());
  }, [soloAccept]);
  const startSolo = () => {
    ctx(); setError(""); localStorage.setItem("pp-pseudo", pseudo);
    const now = Date.now();
    const g = newGame("solo-" + now, null, cadence, now);
    const seat = (name: string, color: Color) => ({ playerKey: name, secretHash: "", name, color, present: true, lastSeenAt: now, left: false, rematch: false });
    g.seats = [seat(pseudo.trim() || "Joueur", "blue"), seat("Ordi", "coral")];
    maybeStartSequence(g, now);
    soloRef.current = g;
    resignedRef.current = false;
    prevStatus.current = ""; prevMoves.current = 0; prevSquares.current = 0;
    soloAccept();
    if (g.starter === 1) setTimeout(aiMove, 6200 + aiDelay());
  };

  // Sons et tampon selon les transitions d'état reçues du serveur.
  useEffect(() => {
    if (!game) return;
    let opponentMoved = false;
    if (game.moves.length > prevMoves.current) {
      const fresh = game.moves.length - prevMoves.current;
      if (ownPredictedCount.current >= fresh) ownPredictedCount.current -= fresh;
      else { opponentMoved = true; play(() => sounds.poc(false)); }
    }
    if (game.squares.length > prevSquares.current && prevStatus.current) {
      const freshSquares = game.squares.slice(prevSquares.current);
      const mine = freshSquares.some((sq) => sq.player === game.you);
      play(() => sounds.square(freshSquares.length, mine, mine ? 0.06 : 0.07));
    }
    if (game.status === "gouassou" && prevStatus.current !== "gouassou" && prevStatus.current) {
      setStamp(true);
      play(sounds.driing);
      setTimeout(() => setStamp(false), 1500);
    }
    if (game.status === "finished" && prevStatus.current !== "finished") {
      setEndMinimized(false);
      setEndReadyAt(Date.now() + 1000);
      if (finishedSoundFor.current !== game.id + game.version) {
        finishedSoundFor.current = game.id + game.version;
        const delay = opponentMoved ? 0.4 : 0.05;
        if (game.winner === game.you) play(() => sounds.win(delay));
        else if (game.winner === -1) play(() => sounds.draw(delay));
        else if (!resignedRef.current) play(() => sounds.lose(delay));
      }
    }
    if (game.status === "finished" && game.seats[1 - game.you]?.rematch && !game.seats[1 - game.you]?.left
        && rematchExpandedFor.current !== game.id) {
      rematchExpandedFor.current = game.id;
      setEndMinimized(false);
    }
    const oppPresent = !!game.seats[1 - game.you];
    if (oppPresent && !prevOppPresent.current && prevStatus.current === "waiting") play(sounds.join);
    prevOppPresent.current = oppPresent;
    if (game.status === "waiting" && prevStatus.current !== "waiting") { setWaitingSince(Date.now()); resignedRef.current = false; }
    prevStatus.current = game.status;
    prevMoves.current = game.moves.length;
    prevSquares.current = game.squares.length;
  }, [game, play]);

  // Sondage de synchronisation en partie.
  useEffect(() => {
    if (screen !== "game" || !game?.id) return;
    let alive = true;
    const poll = async () => {
      if (soloRef.current) {
        const g = soloRef.current; const before = g.version + g.status;
        settle(g, Date.now());
        if (g.version + g.status !== before) {
          soloAccept();
          if ((g.status === "playing" || g.status === "gouassou") && g.turn === 1) setTimeout(aiMove, aiDelay());
        }
        return;
      }
      const data = await api("sync", { gameId: gameRef.current?.id }).catch(() => null);
      if (alive && data?.ok && data.game) acceptGame(data.game);
    };
    const t = setInterval(poll, 350);
    const onVisible = () => { if (!document.hidden) void poll(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { alive = false; clearInterval(t); document.removeEventListener("visibilitychange", onVisible); };
  }, [screen, game?.id, api, acceptGame, soloAccept, aiMove]);

  // Recherche d'adversaire.
  useEffect(() => {
    if (screen !== "searching") return;
    let alive = true;
    const poll = async () => {
      const data = await api("findMatch", { name: pseudo, cadence }).catch(() => null);
      if (!alive) return;
      if (data?.ok && data.game) { play(sounds.join); acceptGame(data.game); }
      else if (data && !data.ok) setError(data.error || "Recherche impossible.");
    };
    void poll();
    const t = setInterval(poll, 450);
    return () => { alive = false; clearInterval(t); };
  }, [screen, api, pseudo, cadence, acceptGame, play]);

  // Signaler la fermeture d'onglet après un match.
  useEffect(() => {
    const onHide = () => {
      const g = gameRef.current;
      if (!g || g.status !== "finished") return;
      const payload = JSON.stringify({
        type: "leave", playerKey: identity.current.key, secret: identity.current.secret, gameId: g.id,
      });
      navigator.sendBeacon?.("/api/action", new Blob([payload], { type: "application/json" }));
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, []);

  const startSearch = () => {
    ctx(); setError(""); localStorage.setItem("pp-pseudo", pseudo);
    setSearchSince(Date.now()); setScreen("searching");
  };
  const createRoom = async () => {
    ctx(); setError(""); localStorage.setItem("pp-pseudo", pseudo);
    const data = await api("createRoom", { name: pseudo, cadence });
    if (data.ok) acceptGame(data.game); else setError(data.error);
  };
  const joinRoom = async (codeOverride?: string) => {
    ctx(); setError(""); localStorage.setItem("pp-pseudo", pseudo);
    const data = await api("joinRoom", { name: pseudo, code: codeOverride ?? joinCode });
    if (data.ok) acceptGame(data.game); else setError(data.error);
  };
  const cancelSearch = async () => {
    await api("cancelSearch").catch(() => {});
    setScreen("home");
  };
  const leaveTo = async (dest: "home" | "searching") => {
    const g = gameRef.current;
    if (soloRef.current) soloRef.current = null;
    else if (g) await api(g.status === "waiting" ? "abandonWaiting" : "leave", { gameId: g.id }).catch(() => {});
    setGame(null); setPredicted([]); prevStatus.current = "";
    if (dest === "searching") { setSearchSince(Date.now()); setScreen("searching"); }
    else setScreen("home");
  };

  const placePoint = (x: number, y: number) => {
    const g = gameRef.current;
    if (!g || (g.status !== "playing" && g.status !== "gouassou")) return;
    if (g.turn !== g.you && g.status !== "gouassou") return;
    if (g.status === "gouassou" && g.flagged === g.you) return;
    const all = [...g.moves, ...predicted];
    if (all.some((m) => m.x === x && m.y === y)) return;
    play(() => sounds.poc(true));
    if (soloRef.current) {
      const sg = soloRef.current;
      const res = applyMove(sg, 0, x, y, Date.now());
      if (res.ok) {
        soloAccept();
        if ((sg.status === "playing" && sg.turn === 1) || (sg.status === "gouassou" && sg.turn === 1))
          setTimeout(aiMove, aiDelay());
        else if (sg.status === "gouassou" && sg.turn === 0) { /* le joueur continue seul */ }
      }
      return;
    }
    ownPredictedCount.current++;
    setPredicted((p) => [...p, { x, y, player: g.you }]);
    sendChain.current = sendChain.current.then(async () => {
      const data = await api("move", { gameId: g.id, x, y }).catch(() => null);
      if (data?.game) acceptGame(data.game);
      if (!data?.ok) {
        setPredicted((p) => p.filter((m) => !(m.x === x && m.y === y)));
        ownPredictedCount.current = Math.max(0, ownPredictedCount.current - 1);
      }
    });
  };

  const serverNow = nowTick + serverOffset.current;
  const display = useMemo(() => {
    if (!game) return null;
    const moves = [...game.moves, ...predicted.filter((p) => !game.moves.some((m) => m.x === p.x && m.y === p.y))];
    const squares = [...game.squares];
    // Carrés prédits localement pour un retour immédiat.
    const owned = new Set(moves.filter((m) => m.player === game.you).map((m) => `${m.x},${m.y}`));
    let next = squares.filter((s) => s.player === game.you).length + 1;
    for (let cx = 0; cx < 10; cx++) for (let cy = 0; cy < 10; cy++) {
      if (squares.some((s) => s.x === cx && s.y === cy)) continue;
      if (owned.has(`${cx},${cy}`) && owned.has(`${cx + 1},${cy}`) && owned.has(`${cx},${cy + 1}`) && owned.has(`${cx + 1},${cy + 1}`))
        squares.push({ x: cx, y: cy, player: game.you, number: next++ });
    }
    const scores: [number, number] = [
      squares.filter((s) => s.player === 0).length,
      squares.filter((s) => s.player === 1).length,
    ];
    const clocks = game.clocks.map((c, i) => {
      if (c === null) return null;
      if ((game.status === "playing" || game.status === "gouassou") && game.turn === i)
        return Math.max(0, c - (nowTick - receivedAt.current));
      return c;
    });
    return { moves, squares, scores, clocks };
  }, [game, predicted, nowTick]);

  // Confettis de victoire, valeurs exactes de la version Muse.
  const confetti = useMemo(() => Array.from({ length: 22 }, (_, i) => ({
    left: (i * 53 + 7) % 100, delay: ((i * 37) % 55) / 100, dur: 1.15 + (i % 5) * 0.18,
    size: 6 + (i % 4) * 2, color: ["#6ea0ff", "#ff7568", "#ffa94d"][i % 3], square: i % 3 === 2,
    drift: ((i * 29) % 61) - 30, spin: 160 + ((i * 47) % 260),
  })), []);

  const header = (
    <div className="topbar">
      <button className="chip sound-btn" onClick={() => setSoundOn(!soundOn)} aria-label="Son">
        {soundOn ? "🔊" : "🔇"}
      </button>
      <button className={`toggle-track${theme === "night" ? " night" : ""}`} role="switch" aria-checked={theme === "night"} aria-label="Mode nuit"
        onClick={() => setTheme(theme === "day" ? "night" : "day")}>
        <span className="toggle-knob" aria-hidden>{theme === "day" ? <img src={SUN_ICON} alt="" className="sun-icon" /> : "🌙"}</span>
      </button>
    </div>
  );


  const inviteModal = invite && (
    <div className="modal-backdrop" onClick={() => setInvite(null)}>
      <div className="modal-sheet invite-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Invitation à rejoindre un salon">
        <p className="invite-text">Voulez-vous rejoindre le salon{invite.host ? <> de <strong>{invite.host}</strong></> : ""} ?</p>
        <div className="invite-actions">
          <button className="btn primary" onClick={async () => { const code = invite.code; setInvite(null); await joinRoom(code); }}>Rejoindre</button>
          <button className="btn secondary" onClick={() => setInvite(null)}>Non</button>
        </div>
      </div>
    </div>
  );
  const rulesModal = rulesOpen && (
    <div className="modal-backdrop" onClick={() => setRulesOpen(false)}>
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Règles du jeu">
        <button className="modal-close" onClick={() => setRulesOpen(false)} aria-label="Fermer">✕</button>
        <h2>Règles du jeu</h2>
        <p><strong>But :</strong> former le plus de carrés.</p>
        <p>Le plateau compte 10×10 carreaux. À tour de rôle, chaque joueur pose <strong>un point</strong>, uniquement à <strong>l'angle d'un carreau</strong>, à l'intersection de deux lignes.</p>
        <p>Quand les quatre angles d'un carreau sont à ta couleur, le carré est relié automatiquement et numéroté avec ton total. Fermer un carré <strong>ne donne pas de tour supplémentaire</strong>. Un point peut fermer plusieurs carrés d'un coup.</p>
        <p><strong>Pendules :</strong> chacun a son temps, qui ne s'écoule que pendant son tour. Si ton temps tombe alors que tu es derrière ou à égalité, tu perds immédiatement.</p>
        <p><strong>Gouassou Time :</strong> si ton temps tombe alors que tu mènes en carrés, tu ne peux plus jouer. Ton adversaire continue seul avec son temps restant : s'il égalise, il gagne ; si son temps tombe avant, tu gagnes.</p>
      </div>
    </div>
  );

  if (screen === "home" || screen === "searching") {
    return (
      <main className="page">
        {welcome && screen === "home" && (
          <div className="welcome-veil" role="dialog" aria-label="Bienvenue sur Point Point">
            <p className="welcome-text">Bienvenue sur</p>
            <img src={LOGO_WHITE} alt="Point Point" className="welcome-logo" />
            <button className="btn primary welcome-btn" onClick={() => {
              localStorage.setItem("pp-welcomed", "1"); setWelcome(false); setRulesOpen(true);
            }}>Lire les règles</button>
          </div>
        )}
        {header}
        <div className="logo-label">
          {/* Les deux variantes sont préchargées, bascule par visibilité. */}
          <img src={LOGO_BLACK} alt="Point Point" className={theme === "day" ? "logo show" : "logo hide"} width={148} />
          <img src={LOGO_WHITE} alt="" aria-hidden className={theme === "night" ? "logo show" : "logo hide"} width={148} />
        </div>
        <p className="slogan">Mets tes points vite et forme le plus de carrés pour gagner !</p>

        {screen === "searching" ? (
          <section className="panel search-panel">
            <svg className="search-pencil" viewBox="0 0 64 64" aria-hidden>
              <path d="M46 6l12 12L24 52l-14 4 4-14z" fill="none" stroke="#e8710a" strokeWidth="4" strokeLinejoin="round" />
              <path d="M40 12l12 12M14 46l4 4" fill="none" stroke="#e8710a" strokeWidth="4" strokeLinecap="round" />
            </svg>
            <h2>On cherche un adversaire…</h2>
            <p>{CADENCES.find((c) => c.id === cadence)?.label} — {CADENCES.find((c) => c.id === cadence)?.sub}</p>
            <p className="search-wait">Temps d'attente : {Math.floor((nowTick - searchSince) / 1000)} s</p>
            <button className="btn secondary" onClick={cancelSearch}>Annuler la recherche</button>
          </section>
        ) : (
          <section className="panel">
            <label className="field-label" htmlFor="pseudo">Pseudo</label>
            <input id="pseudo" className="input" value={pseudo} maxLength={20}
              onChange={(e) => setPseudo(e.target.value)} placeholder="Ex. : Maudia225" />
            <div className="cadences" role="radiogroup" aria-label="Cadence">
              {CADENCES.map((c) => (
                <button key={c.id} role="radio" aria-checked={cadence === c.id}
                  className={cadence === c.id ? "cadence selected" : "cadence"}
                  onClick={() => setCadence(c.id)}>
                  <span className="cadence-label">{c.label}</span>
                  <span className="cadence-sub">{c.sub}</span>
                </button>
              ))}
            </div>
            <button className="btn primary" onClick={startSearch}>Jouer en ligne</button>
            <button className="btn secondary" onClick={startSolo}>Jouer contre l'ordi</button>
            <button className="btn secondary" onClick={() => setRulesOpen(true)}>Règles du jeu</button>
            <div className="divider">salon entre amis</div>
            <button className="btn secondary" onClick={createRoom}>Créer un salon entre amis</button>
            <div className="join-row">
              <input className="input" value={joinCode} maxLength={5} placeholder="Code du salon"
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())} aria-label="Code du salon" />
              <button className="btn secondary" onClick={() => joinRoom()} disabled={joinCode.trim().length < 4}>Rejoindre</button>
            </div>
            {error && <p className="error" role="alert">{error}</p>}
          </section>
        )}
        {!installDismissed && (installPrompt || isIos) && (
          <div className="install-banner">
            <span className="install-icon" aria-hidden>⬇</span>
            <div className="install-text">
              <strong>Installer Point Point</strong>
              <span>{isIos && !installPrompt ? "Partager → « Sur l'écran d'accueil »" : "Accès direct depuis l'écran d'accueil."}</span>
            </div>
            {installPrompt && (
              <button className="btn primary install-btn" onClick={async () => {
                installPrompt.prompt();
                const choice = await installPrompt.userChoice.catch(() => null);
                if (choice?.outcome === "accepted") setInstallDismissed(true);
                setInstallPrompt(null);
              }}>Installer</button>
            )}
            <button className="install-close" aria-label="Fermer" onClick={() => {
              localStorage.setItem("pp-install-dismissed", "1"); setInstallDismissed(true);
            }}>✕</button>
          </div>
        )}
        <footer className="credit">Une idée originale de Work'D</footer>
        {rulesModal}
        {inviteModal}
      </main>
    );
  }

  if (!game || !display) return <main className="page">{header}<p className="panel">Chargement…</p></main>;

  const you = game.you, opp = 1 - you;
  const mySeat = game.seats[you], oppSeat = game.seats[opp];
  const beneficiary = game.flagged === null ? null : 1 - game.flagged;
  const stampColor = beneficiary !== null && game.seats[beneficiary]
    ? COLORS[game.seats[beneficiary]!.color] : COLORS.coral;
  const oppAbsent = !game.id.startsWith("solo-") && !!oppSeat?.present && serverNow - oppSeat.lastSeenAt > 5000 &&
    (game.status === "playing" || game.status === "gouassou");
  const seqElapsed = game.sequenceStartAt ? serverNow - game.sequenceStartAt : 0;
  const endInert = nowTick < endReadyAt;
  const winnerSeat = game.winner !== null && game.winner >= 0 ? game.seats[game.winner] : null;
  const winnerColor = mySeat ? COLORS[mySeat.color] : undefined;
  const endTitle = game.winner === -1 ? "Match nul !" : game.winner === you ? "Tu gagnes !"
    : `${winnerSeat?.name ?? "L'adversaire"} a gagné…`;

  const clampView = (v: { scale: number; x: number; y: number }, size: number) => {
    const max = Math.max(0, (v.scale - 1) * size / 2);
    return { scale: v.scale, x: Math.min(max, Math.max(-max, v.x)), y: Math.min(max, Math.max(-max, v.y)) };
  };
  const onBoardPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      const rect = e.currentTarget.getBoundingClientRect();
      // centre du pincement relatif au centre du plateau (origine des transformations)
      const cx = (a.x + b.x) / 2 - (rect.left + rect.width / 2) + view.x;
      const cy = (a.y + b.y) / 2 - (rect.top + rect.height / 2) + view.y;
      pinchRef.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), scale: view.scale, vx: view.x, vy: view.y, cx, cy };
      gestureRef.current = true;
      dragRef.current = null;
      setGesturing(true);
    } else if (pointersRef.current.size === 1) {
      dragRef.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
    }
  };
  const onBoardPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const size = e.currentTarget.parentElement?.clientWidth || e.currentTarget.clientWidth;
    if (pointersRef.current.size === 2 && pinchRef.current) {
      const [a, b] = [...pointersRef.current.values()];
      const pinch = pinchRef.current;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const scale = Math.min(3, Math.max(1, pinch.scale * dist / Math.max(1, pinch.dist)));
      const ratio = scale / pinch.scale;
      // le point du plateau sous le centre du pincement reste sous les doigts
      setView(clampView({ scale, x: pinch.cx - (pinch.cx - pinch.vx) * ratio, y: pinch.cy - (pinch.cy - pinch.vy) * ratio }, size));
      return;
    }
    const d = dragRef.current;
    if (!d || view.scale <= 1) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 8) { d.moved = true; setGesturing(true); }
    if (d.moved) setView((v) => clampView({ ...v, x: d.vx + dx, y: d.vy + dy }, size));
  };
  const onBoardPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (pointersRef.current.size === 0) setGesturing(false);
    const d = dragRef.current;
    dragRef.current = null;
    if (gestureRef.current) {
      if (pointersRef.current.size === 0) gestureRef.current = false;
      return; // pincement : jamais de pose
    }
    if (d?.moved) return; // c'était un déplacement, pas une pose
    const svg = e.currentTarget;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const loc = pt.matrixTransform(svg.getScreenCTM()?.inverse());
    const gx = Math.round((loc.x - PAD) / CELL), gy = Math.round((loc.y - PAD) / CELL);
    if (Math.abs(loc.x - (PAD + gx * CELL)) > CELL * 0.45 || Math.abs(loc.y - (PAD + gy * CELL)) > CELL * 0.45) return;
    placePoint(gx, gy);
  };

  const seatCard = (idx: number) => {
    const seat = game.seats[idx];
    const isTurn = (game.status === "playing" || game.status === "gouassou") && game.turn === idx;
    const filled = isTurn && idx === you;
    const color = seat ? COLORS[seat.color] : "#999";
    return (
      <div className="seat-card" style={{
        borderColor: color,
        background: filled ? color : undefined,
        color: filled ? "#1d1d2b" : undefined,
      }}>
        <div className="seat-name">
          <span className="dot" style={{ background: filled ? "#fff" : color }} />
          <span className="seat-pseudo">{seat?.name || "En attente…"}{idx === you ? " (toi)" : ""}</span>
          {idx === opp && oppAbsent && <span className="absent">absent</span>}
        </div>
        <div className="seat-clock">{fmtClock(display.clocks[idx])}</div>
      </div>
    );
  };

  return (
    <main className="page game-page">
      {header}
      <div className="score-panel">
        {seatCard(0)}
        <div className="score-boxes">
          <div className="score-box" style={{ color: game.seats[0] ? COLORS[game.seats[0].color] : "#fff", borderColor: game.seats[0] ? COLORS[game.seats[0].color] : "#2a2a33" }}><span className="score-digit">{display.scores[0]}</span></div>
          <span className="score-dash">–</span>
          <div className="score-box" style={{ color: game.seats[1] ? COLORS[game.seats[1].color] : "#fff", borderColor: game.seats[1] ? COLORS[game.seats[1].color] : "#2a2a33" }}><span className="score-digit">{display.scores[1]}</span></div>
        </div>
        {seatCard(1)}
      </div>

      {game.code && game.status === "waiting" && (
        <div className="banner">
          Code du salon : <strong>{game.code}</strong>
          <button className="chip" onClick={() => navigator.clipboard?.writeText(game.code!)}>Copier</button>
          <button className="chip" onClick={async () => {
            const url = `${window.location.origin}/?salon=${game.code}&host=${encodeURIComponent(mySeat?.name ?? "")}`;
            const text = `Rejoins mon salon Point Point ! Code du salon : ${game.code}`;
            if (navigator.share) { try { await navigator.share({ title: "Point Point", text, url }); } catch { /* partage annulé */ } }
            else await navigator.clipboard?.writeText(`${text}\n${url}`);
          }}>Partager le salon</button>
        </div>
      )}
      {game.status === "finished" && oppSeat?.rematch && !oppSeat.left && (
        <div className="banner accent">Ton adversaire souhaite une revanche !</div>
      )}
      {game.status === "finished" && oppSeat?.left && (
        <div className="banner">Ton adversaire a quitté le lobby</div>
      )}
      {game.status === "gouassou" && (
        <div className="banner accent">
          {beneficiary === you
            ? "Mets vite le plus de points pour tenter de gagner !"
            : "Gouassou Time : ton adversaire tente d'égaliser…"}
        </div>
      )}
      {(game.status === "playing") && (
        <div className="banner subtle">{game.turn === you ? "À toi de jouer !" : "Au tour de ton adversaire…"}</div>
      )}

      <div className="board-wrap">
        <svg className="board" viewBox={`0 0 ${SIZE} ${SIZE}`}
          onPointerDown={onBoardPointerDown} onPointerMove={onBoardPointerMove} onPointerUp={onBoardPointerUp} onPointerCancel={onBoardPointerUp}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, transition: gesturing ? "none" : undefined }}
          role="img" aria-label="Plateau Point Point 10 par 10">
          {Array.from({ length: 11 }, (_, i) => (
            <g key={i}>
              <line x1={PAD} y1={PAD + i * CELL} x2={PAD + 10 * CELL} y2={PAD + i * CELL} className="grid-line" />
              <line x1={PAD + i * CELL} y1={PAD} x2={PAD + i * CELL} y2={PAD + 10 * CELL} className="grid-line" />
            </g>
          ))}
          {display.squares.map((s) => {
            const color = COLORS[game.seats[s.player]?.color || "blue"];
            const isNew = s.number === display.scores[s.player];
            return (
              <g key={`${s.x}-${s.y}`} className={isNew ? "square-pop" : undefined}
                style={{ transformOrigin: `${PAD + (s.x + 0.5) * CELL}px ${PAD + (s.y + 0.5) * CELL}px` }}>
                <rect x={PAD + s.x * CELL} y={PAD + s.y * CELL} width={CELL} height={CELL}
                  fill={color} fillOpacity={0.18} stroke={color} strokeWidth={3} rx={3} />
                <text x={PAD + (s.x + 0.5) * CELL - 3} y={PAD + (s.y + 0.5) * CELL - 2.5}
                  textAnchor="middle" dominantBaseline="central" fill={color} className="square-number">
                  {s.number}
                </text>
              </g>
            );
          })}
          {display.moves.map((m, i) => (
            <g key={i}>
              {i === display.moves.length - 1 && (
                <circle cx={PAD + m.x * CELL} cy={PAD + m.y * CELL} r={14}
                  fill="none" stroke="#e8710a" strokeWidth={3} />
              )}
              <circle cx={PAD + m.x * CELL} cy={PAD + m.y * CELL} r={9}
                fill={COLORS[game.seats[m.player]?.color || "blue"]} />
            </g>
          ))}
        </svg>

        {stamp && <div className="stamp-dim" aria-hidden />}
        {stamp && (
          <div className="gouassou-stamp" style={{ color: stampColor, borderColor: stampColor }}>
            GOUASSOU TIME !
          </div>
        )}

        {game.status === "waiting" && (
          <div className="overlay-card">
            <h2>En attente de l'adversaire…</h2>
            <p>Le pile ou face démarrera dès que vous serez tous les deux dans le lobby.
              Cadence : {CADENCES.find((c) => c.id === game.cadence)?.label} ({CADENCES.find((c) => c.id === game.cadence)?.sub}).</p>
            {!game.code && nowTick - waitingSince > 20000 && (
              <button className="btn secondary" onClick={async () => {
                await api("abandonWaiting", { gameId: game.id }).catch(() => {});
                setGame(null); prevStatus.current = "";
                setSearchSince(Date.now()); setScreen("searching");
              }}>Relancer une recherche</button>
            )}
          </div>
        )}

        {game.status === "starting" && (
          <div className="coin-overlay" role="status"
            aria-label={seqElapsed < 3200 ? "Pile ou face en cours" : `Décompte : ${Math.max(1, 3 - Math.floor((seqElapsed - 3200) / 1000))}`}>
            {seqElapsed < 3200 ? (
              <>
                <div className="coin-wrap" aria-hidden>
                  <div className="coin" style={{ "--coin-end": game.starter === 0 ? "1440deg" : "1620deg" } as React.CSSProperties}>
                    <div className="coin-face">
                      <span className="coin-dot" style={{ background: "#6ea0ff" }} />
                      Pile
                    </div>
                    <div className="coin-face coin-back">
                      <span className="coin-dot" style={{ background: "#ff7568" }} />
                      Face
                    </div>
                  </div>
                </div>
                <div className="coin-label" style={seqElapsed >= 2250 ? { color: game.starter === 0 ? "var(--coin-blue-text)" : "var(--coin-red-text)" } : undefined}>
                  {seqElapsed >= 2250
                    ? (game.starter === you ? "Vous commencez !" : "L'adversaire commence !")
                    : "Pile ou face…"}
                </div>
              </>
            ) : (
              <>
                <div key={Math.max(1, 3 - Math.floor((seqElapsed - 3200) / 1000))} className="countdown"
                  style={{ color: game.starter !== null && game.seats[game.starter] ? COLORS[game.seats[game.starter]!.color] : undefined }}>
                  {Math.max(1, 3 - Math.floor((seqElapsed - 3200) / 1000))}
                </div>
                <div className="countdown-sub">{game.starter === you ? "Vous commencez…" : "L'adversaire commence…"}</div>
              </>
            )}
          </div>
        )}

        {game.status === "finished" && endMinimized && (
          <button className="end-mini" onClick={() => setEndMinimized(false)} aria-label="Réafficher l'écran de fin" style={winnerColor ? { borderColor: winnerColor } : undefined}>
            <span className="end-mini-title" style={winnerColor ? { color: winnerColor } : undefined}>
              {endTitle}
            </span>
            <span className="end-mini-score">{display.scores[0]} – {display.scores[1]}</span>
            <span aria-hidden>▴</span>
          </button>
        )}
        {game.status === "finished" && (
          <div className="overlay-card end-card" style={{ ...(endMinimized ? { visibility: "hidden" as const, pointerEvents: "none" as const } : {}), ...(winnerColor ? { borderColor: winnerColor } : {}) }}>
            <button className="end-minimize" style={winnerColor ? { borderColor: winnerColor } : undefined} onClick={() => setEndMinimized(true)} aria-label="Réduire l'écran de fin">▾</button>
            {game.winner === you && (
              <div className="confetti" aria-hidden>
                {confetti.map((c, i) => (
                  <span key={i} style={{
                    left: `${c.left}%`, width: c.size, height: c.size, background: c.color,
                    borderRadius: c.square ? 2 : 9999, animationDelay: `${c.delay}s`, animationDuration: `${c.dur}s`,
                    "--drift": `${c.drift}px`, "--spin": `${c.spin}deg`,
                  } as React.CSSProperties} />
                ))}
              </div>
            )}
            <h2 className={game.winner === you ? "win-title" : "lose-title"}
              style={winnerColor ? { color: winnerColor } : undefined}>
              {endTitle}
            </h2>
            <p>Score final : {display.scores[0]} – {display.scores[1]}</p>
            <div className="end-actions" style={{ pointerEvents: endInert ? "none" : "auto", opacity: endInert ? 0.6 : 1 }}>
              <button className="btn primary" disabled={!!oppSeat?.left || !!mySeat?.rematch}
                onClick={async () => {
                  if (soloRef.current) {
                    const sg = soloRef.current;
                    resetForRematch(sg, Date.now());
                    sg.seats.forEach((seat) => { if (seat) seat.present = true; });
                    maybeStartSequence(sg, Date.now());
                    resignedRef.current = false;
                    soloAccept();
                    if (sg.starter === 1) setTimeout(aiMove, 6200 + aiDelay());
                    return;
                  }
                  const data = await api("rematch", { gameId: game.id });
                  if (data.ok) acceptGame(data.game); else setError(data.error);
                }}>
                {oppSeat?.left ? "Revanche impossible" : mySeat?.rematch ? "Revanche demandée…" : "Revanche"}
              </button>
              <button className="btn secondary" onClick={() => leaveTo(soloRef.current ? "home" : "searching")}>{soloRef.current ? "Retour à l'accueil" : "Nouvelle recherche"}</button>
              <button className="btn secondary" onClick={() => leaveTo("home")}>Retour à l'accueil</button>
            </div>
            {error && <p className="error">{error}</p>}
          </div>
        )}
      </div>

      <div className="board-tools">
        <button className="chip" onClick={() => setView((v) => ({ ...v, scale: Math.min(2.5, v.scale + 0.25) }))}>＋ Zoom</button>
        <button className="chip" onClick={() => setView((v) => ({ ...v, scale: Math.max(1, v.scale - 0.25) }))}>－</button>
        <button className="chip" onClick={() => setView({ scale: 1, x: 0, y: 0 })}>Recentrer</button>
        {(game.status === "playing" || game.status === "gouassou") && (
          <button className="chip danger" onClick={() => setConfirmResign(true)}>Abandonner</button>
        )}
        <button className="chip" onClick={() => leaveTo("home")}>Accueil</button>
      </div>
      <footer className="credit">Une idée originale de Work'D</footer>
      {confirmResign && (
        <div className="modal-backdrop" onClick={() => setConfirmResign(false)}>
          <div className="modal-sheet confirm-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Confirmer l'abandon">
            <h2>Abandonner la partie ?</h2>
            <p>Tu perdras cette partie immédiatement.</p>
            <div className="confirm-actions">
              <button className="btn secondary" onClick={() => setConfirmResign(false)}>Continuer à jouer</button>
              <button className="btn primary" onClick={async () => {
                setConfirmResign(false);
                resignedRef.current = true;
                if (soloRef.current) { engineResign(soloRef.current, 0, Date.now()); soloAccept(); return; }
                const data = await api("resign", { gameId: game.id });
                if (data.ok) acceptGame(data.game);
              }}>Oui, abandonner</button>
            </div>
          </div>
        </div>
      )}
      {rulesModal}
    </main>
  );
}
