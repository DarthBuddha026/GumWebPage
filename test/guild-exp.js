// Self-check for leagueTools.guildExp (js/data.js). Run: node test/guild-exp.js
const assert = require("assert");
global.window = {};
require("../js/data.js");
const { guildExp, earnedAchievements, entryExp, purchaseExp } = window.leagueTools;
const cfg = window.LEAGUE_CONFIG;
const sorted = (list) => list.slice().sort();

const teams = new Map([["pa", "A"], ["pb", "B"], ["pc", "A"]]);
const skills = [{ name: "Rally", exp: 50 }, { name: "Fortify", exp: 100 }, { name: "Warcry", exp: 150 }];

// ----- Guild Skill EXP: sieges only, one result at a time, 0..300 -----
const sieges = [
  { winner: "A", loser: "B", attacker: "A", target: false }, // A attack win +20, B defend loss -8 (stops at 0)
  { winner: "A", loser: "B", attacker: "B", target: false }, // A defend win +16, B attack loss -4 (stays 0)
  { winner: "B", loser: "A", attacker: "B", target: true }, // B successful target +40 (not +20 on top), A defend loss -8
  { winner: "A", loser: "B", attacker: "B", target: true }, // B's target attack failed: a normal attack loss -4; A defend win +16
];
const s = guildExp(["A", "B"], sieges, { skills }, teams);
assert.strictEqual(s.get("A").skillExp, 20 + 16 - 8 + 16);
assert.strictEqual(s.get("B").skillExp, 36); // 0 -> 0 -> 40 -> 36: the early losses can't push it below 0
assert.strictEqual(s.get("A").siege, 44);
assert.strictEqual(s.get("A").exp, 0); // sieges give no Guild EXP
assert.strictEqual(s.get("A").unlocked, 0);

// Skill EXP stops at 300 and skills relock when it drops below their threshold.
const many = Array.from({ length: 20 }, () => ({ winner: "A", loser: "B", attacker: "A", target: true }));
const top = guildExp(["A", "B"], [...many, { winner: "B", loser: "A", attacker: "A", target: false }], { skills: [...skills, { name: "Last", exp: 300 }] }, teams).get("A");
assert.strictEqual(top.skillExp, 296); // 300 cap, then -4
assert.strictEqual(top.unlocked, 3);

// ----- Guild EXP from Weekly Pods and Grand Raids -----
assert.strictEqual(entryExp({ entries: 1 }, "pod", cfg), 2);
assert.strictEqual(entryExp({ entries: 2 }, "raid", cfg), 8);
// Handbook champion totals: member 10/20, Battle Master 15/30, Guild Leader 20/40 (plus the entry).
assert.strictEqual(entryExp({ entries: 1, champion: true, role: "member" }, "pod", cfg) - 2, 10);
assert.strictEqual(entryExp({ entries: 1, champion: true, role: "battle-master" }, "pod", cfg) - 2, 15);
assert.strictEqual(entryExp({ entries: 1, champion: true, role: "leader" }, "raid", cfg) - 4, 40);
// Everything stacks: double entry 4 + Swiss 10 + Champion 10 + leader 10 + bounties 5 + 10 = 49, doubled in a raid.
const big = { entries: 2, swiss: true, champion: true, role: "leader", defeated: [{ role: "battle-master" }, { role: "leader" }] };
assert.strictEqual(entryExp(big, "pod", cfg), 49);
assert.strictEqual(entryExp(big, "raid", cfg), 98);
// Bounty Guild: +10 per member, stacking with the Leader's +10 and the Battle Master's +5; a member pays nothing without it.
assert.strictEqual(entryExp({ entries: 1, defeated: [{ role: "member", bounty: true }] }, "pod", cfg), 12);
assert.strictEqual(entryExp({ entries: 1, defeated: [{ role: "battle-master", bounty: true }] }, "pod", cfg), 17);
assert.strictEqual(entryExp({ entries: 1, defeated: [{ role: "leader", bounty: true }] }, "pod", cfg), 22);
assert.strictEqual(entryExp({ entries: 1, defeated: [{ role: "member" }] }, "pod", cfg), 2);
// At a Grand Raid it doubles like the rest: entry 4, Bounty Guild member +20.
assert.strictEqual(entryExp({ entries: 1, defeated: [{ role: "member", bounty: true }] }, "raid", cfg), 24);
// Both entries of a double-entry Guild Leader in the Bounty Guild beaten: each entry pays.
assert.strictEqual(entryExp({ entries: 1, defeated: [{ role: "leader", bounty: true, times: 2 }] }, "pod", cfg), 42);
assert.strictEqual(entryExp({ entries: 1, defeated: [{ role: "battle-master", times: 2 }] }, "raid", cfg), 24);
// A champion from the Bounty Guild: +50 on top (+100 at a Grand Raid); the flag alone pays nothing without the title.
assert.strictEqual(entryExp({ entries: 1, champion: true, role: "member", bounty: true }, "pod", cfg), 62);
assert.strictEqual(entryExp({ entries: 1, champion: true, role: "leader", bounty: true }, "raid", cfg), 4 + 20 + 20 + 100);
assert.strictEqual(entryExp({ entries: 1, bounty: true }, "pod", cfg), 2);
// Beating the Tournament Organizer in a Grand Raid's Top Cut: +20 as is (not doubled); nothing at a Weekly Pod.
assert.strictEqual(entryExp({ entries: 1, beatOrganizer: true }, "raid", cfg), 4 + 20);
assert.strictEqual(entryExp({ entries: 1, beatOrganizer: true }, "pod", cfg), 2);

