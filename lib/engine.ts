// Moteur de jeu Point Point — logique pure, autoritaire côté serveur.
// Toutes les fonctions prennent `now` (ms epoch serveur) pour être testables.

export type Cadence = "chap" | "rapide" | "classic";
export type Color = "blue" | "coral";
export type Status = "waiting" | "starting" | "playing" | "gouassou" | "finished" | "cancelled";

export const CADENCES: Record<Cadence, { label: string; sub: string; clockMs: number | null }> = {
  chap: { label: "Chap chap", sub: "1 min", clockMs: 60_000 },
  rapide: { label: "Rapide", sub: "5 min", clockMs: 300_000 },
  classic: { label: "Classic", sub: "Temps illimité", clockMs: null },
};

export const BOARD = 10; // carreaux
export const POINTS = BOARD + 1; // angles par côté
export const TOTAL_POINTS = POINTS * POINTS; // 121

// Séquence de démarrage : pile ou face, révélation, décompte.
export const COIN_MS = 3200;
export const REVEAL_MS = 0;
export const COUNTDOWN_MS = 3000;
export const START_SEQUENCE_MS = COIN_MS + REVEAL_MS + COUNTDOWN_MS;

export interface Seat {
  playerKey: string;
  secretHash: string;
  name: string;
  color: Color;
  present: boolean;
  lastSeenAt: number;
  left: boolean;
  rematch: boolean;
}

export interface Move { x: number; y: number; player: number }
export interface Square { x: number; y: number; player: number; number: number }

export interface GameState {
  id: string;
  code: string | null;
  cadence: Cadence;
  status: Status;
  seats: (Seat | null)[];
  moves: Move[];
  squares: Square[];
  turn: number; // index du siège qui doit jouer
  clocks: (number | null)[]; // ms restantes par siège
  lastTickAt: number | null;
  starter: number | null;
  sequenceStartAt: number | null; // début pile ou face
  playStartAt: number | null;
  flagged: number | null; // siège dont le temps est tombé en menant
  winner: number | null; // index siège, -1 = nul
  finishReason: string | null;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export function newGame(id: string, code: string | null, cadence: Cadence, now: number): GameState {
  const clock = CADENCES[cadence].clockMs;
  return {
    id, code, cadence, status: "waiting",
    seats: [null, null], moves: [], squares: [],
    turn: 0, clocks: [clock, clock], lastTickAt: null,
    starter: null, sequenceStartAt: null, playStartAt: null,
    flagged: null, winner: null, finishReason: null,
    version: 1, createdAt: now, updatedAt: now,
  };
}

export function scores(g: GameState): [number, number] {
  return [
    g.squares.filter((s) => s.player === 0).length,
    g.squares.filter((s) => s.player === 1).length,
  ];
}

function finish(g: GameState, winner: number, reason: string, now: number) {
  g.status = "finished";
  g.winner = winner;
  g.finishReason = reason;
  g.lastTickAt = null;
  g.updatedAt = now;
  g.version++;
}

// Fait avancer les pendules jusqu'à `now`, gère les chutes de temps
// et le passage de la séquence de démarrage au jeu.
export function settle(g: GameState, now: number): void {
  if (g.status === "starting" && g.playStartAt !== null && now >= g.playStartAt) {
    g.status = "playing";
    g.turn = g.starter ?? 0;
    g.lastTickAt = g.playStartAt;
    g.version++;
  }
  if ((g.status === "playing" || g.status === "gouassou") && g.lastTickAt !== null) {
    // Une requête retardée (horodatage antérieur au dernier tick) ne doit
    // jamais faire reculer lastTickAt : le temps déjà décompté serait
    // déduit une seconde fois au tick suivant.
    if (now <= g.lastTickAt) return;
    const clock = g.clocks[g.turn];
    if (clock !== null) {
      const elapsed = Math.max(0, now - g.lastTickAt);
      const remaining = clock - elapsed;
      if (remaining <= 0) {
        g.clocks[g.turn] = 0;
        onFlag(g, g.turn, now);
        return;
      }
      g.clocks[g.turn] = remaining;
      g.lastTickAt = now;
    } else {
      g.lastTickAt = now;
    }
  }
}

function onFlag(g: GameState, player: number, now: number) {
  const other = 1 - player;
  const [a, b] = scores(g);
  const mine = player === 0 ? a : b;
  const theirs = player === 0 ? b : a;
  if (g.status === "gouassou") {
    // Le temps du rattrapant tombe avant l'égalisation : le meneur gagne.
    finish(g, g.flagged ?? other, "rattrapage-echoue", now);
    return;
  }
  if (mine > theirs) {
    // Le meneur tombe au temps : Gouassou Time, l'adversaire continue seul.
    g.status = "gouassou";
    g.flagged = player;
    g.turn = other;
    g.lastTickAt = now;
    g.updatedAt = now;
    g.version++;
  } else {
    // À égalité ou en retard : défaite immédiate.
    finish(g, other, "temps-ecoule", now);
  }
}

export function occupied(g: GameState, x: number, y: number): boolean {
  return g.moves.some((m) => m.x === x && m.y === y);
}

// Carrés fermés par la pose en (x,y) pour `player`, sans muter l'état.
export function squaresClosedBy(g: GameState, x: number, y: number, player: number): { x: number; y: number }[] {
  const owned = new Set(g.moves.filter((m) => m.player === player).map((m) => `${m.x},${m.y}`));
  owned.add(`${x},${y}`);
  const out: { x: number; y: number }[] = [];
  for (const [cx, cy] of [[x - 1, y - 1], [x, y - 1], [x - 1, y], [x, y]]) {
    if (cx < 0 || cy < 0 || cx >= BOARD || cy >= BOARD) continue;
    if (g.squares.some((s) => s.x === cx && s.y === cy)) continue;
    if (
      owned.has(`${cx},${cy}`) && owned.has(`${cx + 1},${cy}`) &&
      owned.has(`${cx},${cy + 1}`) && owned.has(`${cx + 1},${cy + 1}`)
    ) out.push({ x: cx, y: cy });
  }
  return out;
}

export type MoveResult =
  | { ok: true; closed: Square[] }
  | { ok: false; error: string };

export function applyMove(g: GameState, player: number, x: number, y: number, now: number): MoveResult {
  settle(g, now);
  if (g.status !== "playing" && g.status !== "gouassou") return { ok: false, error: "La partie n'est pas en cours." };
  if (g.turn !== player) return { ok: false, error: "Ce n'est pas ton tour." };
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > BOARD || y > BOARD)
    return { ok: false, error: "Point hors du plateau." };
  if (occupied(g, x, y)) return { ok: false, error: "Cet angle est déjà pris." };

