# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

GUM Guild Wars: a static, installable (PWA) dashboard for a Beyblade league. It shows standings, MVP rankings, finish stats, a battle log and a guild territory map. It uses plain HTML/CSS/vanilla JS with no build step, no package manager and no tests. It deploys to Vercel as a static site (`.vercel` is gitignored).

The league admin (organizer login, guild/blader editing, schedule, score entry) and its `/api` used to live here. It is now a separate, private project, and this repo only *reads* from it. **This repo is public: never write the admin's address, domain or repository name anywhere in it** (code, comments, docs, commit messages). The public site must not reveal where the admin is; the address lives only in the Vercel env var `ADMIN_ORIGIN` and a local, gitignored `.env.local`.

## Running locally

Serve the folder over HTTP rather than opening `index.html` as a `file://`. The service worker only registers on `http(s)`, and `fetch` needs a real origin:

```
node dev.mjs     # http://localhost:5500; runs middleware.js, so /api/league works (needs ADMIN_ORIGIN in .env.local)
```

Third-party libraries load from CDNs: Leaflet and markercluster (unpkg/cdnjs), Font Awesome, Google Fonts, and html2canvas, which is fetched lazily the first time a profile is shared.

## Architecture

The scripts load in order with `defer`. Each file is an IIFE that communicates through `window` globals:

- **`js/data.js`** holds `window.LEAGUE_CONFIG`: branding, bracket links, scoring rules (`finishPoints`, `pointsToWin`), eligibility thresholds (`minGames`, `eligibilityAttendance`), the map's default view and `leagueUrl`. It holds no league data.
- **`js/app.js`** contains all the app logic in one closure, built around a single `state` object. Its pipeline is `init → loadData → applyBranding → buildModel → renderDashboard`.

### Data source

All league data (guilds, bladers, the schedule and results) comes from `/api/league` on this site (`CFG.leagueUrl`). `middleware.js` answers `/api/league` and `/api/image` (GET only) by fetching them from `ADMIN_ORIGIN` and passing on only `content-type`, `cache-control` and `x-content-type-options`, so the browser never contacts the admin. The service worker skips `/api/`. The site has no sample or fallback data. `fetchLeague()` tries twice with a 10s timeout each; if both fail, a full-screen error replaces the page. While loading, the containers in `index.html` show `.skel` skeleton placeholders that the renders overwrite.

`leagueToRaw()` converts the admin's `{season, results, guilds, players}` into the raw shape that `buildModel()` uses. Only matches with `status: "final"` (bouts) or `"default"` (forfeit winner) count. Image refs (`/api/image?id=…`) stay relative, so they load from this site through the middleware.

The **raw shape** is `{ updatedAt, weeks: [{label, date, location, poster, time, fee, link, description, progress}], teams, players, matches: [{id, week, bracket, team1, team2, bouts: [{p1, p2, p1Pts, p2Pts, rounds: [{winner, finish}]}], defaultWinner?}] }`. `buildModel()` derives all stats from it: per-player `overall`/`weekly` stat lines, MVP score, qualification, and team records. Every render function has to cope with an empty season (guilds but no bladers, weeks or matches).

