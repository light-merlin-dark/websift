import { parseWeights } from "./compact-core.js";

let loaded = null;

export function initWeights(bytes) {
  loaded = parseWeights(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  return loaded.limits;
}

export function getLimits() {
  if (!loaded) throw Error("Webxtract weights not loaded; call init() first");
  return loaded.limits;
}

export const limits = {};
export function runBodyHybrid(...args) {
  return loaded.runBodyHybrid(...args);
}
export function runRanker(...args) {
  return loaded.runRanker(...args);
}
export function runDateHybrid(...args) {
  return loaded.runDateHybrid(...args);
}
export function runAuthorHybrid(...args) {
  return loaded.runAuthorHybrid(...args);
}
