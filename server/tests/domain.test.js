import test from "node:test";
import assert from "node:assert/strict";
import { formatOvers, bucketForRuns, pointsForPrediction, isBlockedText, formatCommentary } from "../domain.js";

test("overs count legal balls only", () => {
  assert.equal(formatOvers(0), "0.0");
  assert.equal(formatOvers(8), "1.2");
  assert.equal(formatOvers(120), "20.0");
});

test("prediction buckets and points follow the challenge rules", () => {
  assert.equal(bucketForRuns(5), "0-5");
  assert.equal(bucketForRuns(10), "6-10");
  assert.equal(bucketForRuns(11), "11+");
  assert.equal(pointsForPrediction("6-10", "6-10"), 10);
  assert.equal(pointsForPrediction("0-5", "6-10"), 3);
  assert.equal(pointsForPrediction("0-5", "11+"), 0);
});

test("chat moderation flags prohibited phrases", () => {
  assert.equal(isBlockedText("That was a great shot"), false);
  assert.equal(isBlockedText("you idiot"), true);
});

test("ball commentary stays grounded in the delivery", () => {
  assert.match(formatCommentary({ wicket: true, batter: "A Batter", bowler: "A Bowler" }), /A Batter is gone/);
  assert.match(formatCommentary({ label: "6", batter: "A Batter" }), /six/i);
});
