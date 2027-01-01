import { NextRequest, NextResponse } from "next/server";
import { getDb, withLock, hashSecret, newId, newRoomCode, type QueryFn } from "@/lib/db";
import {
  applyMove, maybeStartSequence, newGame, resetForRematch, resign, settle,
  type Cadence, type GameState, type Seat,
} from "@/lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  type: string;
  playerKey?: string;
  secret?: string;
  name?: string;
  cadence?: string;
  code?: string;
  gameId?: string;
  x?: number;
  y?: number;
}

function cleanName(name?: string): string {
  const n = (name || "").trim().slice(0, 20);
  return n || `Joueur ${Math.floor(10 + Math.random() * 90)}`;
}
function cleanCadence(c?: string): Cadence {
  return c === "rapide" || c === "classic" ? c : "chap";
}

function makeSeat(playerKey: string, secret: string, name: string, color: "blue" | "coral", now: number): Seat {
  return {
    playerKey, secretHash: hashSecret(secret), name, color,
    present: false, lastSeenAt: now, left: false, rematch: false,
  };
}

function seatIndex(g: GameState, playerKey: string, secret: string): number {
  const hash = hashSecret(secret);
  return g.seats.findIndex((s) => s && s.playerKey === playerKey && s.secretHash === hash);
}

function publicGame(g: GameState, you: number) {
  return {
    id: g.id, code: g.code, cadence: g.cadence, status: g.status,
    seats: g.seats.map((s) => s && {
      name: s.name, color: s.color, present: s.present,
      lastSeenAt: s.lastSeenAt, left: s.left, rematch: s.rematch,
    }),
    moves: g.moves, squares: g.squares, turn: g.turn, clocks: g.clocks,
    starter: g.starter, sequenceStartAt: g.sequenceStartAt, playStartAt: g.playStartAt,
    flagged: g.flagged, winner: g.winner, finishReason: g.finishReason,
    version: g.version, you,
  };
}

async function loadGame(q: QueryFn, id: string, lock = false): Promise<GameState | null> {
  const r = await q<{ state: GameState }>(
    `SELECT state FROM games WHERE id = $1 ${lock ? "FOR UPDATE" : ""}`, [id]);
  return r.rows[0]?.state ?? null;
}

async function saveGame(q: QueryFn, g: GameState) {
  await q(
    `INSERT INTO games (id, code, status, cadence, state, updated_at)
     VALUES ($1,$2,$3,$4,$5, now())
     ON CONFLICT (id) DO UPDATE SET code=$2, status=$3, cadence=$4, state=$5, updated_at=now()`,
    [g.id, g.code, g.status, g.cadence, JSON.stringify(g)]);
}

async function findActiveGameFor(q: QueryFn, playerKey: string, secret: string): Promise<GameState | null> {
  const r = await q<{ state: GameState }>(
    `SELECT state FROM games WHERE status IN ('waiting','starting','playing','gouassou')
     ORDER BY updated_at DESC LIMIT 200`);
  for (const row of r.rows) {
    if (seatIndex(row.state, playerKey, secret) >= 0) return row.state;
  }
  return null;
}