  const closedCells = squaresClosedBy(g, x, y, player);
  g.moves.push({ x, y, player });
  let nextNumber = scores(g)[player] + 1;
  const closed: Square[] = closedCells.map((c) => ({ ...c, player, number: nextNumber++ }));
  g.squares.push(...closed);
  g.lastTickAt = now;
  g.updatedAt = now;
  g.version++;

  const [a, b] = scores(g);
  if (g.status === "gouassou") {
    const trailerScore = player === 0 ? a : b;
    const leaderScore = player === 0 ? b : a;
    if (trailerScore >= leaderScore) {
      // Égalisation pendant le Gouassou Time : le rattrapant gagne.
      finish(g, player, "rattrapage-reussi", now);
      return { ok: true, closed };
    }
    if (g.moves.length >= TOTAL_POINTS) {
      // Grille pleine sans égalisation : le meneur gagne.
      finish(g, g.flagged ?? (1 - player), "plateau-plein-gouassou", now);
      return { ok: true, closed };
    }
    // Le rattrapant continue seul : le tour ne change pas.
    return { ok: true, closed };
  }

  if (g.moves.length >= TOTAL_POINTS) {
    finish(g, a === b ? -1 : a > b ? 0 : 1, "plateau-plein", now);
    return { ok: true, closed };
  }

  // Fermer un carré ne donne pas de tour supplémentaire.
  g.turn = 1 - player;
  return { ok: true, closed };
}

// Les deux présences confirmées : lance pile ou face + décompte.
export function maybeStartSequence(g: GameState, now: number, random: () => number = Math.random): boolean {
  if (g.status !== "waiting") return false;
  if (!g.seats[0] || !g.seats[1]) return false;
  if (!g.seats[0].present || !g.seats[1].present) return false;
  g.status = "starting";
  g.starter = random() < 0.5 ? 0 : 1;
  g.turn = g.starter;
  g.sequenceStartAt = now;
  g.playStartAt = now + START_SEQUENCE_MS;
  g.updatedAt = now;
  g.version++;
  return true;
}

export function resign(g: GameState, player: number, now: number): boolean {
  settle(g, now);
  if (g.status !== "playing" && g.status !== "gouassou" && g.status !== "starting") return false;
  finish(g, 1 - player, "abandon", now);
  return true;
}

// Revanche : couleurs échangées, plateau réinitialisé, retour en attente
// des deux présences pour un nouveau pile ou face.
export function resetForRematch(g: GameState, now: number) {
  const clock = CADENCES[g.cadence].clockMs;
  for (const seat of g.seats) {
    if (!seat) continue;
    seat.color = seat.color === "blue" ? "coral" : "blue";
    seat.present = false;
    seat.left = false;
    seat.rematch = false;
  }
  g.status = "waiting";
  g.moves = [];
  g.squares = [];
  g.clocks = [clock, clock];
  g.lastTickAt = null;
  g.starter = null;
  g.sequenceStartAt = null;
  g.playStartAt = null;
  g.flagged = null;
  g.winner = null;
  g.finishReason = null;
  g.updatedAt = now;
  g.version++;
}
