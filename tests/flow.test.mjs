// Flux complet à deux joueurs via l'API HTTP. Lancer l'app puis :
// BASE_URL=http://localhost:3000 npm run test:flow
import assert from "node:assert";

const BASE = process.env.BASE_URL || "http://localhost:3000";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
function ok(name) { passed++; console.log("✓", name); }

function player(name) {
  return { name, key: crypto.randomUUID(), secret: crypto.randomUUID() + crypto.randomUUID() };
}
async function act(p, type, extra = {}) {
  const res = await fetch(`${BASE}/api/action`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type, playerKey: p.key, secret: p.secret, name: p.name, ...extra }),
  });
  return res.json();
}
async function waitStatus(p, gameId, status, timeout = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const d = await act(p, "sync", { gameId });
    if (d.game?.status === status) return d.game;
    await sleep(300);
  }
  throw new Error(`statut ${status} non atteint`);
}

// --- Salon entre amis ---
const a = player("Maudia225"), b = player("Testeur");
let d = await act(a, "createRoom", { cadence: "classic" });
assert.ok(d.ok && d.game.code, "création salon");
const code = d.game.code, roomId = d.game.id;
ok(`salon créé, mot du salon ${code}`);

d = await act(b, "joinRoom", { code: "XXXXX" });
assert.equal(d.ok, false);
ok("mauvais mot du salon refusé");

const intruder = player("Intrus");
d = await act(intruder, "sync", { gameId: roomId });
assert.equal(d.ok, false);
ok("non-joueur ne lit pas l'état");

d = await act(b, "joinRoom", { code });
assert.ok(d.ok && d.game.you === 1);
ok("jonction par mot du salon");

// Présences des deux côtés → pile ou face → décompte → jeu.
await act(a, "sync", { gameId: roomId });
d = await act(b, "sync", { gameId: roomId });
assert.equal(d.game.status, "starting");
ok("pile ou face après les deux présences");

let game = await waitStatus(a, roomId, "playing");
await act(b, "sync", { gameId: roomId });
const starter = game.starter;
const first = starter === 0 ? a : b, second = starter === 0 ? b : a;
ok(`partie démarrée, siège ${starter} commence`);

// Hors tour refusé.
d = await act(second, "move", { gameId: roomId, x: 0, y: 0 });
assert.equal(d.ok, false);
ok("coup hors tour refusé");

// Le premier ferme un carré, sans tour bonus.
const seq = [
  [first, 0, 0], [second, 5, 5], [first, 1, 0], [second, 6, 5],
  [first, 0, 1], [second, 5, 6], [first, 1, 1],
];
for (const [p, x, y] of seq) {
  d = await act(p, "move", { gameId: roomId, x, y });
  assert.ok(d.ok, `coup ${x},${y} : ${d.error || ""}`);
}
assert.equal(d.game.squares.length, 1);
assert.equal(d.game.squares[0].number, 1);
assert.equal(d.game.turn, 1 - starter);
ok("carré fermé numéroté 1, pas de tour supplémentaire");

// Abandon → écran de fin stable des deux côtés.
d = await act(second, "resign", { gameId: roomId });
assert.equal(d.game.status, "finished");
assert.equal(d.game.winner, starter);
d = await act(first, "sync", { gameId: roomId });
assert.equal(d.game.status, "finished");
ok("abandon, fin visible des deux côtés");

// Revanche : notification puis acceptation, couleurs échangées.
const colorBefore = d.game.seats[0].color;
d = await act(first, "rematch", { gameId: roomId });
assert.equal(d.game.seats[starter].rematch, true);
d = await act(second, "sync", { gameId: roomId });
assert.equal(d.game.seats[starter].rematch, true);
ok("bandeau revanche visible chez l'adversaire");
d = await act(second, "rematch", { gameId: roomId });
assert.equal(d.game.status, "waiting");
assert.equal(d.game.moves.length, 0);
assert.notEqual(d.game.seats[0].color, colorBefore);
ok("revanche acceptée, couleurs échangées, plateau réinitialisé");

// Nouveau pile ou face après les deux présences, puis départ du lobby.
await act(a, "sync", { gameId: roomId });
await act(b, "sync", { gameId: roomId });
game = await waitStatus(a, roomId, "playing");
await act(b, "sync", { gameId: roomId });
d = await act(a, "resign", { gameId: roomId });
assert.equal(d.game.status, "finished");
d = await act(a, "leave", { gameId: roomId });
assert.equal(d.game.seats[0].left, true);
d = await act(b, "sync", { gameId: roomId });
assert.equal(d.game.seats[0].left, true);
d = await act(b, "rematch", { gameId: roomId });
assert.equal(d.ok, false);
ok("départ du lobby signalé, revanche impossible");

// --- Recherche d'adversaire ---
const c = player("Chercheur1"), e = player("Chercheur2");
d = await act(c, "findMatch", { cadence: "chap" });
assert.equal(d.searching, true);
ok("premier joueur en recherche");
d = await act(e, "findMatch", { cadence: "chap" });
assert.ok(d.game && d.game.seats[0] && d.game.seats[1]);
const matchId = d.game.id;
ok("appariement atomique");
d = await act(c, "findMatch", { cadence: "chap" });
assert.equal(d.game?.id, matchId);
ok("réconciliation : le premier retrouve la même partie, pas de boucle");

// Annulation de recherche.
const f = player("Solitaire");
d = await act(f, "findMatch", { cadence: "rapide" });
assert.equal(d.searching, true);
d = await act(f, "cancelSearch");
assert.equal(d.searching, false);
ok("annulation de recherche");

// Pas d'auto-appariement.
const g1 = player("Solo");
await act(g1, "findMatch", { cadence: "classic" });
d = await act(g1, "findMatch", { cadence: "classic" });
assert.equal(d.searching, true);
await act(g1, "cancelSearch");
ok("pas d'auto-appariement");

console.log(`\n${passed} étapes de flux OK`);