// ----- Shop support: 2 per full ₱500 on one receipt -----
assert.strictEqual(purchaseExp(499, cfg), 0);
assert.strictEqual(purchaseExp(500, cfg), 2);
assert.strictEqual(purchaseExp(999, cfg), 2);
assert.strictEqual(purchaseExp(1000, cfg), 4);
assert.strictEqual(purchaseExp(1499, cfg), 4);
assert.strictEqual(purchaseExp(2500, cfg), 10);

// ----- Everything together -----
const exp = {
  events: [
    { id: "e1", type: "pod", entries: [{ player: "pa", entries: 1, champion: true, role: "member" }, { player: "pb", entries: 1 }] },
    { id: "e2", type: "raid", entries: [{ player: "pc", entries: 1, swiss: true }, { player: "gone", entries: 1 }] }, // removed blader: ignored
  ],
  playerAchievements: { pa6: ["pa", "pc"], pa9: ["pb"], nope: ["pa"] }, // unknown ids are ignored; a tick on an `auto` achievement counts like any tick
  purchases: [{ guild: "A", amount: 1500 }, { guild: "B", amount: 600 }, { guild: "Gone", amount: 5000 }],
};
const all = guildExp(["A", "B"], [], exp, teams);
// pa6 ticked for pa and pc (+10 each); The Strongest for pa and Swiss King for pc come from the events (+5 each).
assert.deepStrictEqual(all.get("A").guild, { events: 12 + 24, achievements: 10 + 10 + 5 + 5, shop: 6 }); // ₱1,500 = 3 × ₱500
assert.strictEqual(all.get("A").exp, 72);
// King Slayer ticked for pb by hand (+5), though no event earned it.
assert.deepStrictEqual(all.get("B").guild, { events: 2, achievements: 5, shop: 2 });
// Each blader's share: events and achievements, not the guild's shop receipts.
assert.deepStrictEqual(all.get("A").members, { pa: 12 + 10 + 5, pc: 24 + 10 + 5 });
assert.deepStrictEqual(all.get("B").members, { pb: 2 + 5 });

