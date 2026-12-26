export const OUTCOMES = [
  { label: "0", batterRuns: 0, totalRuns: 0, legal: true },
  { label: "1", batterRuns: 1, totalRuns: 1, legal: true },
  { label: "1", batterRuns: 1, totalRuns: 1, legal: true },
  { label: "2", batterRuns: 2, totalRuns: 2, legal: true },
  { label: "3", batterRuns: 3, totalRuns: 3, legal: true },
  { label: "4", batterRuns: 4, totalRuns: 4, legal: true },
  { label: "4", batterRuns: 4, totalRuns: 4, legal: true },
  { label: "6", batterRuns: 6, totalRuns: 6, legal: true },
  { label: "W", batterRuns: 0, totalRuns: 0, legal: true, wicket: true },
  { label: "WD", batterRuns: 0, totalRuns: 1, legal: false, extra: "wide" },
  { label: "NB", batterRuns: 0, totalRuns: 1, legal: false, extra: "no-ball" },
];

export function formatOvers(legalBalls = 0) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function bucketForRuns(runs) {
  return runs <= 5 ? "0-5" : runs <= 10 ? "6-10" : "11+";
}

export function pointsForPrediction(predicted, actual) {
  if (predicted === actual) return 10;
  const buckets = ["0-5", "6-10", "11+"];
  return Math.abs(buckets.indexOf(predicted) - buckets.indexOf(actual)) === 1 ? 3 : 0;
}

export function isBlockedText(text) {
  return /\b(idiot|stupid|kill yourself|hate speech|racial slur|moron|dumbass)\b/i.test(String(text || ""));
}

export function formatCommentary(ball) {
  if (ball.wicket) return `${ball.batter} is gone! A wicket for ${ball.bowler}.`;
  if (ball.label === "6") return `That's six! ${ball.batter} launches it over the boundary.`;
  if (ball.label === "4") return `FOUR! ${ball.batter} finds the rope with a clean hit.`;
  if (ball.extra === "wide") return `Wide ball. An extra run added to the total.`;
  if (ball.extra === "no-ball") return `No-ball. An extra run and another delivery coming.`;
  if (ball.totalRuns === 0) return `A tidy dot ball from ${ball.bowler}.`;
  return `${ball.batter} takes ${ball.totalRuns} run${ball.totalRuns === 1 ? "" : "s"}.`;
}
