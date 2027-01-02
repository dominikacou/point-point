// Tests du moteur : règles, pendules, Gouassou Time. Lancer : npm run test:engine
import assert from "node:assert";
import {
  applyMove, maybeStartSequence, newGame, resetForRematch, resign, settle,
  type GameState, type Seat,
} from "../lib/engine";

let passed = 0;
function check(name: string, fn: () => void) {
  fn(); passed++; console.log("✓", name);
}
function seat(name: string, color: "blue" | "coral"): Seat {
  return { playerKey: name, secretHash: "x", name, color, present: true, lastSeenAt: 0, left: false, rematch: false };
}
function startedGame(cadence: "chap" | "classic" = "chap", starter = 0): GameState {
  const g = newGame("g1", "ABCDE", cadence, 0);
  g.seats = [seat("A", "blue"), seat("B", "coral")];
  maybeStartSequence(g, 0, () => (starter === 0 ? 0.1 : 0.9));
  settle(g, g.playStartAt!);
  return g;
}

check("pile ou face seulement quand les deux sont présents", () => {
  const g = newGame("g", null, "chap", 0);
  g.seats = [seat("A", "blue"), null];
  assert.equal(maybeStartSequence(g, 0), false);
  g.seats[1] = { ...seat("B", "coral"), present: false };
  assert.equal(maybeStartSequence(g, 0), false);
  g.seats[1].present = true;
  assert.equal(maybeStartSequence(g, 0, () => 0.1), true);
  assert.equal(g.status, "starting");
  // Aucun coup pendant la séquence.
  assert.equal(applyMove(g, 0, 0, 0, 1000).ok, false);
  settle(g, g.playStartAt!);
  assert.equal(g.status, "playing");
  assert.equal(g.turn, 0);
});

check("carré fermé numéroté, pas de tour supplémentaire", () => {
  const g = startedGame();
  const t = g.playStartAt!;
  assert.ok(applyMove(g, 0, 0, 0, t + 1).ok);
  assert.ok(applyMove(g, 1, 5, 5, t + 2).ok);
  assert.ok(applyMove(g, 0, 1, 0, t + 3).ok);
  assert.ok(applyMove(g, 1, 6, 5, t + 4).ok);
  assert.ok(applyMove(g, 0, 0, 1, t + 5).ok);
  assert.ok(applyMove(g, 1, 5, 6, t + 6).ok);
  const r = applyMove(g, 0, 1, 1, t + 7);
  assert.ok(r.ok && r.closed.length === 1 && r.closed[0].number === 1);
  assert.equal(g.turn, 1); // pas de tour bonus
  // Angle occupé et hors plateau refusés, hors tour refusé.
  assert.equal(applyMove(g, 1, 1, 1, t + 8).ok, false);
  assert.equal(applyMove(g, 1, 11, 0, t + 8).ok, false);
  assert.equal(applyMove(g, 0, 3, 3, t + 8).ok, false);
});

check("deux carrés fermés d'un coup", () => {
  const g = startedGame("classic");
  const t = g.playStartAt!;
  const seq: [number, number, number][] = [
    [0, 0, 0], [1, 9, 9], [0, 1, 0], [1, 9, 8], [0, 2, 0], [1, 8, 9],
    [0, 0, 1], [1, 8, 8], [0, 2, 1], [1, 7, 9],
  ];
  seq.forEach(([p, x, y], i) => assert.ok(applyMove(g, p, x, y, t + i).ok));
  const r = applyMove(g, 0, 1, 1, t + 20);
  assert.ok(r.ok && r.closed.length === 2);
  assert.deepEqual(r.ok ? r.closed.map((s) => s.number) : [], [1, 2]);
});

check("chute de temps à égalité = défaite immédiate", () => {
  const g = startedGame();
  settle(g, g.playStartAt! + 61_000);
  assert.equal(g.status, "finished");
  assert.equal(g.winner, 1);
});