// Achievements from events: each counts once however many events earn it, and only by the role recorded with the defeat.
const earned = earnedAchievements({
  events: [
    { type: "pod", entries: [{ player: "a", swiss: true, champion: true, role: "member", defeated: [{ player: "x", role: "leader" }] }, { player: "b", defeated: [{ player: "y", role: "battle-master" }] }, { player: "c", defeated: [{ player: "z", role: "member", bounty: true }] }] },
    { type: "raid", entries: [{ player: "a", swiss: true, champion: true, role: "leader", defeated: [{ player: "y", role: "leader" }] }] },
  ],
  playerAchievements: { pa6: ["t"], pa7: ["ticked"], pa9: ["ticked"] },
}, [], [], cfg);
assert.deepStrictEqual(earned.pa6, ["t"]);
// Ticks add to an auto achievement: earned from the events or ticked, once each.
assert.deepStrictEqual(earned.pa7, ["a", "ticked"]);
assert.deepStrictEqual(earned.pa8, ["a"]);
assert.deepStrictEqual(earned.pa9, ["a", "ticked"]);
assert.deepStrictEqual(earned.pa10, ["b"]);
assert.deepStrictEqual(earnedAchievements({}, [], [], cfg).pa7, []);

// Full Deployment: every active blader on the current roster in the same Grand Raid (any one of the four).
// Inactive bladers don't count or earn it.
const roster = [
  { key: "a1", team: "A", active: true }, { key: "a2", team: "A", active: true }, { key: "a3", team: "A", active: false },
  { key: "b1", team: "B", active: true }, { key: "b2", team: "B", active: true },
];
const raid = (...keys) => ({ type: "raid", entries: keys.map((player) => ({ player })) });
const raids = (n, ...keys) => Array.from({ length: n }, () => raid(...keys));
const full = (events) => sorted(earnedAchievements({ events }, [], roster, cfg).pa3);
assert.deepStrictEqual(earnedAchievements({ playerAchievements: { pa7: ["a", "a"] }, events: [{ type: "pod", entries: [{ player: "a", swiss: true }] }] }, [], [], cfg).pa7, ["a"]);
assert.deepStrictEqual(full([raid("a1", "a2", "b1")]), ["a1", "a2"]); // one raid is enough; b2 missed it, so nobody in B has it; a3 is inactive
assert.deepStrictEqual(full([raid("a1", "b1"), raid("a2", "b2")]), []); // each took part, but never all together
assert.deepStrictEqual(full([raid("a1"), raid("b1", "b2"), raid("a1", "a2")]), ["a1", "a2", "b1", "b2"]); // any of the raids
assert.deepStrictEqual(full([{ type: "pod", entries: [{ player: "a1" }, { player: "a2" }] }]), []); // pods don't count

// Achievements from siege scores. A leg: attacker A or B, bouts as [attacker's blader, defender's blader, attacker won?].
const leg = (week, round, attacker, defender, winner, bouts = []) => ({
  week, round, attacker, defender, winner,
  bouts: bouts.map(([p1, p2, won]) => ({ p1, p2, p1Pts: won ? 4 : 1, p2Pts: won ? 1 : 4 })),
});
const fromLegs = (legs) => earnedAchievements({}, legs, [], cfg);