### Guild EXP
The scoring follows the GGW2 handbook, and its values live in `data.js` (`eventExp`, `shopExp`, `playerAchievements`, `siegeSkillExp`, `skillExpMax`), which the admin also loads, so both sites always agree. The league response carries `exp`: the required Guild EXP (`cap`), up to 3 guild skills, Weekly Pod / Grand Raid `events` (each blader's entries, Swiss, Champion and Top Cut defeats, with roles recorded on the event date; a defeat's `bounty` marks a member of the event's Bounty Guild, which pays `eventExp.bountyGuild` on top of any role bounty, doubled at Grand Raids; `times: 2` means both entries of a double-entry blader were beaten, so it pays twice), `playerAchievements` (`{ achievementId: [bladerKey] }`), shop `purchases` and `quests`, all edited in the admin's Guild EXP tab. **Guild EXP** only goes up and has no limit (the bar is full at `cap`): events (Grand Raids pay double), player achievements and shop receipts, credited to the blader's current guild. **Guild Skill EXP** comes only from siege results, one result at a time in play order, clamped to 0..`skillExpMax`; a skill is unlocked only while Skill EXP is at or above its threshold. The fixture's first guild attacks; `target` fixtures pay Successful Target instead of Attack Win. Player achievements with `auto` in `data.js` come from the recorded events (Swiss King, The Strongest, King Slayer, General Executioner) or the siege scores (War Machine, Fortress, Perfect War, We Feast Tonight!) through `leagueTools.earnedAchievements()`, and ticks on them are ignored. Full Deployment comes from the raid events and the active roster. Extreme Specialist stays an organizers' tick. `leagueTools.guildExp()` in `data.js` does the maths; its self-check is `node test/guild-exp.js`. `guildExp()` also returns an itemised `log` per guild (each siege result with the Skill EXP it moved and the skills it unlocked or relocked, each pod/raid entry with its `entryExpParts()`, each achievement and shop receipt); the battle log's "How the EXP was earned" (`expLog()` in app.js) is built from it, split into what the guild earned as a whole (Skill EXP, shop, Guild Quest badges) and what each blader earned. `guildExpBlock()` in app.js draws both bars on the guild profile, and each blader card and profile shows that blader's share of the Guild EXP (`p.xp` in `buildModel()`: `members` plus the shop receipts they bought, which also count for the guild).

**Guild Quest badges** are defined in `CFG.guildQuests` (data.js; the admin reads the same list). The admin stores which guilds completed each quest in `exp.quests` (`{ questId: [guildName] }`), and `guildQuestBlock()` shows them under the roster as locked or unlocked. Keep quest `id`s stable when editing the text.

### Schedules page
A scrolling page (`renderSchedule()`): the calendar and the Upcoming Event panel side by side, and the Guild Siege match-ups below. A Weekly Pod or Grand Raid with a Bounty Guild drawn in the admin (`bountyGuild` on the season week) shows it in the event panel, opening that guild. A Guild Siege week's `targets` (each guild's up to 3 target guilds, set in the admin's week editor) open from a Target Board button there, in `#targets-modal` (`targetList()`). The event panel shows the day picked on the calendar (any kind, Guild Sieges included; clicking it again clears it), or else the next pod, Grand Raid or Guild Siege, with its poster (opens full size) and details. Posters, start time, entry fee, link and description are set per week in the admin's Schedule tab; posters are `/api/image` paths like logos.

### Handbook page
`/Handbook` (`renderHandbook()`, the last step of `renderDashboard()`) explains scoring, ranking, Guild EXP, Skill EXP, achievements and quests. It is built from the same `data.js` values (and the season's guild skills) the scoring uses, so change the numbers there, not on the page. Like `/Schedules`, it has a `vercel.json` rewrite and its own og:url in `middleware.js`.

### Domain rules (in app.js)
- The finish types are `spin` (shown as "Stamina"), `over`, `burst` and `extreme`. The `FINISHES` map at the top of app.js and the `--f-*` CSS variables must stay in sync with `CFG.finishPoints`.
- To be ranked, a player needs `minGames` games **and** attendance of at least `eligibilityAttendance` of their guild's matches.
- Player ordering (`leagueSort`) is MVP score, then win rate, then point diff. Guild ordering (`teamSort`) follows the Challonge tie breaks: match wins, then game (set) wins, then point diff, then points scored, then Median-Buchholz (opponents' match wins, best and worst dropped once there are 3+), then game wins over the other guilds still tied (`rankTeams`), then name. Self-check: `node test/team-sort.js`.
- When only one bracket is configured, bracket labels and filters are hidden (`SINGLE_BRACKET`).

### UI conventions
- `index.html` holds the static skeleton plus empty containers (by `id`) that app.js fills with template strings. Always pass interpolated data through `esc()`.
- Elements with `data-bind="..."` get their text from config in `applyBranding()`. Clicks are delegated through `data-action="..."` attributes in `bindEvents()`. Modals use `data-modal` / `data-close`.
- The search modal is a view stack (`state.search.stack`) that goes search → roster → profile.

### Themes
Dark is the default; light is opt-in and saved in `localStorage.theme`. An inline script in `index.html` sets `<html data-theme>` before paint, and the light theme is only a `:root[data-theme="light"]` block that overrides the palette variables, plus a few `[data-theme="light"]` fixes (header, map tiles, overlays, glows). Use the variables (and `rgba(var(--bone-rgb), x)` for faint fills) instead of fixed colours, and avoid `color-mix()` in anything html2canvas captures, because it can't parse it. The nav toggle runs `toggleTheme()`, a View Transitions clip-path wipe with a glowing `.theme-wipe-line` on its own transition layer (moved with `left`, not `transform`, so it stays on the wipe edge). Share images are always rendered dark. Page switches (`route()`) use the same API to slide sideways, styled by `html[data-slide]`; the header gets its own transition layer only then, so it stays still. The admin shares `styles.css` but never sets `data-theme`, so it stays dark.

### Service worker
`sw.js` is network-first and caches only same-origin files. League API data is never cached. **When you change the `SHELL` file list or need clients to refresh their cached assets, bump the `CACHE` version string** (for example `gum-guild-wars-v5` → `v6`).