check("Gouassou Time complet (meneur tombe, rattrapant égalise)", () => {
  const g = startedGame();
  const t = g.playStartAt!;
  const seq: [number, number, number][] = [
    [0, 0, 0], [1, 5, 5], [0, 1, 0], [1, 6, 5], [0, 0, 1], [1, 8, 8], [0, 1, 1], [1, 9, 9],
  ];
  seq.forEach(([p, x, y], i) => assert.ok(applyMove(g, p, x, y, t + i * 100).ok));
  assert.equal(g.turn, 0);
  // Le meneur (1-0) laisse son temps tomber.
  settle(g, t + 1000 + 61_000);
  assert.equal(g.status, "gouassou");
  assert.equal(g.flagged, 0);
  assert.equal(g.turn, 1);
  // Le meneur ne peut plus jouer.
  assert.equal(applyMove(g, 0, 3, 3, t + 62_500).ok, false);
  // Le rattrapant joue seul et ferme son carré : égalisation = victoire.
  const base = t + 63_000;
  assert.ok(applyMove(g, 1, 5, 6, base).ok);
  assert.equal(g.turn, 1);
  const r = applyMove(g, 1, 6, 6, base + 500);
  assert.ok(r.ok);
  assert.equal(g.status, "finished");
  assert.equal(g.winner, 1);
  assert.equal(g.finishReason, "rattrapage-reussi");
});

check("Gouassou Time : temps du rattrapant écoulé = meneur gagne", () => {
  const g = startedGame();
  const t = g.playStartAt!;
  const seq: [number, number, number][] = [
    [0, 0, 0], [1, 5, 5], [0, 1, 0], [1, 6, 5], [0, 0, 1], [1, 8, 8], [0, 1, 1], [1, 9, 9],
  ];
  seq.forEach(([p, x, y], i) => assert.ok(applyMove(g, p, x, y, t + i * 100).ok));
  settle(g, t + 1000 + 61_000);
  assert.equal(g.status, "gouassou");
  settle(g, t + 1000 + 61_000 + 61_000);
  assert.equal(g.status, "finished");
  assert.equal(g.winner, 0);
  assert.equal(g.finishReason, "rattrapage-echoue");
});

check("abandon et revanche (couleurs échangées)", () => {
  const g = startedGame();
  assert.ok(resign(g, 1, g.playStartAt! + 10));
  assert.equal(g.winner, 0);
  resetForRematch(g, 999_000);
  assert.equal(g.status, "waiting");
  assert.equal(g.seats[0]!.color, "coral");
  assert.equal(g.seats[1]!.color, "blue");
  assert.equal(g.moves.length, 0);
  assert.equal(g.seats[0]!.present, false);
});

check("Classic plateau plein", () => {
  const g = startedGame("classic");
  const t = g.playStartAt!;
  let p = 0;
  for (let y = 0; y <= 10; y++) for (let x = 0; x <= 10; x++) {
    const r = applyMove(g, p, x, y, t + x + y * 20);
    assert.ok(r.ok, `coup ${x},${y}`);
    p = 1 - p;
  }
  assert.equal(g.status, "finished");
  assert.equal(g.finishReason, "plateau-plein");
  assert.equal(g.moves.length, 121);
});

check("requête retardée : le temps n'est jamais décompté deux fois", () => {
  const g = startedGame();
  const t0 = g.playStartAt!;
  settle(g, t0 + 10_000); // 10 s écoulées pour le joueur au trait
  assert.equal(g.clocks[0], 50_000);
  settle(g, t0 + 2_000); // horodatage périmé (file d'attente serveur)
  assert.equal(g.clocks[0], 50_000);
  settle(g, t0 + 11_000); // 1 s de plus, pas 9
  assert.equal(g.clocks[0], 49_000);
  assert.equal(g.status, "playing");
});

check("gouassou : grille pleine sans égalisation, le meneur gagne", () => {
  const g = startedGame();
  // Remplir presque tout le plateau, meneur = joueur 0 tombé au temps.
  g.status = "gouassou"; g.flagged = 0; g.turn = 1; g.lastTickAt = g.playStartAt;
  g.squares = [{ x: 0, y: 0, player: 0, number: 1 }, { x: 1, y: 0, player: 0, number: 2 }];
  g.moves = [];
  for (let x = 0; x <= 10; x++) for (let y = 0; y <= 10; y++)
    if (!(x === 10 && y === 10)) g.moves.push({ x, y, player: 1 });
  const res = applyMove(g, 1, 10, 10, g.playStartAt! + 1000);
  assert.equal(res.ok, true);
  assert.equal(g.status, "finished");
  assert.equal(g.winner, 0);
});

console.log(`\n${passed} tests moteur OK`);