// War Machine: three of the guild's attack legs won in a row, deployed in each. Legs elsewhere don't interrupt.
const three = [
  leg("w1", 1, "A", "B", "A", [["a1", "b1", true], ["a2", "b2", true]]),
  leg("w1", 1, "C", "D", "C", [["c1", "d1", true]]),
  leg("w1", 2, "A", "C", "A", [["a1", "c1", true], ["a2", "c2", true]]),
  leg("w2", 1, "A", "D", "A", [["a1", "d1", true], ["a3", "d2", true]]),
];
assert.deepStrictEqual(fromLegs(three).pa1, ["a1"]); // a2 has only played two, a3 one; the tick is ignored
assert.deepStrictEqual(fromLegs(three.slice(0, 3)).pa1, []); // only two so far
// A lost leg ends the run of those deployed in it, and one not scored yet ends everyone's.
assert.deepStrictEqual(fromLegs([three[0], leg("w1", 2, "A", "C", "C", [["a1", "c1", false]]), three[2], three[3]]).pa1, []);
assert.deepStrictEqual(fromLegs([three[0], leg("w1", 2, "A", "C", null), three[2], three[3]]).pa1, []);
// Sitting out doesn't: not a win the blader missed, a loss they missed, or a leg won by default (no bouts, nobody deployed).
const sitOut = [leg("w3", 1, "A", "B", "A", [["a2", "b1", true]])];
assert.deepStrictEqual(sorted(fromLegs([...three, ...sitOut]).pa1), ["a1", "a2"]); // a2 sat out the third and fourth
assert.deepStrictEqual(sorted(fromLegs([three[0], leg("w1", 2, "A", "C", "C", [["a3", "c1", false]]), three[2], three[3]]).pa1), ["a1"]);
assert.deepStrictEqual(fromLegs([three[0], leg("w1", 2, "A", "C", "A"), three[2], three[3]]).pa1, ["a1"]);
// Losing later doesn't take back a run already earned.
assert.deepStrictEqual(fromLegs([...three, leg("w3", 1, "A", "B", "B", [["a1", "b1", false]])]).pa1, ["a1"]);
// Fortress: the same for defense legs, on the defenders. Attacks in between don't interrupt it.
const held = [
  leg("w1", 1, "B", "A", "A", [["b1", "a1", false], ["b2", "a2", false]]),
  leg("w1", 1, "A", "B", "B", [["a1", "b1", false]]),
  leg("w1", 2, "C", "A", "A", [["c1", "a1", false], ["c2", "a2", true], ["c3", "a3", false]]),
  leg("w2", 1, "D", "A", "A", [["d1", "a1", false]]),
];
assert.deepStrictEqual(fromLegs(held).pa2, ["a1"]);
assert.deepStrictEqual(fromLegs(held).pa1, []);

// Perfect War: on the winning side of a leg, with no bout lost, attacking or defending.
assert.deepStrictEqual(sorted(fromLegs(held).pa4), ["a1", "a2", "b1"]); // the third leg dropped a bout, so a3 isn't in; b1 won leg two unbeaten
assert.deepStrictEqual(fromLegs([leg("w1", 1, "A", "B", "A", [["a1", "b1", true], ["a2", "b2", false], ["a3", "b3", true]])]).pa4, []);
assert.deepStrictEqual(fromLegs([leg("w1", 1, "A", "B", "A")]).pa4, []); // by default
assert.deepStrictEqual(fromLegs([leg("w1", 1, "A", "B", null, [])]).pa4, []);

// We Feast Tonight!: the blader's first deployment in a scored siege leg, whichever leg it is, won or lost.
assert.deepStrictEqual(sorted(fromLegs([leg("w1", 1, "A", "B", "A", [["a1", "b1", true]]), leg("w2", 3, "C", "A", "C", [["c1", "a9", true]])]).pa5), ["a1", "a9", "b1", "c1"]);
assert.deepStrictEqual(fromLegs([leg("w1", 1, "A", "B", null), leg("w1", 1, "B", "A", "A")]).pa5, []); // not scored yet, or by default

