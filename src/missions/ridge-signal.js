// 狼煙 The Ridge Signal, expressed as data for the mission engine (src/missions/engine.js).
//
// One complete mission in the Veiled Pass, started from the watch marker:
//   1 reach the ruined cloister, 2 free-run the stone posts, 3 wall-run onto the shrine
//   roof, 4 light the signal beacon on the ridge, 5 defeat the Hollow General.
// The objectives keep the order of the original five numbered stages, so a saved stage N is
// objective N (src/mission-save.js maps one onto the other). Targets are names the game
// resolves each frame (src/systems/mission.js): post:<n>, roof, beacon, enemy:<id>.

const GENERAL = "hollow-general";
const sleepGeneral = [{ do: "sleep", enemy: GENERAL }];

export const RIDGE_SIGNAL = {
  id: "ridge-signal",
  title: "The Ridge Signal",
  kanji: "狼煙",
  giver: "watch-marker",
  stats: ["wallRuns", "mantles"],
  onStart: [
    { do: "beacon", lit: false },
    { do: "card", kicker: "MISSION", title: "狼煙 The Ridge Signal",
      line: "The spirits doused the ridge beacon. Light it before the pass goes dark." },
  ],
  objectives: [
    {
      id: "reach-cloister",
      title: "Reach the ruined cloister",
      hint: "Follow the lantern path south past the second gate. The stone posts stand west of the path behind the shrine.",
      trigger: { type: "near", target: "post:0", radius: 3.2 },
      waypoint: { target: "post:0" },
      onEnter: sleepGeneral,
    },
    {
      id: "free-run-posts",
      title: "Free-run the stone posts",
      hint: "Jump from post to post. Hold toward a ledge you fall short of to catch it and pull yourself up.",
      trigger: { type: "standOn", target: "post:2" },
      waypoint: { climb: ["post:0", "post:1", "post:2"] },
      onEnter: sleepGeneral,
    },
    {
      id: "reach-roof",
      title: "Reach the shrine roof",
      hint: "Jump north from the last post and pull onto the eave, or sprint beside the cloister wall, run it and kick off north.",
      trigger: { type: "onRoof" },
      waypoint: { target: "roof" },
      onEnter: sleepGeneral,
    },
    {
      id: "light-beacon",
      title: "Light the signal beacon",
      hint: "Climb the roof to the ridge. E / X lights the brazier.",
      trigger: { type: "interact", target: "beacon", radius: 1.8, minHeight: -1.2, prompt: "Light the signal beacon" },
      waypoint: { target: "beacon" },
      onEnter: sleepGeneral,
    },
    {
      id: "defeat-general",
      title: "Defeat the Hollow General",
      hint: "It wakes in the open field south of the cloister. Guard (Q / LT) just before its blows land to parry, then strike.",
      trigger: { type: "defeat", enemy: GENERAL },
      waypoint: { target: `enemy:${GENERAL}`, aliveOnly: true, lift: 2.4 },
      onEnter: [
        { do: "beacon", lit: true },
        { do: "card", kicker: "THE BEACON BURNS", title: "Something stirs below",
          line: "The fire's light falls on the courtyard. A general of the old watch rises to answer it." },
        { do: "awaken", enemy: GENERAL },
      ],
    },
  ],
  onComplete: [
    { do: "card", kicker: "MISSION COMPLETE", title: "The Ridge Signal",
      line: "The beacon burns. Every watchtower in the valley can see it.",
      rows: [
        { label: "Time", from: "time", format: "clock" },
        { label: "Best", from: "best", format: "clock" },
        { label: "Wall-runs", from: "stat:wallRuns" },
        { label: "Ledges taken", from: "stat:mantles" },
      ] },
    { do: "beacon", lit: true },
  ],
  // Journal entries the mission unlocks the first time it is completed.
  rewards: [
    { id: "ridge-signal-entry", type: "entry", title: "The ridge beacon",
      text: "The brazier on the shrine roof burns again. From the ridge the watch can see every lantern in the pass, and whatever answers the light." },
    { id: "ridge-signal-mark", type: "mark", title: "Keeper of the Ridge Signal",
      text: "Awarded for lighting the beacon and putting the Hollow General to rest." },
  ],
  journal: {
    summary: "The spirits doused the ridge beacon. Light it before the pass goes dark.",
    start: "Read the watch marker to begin.",
  },
};
