// Journal: the menu that lists every mission, its objectives, rewards and decisions.
//
// It is a modal menu. While it is open the game's clock stops (ctx.menu.open, see valley-next.js),
// keys are swallowed before the character's listeners see them, and the controller is captured:
// gameplay code reads a pad with nothing pressed (capturePad in journey.js) while this menu reads
// the real one. Keys: L opens/closes, arrows move, Enter/Space activate, Esc closes. Xbox: View
// opens/closes, D-pad or left stick moves (left/right switch between the mission list and the
// actions), A activates, B closes, LB/RB cycle missions.
import { capturePad, physicalGamepad, deadzone } from "./journey.js";

const STATUS_LABEL = { inactive: "Not started", active: "In progress", failed: "Failed", complete: "Complete" };
const BUTTON = { a: 0, b: 1, lb: 4, rb: 5, view: 8, up: 12, down: 13, left: 14, right: 15 };
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function createJournal({ root, mission, ctx, navigatorObject = navigator }) {
  const engine = mission.engine;
  const panel = document.createElement("section");
  panel.id = "journal";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", "Journal");
  panel.hidden = true;
  panel.innerHTML = `<div class="journal-sheet">
    <div class="journal-head"><small>THE WATCHKEEPER’S JOURNAL</small><h2>Journal</h2></div>
    <nav class="journal-list" aria-label="Missions"></nav>
    <article class="journal-detail"></article>
    <div class="journal-help">↑ ↓ / D-pad · move &nbsp; ← → · list / actions &nbsp; Enter / A · choose &nbsp; Esc / B · close &nbsp; LB RB · switch</div>
  </div>`;
  root.append(panel);
  const list = panel.querySelector(".journal-list");
  const detail = panel.querySelector(".journal-detail");

  const openButton = document.createElement("button");
  openButton.id = "journal-open";
  openButton.textContent = "Journal (L)";
  root.querySelector("footer")?.insertBefore(openButton, root.querySelector("#save"));
  const help = root.querySelector("footer p");
  if (help) help.insertAdjacentHTML("beforeend", " &nbsp; L / View · journal");

  let isOpen = false;
  let selected = null;
  let focusIndex = 0;
  let releasing = false; // closed, but a pad button is still held: keep gameplay blind to it
  let previous = [];
  let stick = { dir: 0, next: 0 };
  let padLast = 0;
  const missionIds = () => [...engine.defs.keys()];
  const focusables = () => [...panel.querySelectorAll("button:not([disabled])")];

  function render() {
    const ids = missionIds();
    if (!ids.includes(selected)) selected = engine.state.tracked ?? ids[0];
    list.innerHTML = ids.map((id) => {
      const d = engine.def(id), r = engine.record(id);
      return `<button type="button" data-mission="${esc(id)}" class="${id === selected ? "current" : ""} ${esc(r.status)}">
        <i></i><span>${d.kanji ? `${esc(d.kanji)} ` : ""}${esc(d.title)}</span><em>${STATUS_LABEL[r.status]}</em></button>`;
    }).join("");
    const d = engine.def(selected), r = engine.record(selected);
    const currentId = r.status === "failed" ? r.failure?.objective : r.objective;
    const o = d.objectives.find((x) => x.id === currentId);
    const steps = r.status === "inactive" && !r.completed ? "" : `<ol class="journal-steps">${d.objectives.map((x) => {
      const state = x.id === currentId ? (r.status === "failed" ? "failed" : "current") : r.path.includes(x.id) || r.status === "complete" ? "done" : "todo";
      return `<li class="${state}">${esc(x.title)}</li>`;
    }).join("")}</ol>`;
    const actions = [];
    if (r.status === "active" && engine.state.tracked !== selected) actions.push(`<button type="button" data-action="track">Track this mission</button>`);
    if (r.status === "failed" && r.failure?.retry !== "none")
      actions.push(`<button type="button" data-action="retry">Retry ${r.failure?.retry === "mission" ? "mission" : "objective"}</button>`);
    if (r.status === "active" || r.status === "failed") actions.push(`<button type="button" data-action="abandon">Abandon</button>`);
    const choice = r.status === "active" && o?.choice && !(o.choice.id in r.choices) ? o.choice : null;
    const choiceHtml = choice ? `<div class="journal-choice"><p>${esc(choice.prompt)}</p>${choice.options.map((x) =>
      `<button type="button" data-action="choose" data-choice="${esc(choice.id)}" data-option="${esc(x.id)}">${esc(x.label)}</button>`).join("")}</div>` : "";
    const rewards = (d.rewards ?? []).filter((x) => r.rewards.includes(x.id));
    detail.innerHTML = `<small>${esc(STATUS_LABEL[r.status]).toUpperCase()}</small>
      <h3>${d.kanji ? `${esc(d.kanji)} ` : ""}${esc(d.title)}</h3>
      <p class="journal-summary">${esc(d.journal?.summary ?? "")}</p>
      ${r.status === "inactive" && !r.completed ? `<p class="journal-where">${esc(d.journal?.start ?? "")}</p>` : ""}
      ${steps}
      ${o && r.status !== "complete" ? `<p class="journal-hint">${esc(r.status === "failed" ? `Failed: ${r.failure?.reason ?? "failed"}.` : o.hint)}</p>` : ""}
      ${choiceHtml}
      <dl class="journal-stats"><dt>Best</dt><dd>${r.best ? clock(r.best) : "—"}</dd><dt>Runs</dt><dd>${r.runs}</dd><dt>Failures</dt><dd>${r.failures}</dd></dl>
      ${rewards.length ? `<section class="journal-entries"><h4>Entries</h4>${rewards.map((x) => `<div class="journal-entry ${esc(x.type)}"><b>${esc(x.title)}</b><p>${esc(x.text)}</p></div>`).join("")}</section>` : ""}
      <div class="journal-actions">${actions.join("")}</div>`;
    const items = focusables();
    focusIndex = Math.min(Math.max(focusIndex, 0), items.length - 1);
    if (isOpen) items[focusIndex]?.focus({ preventScroll: true });
  }

  function focusAt(i) {
    const items = focusables();
    if (!items.length) return;
    focusIndex = (i + items.length) % items.length;
    items[focusIndex].focus({ preventScroll: true });
  }
  // Left/right hop between the mission list and the action buttons.
  function hop(toActions) {
    const items = focusables();
    const first = items.findIndex((el) => (el.closest(".journal-list") === null) === toActions);
    if (first >= 0) focusAt(first);
  }

  function activate(el) {
    if (!el) return;
    if (el.dataset.mission) {
      selected = el.dataset.mission;
      render();
      focusAt(focusables().findIndex((b) => b.dataset.mission === selected));
      return;
    }
    const id = selected;
    switch (el.dataset.action) {
      case "track": engine.track(id); break;
      case "retry": engine.retry(id); break;
      case "abandon": engine.abandon(id); break;
      case "choose": engine.choose(id, el.dataset.choice, el.dataset.option); break;
      default: return;
    }
    render();
  }
  panel.addEventListener("click", (e) => {
    const el = e.target.closest("button");
    if (el) { focusIndex = Math.max(0, focusables().indexOf(el)); activate(el); }
  });

  function open() {
    if (isOpen || ctx.storm?.active || document.body.classList.contains("title-open")) return false;
    isOpen = true;
    ctx.menu.open = true;
    capturePad(true);
    selected = engine.state.tracked ?? selected;
    focusIndex = 0;
    panel.hidden = false;
    document.body.classList.add("journal-open");
    render();
    focusAt(Math.max(0, focusables().findIndex((b) => b.dataset.mission === selected)));
    return true;
  }
  function close() {
    if (!isOpen) return false;
    isOpen = false;
    ctx.menu.open = false;
    panel.hidden = true;
    document.body.classList.remove("journal-open");
    // Whatever the player is still holding (B, View) must not land on the character.
    releasing = true;
    return true;
  }
  const toggle = () => (isOpen ? close() : open());
  openButton.addEventListener("click", () => { toggle(); openButton.blur(); });

  // Keys: handled in the capture phase so the character's listeners never see them while open.
  function onKey(e) {
    const swallow = () => e.stopImmediatePropagation();
    if (e.code === "KeyL" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target?.matches?.("input, textarea")) {
      if (e.repeat) { if (isOpen) swallow(); return; }
      if (isOpen) close();
      else if (!open()) return; // blocked (Storm, title card): L keeps its usual meaning
      e.preventDefault();
      swallow();
      return;
    }
    if (!isOpen) return;
    if (e.code === "Escape") close();
    else if (e.code === "ArrowDown") focusAt(focusIndex + 1);
    else if (e.code === "ArrowUp") focusAt(focusIndex - 1);
    else if (e.code === "ArrowRight") hop(true);
    else if (e.code === "ArrowLeft") hop(false);
    // Enter, Space and Tab keep their native button/focus behaviour but never reach the character.
    if (e.code.startsWith("Arrow") || e.code === "Escape") e.preventDefault();
    swallow();
  }
  addEventListener("keydown", onKey, true);

  const onMissionChange = () => { if (isOpen) render(); };
  const unsubscribe = mission.onChange(onMissionChange);

  /** Per-frame pad polling (real time, so it works while the game clock is stopped). */
  function update(dt) {
    const pad = physicalGamepad(navigatorObject);
    const pressed = pad ? Array.from(pad.buttons, (b) => !!b.pressed) : [];
    const edge = (i) => pressed[i] && !previous[i];
    if (pad) {
      if (edge(BUTTON.view)) toggle();
      if (isOpen) {
        if (edge(BUTTON.up)) focusAt(focusIndex - 1);
        if (edge(BUTTON.down)) focusAt(focusIndex + 1);
        if (edge(BUTTON.left)) hop(false);
        if (edge(BUTTON.right)) hop(true);
        // Left stick: one step per push, repeating while held.
        const ax = deadzone(pad.axes[0]), ay = deadzone(pad.axes[1]);
        const dir = Math.abs(ay) > .6 ? Math.sign(ay) : Math.abs(ax) > .6 ? 2 * Math.sign(ax) : 0;
        padLast += dt;
        if (!dir) stick = { dir: 0, next: 0 };
        else if (dir !== stick.dir || padLast >= stick.next) {
          const first = dir !== stick.dir;
          stick = { dir, next: padLast + (first ? .35 : .15) };
          if (dir === 1) focusAt(focusIndex + 1);
          else if (dir === -1) focusAt(focusIndex - 1);
          else hop(dir === 2);
        }
        const cycle = edge(BUTTON.rb) ? 1 : edge(BUTTON.lb) ? -1 : 0;
        if (cycle) {
          const ids = missionIds();
          selected = ids[(ids.indexOf(selected) + cycle + ids.length) % ids.length];
          render();
          focusAt(focusables().findIndex((b) => b.dataset.mission === selected));
        }
        if (edge(BUTTON.a)) activate(document.activeElement && panel.contains(document.activeElement) ? document.activeElement : focusables()[focusIndex]);
        if (edge(BUTTON.b)) close();
      }
    }
    previous = pressed;
    // Gameplay regains the controller only when nothing is held any more.
    if (!isOpen) {
      if (releasing && !pressed.some(Boolean)) releasing = false;
      if (!releasing) capturePad(false);
    }
  }

  return {
    open, close, toggle, update,
    get isOpen() { return isOpen; },
    /** True while gameplay must not see the controller (open, or closed with a button still down). */
    get capturing() { return isOpen || releasing; },
    select(id) { if (missionIds().includes(id)) { selected = id; if (isOpen) render(); } },
    render,
    dispose() {
      removeEventListener("keydown", onKey, true);
      unsubscribe();
      // Disposing while open must not leave the game clock stopped or the pad captured.
      isOpen = false;
      releasing = false;
      ctx.menu.open = false;
      capturePad(false);
      panel.remove();
      openButton.remove();
    },
  };
}