// Extreme Specialist: two rounds won by Xtreme Finish in one siege battle, by either blader.
const xtreme = (rounds) => fromLegs([{ ...leg("w1", 1, "A", "B", "A"), bouts: [{ p1: "a1", p2: "b1", p1Pts: 6, p2Pts: 3, rounds }] }]).pa6;
const X = (winner) => ({ winner, finish: "extreme" });
assert.deepStrictEqual(xtreme([X(1), X(2), X(1)]), ["a1"]);
assert.deepStrictEqual(sorted(xtreme([X(2), X(1), X(2), X(1)])), ["a1", "b1"]);
assert.deepStrictEqual(xtreme([X(1), { winner: 1, finish: "dq" }]), []);
// Bladers lined up for a battle left unplayed (the leg was already decided) count as deployed on the winning side only.
const decided = { ...leg("w1", 1, "A", "B", "A", [["a1", "b1", true], ["a2", "b2", true]]), unplayed: [{ p1: "a3", p2: "b3" }] };
assert.deepStrictEqual(sorted(fromLegs([decided]).pa4), ["a1", "a2", "a3"]);
assert.deepStrictEqual(sorted(fromLegs([decided, { ...leg("w1", 1, "B", "A", "B", [["b1", "a1", true]]), unplayed: [{ p1: "b4", p2: "a4" }] }]).pa5), ["a1", "a2", "a3", "b1", "b2", "b4"]); // b3 and a4 were lined up on the losing side
assert.deepStrictEqual(fromLegs([{ ...three[0], unplayed: [{ p1: "a3", p2: "b3" }] }, three[2], three[3]]).pa1, ["a1"]); // a3 now has three
// Unscored legs pay no Skill EXP.
assert.strictEqual(guildExp(["A", "B"], [leg("w1", 1, "A", "B", null)], {}, teams).get("A").skillExp, 0);

// Every blader can earn at most the 70 Achievement EXP the handbook allows.
assert.strictEqual(cfg.playerAchievements.reduce((n, a) => n + a.exp, 0), 70);

// ----- The itemised log the battle log shows -----
// Siege lines: the result, the change after clamping, the running Skill EXP and the skills crossed.
const logA = guildExp(["A", "B"], [...many.slice(0, 3), { winner: "B", loser: "A", attacker: "A", target: false }], { skills }, teams).get("A").log;
assert.deepStrictEqual(logA.map((l) => [l.result, l.applied, l.skillExp, l.unlocked, l.relocked]), [
  ["successfulTarget", 40, 40, [], []],
  ["successfulTarget", 40, 80, ["Rally"], []],
  ["successfulTarget", 40, 120, ["Fortify"], []],
  ["attackLoss", -4, 116, [], []],
]);
const logB = guildExp(["A", "B"], sieges.slice(0, 1), { skills }, teams).get("B").log;
assert.deepStrictEqual([logB[0].n, logB[0].applied], [-8, 0]); // a loss at 0 changes nothing
// Event lines carry each part (raid doubling included) and add up to the entry; the totals still match.
assert.deepStrictEqual(window.leagueTools.entryExpParts({ entries: 1, champion: true, role: "leader", defeated: [{ player: "x", role: "leader", bounty: true }] }, "raid", cfg), [
  { kind: "single", n: 4 }, { kind: "champion", n: 20 }, { kind: "champion-leader", n: 20 }, { kind: "bounty-leader", n: 20, player: "x" }, { kind: "bounty-guild", n: 20, player: "x" },
]);
const logAll = all.get("A").log;
assert.strictEqual(logAll.reduce((n, l) => n + l.n, 0), all.get("A").exp);
assert.deepStrictEqual(logAll.filter((l) => l.kind === "event").map((l) => [l.player, l.n, l.parts.reduce((n, p) => n + p.n, 0)]), [["pa", 12, 12], ["pc", 24, 24]]);
assert.deepStrictEqual(logAll.filter((l) => l.kind === "shop").map((l) => [l.player, l.n]), [[undefined, 6]]);
assert.strictEqual(logAll.filter((l) => l.kind === "achievement").length, 4);

