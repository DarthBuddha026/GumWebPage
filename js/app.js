/* ==========================================================================
   GUM Guild Wars — application logic
   ========================================================================== */

(function () {
  "use strict";

  const CFG = window.LEAGUE_CONFIG;
  const BRACKETS = Object.keys(CFG.brackets);
  // With one bracket, bracket labels and filters add nothing.
  const SINGLE_BRACKET = BRACKETS.length === 1;
  const inBracket = (b) => (SINGLE_BRACKET ? "" : `, bracket ${esc(b)}`);
  const FINISHES = {
    spin: { label: "Stamina", long: "Stamina finish", color: "var(--f-spin)" },
    over: { label: "Over", long: "Over finish", color: "var(--f-over)" },
    burst: { label: "Burst", long: "Burst finish", color: "var(--f-burst)" },
    extreme: { label: "Extreme", long: "Extreme finish", color: "var(--f-extreme)" },
  };
  // Penalty rounds (not finishes): the opponent of the blader penalised gets the points.
  const PENALTIES = {
    warning: { label: "2 warnings", color: "var(--ash)" },
    dq: { label: "Disqualified", color: "var(--pink)" },
  };

  // Guild roles set in the admin (`guildRole` on each blader). Each guild has at most one
  // Guild Leader and one Battle Master; everyone else is a member and shows no role tag.
  const GUILD_ROLES = {
    leader: { label: "Guild Leader", icon: "fa-chess-king" },
    "battle-master": { label: "Battle Master", icon: "fa-shield-halved" },
  };
  const roleOrder = (p) => (p.guildRole in GUILD_ROLES ? Object.keys(GUILD_ROLES).indexOf(p.guildRole) : Infinity);

  const state = {
    raw: null,
    players: [],
    playersByKey: new Map(),
    teams: [],
    teamsByName: new Map(),
    league: [], // qualified bladers sorted by MVP tie-break
    currentWeek: null,
    finish: "spin",
    search: { tab: "team", bracket: "ALL", stack: [] },
    history: { bracket: "ALL" },
    map: null,
    shareBlob: null,
  };

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  const fmt2 = (n) => (Number(n) || 0).toFixed(2);
  const pct = (n, digits = 0) => `${((Number(n) || 0) * 100).toFixed(digits)}%`;
  const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0");
  const signClass = (n) => (n > 0 ? "gain" : n < 0 ? "loss" : "");
  const record = (w, l) => `${w}–${l}`;
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  function initials(name) {
    const parts = String(name).replace(/([a-z])([A-Z])/g, "$1 $2").split(/\s+/).filter(Boolean);
    return ((parts[0]?.[0] || "") + (parts[1]?.[0] || parts[0]?.[1] || "")).toUpperCase();
  }

  function hash(text) {
    let h = 0;
    for (const ch of String(text)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return h;
  }

  // Photos are uploaded by organizers in the league admin (CFG.leagueUrl).
  const playerPhoto = (p) => p.photo || "";

  // Guild colours from the data: `colors: [fill, border]` (border defaults to the fill).
  const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

  function rgbOf(hex) {
    const h = hex.length === 4 ? hex.replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3") : hex;
    return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  }

  function inkFor(hex) {
    const [r, g, b] = rgbOf(hex).map((v) => v / 255);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return lum > 0.55 ? "#000" : "#fff";
  }

  const relLum = (rgb) => {
    const [r, g, b] = rgb.map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  // A guild colour used as text: unchanged if it reads at 4.5:1 on the theme's page colour, otherwise moved
  // toward white (dark theme) or black (light theme) only as far as it takes (Hunters' black can't show on black).
  function readableOn(hex, light) {
    const rgb = rgbOf(hex);
    const page = relLum(light ? [245, 247, 247] : [0, 0, 0]);
    for (let step = 0; step <= 20; step++) {
      const c = rgb.map((v) => Math.round(v + ((light ? 0 : 255) - v) * (step / 20)));
      const lum = relLum(c);
      if ((Math.max(lum, page) + 0.05) / (Math.min(lum, page) + 0.05) >= 4.5) return `rgb(${c})`;
    }
  }

  // Both themes' colours for a guild's EXP number (the stylesheet picks one, so a theme switch needs no re-render),
  // in its main colour, or its secondary one when the main is a plain grey/white/black (Spartans' white → gold).
  function guildXpStyle(teamName) {
    const [main, second] = (state.teamsByName.get(teamName)?.colors || []).filter((c) => HEX.test(c));
    const grey = (hex) => new Set(rgbOf(hex)).size === 1;
    const c = main && grey(main) && second ? second : main;
    return c ? `style="--xp-dark:${readableOn(c, false)};--xp-light:${readableOn(c, true)}"` : "";
  }

  function guildStyle(teamName, prefix) {
    const team = state.teamsByName.get(teamName);
    const [fill, line] = ((team && team.colors) || []).filter((c) => HEX.test(c));
    if (!fill) return "";
    return `--${prefix}-bg:${fill};--${prefix}-line:${line || fill};--${prefix}-ink:${inkFor(fill)}`;
  }

  // Uploaded images are /api/image paths on this site, so share cards can draw them onto a canvas.
  const imgTag = (src, attrs = "") => `<img src="${esc(src)}" alt=""${attrs}>`;

  function avatarHtml(label, photo = "", teamName = "") {
    const style = guildStyle(teamName, "av");
    const tone = style ? "guild" : hash(label) % 2 ? "pink" : "";
    const inner = photo ? imgTag(photo) : esc(initials(label));
    return `<span class="avatar ${tone}" ${style ? `style="${style}"` : ""} aria-hidden="true">${inner}</span>`;
  }

  const playerAvatar = (p) => avatarHtml(p.name, playerPhoto(p), p.team);
  const teamAvatar = (t) => avatarHtml(t.name, t.logo, t.name);
  const bracketBadge = (b) => (SINGLE_BRACKET ? "" : `<span class="bracket-badge" title="Bracket ${esc(b)}">${esc(b)}</span>`);

  function portraitHtml(p, extra = "") {
    const photo = playerPhoto(p);
    return `<div class="portrait">${extra}${photo ? imgTag(photo) : esc(initials(p.name))}</div>`;
  }

  function meter(value, { color, segmented = false, cls = "" } = {}) {
    const w = Math.min(Math.max(value, 0), 1) * 100;
    return `<div class="meter ${segmented ? "segmented" : ""} ${cls}" style="--meter:${color || "var(--teal)"}"><span data-width="${w}"></span></div>`;
  }

  function animateMeters(root) {
    requestAnimationFrame(() => $$(".meter > span[data-width]", root).forEach((el) => (el.style.width = `${el.dataset.width}%`)));
  }

  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove("show"), 2800);
  }

  function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  const shortDate = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const longDate = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

  // ---------------------------------------------------------------------------
  // Data loading + stat computation
  // ---------------------------------------------------------------------------

  async function loadData() {
    return leagueToRaw(await fetchLeague());
  }

  // Everything saved in the league admin (CFG.leagueUrl). Retries once, since the
  // admin's API can be slow or briefly unavailable on a cold start.
  async function fetchLeague() {
    if (!CFG.leagueUrl) throw new Error("No league data source is set. Add leagueUrl in js/data.js.");
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        const res = await fetch(CFG.leagueUrl, { cache: "no-store", signal: controller.signal });
        if (!res.ok) throw new Error(`The league data request failed with status ${res.status}.`);
        const league = await res.json();
        // Uploaded logos, photos and posters are /api/image paths, served from this site like /api/league.
        league.guilds = league.guilds || [];
        league.players = league.players || [];
        league.season = { weeks: [], matches: [], ...league.season };
        league.results = league.results || {};
        return league;
      } catch (err) {
        lastError = err.name === "AbortError" ? new Error("The league data took too long to load.") : err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error(`${lastError.message} Please try again in a moment.`);
  }

  // Converts the admin's data into the shape buildModel() uses. Only finished
  // matches count: battles still in progress don't affect any stats.
  function leagueToRaw(league) {
    const { season, results } = league;
    CFG.season = season.number || CFG.season;
    if (season.venue) CFG.venue = season.venue;

    const bracketOf = new Map(league.guilds.map((t) => [t.name, t.bracket || "A"]));
    const weekLabel = new Map(season.weeks.map((w) => [w.id, w.label]));
    const matches = season.matches.map((m) => {
      const r = results[m.id];
      const base = { id: m.id, weekId: m.weekId, week: weekLabel.get(m.weekId), bracket: bracketOf.get(m.team1) || "A", round: m.round, team1: m.team1, team2: m.team2, target: Boolean(m.target), bouts: [] };
      // Battles left unplayed once the match was decided keep their bladers in the admin but score nothing.
      // Their bladers still count for the winning side's achievements (`unplayed`).
      if (r?.status === "final") {
        base.bouts = r.bouts.filter((b) => b.complete).map(({ p1, p2, p1Pts, p2Pts, rounds }) => ({ p1, p2, p1Pts, p2Pts, rounds }));
        base.unplayed = r.bouts.filter((b) => b.unplayed).map(({ p1, p2 }) => ({ p1, p2 }));
      }
      if (r?.status === "default") base.defaultWinner = r.defaultWinner === 1 ? m.team1 : m.team2;
      return base;
    });

    const weeks = season.weeks
      .map((w, i) => ({ w, i }))
      .sort((a, b) => (a.w.date || "9999").localeCompare(b.w.date || "9999") || a.i - b.i)
      .map(({ w }) => {
        const inWeek = matches.filter((m) => m.week === w.label);
        const done = inWeek.filter((m) => m.bouts.length || m.defaultWinner).length;
        // Weeks without fixtures (openings, raids) are complete once the admin marks them done.
        return {
          id: w.id, label: w.label, date: w.date, location: w.location || "",
          // Event details from the admin's week editor, shown in the Schedules page's Upcoming Event panel.
          poster: w.poster || "", time: w.time || "", fee: w.fee || "", link: w.link || "", description: w.description || "",
          // The Bounty Guild drawn in the admin's Schedule tab (Weekly Pods and Grand Raids).
          bountyGuild: w.bountyGuild || "",
          // A Guild Siege's target guilds: { guild: [up to 3 guilds] }, set in the admin's week editor.
          targets: w.targets || {},
          progress: inWeek.length ? Math.round((done / inWeek.length) * 100) : w.done ? 100 : 0 };
      });

    return {
      updatedAt: league.updatedAt,
      weeks,
      teams: league.guilds,
      players: league.players.map((p) => ({ ...p, achievements: p.achievements || [] })),
      matches,
      exp: league.exp || {},
    };
  }

  // The standings maths lives in js/data.js (leagueTools), shared with the admin.
  const { leagueSort } = window.leagueTools;

  // The season's own match days (Grand Opening, Grand Raids, Guild Sieges). Other days on the admin's
  // schedule, such as GUM Weekly Pods, stay off the season path and out of "this week".
  const isSeasonDay = (w) => /opening|raid|siege/i.test(w.label);

  function computeCurrentWeek(weeks) {
    const live = weeks.find((w) => w.progress > 0 && w.progress < 100);
    if (live) return live.label;
    const started = weeks.filter((w) => w.progress > 0);
    return (started.at(-1) || weeks[0] || { label: "Week 1" }).label;
  }

  function buildModel(raw) {
    state.raw = raw;
    state.currentWeek = computeCurrentWeek((raw.weeks || []).filter(isSeasonDay));
    // Only Guild Sieges record battles, so the "current" finish table follows the current siege:
    // the one in progress, else the latest played, else the first.
    state.currentSiege = computeCurrentWeek((raw.weeks || []).filter((w) => /siege/i.test(w.label)));
    // The sieges the finish table's arrows step through: every one started so far (plus the current one), in season order.
    state.sieges = (raw.weeks || []).filter((w) => /siege/i.test(w.label) && (w.progress > 0 || w.label === state.currentSiege)).map((w) => w.label);
    state.siegeIdx = Math.max(0, state.sieges.indexOf(state.currentSiege));

    // Guild records and blader stats: leagueTools.leagueStats in data.js (shared with the admin's Leaderboards tab).
    const { teams, teamsByName, players, playersByKey, league } = window.leagueTools.leagueStats(raw.teams, raw.players, raw.matches, { weekly: state.currentSiege });
    // Each siege's blader lines (siege label -> key -> line); other sieges are filled in by siegeLines() when first shown.
    state.siegeLines = new Map([[state.currentSiege, new Map(players.map((p) => [p.key, p.weekly]))]]);

    // Guild EXP and Guild Skill EXP (see leagueTools.guildExp in data.js). Siege fixtures, played or not, in the order
    // they're played: match day by date, then round, then fixture order.
    const weekOrder = new Map((raw.weeks || []).map((w, i) => [w.id, i]));
    const sieges = raw.matches
      .map((m, i) => ({ m, i }))
      .sort((a, b) => (weekOrder.get(a.m.weekId) ?? 1e9) - (weekOrder.get(b.m.weekId) ?? 1e9) || (a.m.round || 0) - (b.m.round || 0) || a.i - b.i)
      .map(({ m }) => ({ week: m.weekId, round: m.round, winner: m.result?.winner || null, loser: m.result ? (m.result.winner === m.team1 ? m.team2 : m.team1) : null, attacker: m.team1, defender: m.team2, target: m.target, bouts: m.bouts, unplayed: m.unplayed, match: m }));
    const exp = window.leagueTools.guildExp(teams.map((t) => t.name), sieges, raw.exp || {}, new Map(players.map((p) => [p.key, p.team])), players);
    teams.forEach((t) => (t.xp = exp.get(t.name)));
    // A blader's share of their guild's Guild EXP: events and achievements, plus the shop receipts they bought
    // (shop EXP counts for the guild, but shows under its buyer on this site).
    players.forEach((p) => {
      const x = exp.get(p.team);
      p.xp = (x?.members[p.key] || 0) + (x?.log || []).filter((l) => l.kind === "shop" && l.purchase.player === p.key).reduce((s, l) => s + l.n, 0);
    });
    // GGW2 player achievements each blader has unlocked (shown as cards on their profile, apart from the exclusive badges).
    players.forEach((p) => (p.unlocked = new Set()));
    Object.entries(window.leagueTools.earnedAchievements(raw.exp || {}, sieges, players)).forEach(([id, keys]) => keys.forEach((k) => playersByKey.get(k)?.unlocked.add(id)));
    // Guild Quests completed (quest id -> guilds): from the records, plus the organizers' ticks.
    state.quests = window.leagueTools.earnedQuests(raw.exp || {}, sieges, players);
    state.expSkills = (raw.exp?.skills || []).slice().sort((a, b) => a.exp - b.exp);
    // The required Guild EXP: the Guild EXP bar is full here, but guilds keep earning past it.
    state.expCap = raw.exp?.cap || 0;

    state.teams = teams;
    state.teamsByName = teamsByName;
    state.players = players;
    state.playersByKey = playersByKey;
    state.league = league;
    state.league.forEach((p, i) => (p.leagueRank = i + 1));

    BRACKETS.forEach((b) => {
      state.league.filter((p) => p.bracket === b).forEach((p, i) => (p.bracketRank = i + 1));
      state.teams.filter((t) => t.bracket === b).forEach((t, i) => (t.bracketRank = i + 1));
    });

    Object.keys(FINISHES).forEach((f) => {
      const field = `${f}PG`;
      state.league
        .slice()
        .sort((a, b) => b.overall[field] - a.overall[field] || leagueSort(a, b))
        .forEach((p, i) => ((p.finishRanks ||= {})[f] = i + 1));
    });
  }

  // ---------------------------------------------------------------------------
  // Dashboard rendering
  // ---------------------------------------------------------------------------

  function applyBranding() {
    const seasonLabel = `Season ${CFG.season}`;
    document.title = CFG.name;
    $$('[data-bind="seasonLabel"]').forEach((el) => (el.textContent = seasonLabel));
    $$('[data-bind="brandName"]').forEach((el) => (el.textContent = CFG.name));
    $$('[data-bind="venue"]').forEach((el) => (el.textContent = CFG.venue));
    $$('[data-bind="minGames"]').forEach((el) => (el.textContent = CFG.minGames || 1));

    const social = $("#nav-social");
    if (CFG.socialUrl) {
      social.href = CFG.socialUrl;
      social.lastChild.textContent = ` ${CFG.socialLabel || "Social"}`;
    } else {
      social.remove();
    }

    const credits = (CFG.footer.credits || [])
      // Credits without a url are plain text.
      .map((c) => `<span>${esc(c.label)} ${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.name)}</a>` : esc(c.name)}</span>`)
      .join("");
    const { copyright, copyrightUrl } = CFG.footer;
    const owner = copyrightUrl ? `<a href="${esc(copyrightUrl)}" target="_blank" rel="noopener">${esc(copyright)}</a>` : esc(copyright);
    $("#footer").innerHTML = `<span>&copy; ${owner}</span>${credits}`;

    $("#finish-pills").innerHTML = Object.entries(FINISHES)
      .map(([f, info]) => `<button class="command-tab" role="tab" data-finish="${f}"><span class="swatch" style="--sw:${info.color}"></span>${esc(info.long)}</button>`)
      .join("");

    const filterPills = ["ALL", ...BRACKETS]
      .map((b) => `<button class="command-tab" data-bracket="${esc(b)}">${b === "ALL" ? "All brackets" : `Bracket ${esc(b)}`}</button>`)
      .join("");
    $("#search-bracket-pills").innerHTML = filterPills;
    $("#history-bracket-pills").innerHTML = filterPills;
    setActiveTab($("#search-bracket-pills"), "ALL");
    setActiveTab($("#history-bracket-pills"), "ALL");
    if (SINGLE_BRACKET) {
      ["#search-bracket-pills", "#history-bracket-pills"].forEach((s) => $(s).classList.add("hidden"));
    }

    $("#bracket-launchers").innerHTML = BRACKETS.map((b) => {
      const { url } = CFG.brackets[b];
      const inner = `
        <span class="letter">${esc(b)}</span>
        <span>
          <span class="name">Bracket ${esc(b)}</span>
          <span class="status">${url ? 'Open live standings <i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i>' : "Link not added yet"}</span>
        </span>`;
      return url
        ? `<a class="bracket-launch" href="${esc(url)}" target="_blank" rel="noopener">${inner}</a>`
        : `<div class="bracket-launch unavailable">${inner}</div>`;
    }).join("");
  }

  // Tab buttons over sections where only the picked one shows (the Handbook, the battle log).
  // sections: [[name, html, class?]]. A single section is shown without tabs.
  function sectioned(label, sections) {
    if (sections.length === 1) return `<div class="${sections[0][2] || ""}">${sections[0][1]}</div>`;
    const tabs = sections.map(([name], i) => `<button class="command-tab${i ? "" : " active"}" role="tab" aria-selected="${!i}" data-section-tab="${esc(name)}">${esc(name)}</button>`).join("");
    const panels = sections.map(([name, html, cls = ""], i) => `<div class="${cls}" role="tabpanel" data-section="${esc(name)}"${i ? " hidden" : ""}>${html}</div>`).join("");
    return `<div data-sections><div class="command-tabs section-tabs" role="tablist" aria-label="${esc(label)}">${tabs}</div>${panels}</div>`;
  }

  function setActiveTab(container, value) {
    $$(".command-tab", container).forEach((t) => {
      const on = (t.dataset.bracket ?? t.dataset.finish ?? t.dataset.searchTab ?? t.dataset.sectionTab) === value;
      t.classList.toggle("active", on);
      if (t.getAttribute("role") === "tab") t.setAttribute("aria-selected", on);
    });
  }

  // The schedule page: a one-month calendar (match days marked by kind; undated days sit under it), the event
  // panel (the day picked on the calendar, or else the next event), and the next (or picked) Guild Siege with its match-ups.
  function renderSchedule() {
    const weeks = state.raw.weeks || [];
    if (!weeks.length) {
      $("#schedule-list").innerHTML = emptyState("fa-calendar", "No schedule yet", "Match days appear here once they're set.");
      return;
    }
    if (!weeks[state.scheduleDay]) state.scheduleDay = null;
    const kind = (w) => (/siege/i.test(w.label) ? "siege" : /raid/i.test(w.label) ? "raid" : "event");
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const today = iso(new Date());
    // Philippine holidays from CFG.holidays: { date, name, type: "regular" | "special" }.
    const holidayOn = new Map((CFG.holidays || []).map((h) => [h.date, h]));
    const holidayTag = (h) => `<span class="cal-holiday ${h.type === "regular" ? "regular" : ""}" title="${esc(`${h.name} (${h.type === "regular" ? "regular holiday" : "special non-working day"})`)}">${esc(h.name)}</span>`;
    const byDate = new Map();
    weeks.forEach((w, i) => w.date && byDate.set(w.date, [...(byDate.get(w.date) || []), i]));
    const dayButton = (i, inner) => {
      const w = weeks[i];
      return `<button class="cal-event ${kind(w)} ${i === state.scheduleDay ? "selected" : ""} ${w.progress >= 100 ? "done" : ""}" data-schedule-day="${i}" aria-pressed="${i === state.scheduleDay}" aria-label="${esc(`${w.label}, ${w.date ? longDate(w.date) : "date to be set"}`)}">${inner}</button>`;
    };

    const w = weeks[state.scheduleDay];
    const dated = weeks.filter((w) => w.date).map((w) => w.date).sort();
    const months = [];
    if (dated.length) {
      const [y0, m0] = dated[0].split("-").map(Number);
      const [y1, m1] = dated.at(-1).split("-").map(Number);
      for (let y = y0, m = m0; y < y1 || (y === y1 && m <= m1); m === 12 ? ((m = 1), y++) : m++) months.push([y, m]);
    }
    const ym = (y, m) => `${y}-${String(m).padStart(2, "0")}`;
    // Start on this month (or the first month with match days); the arrows move from there.
    if (state.scheduleMonth == null || !months[state.scheduleMonth]) {
      const now = months.findIndex(([y, m]) => ym(y, m) === today.slice(0, 7));
      state.scheduleMonth = now >= 0 ? now : 0;
    }
    // Sunday first; Thursday and Saturday get two letters so they differ from Tuesday and Sunday.
    const weekdays = ["S", "M", "T", "W", "TH", "F", "ST"];
    const monthGrid = ([y, m]) => {
      const first = new Date(y, m - 1, 1);
      const days = new Date(y, m, 0).getDate();
      const cells = Array.from({ length: first.getDay() }, () => '<span class="cal-day blank"></span>');
      for (let d = 1; d <= days; d++) {
        const date = iso(new Date(y, m - 1, d));
        const events = byDate.get(date) || [];
        const holiday = holidayOn.get(date);
        const hTag = holiday ? holidayTag(holiday) : "";
        cells.push(`
          <div class="cal-day ${date === today ? "today" : ""} ${events.length ? "has-event" : ""} ${holiday ? "holiday" : ""}">
            ${events.length ? events.map((i) => dayButton(i, `<span class="cal-num">${d}</span><span class="cal-label">${esc(weeks[i].label)}</span>${hTag}`)).join("") : `<span class="cal-num">${d}</span>${hTag}`}
          </div>`);
      }
      return `
        <div class="cal-grid">
          ${weekdays.map((d) => `<span class="cal-weekday" aria-hidden="true">${esc(d)}</span>`).join("")}
          ${cells.join("")}
        </div>`;
    };
    const shown = months[state.scheduleMonth];
    const monthTitle = shown ? new Date(shown[0], shown[1] - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" }) : "No dates yet";
    const undated = weeks.map((x, i) => i).filter((i) => !weeks[i].date);

    // The next event (EXP Farm, Grand Raid or Guild Siege) and the next Guild Siege from today, with a countdown.
    const clock = (t) => new Date(`2000-01-01T${t}:00`).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    const next = (test) => weeks.filter((x) => test(x) && x.date && x.date >= today && x.progress < 100).sort((p, q) => p.date.localeCompare(q.date))[0];
    const countdown = (date) => {
      const days = Math.round((new Date(`${date}T00:00:00`) - new Date(`${today}T00:00:00`)) / 864e5);
      return days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday" : days < 0 ? `${-days} days ago` : `In ${days} days`;
    };
    // `aside` goes beside the title (the event panel's More info link).
    const upcoming = (x, kicker, aside = "") => `
      <p class="sched-kicker">${esc(kicker)}</p>
      <div class="sched-title-row"><h3 class="sched-title">${esc(x.label)}</h3>${aside}</div>
      <p class="sched-when">
        ${x.date ? `<span class="sched-countdown">${esc(x.progress >= 100 ? "Complete" : countdown(x.date))}</span>` : ""}
        <span><i class="fa-regular fa-calendar" aria-hidden="true"></i> ${x.date ? esc(longDate(x.date)) : "Date to be set"}</span>
        ${x.time ? `<span><i class="fa-regular fa-clock" aria-hidden="true"></i> ${esc(clock(x.time))}</span>` : ""}
        ${x.location ? `<span><i class="fas fa-location-dot" aria-hidden="true"></i> ${esc(x.location)}</span>` : ""}
        ${x.fee ? `<span class="sched-fee"><i class="fas fa-ticket" aria-hidden="true"></i> ${esc(x.fee)}</span>` : ""}
        ${holidayOn.has(x.date) ? `<span class="cal-holiday-note"><i class="fas fa-flag" aria-hidden="true"></i> ${esc(holidayOn.get(x.date).name)}</span>` : ""}
      </p>`;
    const none = (kicker, text) => `<p class="sched-kicker">${esc(kicker)}</p><p class="muted">${esc(text)}</p>`;
    const upNext = next(() => true);
    // The event panel: the day picked on the calendar, or else the next event, with its poster (opens full size)
    // and the details uploaded in the admin.
    const kindName = (x) => (kind(x) === "siege" ? "Guild Siege" : kind(x) === "raid" ? "Grand Raid" : "EXP Farm Event");
    const shownEvent = w || upNext;
    // Each guild's target guilds for a Guild Siege, behind a button that opens them in a modal; every guild opens its profile.
    const targetButton = (name, main) => `<button type="button" class="sched-target" data-open-team="${esc(name)}">${teamAvatar(state.teamsByName.get(name) || { name })}${main ? `<b>${esc(name)}</b>` : `<span>${esc(name)}</span>`}</button>`;
    const targetList = (targets) => {
      const rows = Object.entries(targets || {});
      if (!rows.length) return "";
      const cols = Math.max(...rows.map(([, list]) => list.length));
      $("#targets-list").innerHTML = `<table class="data-table sched-targets">
        <thead><tr><th>Guild</th>${Array.from({ length: cols }, (_, i) => `<th><i class="fas fa-crosshairs" aria-hidden="true"></i> Target ${i + 1}</th>`).join("")}</tr></thead>
        <tbody>${rows
          .map(([g, list]) => `<tr><td>${targetButton(g, true)}</td>${Array.from({ length: cols }, (_, i) => `<td>${list[i] ? targetButton(list[i]) : `<span class="muted">–</span>`}</td>`).join("")}</tr>`)
          .join("")}</tbody></table>`;
      return `<button type="button" class="sched-bounty sched-board" data-action="open-targets"><i class="fas fa-crosshairs" aria-hidden="true"></i> <b>Target Board</b></button>`;
    };
    const eventPanel = (x) => `
      ${x.poster ? `<a class="sched-poster" href="${esc(x.poster)}" target="_blank" rel="noopener" data-title="${esc(x.label)}" aria-label="Open the ${esc(x.label)} poster"><img src="${esc(x.poster)}" alt="${esc(x.label)} poster"></a>` : ""}
      <div class="sched-event-info">
        ${upcoming(x, w ? kindName(x) : "Upcoming Event", x.link ? `<a class="sched-link" href="${esc(x.link)}" target="_blank" rel="noopener">More info <i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>` : "")}
        ${x.bountyGuild ? `<button type="button" class="sched-bounty" data-open-team="${esc(x.bountyGuild)}"><i class="fas fa-crosshairs" aria-hidden="true"></i> Bounty Guild ${teamAvatar(state.teamsByName.get(x.bountyGuild) || { name: x.bountyGuild })}<b>${esc(x.bountyGuild)}</b></button>` : ""}
        ${x.description ? `<p class="sched-desc">${esc(x.description)}</p>` : ""}
        ${targetList(x.targets)}
      </div>`;
    // The siege panel shows the Guild Siege picked on the calendar, or else the next one.
    const nextSiege = next((x) => kind(x) === "siege");
    const siege = w && kind(w) === "siege" ? w : nextSiege;
    const siegeFixtures = siege ? state.raw.matches.filter((m) => m.week === siege.label) : [];
    const siegeMatchups = siegeFixtures.length
      ? `<ul class="fixtures">${siegeFixtures.map((m, j) => (m.round && m.round !== siegeFixtures[j - 1]?.round ? `<li class="fixture-round">Round ${m.round}</li>` : "") + fixtureRow(m)).join("")}</ul>`
      : `<p class="muted">Match-ups haven't been set yet.</p>`;

    $("#schedule-list").innerHTML = `
      <div class="sched-layout">
        <section class="sched-panel sched-cal" aria-label="Calendar">
          <div class="cal-nav">
            <button class="icon-btn" data-schedule-month="-1" aria-label="Previous month" ${state.scheduleMonth > 0 ? "" : "disabled"}><i class="fas fa-chevron-left" aria-hidden="true"></i></button>
            <h2>${esc(monthTitle)}</h2>
            <button class="icon-btn" data-schedule-month="1" aria-label="Next month" ${state.scheduleMonth < months.length - 1 ? "" : "disabled"}><i class="fas fa-chevron-right" aria-hidden="true"></i></button>
          </div>
          <ul class="cal-legend" aria-label="Key">
            <li><span class="swatch siege"></span>Guild Siege</li>
            <li><span class="swatch raid"></span>Grand Raid</li>
            <li><span class="swatch event"></span>EXP Farming</li>
            <li><span class="swatch holiday"></span>Holiday</li>
          </ul>
          ${shown ? monthGrid(shown) : ""}
          ${undated.length ? `<div class="cal-undated"><span class="muted">Date to be set:</span>${undated.map((i) => dayButton(i, `<span class="cal-label">${esc(weeks[i].label)}</span>`)).join("")}</div>` : ""}
        </section>
        <section class="sched-panel sched-pod ${shownEvent ? kind(shownEvent) : ""}" aria-label="${w ? "Selected event" : "Next event"}" aria-live="polite">
          ${shownEvent ? eventPanel(shownEvent) : none("Upcoming Event", "No events coming up.")}
        </section>
        <section class="sched-panel sched-siege" aria-label="Next Guild Siege">
          ${siege ? upcoming(siege, siege === nextSiege ? "Upcoming Guild Siege" : "Guild Siege") + siegeMatchups : none("Upcoming Guild Siege", "No Guild Siege coming up.")}
        </section>
      </div>`;
  }

  // One match-up: both guilds, with the score once it's played (bout wins, or a default win).
  // The fixture's first guild attacks, the second defends (a target fixture is a target attack).
  const sideTag = (m, attacking) =>
    attacking
      ? `<small class="fixture-role attack"><i class="fas ${m.target ? "fa-crosshairs" : "fa-burst"}" aria-hidden="true"></i> ${m.target ? "Target attack" : "Attack"}</small>`
      : `<small class="fixture-role defend"><i class="fas fa-shield-halved" aria-hidden="true"></i> Defend</small>`;

  function fixtureRow(m) {
    const side = (name) => {
      const t = state.teamsByName.get(name) || { name };
      const won = m.result?.winner === name;
      return `<span class="fixture-team ${won ? "won" : ""}">${teamAvatar(t)}<span class="fixture-name"><span>${esc(name)}</span>${sideTag(m, name === m.team1)}</span></span>`;
    };
    const r = m.result;
    const mid = !r ? '<span class="fixture-vs">vs</span>' : r.byDefault ? '<span class="fixture-vs">Default</span>' : `<b class="fixture-score">${r.bouts1}–${r.bouts2}</b>`;
    const bouts = (m.bouts || []).map((b) => boutRow(b, 1, m.team1, m.team2)).join("");
    return `<li class="fixture">${side(m.team1)}${mid}${side(m.team2)}</li>${bouts ? `<li class="fixture-bouts">${bouts}</li>` : ""}`;
  }

  // One battle between two bladers, from side `mine`'s point of view, with a dot per round.
  function boutRow(b, mine, myTeam, oppTeam) {
    const me = playerOrUnknown(mine === 1 ? b.p1 : b.p2);
    const them = playerOrUnknown(mine === 1 ? b.p2 : b.p1);
    const a = mine === 1 ? b.p1Pts : b.p2Pts;
    const z = mine === 1 ? b.p2Pts : b.p1Pts;
    const outcome = a > z ? "win" : a < z ? "loss" : "draw";
    const rounds = (b.rounds || [])
      .map((rd) => {
        const ours = rd.winner === mine;
        const penalty = PENALTIES[rd.finish];
        if (penalty) return `<span class="${ours ? "" : "theirs"}" style="--sw:${penalty.color}" title="${esc(`${ours ? them.name : me.name}: ${penalty.label.toLowerCase()}, the point${rd.finish === "warning" ? "" : "s"} go to ${ours ? me.name : them.name}`)}"></span>`;
        const info = FINISHES[rd.finish];
        return `<span class="${ours ? "" : "theirs"}" style="--sw:${info ? info.color : "var(--ash)"}" title="${esc(`${ours ? me.name : them.name} won by ${info ? info.long.toLowerCase() : rd.finish}`)}"></span>`;
      })
      .join("");
    return `
      <div class="bout">
        <div class="bout-side">
          <span class="bout-player" ${me.key ? `data-open-player="${esc(me.key)}"` : ""}>${esc(me.name)}</span>
          <span class="bout-team">${esc(myTeam)}</span>
        </div>
        <div class="bout-center">
          <span class="bout-score">${a}–${z}</span>
          <div class="bout-rounds">${rounds}</div>
          <span class="outcome ${outcome}">${outcome === "win" ? "Win" : outcome === "loss" ? "Loss" : "Draw"}</span>
        </div>
        <div class="bout-side right">
          <span class="bout-player" ${them.key ? `data-open-player="${esc(them.key)}"` : ""}>${esc(them.name)}</span>
          <span class="bout-team">${esc(oppTeam)}</span>
        </div>
      </div>`;
  }

  function renderHero() {
    const weeks = (state.raw.weeks || []).filter(isSeasonDay);
    const played = state.raw.matches.filter((m) => m.bouts?.length || m.defaultWinner).length;
    const total = state.raw.matches.length;
    const current = weeks.find((w) => w.label === state.currentWeek);
    // Weeks arrive sorted by date, so the first one opens the season.
    const opener = weeks[0];
    const weekText = !opener
      ? "The season hasn't started yet."
      : !weeks.some((w) => w.progress > 0)
        ? // Non-breaking spaces keep the day and date ("Sun, Oct 25") on one line.
          `The season opens with ${opener.label}${opener.date ? ` on ${longDate(opener.date).replace(/ /g, " ")}` : ""}.`
        : current.progress >= 100
          ? `${current.label} is complete.`
          : `${current.label} is underway.`;

    // Match days (weeks) and match-ups (matches) are set separately in the admin.
    const progressText = !total
      ? weeks.length
        ? "Match-ups haven't been set yet."
        : "The schedule hasn't been posted yet."
      : !played
        ? `${plural(total, "guild match", "guild matches")} on the schedule.`
        : `${played} of ${total} guild matches are done.`;
    // state.teams is already ranked, as in the Guild Standing.
    const leader = state.teams[0];
    const leaderText = played && leader?.played ? ` ${leader.name} lead the Guild Standing at ${leader.wins}–${leader.losses}.` : "";
    $("#hero-status").textContent = `Season ${CFG.season}. ${weekText} ${progressText}${leaderText}`;

    const updated = state.raw.updatedAt ? new Date(state.raw.updatedAt) : new Date();
    setText("update-time", `Standings updated ${updated.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`);

    const container = $("#progress-container");
    container.innerHTML = weeks
      .map((w, i) => {
        const v = Math.min(Math.max(Number(w.progress) || 0, 0), 100);
        const status = v >= 100 ? "done" : w.label === state.currentWeek && v > 0 ? "live" : "";
        const meta = status === "done" ? "Complete" : status === "live" ? `${v}% played` : shortDate(w.date);
        return `
          <li class="stage ${status}" style="--p:${v}%" ${status === "live" ? 'aria-current="step"' : ""}>
            <span class="stage-node">${i + 1}</span>
            <span class="stage-label">${esc(w.label)}</span>
            <span class="stage-meta">${esc(meta)}</span>
          </li>`;
      })
      .join("");

    // One-line summary, shown on phones where the stage labels are hidden.
    const liveIdx = weeks.findIndex((w) => w.label === state.currentWeek && w.progress > 0 && w.progress < 100);
    const nextWeek = weeks.find((w) => !(w.progress > 0));
    let caption;
    if (!weeks.length) caption = "";
    else if (liveIdx >= 0) caption = `${weeks[liveIdx].label} of ${weeks.length} is ${weeks[liveIdx].progress}% played.`;
    else if (!nextWeek) caption = `All ${weeks.length} weeks are complete.`;
    else caption = "";
    if (nextWeek) caption += ` ${nextWeek.label} starts ${shortDate(nextWeek.date)}.`;
    setText("season-caption", caption.trim());
  }

  function renderTopBladers() {
    const top10 = state.league.slice(0, 10);
    const sheet = $("#mvp-hero");
    const list = $("#mvp-list");
    if (!top10.length) {
      sheet.innerHTML = `<div class="empty-state" style="grid-column:1/-1"><i class="fas fa-hourglass-half"></i><h4>No qualified bladers yet</h4><p>Rankings appear once bladers have played enough games.</p></div>`;
      list.innerHTML = "";
      return;
    }

    const first = top10[0];
    const o = first.overall;
    const maxPPG = Math.max(...state.league.map((p) => p.overall.ppg), 1);
    sheet.dataset.openPlayer = first.key;
    sheet.setAttribute("aria-label", `Open ${first.name}'s profile`);
    sheet.innerHTML = `
      ${portraitHtml(first, '<span class="rank-crown">#1</span>')}
      <div>
        <h3 class="char-name">${esc(first.name)}</h3>
        <p class="char-guild">${esc(first.team)}${inBracket(first.bracket)}</p>
        <p class="char-score"><b>${fmt2(first.mvp)}</b><span>MVP score</span></p>
      </div>
      <dl class="gauges">
        <div class="gauge"><dt>Win rate <b>${pct(o.winRate)} (${record(o.wins, o.losses)})</b></dt><dd>${meter(o.winRate, { segmented: true })}</dd></div>
        <div class="gauge"><dt>Points per game <b>${fmt2(o.ppg)}</b></dt><dd>${meter(o.ppg / maxPPG, { segmented: true, color: "var(--pink)" })}</dd></div>
        <div class="gauge"><dt>Attendance <b>${pct(first.attendance)}</b></dt><dd>${meter(first.attendance, { segmented: true })}</dd></div>
        <div class="gauge"><dt>Defense <b>${fmt2(o.defense)} of ${CFG.pointsToWin}</b></dt><dd>${meter(o.defense / CFG.pointsToWin, { segmented: true, color: "var(--pink)" })}</dd></div>
      </dl>`;

    list.innerHTML = top10
      .slice(1)
      .map(
        (p, i) => `
        <li class="party-row" data-open-player="${esc(p.key)}">
          <span class="party-rank">#${i + 2}</span>
          ${playerAvatar(p)}
          <div class="party-name">
            ${esc(p.name)}<span class="party-guild">${esc(p.team)}</span>
            ${meter(p.mvp / first.mvp, { cls: "party-xp" })}
          </div>
          <span class="party-score">${fmt2(p.mvp)}</span>
        </li>`
      )
      .join("");

    animateMeters(sheet);
    animateMeters(list);
  }

  function renderTitles() {
    const league = state.league;
    const best = (fn) => league.reduce((top, p) => (!top || fn(p) > fn(top) ? p : top), null);
    // The top guild once it has played; the grid puts it beside Strongest Blader.
    const topGuild = state.teams[0]?.played ? state.teams[0] : null;
    const rows = [
      { title: "Strongest Blader", p: league[0], value: (p) => fmt2(p.mvp), unit: "MVP score" },
      { title: "Guild Dominator", team: topGuild },
      { title: "Stamina King", finish: "spin", p: best((p) => p.overall.spinPG), value: (p) => fmt2(p.overall.spinPG), unit: "stamina finishes per game" },
      { title: "Overlord", finish: "over", p: best((p) => p.overall.overPG), value: (p) => fmt2(p.overall.overPG), unit: "over finishes per game" },
      { title: "Burst God", finish: "burst", p: best((p) => p.overall.burstPG), value: (p) => fmt2(p.overall.burstPG), unit: "burst finishes per game" },
      { title: "Extreme Champion", finish: "extreme", p: best((p) => p.overall.extremePG), value: (p) => fmt2(p.overall.extremePG), unit: "extreme finishes per game" },
    ];

    $("#titles-list").innerHTML = rows
      .map((r) => {
        const sw = r.finish ? `<span class="title-swatch" style="--sw:${FINISHES[r.finish].color}" aria-hidden="true"></span>` : "";
        if (r.team) {
          return `
          <div class="title-row" data-open-team="${esc(r.team.name)}">
            <dt>${esc(r.title)}</dt>
            <dd class="holder">Held by <b>${esc(r.team.name)}</b></dd>
            <dd class="score"><span class="value">${esc(record(r.team.wins, r.team.losses))}</span><span class="unit">match record</span></dd>
          </div>`;
        }
        if (!r.p) {
          return `<div class="title-row"><dt>${sw}${esc(r.title)}</dt><dd class="holder">Unclaimed</dd><dd class="score"><span class="value">–</span></dd></div>`;
        }
        return `
          <div class="title-row" data-open-player="${esc(r.p.key)}">
            <dt>${sw}${esc(r.title)}</dt>
            <dd class="holder">Held by <b>${esc(r.p.name)}</b> of ${esc(r.p.team)}</dd>
            <dd class="score"><span class="value">${esc(r.value(r.p))}</span><span class="unit">${esc(r.unit)}</span></dd>
          </div>`;
      })
      .join("");
  }

  function renderMeta() {
    const totals = Object.fromEntries(Object.keys(FINISHES).map((f) => [f, 0]));
    state.players.forEach((p) => Object.keys(totals).forEach((f) => (totals[f] += p.overall[f])));
    const total = Object.values(totals).reduce((a, b) => a + b, 0);
    const share = (f) => (total ? totals[f] / total : 0);

    const bar = $("#meta-bar");
    bar.setAttribute(
      "aria-label",
      `Rounds won by finish: ${Object.entries(FINISHES).map(([f, i]) => `${i.long} ${totals[f]} (${pct(share(f), 1)})`).join(", ")}`
    );
    bar.innerHTML = Object.entries(FINISHES)
      .map(
        ([f, info]) =>
          `<span class="meta-seg" style="flex:${totals[f] || 0.0001};--sw:${info.color}" data-tip="<b>${esc(info.long)}</b><br>${totals[f]} rounds <span class='muted'>${pct(share(f), 1)}</span>"></span>`
      )
      .join("");

    $("#meta-legend").innerHTML = Object.entries(FINISHES)
      .map(
        ([f, info]) => `
        <li>
          <span class="swatch" style="--sw:${info.color}"></span>
          <span>${esc(info.long)}</span>
          <b>${totals[f]}</b>
          <span class="muted">${pct(share(f), 1)}</span>
        </li>`
      )
      .join("");
  }

  function rankCell(i) {
    return `<td class="rank-cell ${i === 0 ? "first" : ""}">${i + 1}</td>`;
  }

  function playerRows(list, valueFn, emptyMsg) {
    if (!list.length) return `<tr><td colspan="3" class="empty">${esc(emptyMsg)}</td></tr>`;
    return list
      .map(
        (p, i) => `
        <tr data-open-player="${esc(p.key)}">
          ${rankCell(i)}
          <td>
            <div class="name-cell">
              ${playerAvatar(p)}
              <div class="stack"><span class="primary">${esc(p.name)}</span><span class="secondary">${esc(p.team)}</span></div>
            </div>
          </td>
          <td class="num strong">${valueFn(p)}</td>
        </tr>`
      )
      .join("");
  }

  // One siege's blader stat lines (key -> line), worked out the same way as the current siege's.
  // leagueStats writes a `result` onto each match, so it gets copies of the matches.
  function siegeLines(label) {
    if (!state.siegeLines.has(label)) {
      const raw = state.raw;
      const { players } = window.leagueTools.leagueStats(raw.teams, raw.players, raw.matches.map((m) => ({ ...m })), { weekly: label });
      state.siegeLines.set(label, new Map(players.map((p) => [p.key, p.weekly])));
    }
    return state.siegeLines.get(label);
  }

  function renderFinishTables() {
    const f = state.finish;
    const info = FINISHES[f];
    const field = `${f}PG`;
    setActiveTab($("#finish-pills"), f);
    $$("[data-finish-label]").forEach((el) => (el.textContent = `${info.label} per game`));
    $("#overall-finish-title").textContent = "Whole Season";

    // The siege table: the current siege unless the arrows picked an earlier one.
    const siege = state.sieges[state.siegeIdx] || state.currentSiege;
    const lines = siegeLines(siege);
    $("#weekly-finish-title").textContent = siege;
    $$("[data-siege-step]").forEach((b) => {
      const to = state.siegeIdx + Number(b.dataset.siegeStep);
      b.hidden = state.sieges.length < 2;
      b.disabled = to < 0 || to >= state.sieges.length;
    });

    const overall = state.league
      .slice()
      .sort((a, b) => b.overall[field] - a.overall[field] || leagueSort(a, b))
      .slice(0, 10);
    const weekly = state.players
      .filter((p) => lines.get(p.key)?.games > 0)
      .sort((a, b) => lines.get(b.key)[field] - lines.get(a.key)[field] || lines.get(b.key).mvp - lines.get(a.key).mvp)
      .slice(0, 10);

    $("#overall-finish-body").innerHTML = playerRows(overall, (p) => fmt2(p.overall[field]), "No qualified bladers yet.");
    $("#weekly-finish-body").innerHTML = playerRows(weekly, (p) => fmt2(lines.get(p.key)[field]), `No battles recorded in ${siege} yet.`);
  }

  function wrMeter(wr) {
    const above = wr >= 0.5;
    const left = above ? 50 : wr * 100;
    const width = Math.abs(wr - 0.5) * 100;
    const color = above ? "var(--teal)" : "var(--pink)";
    return `<div class="wr-meter" data-tip="Win rate <b>${pct(wr, 1)}</b><br><span class='muted'>Center line is 50%</span>"><span style="left:${left}%;width:${width}%;background:${color}"></span></div>`;
  }

  // A guild's progress in words on its ranking row. Each part shows once the admin sets it up, like guildExpBlock().
  function guildProgress(t) {
    const quests = CFG.guildQuests || [];
    const parts = [
      state.expCap && `Guild EXP: ${t.xp.exp}/${state.expCap}`,
      state.expSkills.length && `Skill EXP: ${t.xp.skillExp}/${CFG.skillExpMax}`,
      quests.length && `Guild Quest: ${questsDone(t)}/${quests.length}`,
    ].filter(Boolean);
    return parts.length ? `<div class="guild-meta guild-progress">${parts.map((p) => `<span>${esc(p)}</span>`).join("")}</div>` : "";
  }

  function renderRanking() {
    const top = state.teams.slice(0, 10);
    $("#team-leaderboard").innerHTML = top.length
      ? top
          .map(
            (t, i) => `
          <li class="rank-row" data-open-team="${esc(t.name)}">
            <span class="pos">${t.played ? i + 1 : "–"}</span>
            ${teamAvatar(t)}
            <div class="guild">
              <div class="guild-name">${esc(t.name)}</div>
              <div class="guild-meta">${SINGLE_BRACKET ? "" : `<span>Bracket ${esc(t.bracket)}</span>`}<span>${t.points} points</span></div>
              ${guildProgress(t)}
            </div>
            <span class="record"><b>${record(t.wins, t.losses)}</b></span>
            ${wrMeter(t.winRate)}
            <span class="wr">${pct(t.winRate)}</span>
          </li>`
          )
          .join("")
      : `<li class="empty-state"><i class="fas fa-shield-halved"></i><h4>No guild results yet</h4><p>The ranking fills in after the first matches are played.</p></li>`;
  }

  // A guild's map marker: its logo when the data has one, otherwise its initials.
  function guildPinHtml(t, cls = "") {
    const style = guildStyle(t.name, "pin");
    const tone = style ? "" : hash(t.name) % 2 ? "pink" : "";
    const inner = t.logo
      ? imgTag(t.logo, ` onerror="this.replaceWith(document.createTextNode('${esc(initials(t.name))}'))"`)
      : esc(initials(t.name));
    return `<span class="guild-pin ${tone} ${cls}" ${style ? `style="${style}"` : ""}>${inner}</span>`;
  }

  function guildPin(t) {
    return L.divIcon({
      className: "guild-pin-wrap",
      html: guildPinHtml(t),
      iconSize: [40, 40],
      iconAnchor: [20, 20],
      popupAnchor: [0, -22],
      tooltipAnchor: [0, -22],
    });
  }

  function renderMap() {
    $("#location-map").classList.remove("skel");
    if (!window.L) {
      $("#location-map").innerHTML = `<div class="empty-state"><i class="fas fa-map"></i><h4>The map couldn't load</h4><p>Check your connection and reload the page.</p></div>`;
      return;
    }
    if (state.map) state.map.remove();

    // Mouse wheel zooms while the pointer is over the map; a smaller step keeps it smooth.
    const map = L.map("location-map", { scrollWheelZoom: true, wheelPxPerZoomLevel: 90, zoomSnap: 0.5 }).setView(CFG.map.center, CFG.map.zoom);
    state.map = map;
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);

    const located = state.teams.filter((t) => Number.isFinite(t.lat) && Number.isFinite(t.lng));
    if (!located.length) return;

    // Guilds close together merge into a stack that splits apart on zoom or click. The stack
    // shows one of its guilds (one with an uploaded logo if there is one) plus a count.
    const layer = L.markerClusterGroup
      ? L.markerClusterGroup({
          maxClusterRadius: 44,
          showCoverageOnHover: false,
          spiderfyOnMaxZoom: true,
          spiderfyDistanceMultiplier: 1.6,
          iconCreateFunction: (cluster) => {
            const guilds = cluster.getAllChildMarkers().map((m) => m.options.guild);
            const lead = guilds.find((g) => g.logo) || guilds[0];
            return L.divIcon({
              className: "guild-pin-wrap",
              html: `<span class="guild-stack" title="${esc(guilds.map((g) => g.name).join(", "))}">${guildPinHtml(lead, "stacked")}<b class="stack-count">${guilds.length}</b></span>`,
              iconSize: [44, 44],
              iconAnchor: [22, 22],
            });
          },
        })
      : L.layerGroup();
    layer.addTo(map);

    // One marker per guild at its exact home location.
    located.forEach((t) => {
      L.marker([t.lat, t.lng], { icon: guildPin(t), guild: t, riseOnHover: true, title: t.name, keyboard: true })
        .bindTooltip(esc(t.name), { direction: "top", className: "guild-tip" })
        .bindPopup(
          `<div class="map-popup-head">${esc(t.name)}</div>
           <div>${record(t.wins, t.losses)} record, ${pct(t.winRate)} win rate, ${t.points} points</div>
           <a href="#" class="map-popup-link" data-open-team="${esc(t.name)}">View guild</a>`
        )
        .addTo(layer);
    });

    // Frame every guild instead of relying on a fixed centre.
    const bounds = L.latLngBounds(located.map((t) => [t.lat, t.lng]));
    map.fitBounds(bounds, { padding: [40, 40], maxZoom: 13, animate: false });

    setTimeout(() => {
      map.invalidateSize();
      map.fitBounds(bounds, { padding: [40, 40], maxZoom: 13, animate: false });
    }, 150);
  }

  // The handbook at /Handbook, built from the same values the scoring uses (data.js), so it always matches.
  function renderHandbook() {
    const E = CFG.eventExp;
    const S = CFG.siegeSkillExp;
    const fmt = (n) => (Number(n) || 0).toLocaleString();
    const signed = (n) => (n > 0 ? `+${n}` : `−${-n}`);
    // Rows are [label html, number, ...more numbers], one per numeric column.
    const table = (head, rows) => `<div class="table-wrap"><table class="data-table hb-table"><thead><tr><th>${esc(head[0])}</th>${head.slice(1).map((h) => `<th class="num">${esc(h)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map(([label, ...ns]) => `<tr><td>${label}</td>${ns.map((n) => `<td class="num strong">${esc(n)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    const panel = (title, body) => `<div class="panel"><h4 class="panel-title">${esc(title)}</h4>${body}</div>`;
    const list = (items) => `<ul class="hb-list">${items.map((t) => `<li>${t}</li>`).join("")}</ul>`;
    const named = (name, text) => `<b>${esc(name)}</b>${text ? `<span class="hb-sub">${esc(text)}</span>` : ""}`;

    const battles = panel(
      "Scoring a battle",
      table(["Finish", "Points"], Object.entries(CFG.finishPoints).map(([f, n]) => [esc(FINISHES[f]?.long || f), n])) +
        list([
          `The first blader to <b>${CFG.pointsToWin} points</b> wins the battle.`,
          `2 warnings give the opponent <b>${CFG.penaltyPoints.warning} point</b>; a disqualification gives them <b>${CFG.penaltyPoints.dq} points</b>.`,
        ])
    );
    const rankings = panel(
      "Rankings",
      list([
        `To be ranked, a blader needs <b>${CFG.minGames} games</b> and to play in at least <b>${pct(CFG.eligibilityAttendance)}</b> of their guild's matches.`,
        "Bladers are ordered by MVP score, then win rate, then point difference.",
        "Guilds are ordered by match wins, then battle wins, then point difference, then points scored, then the strength of the guilds they played (Median-Buchholz), then battle wins against the other guilds still tied.",
        "A match won by forfeit counts as a win, but adds no battles or points.",
      ])
    );
    // The weights mirror mvpScore() in data.js; change both together.
    const mvp = panel(
      "How the MVP score works",
      `<p class="hb-text">Every blader gets an MVP score from their battles this season. It adds up five things you do in the arena. The bigger the total, the higher you rank.</p>` +
        table(["What counts", "Worth"], [
          [named("Winning", "Your share of battles won. Everyone starts as if they had 1 extra win and 1 extra loss, so a lucky 2–0 start can't beat a long winning run."), "× 6"],
          [named("Scoring", "The points you score in an average battle."), "× 1"],
          [named("Xtreme Finishes", "The Xtreme Finishes you land in an average battle."), "× 1.5"],
          [named("Defence", `${CFG.pointsToWin} minus the points you give away in an average battle (never below 0).`), "× 0.5"],
          [named("Showing up", "How many of your guild's matches you played in: all of them counts as 1, half of them as 0.5."), "× 2"],
        ]) +
        `<p class="hb-kicker">Example</p>
        <p class="hb-text">A blader plays <b>10 battles</b>: wins 8, scores 36 points, gives away 14, lands 3 Xtreme Finishes, and plays in 9 of their guild's 10 matches.</p>` +
        list([
          "Winning: (8 + 1) ÷ (10 + 2) = 0.75, × 6 = <b>4.50</b>",
          "Scoring: 36 ÷ 10 = 3.6, × 1 = <b>3.60</b>",
          "Xtreme Finishes: 3 ÷ 10 = 0.3, × 1.5 = <b>0.45</b>",
          `Defence: ${CFG.pointsToWin} − (14 ÷ 10) = 2.6, × 0.5 = <b>1.30</b>`,
          "Showing up: 9 ÷ 10 = 0.9, × 2 = <b>1.80</b>",
          "MVP score: 4.50 + 3.60 + 0.45 + 1.30 + 1.80 = <b>11.65</b>",
        ]) +
        list([
          "Winning counts the most, so win battles first.",
          "Weekly MVP uses only that week's battles, and counts everyone who played as having shown up.",
          "If two bladers have the same score, the one with the better win rate ranks higher, then the one with the bigger point difference.",
        ])
    );
    const events = panel(
      "Guild EXP from Weekly Pods and Grand Raids",
      // [label, Weekly Pod EXP, Grand Raid EXP]; an extra (on top of another line) shows with a +.
      table(["Result", "Weekly Pod", "Grand Raid"], [
        ["Single entry", E.single],
        ["Double entry", E.double],
        ["Swiss King or Queen", E.swiss],
        ["Champion", E.champion],
        ["Champion who is a Guild Leader", E.championLeader, true],
        ["Champion who is a Battle Master", E.championBattleMaster, true],
        ["Champion from the Bounty Guild", E.championBounty, true],
        ["Each opposing Guild Leader beaten in the Top Cut", E.bountyLeader],
        ["Each opposing Battle Master beaten in the Top Cut", E.bountyBattleMaster],
        ["Each Bounty Guild member beaten in the Final Stage", E.bountyGuild, true],
      ]
        .map(([label, n, extra]) => [label, ...[n, n * E.raidMultiplier].map((v) => (extra ? `+${v}` : v))])
        .concat([["Beating the Tournament Organizer (Shivs) in the Top Cut", "–", E.organizerBounty]])) +
        list(
          [
            "EXP goes to the blader's guild, and never goes down.",
            state.expCap ? `A guild needs <b>${fmt(state.expCap)} Guild EXP</b> this season.` : "",
          ].filter(Boolean)
        )
    );
    const R = CFG.expRush;
    const day = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const rush = R
      ? panel(
          `EXP Rush (${day(R.from)} – ${day(R.to)})`,
          table(["EXP Rush reward", "Weekly Pod", "Grand Raid"], [
            ["Defeat an opposing Guild Member", R.member],
            ["Defeat an opposing Battle Master", R.battleMaster],
            ["Defeat an opposing Guild Leader", R.leader],
            ["Defeat a Blader from the Bounty Guild", E.bountyGuild, " bonus"],
            ["Swiss King or Queen", R.swiss],
            ["Champion", R.champion],
            ["2nd place", R.places[2]],
            ["3rd place", R.places[3]],
            ["4th place", R.places[4]],
          ].map(([label, n, tail = ""]) => [label, `+${n}${tail}`, `+${n * E.raidMultiplier}${tail}`])) +
            list([
              "Every Weekly Pod and Grand Raid in these dates is an EXP Rush event, and these values replace the usual ones.",
              "Defeats count in the Top Cut only, not the Swiss rounds, and only against bladers from another guild.",
              "Entry EXP, the Champion's role and Bounty Guild bonuses, and beating the Tournament Organizer pay as usual.",
            ])
        )
      : "";
    const shop = panel(
      "Guild EXP from shop receipts",
      table(["Receipt", "Guild EXP"], [1, 2, 3, 5].map((k) => [`₱${fmt(k * CFG.shopExp.every)}`, k * CFG.shopExp.exp])) +
        list([
          `Every <b>₱${fmt(CFG.shopExp.every)}</b> on one receipt earns <b>${CFG.shopExp.exp} Guild EXP</b>. Anything left over under ₱${fmt(CFG.shopExp.every)} earns nothing.`,
          `Receipts are never added together: two ₱${fmt(CFG.shopExp.every / 2)} receipts earn nothing.`,
          "Shop EXP goes to the guild, and also counts in the Guild EXP of the blader who bought it.",
        ])
    );
    const siege = panel(
      "Guild Skill EXP from Guild Sieges",
      table(["Siege result", "Skill EXP"], [
        ["Attack win", signed(S.attackWin)],
        ["Successful Target (an attack win on a target guild)", signed(S.successfulTarget)],
        ["Defend win", signed(S.defendWin)],
        ["Attack loss", signed(S.attackLoss)],
        ["Defend loss", signed(S.defendLoss)],
      ]) +
        list([
          `Skill EXP stays between <b>0 and ${CFG.skillExpMax}</b>, and can go down.`,
          "Deployment fee: <b>₱150</b>.",
          "A minimum of <b>five</b> declared players.",
        ])
    );
    const cap = state.expCap ? fmt(state.expCap) : "1,000";
    const max = fmt(CFG.skillExpMax);
    const surplus = panel(
      "Surplus Guild EXP",
      `<p class="hb-text">A guild may keep earning Guild EXP after reaching the required ${cap} EXP. Any Guild EXP earned beyond ${cap} becomes <b>Surplus Guild EXP</b>.</p>
      <p class="hb-kicker">Automatic transfer</p>
      <p class="hb-text">Surplus Guild EXP is automatically converted into Guild Skill EXP once both conditions are met:</p>` +
        list([`The guild has earned and locked ${cap} Guild EXP.`, "The guild has recorded valid attendance on all four Guild Siege dates."]) +
        list([
          "<b>One Surplus Guild EXP equals one Guild Skill EXP.</b>",
          `It is applied automatically until the Guild Skill EXP track reaches its maximum of ${max} EXP.`,
          "The Guild Leader does not distribute or allocate Surplus Guild EXP.",
          `Any Surplus Guild EXP left after the guild reaches ${max} Guild Skill EXP stays recorded, but unlocks no further guild skill.`,
          "Surplus Guild EXP does not replace the requirement to take part in all four Guild Siege dates.",
        ])
    );
    const skills = panel(
      "Guild skills",
      (state.expSkills.length ? table(["Skill", "Skill EXP needed"], state.expSkills.map((s) => [named(s.name, s.description), fmt(s.exp)])) : "") +
        `<p class="hb-kicker">Unlocking and relocking</p>
        <p class="hb-text">A guild skill stays available only while the guild's current Skill EXP meets its required threshold.</p>
        <p class="hb-text">If a deduction drops the guild below a skill's threshold, that skill is locked straight away. It unlocks again automatically once the threshold is reached.</p>`
    );
    // Handbook 4.2, 4.3 and 4.4, word for word. Change them only when the handbook changes.
    const p = (t) => `<p class="hb-text">${t}</p>`;
    const kick = (t) => `<p class="hb-kicker">${t}</p>`;
    // The three qualification tiers at a glance, highlighted at the top of the Qualification tab.
    const tier = (cls, rank, result, reqs) =>
      `<div class="hb-tier ${cls}"><div class="hb-tier-rank">${rank}</div><div class="hb-tier-result">${result}</div>${list(reqs)}</div>`;
    const tiers = `<div class="panel hb-tiers-panel"><h4 class="panel-title">Who gets a Grand Battle Ticket</h4><div class="hb-tiers">${
      tier("t1", "1st priority", "Grand Battle Ticket", ["5 Guild Quests", "1,000 Guild EXP", "300 Skill EXP"]) +
      tier("t2", "2nd priority", "As long as there is a Grand Battle slot", ["5 Guild Quests", "1,000 Guild EXP", "Below 300 Skill EXP"]) +
      tier("t3", "3rd priority", "Will fight for a Grand Battle slot", ["5 Guild Quests", "Below 1,000 Guild EXP", "Below 300 Skill EXP"])
    }</div></div>`;
    const grand = panel(
      "Qualification Finalization",
      p("Only eight Guilds may qualify for The Grand Battle.") +
        kick("Standard qualification") +
        p("A Guild earns direct qualification after satisfying all of the following:") +
        list([
          "1,000 locked Guild EXP",
          "300 cumulative Guild Skill EXP",
          "All required Guild Quests",
          "Valid attendance on all four Guild Siege dates",
          "Settlement of any applicable Guild Debt",
          "An eligible official Guild roster",
        ]) +
        p("GUM will review the Guild’s official Guild EXP, Guild Skill EXP, Guild Quests, Siege attendance, Guild Debt and registered roster.") +
        p("Qualification is not official until all requirements have been verified and confirmed by GUM.") +
        kick("Daily qualification batches") +
        p("Qualification submissions are finalized in daily batches at 11:59 PM.") +
        p("All complete submissions received within the same daily batch are treated as completing qualification on the same day.") +
        p("If the number of eligible Guilds in the same daily batch exceeds the number of remaining slots, those Guilds will enter the Same-Day Qualification Battle Royale.") +
        kick("Unfilled Grand Battle slots") +
        p("If fewer than eight Guilds have earned direct qualification after the fourth Guild Siege, a Final Qualification Battle Royale will be held one week after the fourth Siege.") +
        p("This final competition will determine which eligible Guilds claim the remaining Grand Battle slots.")
    );
    const sameDay = panel(
      "Same-Day Qualification Battle Royale",
      p("A Same-Day Qualification Battle Royale will be held when more Guilds complete all qualification requirements in the same daily batch than there are remaining Grand Battle slots.") +
        kick("Eligibility") +
        p("Only fully qualified Guilds included in the affected daily batch may participate.") +
        p("The number of advancing Guilds will be equal to the number of Grand Battle slots available at the time.") +
        kick("Format") +
        list([
          "No entry fee",
          "No deployment fee",
          "Round-robin format",
          "Every participating Guild encounters every other participating Guild",
          "The same team-match structure as The Grand Battle will be used",
          "Guild Skills are not allowed",
        ]) +
        kick("Team-match structure") +
        list([
          "Each Guild encounter is Best-of-3 team sets",
          "Each team set is played 5v5",
          "Every individual matchup is Race to 4",
          "The first Guild to win three individual matchups wins the team set",
          "The first Guild to win two team sets wins the encounter",
          "Guilds may change their lineup between team sets using officially registered members",
        ]) +
        p("The highest-ranked Guilds will claim the available Grand Battle slots.")
    );
    const finalRoyale = panel(
      "Final Qualification Battle Royale",
      p("If fewer than eight Guilds have earned direct qualification, a Final Qualification Battle Royale will be held one week after the fourth Guild Siege.") +
        p("The purpose of this competition is to fill the remaining Grand Battle slots.") +
        kick("Eligibility and priority") +
        p("To be eligible, a Guild must complete all mandatory Guild Quests, record valid attendance on all four Siege dates, settle any Guild Debt, and have an eligible official roster. The 300 Guild Skill EXP requirement does not apply.") +
        list([
          "<b>1st priority</b>: Grand Battle Ticket. 5 Guild Quests, 1,000 Guild EXP, 300 Skill EXP.",
          "<b>2nd priority</b>: Grand Battle Ticket as long as there are enough slots. 5 Guild Quests, 1,000 Guild EXP, below 300 Skill EXP.",
          "<b>3rd priority</b>: Will fight for a Grand Battle slot. 5 Guild Quests, below 1,000 Guild EXP, below 300 Skill EXP.",
        ]) +
        p("Within each group, if there are enough slots for every eligible Guild, all advance. If there are more Guilds than slots, only that group plays the Battle Royale for those slots.") +
        kick("Format") +
        list([
          "No entry fee",
          "No deployment fee",
          "Round-robin format",
          "The same team-match structure as The Grand Battle will be used",
          "Guild Skills are not allowed during the Qualification Battle Royale",
          "The highest-ranked Guilds will fill the remaining Grand Battle slots",
        ]) +
        kick("Guild Skills after qualification") +
        p("Winning the Final Qualification Battle Royale does not automatically increase the Guild’s Skill EXP.") +
        p("The Guild may enter The Grand Battle with the Skills unlocked by its current Guild Skill EXP:") +
        list(["100 EXP — Fate Shift", "200 EXP — Resurrect", "300 EXP — Grand Dispel"]) +
        p("Any Skill whose threshold has not been reached remains unavailable.")
    );
    const format = panel(
      "Grand Battle format",
      list([
        "<b>Eight guilds</b> in a <b>double-elimination</b> bracket, seeded by a raffle draw.",
        "A guild's first loss moves it to the lower bracket; its second loss knocks it out.",
        "Guild skills may change some bracket results.",
      ]) +
        `<p class="hb-kicker">Each guild encounter</p>` +
        list([
          "Best of 3 team sets: the first guild to win <b>two sets</b> wins the encounter.",
          "Each set is <b>5v5</b>, and every battle is a <b>race to 4</b>.",
          "The first guild to win <b>three battles</b> wins the set, and the set ends there.",
          "A guild may change its five players between sets, all from its official registered roster.",
        ]) +
        `<p class="hb-kicker">The Finals</p>
        <p class="hb-text">One encounter, with no bracket reset: the winner is the <b>GGW2 Grand Champion</b>. The Finals go on only if an eligible guild that lost declares Resurrect.</p>`
    );
    const achievements = panel("Player achievements", table(["Achievement", "Guild EXP"], CFG.playerAchievements.map((a) => [named(a.name, a.text), a.exp])));
    const quests = panel(
      "Guild Quests",
      `<ol class="hb-list hb-quests">${CFG.guildQuests.map((q) => `<li><i class="fas ${esc(q.icon)}" aria-hidden="true"></i><span>${named(`${q.numeral}. ${q.name}`, q.text)}</span></li>`).join("")}</ol>`
    );

    // One tab per section; only the picked section shows.
    const sections = [
      ["Scoring", [battles, rankings, mvp]],
      ["Guild EXP", [events, rush, shop, surplus, achievements, quests]],
      ["Skill EXP", [siege, skills]],
      ["Qualification", [tiers, grand,sameDay, finalRoyale]],
      ["Grand Battle", [format]],
    ];
    $("#handbook-body").innerHTML = sectioned("Handbook section", sections.map(([name, panels]) => [name, panels.join(""), "hb-grid"]));
  }

  function renderDashboard() {
    renderSchedule();
    renderHero();
    renderTopBladers();
    renderTitles();
    renderMeta();
    renderFinishTables();
    renderRanking();
    renderMap();
    renderHandbook(); // last, so the dashboard is still drawn if a handbook value is missing
  }

  // ---------------------------------------------------------------------------
  // Modals
  // ---------------------------------------------------------------------------

  function openModal(id) {
    closeMobileMenu();
    $(`#${id}`).classList.add("open");
    document.body.classList.add("scroll-locked");
  }

  function closeModal(id) {
    $(`#${id}`).classList.remove("open");
    if (id === "search-modal") closeSharePreview();
    if (!$$(".modal-overlay.open").length) {
      document.body.classList.remove("scroll-locked");
    }
  }

  // ---------------------------------------------------------------------------
  // Theme: dark (default) or light, saved on the device. index.html applies it before paint.
  // ---------------------------------------------------------------------------

  const WIPE_MS = 700;
  const WIPE_EASE = "cubic-bezier(0.65, 0, 0.35, 1)";

  function setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("theme", theme);
    } catch {
      // Private browsing can block storage; the theme still applies for this visit.
    }
    syncThemeToggle();
  }

  function syncThemeToggle() {
    const light = document.documentElement.dataset.theme === "light";
    $$("[data-action=toggle-theme]").forEach((b) => {
      b.setAttribute("aria-pressed", String(light));
      b.setAttribute("aria-label", light ? "Switch to dark mode" : "Switch to light mode");
      const icon = `<i class="fas ${light ? "fa-moon" : "fa-sun"}" aria-hidden="true"></i>`;
      b.innerHTML = "iconOnly" in b.dataset ? icon : `${icon} <span>${light ? "Dark mode" : "Light mode"}</span>`;
    });
    $('meta[name="theme-color"]')?.setAttribute("content", light ? "#f5f7f7" : "#000000");
  }

  // The new theme is revealed by a vertical wipe: left to right into light, right to left into dark,
  // with a glowing line riding the edge. Uses the View Transitions API; without it (or with reduced
  // motion) the theme just switches.
  function toggleTheme() {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!document.startViewTransition || reduce) return setTheme(next);

    const toLight = next === "light";
    // The line joins the transition as its own layer (view-transition-name in the CSS), so it is drawn
    // above the page snapshots; its layer is slid across in step with the wipe.
    const line = document.createElement("div");
    line.className = "theme-wipe-line";
    document.body.append(line);
    const transition = document.startViewTransition(() => setTheme(next));
    transition.ready.then(() => {
      const timing = { duration: WIPE_MS, easing: WIPE_EASE };
      document.documentElement.animate(
        { clipPath: toLight ? ["inset(0 100% 0 0)", "inset(0 0 0 0)"] : ["inset(0 0 0 100%)", "inset(0 0 0 0)"] },
        { ...timing, pseudoElement: "::view-transition-new(root)" }
      );
      // Animating left (not transform) keeps the line on the same frames as the clip-path wipe;
      // a transform would run on the compositor and drift ahead of the edge.
      const edge = `${innerWidth - 2}px`;
      document.documentElement.animate(
        { left: toLight ? ["0px", edge] : [edge, "0px"] },
        { ...timing, pseudoElement: "::view-transition-group(theme-wipe-line)" }
      );
    });
    transition.finished.finally(() => line.remove());
  }

  // Pages: the dashboard at /, the schedule at /Schedules or the handbook at /Handbook (vercel.json serves index.html there).
  // Only switching pages scrolls to the top, so in-page "#" links (like the map popups') don't jump.
  // Switching slides the pages sideways (a View Transition, styled by data-slide in the CSS); the
  // first load, reduced motion and browsers without View Transitions just swap.
  function route() {
    // Old #schedule links still land on the schedule.
    if (location.hash === "#schedule") history.replaceState(null, "", "/Schedules");
    const page = /^\/schedules\/?$/i.test(location.pathname) ? "schedule" : /^\/handbook\/?$/i.test(location.pathname) ? "handbook" : "dashboard";
    $$("[data-page-link]").forEach((a) => a.classList.toggle("active", a.dataset.pageLink === page));
    if (page === state.page) return;
    const first = !state.page;
    const order = ["dashboard", "schedule", "handbook"]; // the nav's order: a page further right slides in from the right
    const forward = order.indexOf(page) > order.indexOf(state.page);
    state.page = page;
    if (first || !document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return showPage(page);
    const root = document.documentElement;
    root.dataset.slide = forward ? "forward" : "back";
    document.startViewTransition(() => showPage(page)).finished.finally(() => delete root.dataset.slide);
  }

  function showPage(page) {
    closeMobileMenu();
    $("#dashboard").classList.toggle("hidden", page !== "dashboard");
    $("#schedule-page").classList.toggle("hidden", page !== "schedule");
    $("#handbook-page").classList.toggle("hidden", page !== "handbook");
    window.scrollTo({ top: 0, behavior: "instant" });
    // The map can't measure itself while hidden, so redraw it once the dashboard is back.
    if (page === "dashboard" && state.map) renderMap();
  }

  function closeMobileMenu() {
    $("#menu-toggle").classList.remove("is-active");
    $("#menu-toggle").setAttribute("aria-expanded", "false");
    $("#navbar-menu").classList.remove("active");
  }

  // ----- Search: a small view stack (search → roster → profile) -----

  function showSearchView(view, arg) {
    const s = state.search;
    $("#search-controls").classList.toggle("hidden", view !== "search");
    $("#search-results").classList.toggle("hidden", view !== "search");
    $("#roster-view").classList.toggle("hidden", view !== "roster");
    $("#profile-view").classList.toggle("hidden", view !== "profile");
    $("#search-back").classList.toggle("hidden", s.stack.length <= 1);
    closeSharePreview();

    if (view === "search") {
      setText("search-title", "Search");
      renderSearchResults();
    } else if (view === "roster") {
      renderRoster(arg);
    } else if (view === "profile") {
      renderProfile(arg);
    }
  }

  function pushSearchView(view, arg) {
    state.search.stack.push({ view, arg });
    showSearchView(view, arg);
    const el = view === "search" ? $("#search-results") : view === "roster" ? $("#roster-view") : $("#profile-view");
    el.scrollTop = 0;
  }

  function popSearchView() {
    const stack = state.search.stack;
    if (stack.length <= 1) return;
    stack.pop();
    const top = stack.at(-1);
    showSearchView(top.view, top.arg);
  }

  function openSearch(tab = state.search.tab) {
    state.search.stack = [];
    setSearchTab(tab, false);
    $("#search-input").value = "";
    pushSearchView("search");
    openModal("search-modal");
    setTimeout(() => $("#search-input").focus(), 50);
  }

  function ensureSearchOpen() {
    if (!$("#search-modal").classList.contains("open")) {
      state.search.stack = [];
      openModal("search-modal");
    }
  }

  function openTeam(name) {
    if (!state.teamsByName.has(name)) return;
    ensureSearchOpen();
    pushSearchView("roster", name);
  }

  function openPlayer(key) {
    if (!state.playersByKey.has(key)) return;
    ensureSearchOpen();
    pushSearchView("profile", key);
  }

  function setSearchTab(tab, rerender = true) {
    state.search.tab = tab;
    $$("[data-search-tab]").forEach((b) => {
      b.classList.toggle("active", b.dataset.searchTab === tab);
      b.setAttribute("aria-selected", b.dataset.searchTab === tab);
    });
    $("#search-input").placeholder = tab === "team" ? "Search guilds or cities" : "Search bladers, IDs or guilds";
    if (rerender) renderSearchResults();
  }

  function emptyState(icon, title, text) {
    return `<div class="empty-state"><i class="fas ${icon}" aria-hidden="true"></i><h4>${esc(title)}</h4><p>${esc(text)}</p></div>`;
  }

  function renderSearchResults() {
    const q = $("#search-input").value.trim().toLowerCase();
    const bracket = state.search.bracket;
    const inBracket = (b) => bracket === "ALL" || b === bracket;
    const out = $("#search-results");

    if (state.search.tab === "team") {
      const teams = state.teams
        .filter((t) => inBracket(t.bracket))
        .filter((t) => !q || t.name.toLowerCase().includes(q) || String(t.location).toLowerCase().includes(q))
        .sort((a, b) => a.name.localeCompare(b.name));
      out.innerHTML = teams.length
        ? `<ul class="list">${teams
            .map(
              (t) => `
            <li class="list-item" data-open-team="${esc(t.name)}">
              ${teamAvatar(t)}
              <div class="stack">
                <span class="primary">${esc(t.name)}</span>
                <span class="secondary"><span>${esc(t.location)}</span><span>${record(t.wins, t.losses)} record</span></span>
              </div>
              ${bracketBadge(t.bracket)}
              <i class="fas fa-chevron-right chev" aria-hidden="true"></i>
            </li>`
            )
            .join("")}</ul>`
        : emptyState("fa-shield-halved", "No guilds match that search", "Try another name, city or bracket.");
    } else {
      const players = state.players
        .filter((p) => inBracket(p.bracket))
        .filter((p) => !q || p.name.toLowerCase().includes(q) || p.key.toLowerCase().includes(q) || p.team.toLowerCase().includes(q))
        .sort((a, b) => (a.leagueRank || 1e9) - (b.leagueRank || 1e9) || a.name.localeCompare(b.name))
        .slice(0, 100);
      out.innerHTML = players.length
        ? `<div class="roster">${players.map((p) => bladerCard(p)).join("")}</div>`
        : emptyState("fa-user-slash", "No bladers match that search", "Try another name, blader ID, guild or bracket.");
    }
  }

  function rankTag(p) {
    return p.eligible
      ? `<span class="tag ${p.leagueRank === 1 ? "top" : ""}">League #${p.leagueRank}</span>`
      : `<span class="tag unranked">Not ranked yet</span>`;
  }

  function roleTag(p) {
    const role = GUILD_ROLES[p.guildRole];
    return role ? `<span class="tag role"><i class="fas ${role.icon}" aria-hidden="true"></i>${role.label}</span>` : "";
  }

  // `showGuild` is off inside a guild's own roster, where the guild is already obvious.
  function bladerCard(p, showGuild = true) {
    return `
      <div class="blader-card" data-open-player="${esc(p.key)}">
        ${playerAvatar(p)}
        <div class="blader-info">
          <div class="blader-name">${esc(p.name)}${p.ign ? ` | ${esc(p.ign)}` : ""}</div>
          <div class="blader-tags">${roleTag(p)}${rankTag(p)}${bracketBadge(p.bracket)}${showGuild ? `<span class="tag">${esc(p.team)}</span>` : ""}</div>
        </div>
        ${state.expCap ? `<div class="blader-score guild-xp" ${guildXpStyle(p.team)}><b>${p.xp.toLocaleString()}</b><span>Guild EXP</span></div>` : ""}
        <div class="blader-score"><b>${fmt2(p.mvp)}</b><span>MVP score</span></div>
      </div>`;
  }

  function renderRoster(teamName) {
    const t = state.teamsByName.get(teamName);
    $("#search-title").innerHTML = `${teamAvatar(t)}${esc(t.name)}`;
    // Guild Leader first, then Battle Master, then everyone else by MVP score.
    const roster = state.players.filter((p) => p.team === t.name).sort((a, b) => roleOrder(a) - roleOrder(b) || b.mvp - a.mvp);
    $("#roster-view").innerHTML = `
      <div class="roster" id="guild-capture">
        <div class="stat-strip">
          <div><b>${t.played ? `#${t.bracketRank}` : "–"}</b><span>${SINGLE_BRACKET ? "League rank" : `In bracket ${esc(t.bracket)}`}</span></div>
          <div><b>${record(t.wins, t.losses)}</b><span>Record</span></div>
          <div><b>${pct(t.winRate)}</b><span>Win rate</span></div>
          <div><b>${t.points}</b><span>Points</span></div>
        </div>
        <div class="roster-meta">
          <p>${esc(t.location || "")}</p>
          <div class="roster-actions" data-html2canvas-ignore="true">
            <button class="btn-secondary" data-action="share-guild"><i class="fas fa-share" aria-hidden="true"></i> Share</button>
            <button class="btn-secondary" data-history-team="${esc(t.name)}"><i class="fas fa-scroll" aria-hidden="true"></i> Battle log</button>
          </div>
        </div>
        ${guildExpBlock(t)}
        ${roster.map((p) => bladerCard(p, false)).join("") || emptyState("fa-user-slash", "No bladers on this guild", "Bladers appear here once they're registered.")}
        ${guildQuestBlock(t)}
      </div>`;
    animateMeters($("#roster-view"));
  }

  const questsDone = (t) => (CFG.guildQuests || []).filter((q) => (state.quests[q.id] || []).includes(t.name)).length;

  // Guild Quest badges (CFG.guildQuests), unlocked from the records or once the admin marks the quest complete.
  function guildQuestBlock(t) {
    const quests = CFG.guildQuests || [];
    if (!quests.length) return "";
    const done = state.quests;
    const badges = quests
      .map((q) => {
        const on = (done[q.id] || []).includes(t.name);
        return `
        <li class="quest ${on ? "unlocked" : ""}">
          <span class="quest-badge" aria-hidden="true"><i class="fas ${on ? esc(q.icon || "fa-medal") : "fa-lock"}"></i><b>${esc(q.numeral)}</b></span>
          <span class="quest-text"><b>${esc(q.name)}</b><span>${esc(q.text)}</span></span>
          <span class="quest-state">${on ? "Unlocked" : "Locked"}</span>
        </li>`;
      })
      .join("");
    return `
      <div class="stat-block guild-quests">
        <h5>Guild Quest Badges <span class="exp-total">${questsDone(t)} <small>/ ${quests.length}</small></span></h5>
        <ul class="quests">${badges}</ul>
      </div>`;
  }

  // Two bars on the guild profile: Guild EXP (gains only, full at the admin's required Guild EXP) and Guild Skill EXP
  // (sieges only, 0 to skillExpMax, with a marker per skill). Each shows once the admin sets it up.
  function guildExpBlock(t) {
    const skills = state.expSkills;
    const cap = state.expCap;
    const x = t.xp;
    if (!x || (!cap && !skills.length)) return "";
    const fmt = (n) => n.toLocaleString();
    const signedFmt = (n) => (n > 0 ? `+${fmt(n)}` : fmt(n));
    const sources = (p) => `<p class="exp-sources">Pods & Raids ${signedFmt(p.events)} · Achievements ${signedFmt(p.achievements)} · Shop ${signedFmt(p.shop)}</p>`;
    const bar = (title, value, max, color, marks = "") => `
      <h5>${title} <span class="exp-total">${fmt(value)} <small>/ ${fmt(max)}</small></span></h5>
      <div class="exp-track">${meter(value / max, { color })}${marks}</div>`;

    let skillPart = "";
    if (skills.length) {
      const top = CFG.skillExpMax;
      const on = (i) => i < x.unlocked;
      const marks = skills.map((s, i) => `<span class="exp-mark ${on(i) ? "unlocked" : ""}" style="left:${(s.exp / top) * 100}%" aria-hidden="true"></span>`).join("");
      const list = skills
        .map(
          (s, i) => `
          <li class="skill ${on(i) ? "unlocked" : ""}">
            <i class="fas ${on(i) ? "fa-lock-open" : "fa-lock"}" aria-hidden="true"></i>
            <span class="skill-text"><b>${esc(s.name)}</b>${s.description ? `<span>${esc(s.description)}</span>` : ""}</span>
            <span class="skill-exp">${fmt(s.exp)} Skill EXP</span>
          </li>`
        )
        .join("");
      skillPart = bar("Skill EXP", x.skillExp, top, "var(--teal)", marks) + `<p class="exp-sources">Siege results ${signedFmt(x.siege)}</p>` + `<ul class="skills">${list}</ul>`;
    }

    return `
      <div class="stat-block guild-exp">
        ${cap ? bar("Guild EXP", x.exp, cap, "var(--pink)") + sources(x.guild) : ""}
        ${skillPart}
      </div>`;
  }

  // GGW2 unlockable achievements (CFG.playerAchievements) as a grid of badge cards, unlocked when the
  // admin awards them. Each card shows the Guild EXP it gives; a tap shows the condition as a toast.
  function playerAchievementCards(p) {
    const list = CFG.playerAchievements || [];
    if (!list.length) return "";
    const cards = list
      .map((a) => {
        const on = p.unlocked?.has(a.id);
        return `
        <li>
          <button class="ach-card ${on ? "unlocked" : ""}" data-ach-info="${esc(a.id)}" aria-label="${esc(`${a.name}, ${on ? "unlocked" : "locked"}, +${a.exp} EXP. ${a.text}`)}">
            <span class="ach-frame" aria-hidden="true"></span>
            <span class="ach-emblem" aria-hidden="true"><i class="fas ${esc(a.icon || "fa-medal")}"></i></span>
            <span class="ach-name">${esc(a.name)}</span>
            <span class="ach-exp">+${a.exp} EXP</span>
            ${on ? "" : '<i class="fas fa-lock ach-lock" aria-hidden="true"></i>'}
          </button>
        </li>`;
      })
      .join("");
    const count = list.filter((a) => p.unlocked?.has(a.id)).length;
    return `
      <div class="stat-block">
        <h5 class="ach-head">GGW2 Achievements <span class="exp-total">${count} <small>/ ${list.length}</small></span></h5>
        <ul class="ach-grid">${cards}</ul>
      </div>`;
  }

  function renderProfile(key) {
    const p = state.playersByKey.get(key);
    const o = p.overall;
    setText("search-title", "Blader profile");
    const champion = p.achievements.some((a) => /champion/i.test(a));
    const maxFinish = Math.max(1, ...Object.keys(FINISHES).map((f) => o[f]));

    const finishes = Object.entries(FINISHES)
      .map(
        ([f, info]) => `
        <div class="finish-row">
          <span class="label"><span class="swatch" style="--sw:${info.color}"></span>${esc(info.label)}</span>
          ${meter(o[f] / maxFinish, { color: info.color })}
          <span class="val">${o[f]} <small>${fmt2(o[`${f}PG`])} per game</small></span>
        </div>`
      )
      .join("");

    const achievements = p.achievements
      .map((a) => {
        const won = /champion/i.test(a);
        return `<span class="achievement ${won ? "won" : ""}"><i class="fas ${won ? "fa-trophy" : "fa-medal"}" aria-hidden="true"></i>${esc(a)}</span>`;
      })
      .join("");

    $("#profile-view").innerHTML = `
      <div class="profile ${champion ? "champion" : ""}" id="profile-capture">
        <div class="profile-head">
          <div style="position:relative">
            ${portraitHtml(p)}
            <button class="share-btn" data-html2canvas-ignore="true" data-action="share-profile" aria-label="Share this profile"><i class="fas fa-share" aria-hidden="true"></i></button>
          </div>
          <div>
            <h2 class="profile-name">${esc(p.name)}</h2>
            <div class="profile-tags">
              <button class="guild-link" data-open-team="${esc(p.team)}">${esc(p.team)}</button>
              ${p.ign ? `<span class="tag ign" title="In-game name"><i class="fas fa-gamepad" aria-hidden="true"></i>${esc(p.ign)}</span>` : ""}
              ${bracketBadge(p.bracket)}
              ${roleTag(p)}
              ${champion ? '<span class="tag top"><i class="fas fa-crown" aria-hidden="true"></i> Champion</span>' : ""}
            </div>
          </div>
        </div>

        <div class="stat-strip ${state.expCap ? "has-xp" : ""}">
          <div class="${p.leagueRank === 1 ? "first" : ""}"><b>${p.eligible ? `#${p.leagueRank}` : "–"}</b><span>League rank</span></div>
          ${SINGLE_BRACKET
            ? `<div><b>${o.games}</b><span>Games played</span></div>`
            : `<div class="${p.bracketRank === 1 ? "first" : ""}"><b>${p.eligible ? `#${p.bracketRank}` : "–"}</b><span>In bracket ${esc(p.bracket)}</span></div>`}
          <div><b>${pct(o.winRate)}</b><span>Win rate, ${record(o.wins, o.losses)}</span></div>
          ${state.expCap ? `<div class="guild-xp" ${guildXpStyle(p.team)}><b>${p.xp.toLocaleString()}</b><span>Guild EXP</span></div>` : ""}
        </div>
        ${p.eligible ? "" : `<p class="section-note">Not ranked yet. Bladers need ${CFG.minGames || 1} games and at least half of their guild's matches.</p>`}

        <div class="stat-block season-stats">
          <h5>Season stats</h5>
          ${statRow("MVP score", fmt2(p.mvp))}
          ${statRow("Games played", o.games)}
          ${statRow("Total points", o.points)}
          ${statRow("Points per game", fmt2(o.ppg))}
          ${statRow("Points given up per game", o.games ? fmt2(o.conceded / o.games) : "–")}
          ${statRow("Attendance", pct(p.attendance))}
        </div>

        <div class="stat-block">
          <h5>How they win rounds</h5>
          <div class="finish-rows">${finishes}</div>
        </div>

        ${achievements ? `<div class="stat-block" data-html2canvas-ignore="true"><h5>Exclusive Badge</h5><div class="achievements">${achievements}</div></div>` : ""}
        ${playerAchievementCards(p)}
      </div>`;
    animateMeters($("#profile-view"));
  }

  function statRow(label, value) {
    return `<div class="stat-row"><span>${esc(label)}</span><span>${esc(value)}</span></div>`;
  }

  // ----- Profile sharing -----

  // html2canvas is only needed for sharing, so it's fetched on first use instead of on page load.
  const HTML2CANVAS_URL = "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js";
  let html2canvasLoading = null;

  function loadHtml2canvas() {
    if (window.html2canvas) return Promise.resolve();
    html2canvasLoading ??= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = HTML2CANVAS_URL;
      script.onload = resolve;
      script.onerror = () => {
        html2canvasLoading = null;
        script.remove();
        reject(new Error("html2canvas failed to load"));
      };
      document.head.append(script);
    });
    return html2canvasLoading;
  }

  // Draws `target` to an image and opens the share preview. `onclone` can adjust the copy
  // that gets drawn (the page itself is left alone). With `size` ([width, height]) the drawing is
  // fitted, centred, inside an image of exactly that size.
  async function shareCard(target, fileName, onclone, size) {
    if (!target) return;
    toast("Making the card…");
    try {
      await loadHtml2canvas();
    } catch (err) {
      console.error(err);
      toast("Sharing isn't available right now. Check your connection and try again.");
      return;
    }
    try {
      // Share images always use the dark theme, whatever the visitor is viewing in.
      let canvas = await html2canvas(target, {
        backgroundColor: "#000000",
        // Drawn larger when it will be fitted into a fixed size, so it's scaled down there, not up.
        scale: size ? 3 : 2,
        useCORS: true,
        // Fixed-size images use the desktop layout, whatever screen they're made on.
        ...(size && { windowWidth: 1200 }),
        onclone: (doc) => {
          doc.documentElement.dataset.theme = "dark";
          if (onclone) onclone(doc);
          doc.getElementById(target.id).insertAdjacentHTML("beforeend", `<div class="share-mark">GUMVERSE.GG</div>`);
        },
      });
      if (size) canvas = fitCanvas(canvas, ...size);
      state.shareBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      state.shareFileName = fileName;
      $("#share-image").src = canvas.toDataURL("image/png");
      $("#share-overlay").classList.add("open");
    } catch (err) {
      console.error(err);
      toast("Couldn't make the card. Try again.");
    }
  }

  // A new canvas of exactly w x h: black, with `src` scaled to fit inside a margin and centred.
  function fitCanvas(src, w, h, margin = 60) {
    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    const g = out.getContext("2d");
    g.fillStyle = "#000000";
    g.fillRect(0, 0, w, h);
    const k = Math.min((w - margin * 2) / src.width, (h - margin * 2) / src.height);
    const dw = Math.round(src.width * k);
    const dh = Math.round(src.height * k);
    g.imageSmoothingQuality = "high";
    g.drawImage(src, Math.round((w - dw) / 2), Math.round((h - dh) / 2), dw, dh);
    return out;
  }

  function shareProfile() {
    const key = state.search.stack.at(-1)?.arg || "blader";
    // A 1080x1920 portrait image, the size of a phone story. The copy is laid out 600px wide so it fills
    // the width (see .share-capture in the CSS).
    return shareCard(
      $("#profile-capture"),
      `${key}-profile.png`,
      (doc) => {
        const el = doc.getElementById("profile-capture");
        el.classList.add("share-capture");
        el.style.width = "600px";
      },
      [1080, 1920]
    );
  }

  // The guild's logo and name live in the modal header, so the card gets its own heading.
  function shareGuild() {
    const t = state.teamsByName.get(state.search.stack.at(-1)?.arg);
    if (!t) return;
    return shareCard($("#guild-capture"), `${t.name}-guild.png`, (doc) => {
      doc.getElementById("guild-capture").insertAdjacentHTML("afterbegin", `<div class="guild-card-head">${teamAvatar(t)}<span>${esc(t.name)}</span></div>`);
    });
  }

  const shareFileName = () => state.shareFileName || "card.png";

  function downloadShareImage() {
    if (!state.shareBlob) return;
    const url = URL.createObjectURL(state.shareBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = shareFileName();
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Image saved.");
  }

  async function nativeShare() {
    if (!state.shareBlob) return;
    const file = new File([state.shareBlob], shareFileName(), { type: "image/png" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: CFG.name });
      } catch (err) {
        if (err.name !== "AbortError") toast("Sharing failed. Save the image instead.");
      }
    } else {
      downloadShareImage();
      toast("This device can't share images, so the card was saved instead.");
    }
  }

  function closeSharePreview() {
    $("#share-overlay").classList.remove("open");
  }

  // ----- Battle log -----

  function openHistory(teamName) {
    openModal("history-modal");
    if (teamName) showTeamHistory(teamName);
    else showHistoryTeams();
  }

  function showHistoryTeams() {
    setText("history-title", "Battle log");
    $("#history-back").classList.add("hidden");
    $("#history-controls").classList.remove("hidden");
    $("#history-teams").classList.remove("hidden");
    $("#history-matches").classList.add("hidden");
    renderHistoryTeams();
  }

  function renderHistoryTeams() {
    const q = $("#history-input").value.trim().toLowerCase();
    const b = state.history.bracket;
    const teams = state.teams
      .filter((t) => b === "ALL" || t.bracket === b)
      .filter((t) => !q || t.name.toLowerCase().includes(q) || String(t.location).toLowerCase().includes(q))
      .sort((x, y) => x.name.localeCompare(y.name));

    $("#history-teams").innerHTML = teams.length
      ? `<ul class="list">${teams
          .map(
            (t) => `
          <li class="list-item" data-history-team="${esc(t.name)}">
            ${teamAvatar(t)}
            <div class="stack">
              <span class="primary">${esc(t.name)}</span>
              <span class="secondary"><span>${plural(t.played, "match", "matches")} played</span><span>${record(t.wins, t.losses)} record</span>${state.expCap && t.xp ? `<span>${t.xp.exp.toLocaleString()} Guild EXP</span>` : ""}</span>
            </div>
            ${bracketBadge(t.bracket)}
            <i class="fas fa-chevron-right chev" aria-hidden="true"></i>
          </li>`
          )
          .join("")}</ul>`
      : emptyState("fa-shield-halved", "No guilds match that search", "Try another name, city or bracket.");
  }

  function showTeamHistory(teamName) {
    const t = state.teamsByName.get(teamName);
    if (!t) return;
    setText("history-title", "Battle log");
    $("#history-back").classList.remove("hidden");
    $("#history-controls").classList.add("hidden");
    $("#history-teams").classList.add("hidden");
    const view = $("#history-matches");
    view.classList.remove("hidden");
    view.scrollTop = 0;

    const matches = state.raw.matches.filter((m) => m.bouts?.length && (m.team1 === t.name || m.team2 === t.name));
    const totalBouts = matches.reduce((s, m) => s + m.bouts.length, 0);

    const encounters = matches
      .map((m, i) => {
        const mine = m.team1 === t.name ? 1 : 2;
        const opp = mine === 1 ? m.team2 : m.team1;
        const r = m.result;
        const myBouts = mine === 1 ? r.bouts1 : r.bouts2;
        const oppBouts = mine === 1 ? r.bouts2 : r.bouts1;
        const myPts = mine === 1 ? r.pts1 : r.pts2;
        const oppPts = mine === 1 ? r.pts2 : r.pts1;
        const won = r.winner === t.name;

        const bouts = m.bouts.map((b) => boutRow(b, mine, t.name, opp)).join("");
        const skill = state.expSkills.length ? t.xp?.log.find((l) => l.kind === "siege" && l.leg.match === m) : null;

        return `
          <div class="encounter ${won ? "won" : "lost"}" id="enc-${i}">
            <button class="encounter-head" data-toggle-group="enc-${i}" aria-expanded="false" aria-controls="enc-${i}-bouts">
              <span>
                <span class="encounter-title">${esc(t.name)}<span class="vs">vs</span>${esc(opp)}</span>
                <span class="encounter-sub">${sideTag(m, mine === 1)}<span>${esc(m.week)}</span><span>${plural(m.bouts.length, "battle")}</span><span>${myPts}–${oppPts} points</span>${skill ? skillChips(skill) : ""}</span>
              </span>
              <span class="encounter-result">
                <span class="outcome ${won ? "win" : "loss"}">${won ? "Win" : "Loss"}</span>
                <span class="encounter-score" title="Battles won and lost">${myBouts}–${oppBouts}</span>
                <i class="fas fa-chevron-down encounter-chev" aria-hidden="true"></i>
              </span>
            </button>
            <div class="encounter-bouts" id="enc-${i}-bouts">${bouts}</div>
          </div>`;
      })
      .join("");

    const roundKey = `
      <div class="round-key" aria-label="Round key">
        ${Object.values(FINISHES).map((info) => `<span><span class="swatch" style="--sw:${info.color}"></span>${esc(info.label)}</span>`).join("")}
        <span><span class="swatch solid"></span>Round won by ${esc(t.name)}</span>
        <span><span class="swatch hollow"></span>Round won by the opponent</span>
      </div>`;

    view.innerHTML = `
      <div class="log-hero">
        <div class="log-identity">
          ${teamAvatar(t)}
          <div>
            <h2>${esc(t.name)}</h2>
            <p>${esc(t.location)}${inBracket(t.bracket)}</p>
          </div>
        </div>
        <div class="stat-strip">
          <div><b>${record(t.wins, t.losses)}</b><span>Record</span></div>
          <div><b>${pct(t.winRate)}</b><span>Win rate</span></div>
          <div><b>${t.points}</b><span>Points</span></div>
          <div><b class="${signClass(t.setDiff)}">${signed(t.setDiff)}</b><span>Sets ±</span></div>
          <div><b class="${signClass(t.ptDiff)}">${signed(t.ptDiff)}</b><span>Points ±</span></div>
        </div>
      </div>
      ${sectioned("Battle log section", [
        [
          "Battles",
          `<p class="log-note">A guild match with no battles listed was decided by default or disqualification, so it adds no blader stats.</p>
          <div class="log-list">
            ${matches.length
              ? `<div class="log-toolbar">
                  <p>${plural(matches.length, "guild match", "guild matches")}, ${plural(totalBouts, "battle")}</p>
                  <div class="actions">
                    <button class="small-btn" data-toggle-all="1">Expand all</button>
                    <button class="small-btn" data-toggle-all="0">Collapse all</button>
                  </div>
                </div>
                ${roundKey}
                ${encounters}`
              : emptyState("fa-scroll", "No battles recorded yet", `${t.name}'s matches will show here once they're played.`)}
          </div>`,
        ],
        ...expLog(t),
      ])}`;
  }

  // ----- Battle log: how the EXP was earned -----
  // Guild-wide: Guild Skill EXP from each siege result (and the skills it unlocked), shop receipts and Guild Quest badges.
  // Per blader: the Guild EXP each one earned for the guild at Weekly Pods, Grand Raids and through achievements.
  // Built from the itemised `log` of leagueTools.guildExp (data.js).

  const SIEGE_RESULTS = { attackWin: "Attack win", successfulTarget: "Successful target", defendWin: "Defend win", attackLoss: "Attack loss", defendLoss: "Defend loss" };
  const ENTRY_PARTS = {
    single: "Single entry",
    double: "Double entry",
    swiss: "Swiss King or Queen",
    champion: "Champion",
    "champion-leader": "Champion as Guild Leader",
    "champion-battle-master": "Champion as Battle Master",
    "champion-bounty": "Champion from the Bounty Guild",
    "bounty-leader": "Defeated Guild Leader",
    "bounty-battle-master": "Defeated Battle Master",
    "bounty-guild": "Defeated Bounty Guild member",
    "bounty-organizer": "Defeated the Tournament Organizer",
    "bounty-member": "Defeated guild member",
    "place-2": "2nd place",
    "place-3": "3rd place",
    "place-4": "4th place",
  };
  const expFmt = (n) => (n > 0 ? `+${n.toLocaleString()}` : n < 0 ? `−${Math.abs(n).toLocaleString()}` : "0");
  const peso = (n) => `₱${Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

  // The skills a siege result unlocked or locked again.
  const skillTags = (l) =>
    [
      ...l.unlocked.map((name) => `<span class="exp-chip unlock"><i class="fas fa-lock-open" aria-hidden="true"></i> ${esc(name)} unlocked</span>`),
      ...l.relocked.map((name) => `<span class="exp-chip relock"><i class="fas fa-lock" aria-hidden="true"></i> ${esc(name)} locked again</span>`),
    ].join("");
  // On an encounter: the Skill EXP the result moved, plus any skill it crossed.
  // When the 0..skillExpMax range clamps it, the chip says what actually counted.
  const skillChips = (l) => {
    const counted = l.applied === l.n ? "" : l.applied ? ` (${expFmt(l.applied)} counted)` : l.n < 0 ? " (already at 0)" : " (already at max)";
    return `<span class="exp-chip ${signClass(l.n)}">${expFmt(l.n)} Skill EXP${counted}</span>${skillTags(l)}`;
  };

  const expLine = ({ icon, title, sub = "", amount, cls = "", extra = "" }) => `
    <li class="exp-line ${cls}">
      <i class="fas ${icon}" aria-hidden="true"></i>
      <span class="exp-line-text"><b>${title}</b>${sub ? `<span>${sub}</span>` : ""}${extra}</span>
      <span class="exp-amount">${amount}</span>
    </li>`;

  // A shop receipt's line; withBuyer names the buyer by IGN (or name when they have none).
  function shopLine(l, withBuyer) {
    const buyer = withBuyer && state.playersByKey.get(l.purchase.player);
    return expLine({
      icon: "fa-receipt",
      title: esc(l.purchase.receipt.replace(/\s*\n\s*/g, ", ")),
      sub: `${buyer ? `Bought by ${esc(buyer.ign || buyer.name)} · ` : withBuyer === false ? "Shop receipt · " : ""}${l.purchase.date ? `${shortDate(l.purchase.date)} · ` : ""}${peso(l.purchase.amount)}`,
      amount: `${expFmt(l.n)} <small>Guild EXP</small>`,
      cls: "gain",
    });
  }

  function expLog(t) {
    const x = t.xp;
    const cap = state.expCap;
    const skills = state.expSkills;
    if (!x || (!cap && !skills.length)) return [];
    const S = CFG.siegeSkillExp;
    const empty = (text) => `<li class="exp-line empty"><span class="exp-line-text"><span>${text}</span></span></li>`;
    const byDate = (a, b) => String(a || "").localeCompare(String(b || ""));

    // Earned as a guild
    const guildParts = [];
    if (skills.length) {
      const lines = x.log
        .filter((l) => l.kind === "siege")
        .map((l) => {
          const attacking = l.leg.attacker === t.name;
          const opp = attacking ? l.leg.defender : l.leg.attacker;
          const clamped = l.applied !== l.n ? ` (${expFmt(l.n)}, ${l.n > 0 ? `capped at ${CFG.skillExpMax}` : "can't go below 0"})` : "";
          const tags = skillTags(l);
          return expLine({
            icon: attacking ? (l.leg.target ? "fa-crosshairs" : "fa-burst") : "fa-shield-halved",
            title: `${SIEGE_RESULTS[l.result]} vs ${esc(opp)}`,
            sub: `${esc(l.leg.match?.week || "Guild Siege")}${l.leg.round ? ` · Round ${l.leg.round}` : ""} · Skill EXP now ${l.skillExp} / ${CFG.skillExpMax}${clamped}`,
            amount: `${expFmt(l.applied)} <small>Skill EXP</small>`,
            cls: signClass(l.applied),
            extra: tags ? `<span class="exp-chips">${tags}</span>` : "",
          });
        });
      guildParts.push(`
        <h6>Skill EXP from siege results <span class="exp-total">${x.skillExp} <small>/ ${CFG.skillExpMax}</small></span></h6>
        <p class="exp-rule">Attack win ${expFmt(S.attackWin)} · Successful target ${expFmt(S.successfulTarget)} · Defend win ${expFmt(S.defendWin)} · Attack loss ${expFmt(S.attackLoss)} · Defend loss ${expFmt(S.defendLoss)}. Skills unlock at ${skills.map((s) => `${esc(s.name)} ${s.exp}`).join(", ")}.</p>
        <ul class="exp-lines">${lines.join("") || empty("No siege results yet.")}</ul>`);
    }
    if (cap) {
      const lines = x.log
        .filter((l) => l.kind === "shop")
        .sort((a, b) => byDate(a.purchase.date, b.purchase.date))
        .map((l) => shopLine(l, true));
      guildParts.push(`
        <h6>Shop support <span class="exp-total">${expFmt(x.guild.shop)} <small>Guild EXP</small></span></h6>
        <p class="exp-rule">${expFmt(CFG.shopExp.exp)} for every ${peso(CFG.shopExp.every)} on one approved receipt.</p>
        <ul class="exp-lines">${lines.join("") || empty("No shop receipts yet.")}</ul>`);
    }
    const quests = CFG.guildQuests || [];
    if (quests.length) {
      const done = quests.filter((q) => (state.quests[q.id] || []).includes(t.name));
      const lines = done.map((q) => expLine({ icon: q.icon || "fa-medal", title: `Quest ${esc(q.numeral)}: ${esc(q.name)}`, sub: esc(q.text), amount: "Badge", cls: "quest-line" }));
      guildParts.push(`
        <h6>Guild Quest badges <span class="exp-total">${done.length} <small>/ ${quests.length}</small></span></h6>
        <p class="exp-rule">A quest unlocks its badge once the records show it (Quests I, II and IV) or the organizers mark it complete. Quests don't add EXP.</p>
        <ul class="exp-lines">${lines.join("") || empty("No quests completed yet.")}</ul>`);
    }

    // Earned by each blader
    let bladerPart = "";
    if (cap) {
      // Shop receipts count for the guild, but each also shows under the blader who bought it (p.xp includes them).
      const shopBy = (key) => x.log.filter((l) => l.kind === "shop" && l.purchase.player === key).sort((a, b) => byDate(a.purchase.date, b.purchase.date));
      const total = (p) => p.xp;
      const roster = state.players.filter((p) => p.team === t.name);
      const earners = roster.filter((p) => total(p)).sort((a, b) => total(b) - total(a) || a.name.localeCompare(b.name));
      const none = roster.filter((p) => !total(p));
      const items = earners
        .map((p, i) => {
          const mine = x.log.filter((l) => l.player === p.key);
          const events = mine.filter((l) => l.kind === "event").sort((a, b) => byDate(a.event.date, b.event.date));
          const achievements = mine.filter((l) => l.kind === "achievement");
          const shop = shopBy(p.key);
          const lines = [
            ...events.map((l) => {
              const raid = l.event.type === "raid";
              const parts = l.parts
                .map((part) => `<span>${ENTRY_PARTS[part.kind] || esc(part.kind)}${part.player ? ` ${esc(playerOrUnknown(part.player).name)}` : ""} <b>${expFmt(part.n)}</b></span>`)
                .join("");
              return expLine({
                icon: raid ? "fa-dragon" : "fa-chess-board",
                title: esc(l.event.name),
                sub: `${raid ? `Grand Raid · EXP ×${CFG.eventExp.raidMultiplier}` : "Weekly Pod"}${l.event.date ? ` · ${shortDate(l.event.date)}` : ""}`,
                amount: expFmt(l.n),
                cls: "gain",
                extra: `<span class="exp-parts">${parts}</span>`,
              });
            }),
            ...achievements.map((l) =>
              expLine({ icon: l.achievement.icon || "fa-medal", title: `Achievement: ${esc(l.achievement.name)}`, sub: esc(l.achievement.text), amount: expFmt(l.n), cls: "gain" })
            ),
            ...shop.map((l) => shopLine(l, false)),
          ].join("");
          const summary = [
            events.length && plural(events.length, "pod or raid", "pods and raids"),
            achievements.length && plural(achievements.length, "achievement"),
            shop.length && plural(shop.length, "shop receipt"),
          ].filter(Boolean).join(" · ");
          return `
          <div class="encounter exp-member" id="exp-${i}">
            <button class="encounter-head" data-toggle-group="exp-${i}" aria-expanded="false" aria-controls="exp-${i}-lines">
              <span class="exp-member-id">
                ${playerAvatar(p)}
                <span>
                  <span class="encounter-title">${esc(p.name)}</span>
                  <span class="encounter-sub"><span>${summary}</span></span>
                </span>
              </span>
              <span class="encounter-result">
                <span class="exp-amount">${expFmt(total(p))} <small>Guild EXP</small></span>
                <i class="fas fa-chevron-down encounter-chev" aria-hidden="true"></i>
              </span>
            </button>
            <div class="encounter-bouts" id="exp-${i}-lines">
              <ul class="exp-lines">${lines}</ul>
              <button class="small-btn" data-open-player="${esc(p.key)}"><i class="fas fa-user" aria-hidden="true"></i> ${esc(p.name)}'s profile</button>
            </div>
          </div>`;
        })
        .join("");
      bladerPart = `
        <div class="exp-section">
          <h5>Earned by bladers <span class="exp-total">${expFmt(earners.reduce((s, p) => s + total(p), 0))} <small>Guild EXP</small></span></h5>
          <p class="exp-rule">What each blader earned for the guild at Weekly Pods and Grand Raids (Grand Raids pay double), through achievements and with shop receipts. Tap a blader for the details.</p>
          ${items || `<ul class="exp-lines">${empty("No blader has earned EXP yet.")}</ul>`}
          ${earners.length && none.length ? `<p class="exp-rule">No EXP yet: ${none.map((p) => esc(p.name)).join(", ")}.</p>` : ""}
        </div>`;
    }

    // Two battle log tabs; each starts with the Guild EXP total.
    const summary = cap ? `<p class="exp-summary"><b>${x.exp.toLocaleString()}</b> <small>/ ${cap.toLocaleString()}</small> Guild EXP <span>Bladers ${expFmt(x.guild.events + x.guild.achievements)} · Shop ${expFmt(x.guild.shop)}</span></p>` : "";
    return [
      ["Earned as a guild", `${summary}<div class="exp-section">${guildParts.join("")}</div>`, "log-list exp-log"],
      ...(bladerPart ? [["Earned by bladers", `${summary}${bladerPart}`, "log-list exp-log"]] : []),
    ];
  }

  function playerOrUnknown(key) {
    const p = state.playersByKey.get(key);
    return p ? { key: p.key, name: p.name } : { key: "", name: "Unknown blader" };
  }

  function setEncounter(el, expand) {
    el.classList.toggle("expanded", expand);
    $(".encounter-head", el)?.setAttribute("aria-expanded", expand);
  }

  // ---------------------------------------------------------------------------
  // Tooltip (hover layer for the finish bar and win-rate meters)
  // ---------------------------------------------------------------------------

  function bindTooltip() {
    const tip = $("#tooltip");
    document.addEventListener("mousemove", (e) => {
      const target = e.target.closest("[data-tip]");
      if (!target) {
        tip.classList.remove("show");
        return;
      }
      tip.innerHTML = target.dataset.tip;
      tip.style.left = `${e.clientX}px`;
      tip.style.top = `${e.clientY}px`;
      tip.classList.add("show");
    });
    document.addEventListener("scroll", () => tip.classList.remove("show"), { passive: true });
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------

  function bindEvents() {
    // Page links switch pages in place (no reload); ctrl/cmd-click still opens a new tab.
    document.addEventListener("click", (e) => {
      const a = e.target.closest("a[data-route]");
      if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      if (a.pathname !== location.pathname) history.pushState(null, "", a.pathname);
      route();
    });

    $("#menu-toggle").addEventListener("click", () => {
      const open = !$("#navbar-menu").classList.contains("active");
      $("#menu-toggle").classList.toggle("is-active", open);
      $("#menu-toggle").setAttribute("aria-expanded", open);
      $("#navbar-menu").classList.toggle("active", open);
    });

    $("#finish-pills").addEventListener("click", (e) => {
      const tab = e.target.closest("[data-finish]");
      if (!tab) return;
      state.finish = tab.dataset.finish;
      renderFinishTables();
    });

    // The siege finish table's arrows: step to an earlier or later Guild Siege.
    $$("[data-siege-step]").forEach((b) =>
      b.addEventListener("click", () => {
        state.siegeIdx = Math.min(Math.max(state.siegeIdx + Number(b.dataset.siegeStep), 0), state.sieges.length - 1);
        renderFinishTables();
      })
    );

    $("#search-bracket-pills").addEventListener("click", (e) => {
      const tab = e.target.closest("[data-bracket]");
      if (!tab) return;
      state.search.bracket = tab.dataset.bracket;
      setActiveTab($("#search-bracket-pills"), state.search.bracket);
      renderSearchResults();
    });

    $("#history-bracket-pills").addEventListener("click", (e) => {
      const tab = e.target.closest("[data-bracket]");
      if (!tab) return;
      state.history.bracket = tab.dataset.bracket;
      setActiveTab($("#history-bracket-pills"), state.history.bracket);
      renderHistoryTeams();
    });

    $$("[data-search-tab]").forEach((b) => b.addEventListener("click", () => setSearchTab(b.dataset.searchTab)));
    $("#search-input").addEventListener("input", renderSearchResults);
    $("#history-input").addEventListener("input", renderHistoryTeams);
    $("#search-back").addEventListener("click", popSearchView);
    $("#history-back").addEventListener("click", showHistoryTeams);

    $("#share-native").addEventListener("click", nativeShare);
    $("#share-download").addEventListener("click", downloadShareImage);
    $("#share-cancel").addEventListener("click", closeSharePreview);

    // Close a modal via its close button or by clicking the backdrop.
    $$("[data-modal]").forEach((modal) => {
      modal.addEventListener("click", (e) => {
        if (e.target === modal || e.target.closest("[data-close]")) closeModal(modal.id);
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if ($("#share-overlay").classList.contains("open")) return closeSharePreview();
      const open = $$(".modal-overlay.open").at(-1);
      if (open) closeModal(open.id);
      else closeMobileMenu();
    });

    // Rows and cards that open something are keyboard reachable.
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const el = e.target.closest("[data-open-player]:not(button), [data-open-team]:not(button), [data-history-team]:not(button)");
      if (el && el === e.target) {
        e.preventDefault();
        el.click();
      }
    });

    // Global delegation for actions and "open guild/blader" links.
    document.addEventListener("click", (e) => {
      const action = e.target.closest("[data-action]");
      if (action) {
        switch (action.dataset.action) {
          case "open-search": return openSearch();
          case "open-history": return openHistory();
          case "open-brackets": return openModal("brackets-modal");
          case "open-targets": // takes the event's colour, like the poster
            $("#targets-modal").style.setProperty("--glow", getComputedStyle(action).getPropertyValue("--glow"));
            return openModal("targets-modal");
          case "share-profile": return shareProfile();
          case "share-guild": return shareGuild();
          case "toggle-theme": return toggleTheme();
        }
      }

      const sectionTab = e.target.closest("[data-section-tab]");
      if (sectionTab) {
        const name = sectionTab.dataset.sectionTab;
        setActiveTab(sectionTab.parentElement, name);
        sectionTab.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
        $$(":scope > [data-section]", sectionTab.closest("[data-sections]")).forEach((s) => (s.hidden = s.dataset.section !== name));
        return;
      }

      const ach = e.target.closest("[data-ach-info]");
      if (ach) {
        const info = (CFG.playerAchievements || []).find((x) => x.id === ach.dataset.achInfo);
        return toast(`${info.name}: ${info.text}`);
      }

      const month = e.target.closest("[data-schedule-month]");
      if (month) {
        state.scheduleMonth += Number(month.dataset.scheduleMonth);
        return renderSchedule();
      }

      // An event poster opens full size in a modal (ctrl/cmd-click still opens it in a new tab).
      const poster = e.target.closest(".sched-poster");
      if (poster && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        $("#poster-image").src = poster.href;
        $("#poster-image").alt = `${poster.dataset.title} poster`;
        setText("poster-title", poster.dataset.title);
        // The border takes the event's colour, as on the page.
        $("#poster-modal").style.setProperty("--glow", getComputedStyle(poster).getPropertyValue("--glow"));
        return openModal("poster-modal");
      }

      const day = e.target.closest("[data-schedule-day]");
      if (day) {
        // Clicking the picked day again goes back to the upcoming event.
        const i = Number(day.dataset.scheduleDay);
        state.scheduleDay = i === state.scheduleDay ? null : i;
        renderSchedule();
        // On phones the event panel is under the calendar, so bring it into view.
        return $(".sched-pod").scrollIntoView({ behavior: "smooth", block: "nearest" });
      }

      const toggle = e.target.closest("[data-toggle-group]");
      if (toggle) {
        const el = $(`#${toggle.dataset.toggleGroup}`);
        return setEncounter(el, !el.classList.contains("expanded"));
      }

      const toggleAll = e.target.closest("[data-toggle-all]");
      if (toggleAll) {
        const expand = toggleAll.dataset.toggleAll === "1";
        return $$("#history-matches .encounter:not(.exp-member)").forEach((el) => setEncounter(el, expand));
      }

      const historyTeam = e.target.closest("[data-history-team]");
      if (historyTeam) {
        if (!$("#history-modal").classList.contains("open")) openModal("history-modal");
        return showTeamHistory(historyTeam.dataset.historyTeam);
      }

      const player = e.target.closest("[data-open-player]");
      if (player) {
        e.preventDefault();
        if ($("#history-modal").classList.contains("open")) closeModal("history-modal");
        return openPlayer(player.dataset.openPlayer);
      }

      const team = e.target.closest("[data-open-team]");
      if (team) {
        e.preventDefault();
        if (team.closest("#targets-modal")) closeModal("targets-modal");
        return openTeam(team.dataset.openTeam);
      }
    });
  }

  // Make clickable rows focusable for keyboard users.
  function makeRowsFocusable() {
    $$("[data-open-player]:not(button), [data-open-team]:not(button):not(a)").forEach((el) => {
      if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");
    });
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------

  async function init() {
    bindEvents();
    bindTooltip();
    syncThemeToggle();
    route();
    window.addEventListener("popstate", route);
    try {
      const raw = await loadData();
      // After loading, so the season number and venue from the admin are used.
      applyBranding();
      buildModel(raw);
      renderDashboard();
      makeRowsFocusable();
      new MutationObserver(makeRowsFocusable).observe(document.body, { childList: true, subtree: true });
      $("#dashboard").classList.add("ready");
    } catch (err) {
      console.error(err);
      // The page shows skeletons while loading; the full-screen loader only appears to report a failure.
      $("#loader").classList.add("failed");
      $("#loader").innerHTML = `<div class="load-error"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><br>The dashboard couldn't load. ${esc(err.message)}</div>`;
    }
  }

  document.addEventListener("DOMContentLoaded", init);

  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
  }
})();