export async function POST(req: NextRequest) {
  let body: Body;
  try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: "Requête invalide." }, { status: 400 }); }
  const playerKey = (body.playerKey || "").slice(0, 80);
  const secret = (body.secret || "").slice(0, 120);
  if (!playerKey || !secret) return NextResponse.json({ ok: false, error: "Joueur inconnu." }, { status: 400 });

  try {
    const result = await withLock(async () => {
      const db = await getDb();
      let now = Date.now();
      return db.transaction(async (q) => {
        const reply = (g: GameState, you: number, extra: object = {}) =>
          ({ ok: true, game: publicGame(g, you), serverNow: Date.now(), ...extra });
        const fail = (error: string, status = 400) => ({ ok: false, error, status });

        switch (body.type) {
          case "createRoom": {
            const existing = await findActiveGameFor(q, playerKey, secret);
            if (existing) return reply(existing, seatIndex(existing, playerKey, secret));
            let g: GameState | null = null;
            for (let i = 0; i < 8 && !g; i++) {
              const code = newRoomCode();
              const clash = await q("SELECT id FROM games WHERE code = $1 AND status NOT IN ('finished','cancelled')", [code]);
              if (clash.rows.length) continue;
              g = newGame(newId(), code, cleanCadence(body.cadence), now);
            }
            if (!g) return fail("Impossible de créer le salon, réessaie.");
            g.seats[0] = makeSeat(playerKey, secret, cleanName(body.name), "blue", now);
            await saveGame(q, g);
            return reply(g, 0);
          }

          case "joinRoom": {
            const code = (body.code || "").trim().toUpperCase();
            const r = await q<{ state: GameState }>(
              "SELECT state FROM games WHERE code = $1 AND status <> 'cancelled' ORDER BY updated_at DESC LIMIT 1 FOR UPDATE", [code]);
            const g = r.rows[0]?.state;
            if (!g) return fail("Salon introuvable. Vérifie le code du salon.", 404);
            const mine = seatIndex(g, playerKey, secret);
            if (mine >= 0) {
              // Retour dans le lobby après l'avoir quitté (lien partagé) :
              // on efface le départ pour que la revanche redevienne possible.
              if (g.seats[mine]!.left) {
                g.seats[mine]!.left = false; g.updatedAt = now; g.version++;
                await saveGame(q, g);
              }
              return reply(g, mine);
            }
            if (g.seats[0] && g.seats[1]) {
              // Partie terminée et un siège libéré : le lien permet de reprendre la place.
              const free = g.status === "finished" ? g.seats.findIndex((st) => st?.left) : -1;
              if (free < 0) return fail("Ce salon est déjà complet.");
              const color = g.seats[free]!.color;
              g.seats[free] = makeSeat(playerKey, secret, cleanName(body.name), color, now);
              g.seats.forEach((st) => { if (st) st.rematch = false; });
              g.updatedAt = now; g.version++;
              await saveGame(q, g);
              return reply(g, free);
            }
            const idx = g.seats[0] ? 1 : 0;
            g.seats[idx] = makeSeat(playerKey, secret, cleanName(body.name), idx === 0 ? "blue" : "coral", now);
            g.updatedAt = now; g.version++;
            await saveGame(q, g);
            return reply(g, idx);
          }

          case "findMatch": {
            // Réconciliation : déjà assis dans une partie active → on y retourne.
            const existing = await findActiveGameFor(q, playerKey, secret);
            if (existing && existing.status === "waiting" && !(existing.seats[0] && existing.seats[1])) {
              // Salon entre amis abandonné en attente : la recherche publique
              // ne doit pas y ramener (et son code ne doit pas réapparaître).
              existing.status = "cancelled"; existing.version++; existing.updatedAt = now;
              await saveGame(q, existing);
              await q("DELETE FROM match_queue WHERE game_id = $1", [existing.id]);
            } else if (existing) {
              settle(existing, now);
              await saveGame(q, existing);
              return reply(existing, seatIndex(existing, playerKey, secret));
            }
            const cadence = cleanCadence(body.cadence);
            const name = cleanName(body.name);
            // Un partenaire en attente sur la même cadence ?
            const partner = await q<{ player_key: string; secret_hash: string; name: string }>(
              `SELECT player_key, secret_hash, name FROM match_queue
               WHERE cadence = $1 AND player_key <> $2 AND game_id IS NULL
                 AND updated_at > now() - interval '20 seconds'
               ORDER BY updated_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED`,
              [cadence, playerKey]);
            if (partner.rows.length) {
              const p = partner.rows[0];
              const g = newGame(newId(), null, cadence, now);
              g.seats[0] = { playerKey: p.player_key, secretHash: p.secret_hash, name: p.name, color: "blue", present: false, lastSeenAt: now, left: false, rematch: false };
              g.seats[1] = makeSeat(playerKey, secret, name, "coral", now);
              await saveGame(q, g);
              await q("UPDATE match_queue SET game_id = $1, updated_at = now() WHERE player_key IN ($2,$3)",
                [g.id, p.player_key, playerKey]);
              // S'assurer que notre propre ligne existe aussi.
              await q(
                `INSERT INTO match_queue (player_key, secret_hash, name, cadence, game_id, updated_at)
                 VALUES ($1,$2,$3,$4,$5, now())
                 ON CONFLICT (player_key) DO UPDATE SET secret_hash=$2, name=$3, cadence=$4, game_id=$5, updated_at=now()`,
                [playerKey, hashSecret(secret), name, cadence, g.id]);
              return reply(g, 1);
            }
            await q(
              `INSERT INTO match_queue (player_key, secret_hash, name, cadence, game_id, updated_at)
               VALUES ($1,$2,$3,$4,NULL, now())
               ON CONFLICT (player_key) DO UPDATE SET secret_hash=$2, name=$3, cadence=$4, game_id=NULL, updated_at=now()`,
              [playerKey, hashSecret(secret), name, cadence]);
            return { ok: true, searching: true, serverNow: Date.now() };
          }

          case "cancelSearch": {
            const existing = await findActiveGameFor(q, playerKey, secret);
            if (existing) return reply(existing, seatIndex(existing, playerKey, secret));
            await q("DELETE FROM match_queue WHERE player_key = $1 AND secret_hash = $2",
              [playerKey, hashSecret(secret)]);
            return { ok: true, searching: false, serverNow: Date.now() };
          }

          case "sync": case "move": case "resign": case "rematch":
          case "leave": case "returnLobby": case "abandonWaiting": {
            if (!body.gameId) return fail("Partie manquante.");
            const g = await loadGame(q, body.gameId, true);
            if (!g) return fail("Partie introuvable.", 404);
            // Horloge fraîche après l'attente du verrou : un `now` capturé
            // avant la file d'attente ferait reculer les pendules.
            now = Date.now();
            const you = seatIndex(g, playerKey, secret);
            if (you < 0) return fail("Tu n'es pas joueur de cette partie.", 403);
            const seat = g.seats[you]!;
            const other = g.seats[1 - you];

            if (body.type === "sync") {
              const versionBefore = g.version;
              const wasPresent = seat.present;
              seat.present = true;
              maybeStartSequence(g, now);
              settle(g, now);
              // Chemin rapide : rien n'a changé, on répond sans écrire en base
              // (les pendules se recalculent depuis lastTickAt au prochain appel).
              if (g.version === versionBefore && wasPresent && now - seat.lastSeenAt < 3000) {
                return reply(g, you);
              }
              seat.lastSeenAt = now;
            } else if (body.type === "move") {
              seat.present = true; seat.lastSeenAt = now;
              const r = applyMove(g, you, body.x ?? -1, body.y ?? -1, now);
              if (!r.ok) { await saveGame(q, g); return { ...fail(r.error), game: publicGame(g, you), serverNow: Date.now() }; }
              await saveGame(q, g);
              return reply(g, you, { closed: r.closed });
            } else if (body.type === "resign") {
              resign(g, you, now);
            } else if (body.type === "rematch") {
              settle(g, now);
              if (g.status !== "finished") return fail("La partie n'est pas terminée.");
              if (other?.left) return fail("Ton adversaire a quitté le lobby.");
              seat.rematch = true;
              seat.left = false;
              g.version++; // sinon un sync en vol écrase la demande côté client
              if (other?.rematch) resetForRematch(g, now);
            } else if (body.type === "leave") {
              settle(g, now);
              if (g.status === "playing" || g.status === "gouassou" || g.status === "starting") resign(g, you, now);
              seat.left = true;
              seat.rematch = false;
              seat.present = false;
              g.version++;
            } else if (body.type === "returnLobby") {
              seat.left = false;
              seat.present = true;
              seat.lastSeenAt = now;
              maybeStartSequence(g, now);
              settle(g, now);
            } else if (body.type === "abandonWaiting") {
              if (g.status === "waiting") {
                g.status = "cancelled";
                g.version++; g.updatedAt = now;
                await q("DELETE FROM match_queue WHERE game_id = $1", [g.id]);
              }
            }
            await saveGame(q, g);
            return reply(g, you);
          }

          default:
            return fail("Action inconnue.");
        }
      });
    });

    const status = (result as { status?: number }).status ?? 200;
    return NextResponse.json(result, { status });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ ok: false, error: "Erreur serveur, réessaie." }, { status: 500 });
  }
}