// ----- EXP Rush (December): its values replace the usual ones; members pay, Swiss/Champion 20, 2nd–4th place -----
{
  const kinds = (en, type, date) => window.leagueTools.entryExpParts(en, type, cfg, date).map((p) => [p.kind, p.n]);
  const beat = { entries: 1, defeated: [{ player: "m", role: "member", times: 2 }, { player: "g", role: "member", bounty: true }, { player: "b", role: "battle-master" }, { player: "l", role: "leader", bounty: true }] };
  // Pod: entry 2, members 2+2, Bounty Guild member 2+10, Battle Master 5, Guild Leader 10+10.
  assert.strictEqual(entryExp(beat, "pod", cfg, "2026-12-05"), 2 + 2 * 2 + 12 + 5 + 20);
  assert.strictEqual(entryExp(beat, "raid", cfg, "2026-12-20"), 2 * (2 + 2 * 2 + 12 + 5 + 20));
  // November: usual values, a plain member defeat pays nothing.
  assert.strictEqual(entryExp(beat, "pod", cfg, "2026-11-30"), 2 + 10 + 5 + 20);
  assert.strictEqual(entryExp(beat, "pod", cfg), 2 + 10 + 5 + 20);
  // Swiss King and Champion pay 20 in December (10 otherwise); the Champion's role and Bounty Guild bonuses stay.
  const champ = { entries: 1, swiss: true, champion: true, role: "leader", bounty: true };
  assert.deepStrictEqual(kinds(champ, "pod", "2026-12-05"), [["single", 2], ["swiss", 20], ["champion", 20], ["champion-leader", 10], ["champion-bounty", 50]]);
  assert.strictEqual(entryExp(champ, "pod", cfg, "2026-11-05"), 2 + 10 + 10 + 10 + 50);
  // Places 2–4 pay only in December.
  assert.deepStrictEqual([2, 3, 4].map((place) => entryExp({ entries: 1, place }, "pod", cfg, "2026-12-05")), [17, 12, 7]);
  assert.strictEqual(entryExp({ entries: 1, place: 2 }, "raid", cfg, "2026-12-05"), 34);
  assert.strictEqual(entryExp({ entries: 1, place: 2 }, "pod", cfg, "2026-11-05"), 2);
  // Achievements only read Guild Leader / Battle Master defeats: member defeats unlock nothing.
  assert.deepStrictEqual(earnedAchievements({ events: [{ type: "pod", date: "2026-12-05", entries: [{ player: "a", entries: 1, defeated: [{ player: "m", role: "member" }] }] }] }, [], [], cfg).pa9, []);
  // guildExp pays by the event's date.
  const rushed = guildExp(["A"], [], { events: [{ type: "pod", date: "2026-12-05", entries: [{ player: "a", entries: 1, place: 3 }] }] }, new Map([["a", "A"]])).get("A");
  assert.strictEqual(rushed.exp, 12);
}

// ----- Guild Quests: I, II and IV from the records, plus the organizers' ticks -----
{
  const { earnedQuests } = window.leagueTools;
  const qp = ["a1", "a2", "a3", "a4", "a5", "b1", "b2", "b3"].map((key) => ({ key, team: key[0].toUpperCase() }));
  const ev = (type, keys) => ({ type, entries: keys.map((player) => ({ player, entries: 1 })) });
  // II: A has 5 members in one raid (a double-listed blader counts once); B has 3.
  // IV: B has 3 members in two pods; A only in one.
  const quests = { events: [ev("raid", ["a1", "a2", "a3", "a4", "a5", "a5", "b1", "b2", "b3"]), ev("pod", ["b1", "b2", "b3", "a1", "a2", "a3"]), ev("pod", ["b1", "b2", "b3", "a1"])], quests: { q3: ["B"], q2: ["B"] } };
  // I: A plays scored legs in 3 siege weeks; B plays 2 and loses one by default (doesn't count), C wins one by default (counts).
  const leg = (week, attacker, defender, winner, played = true) => ({ week, attacker, defender, winner, bouts: played ? [{}] : [] });
  const qlegs = [leg("s1", "A", "B", "A"), leg("s2", "A", "B", "B"), leg("s3", "A", "C", "A"), leg("s3", "B", "C", "C", false), leg("s1", "C", "D", "C", false), leg("s2", "C", "D", "C", false), leg("s4", "A", "D", null)];
  const got = earnedQuests(quests, qlegs, qp);
  assert.deepStrictEqual([got.q1, got.q2.sort(), got.q3, got.q4], [["A", "C"], ["A", "B"], ["B"], ["B"]]);
}

console.log("guildExp ok");
