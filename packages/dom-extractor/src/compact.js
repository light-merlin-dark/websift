import { readFileSync } from "node:fs";
import { parseWeights } from "./compact-core.js";

const loaded = parseWeights(readFileSync(new URL("./tiny.bin", import.meta.url)));

export const limits = loaded.limits;
export const runBodyHybrid = loaded.runBodyHybrid;
export const runRanker = loaded.runRanker;
export const runDateHybrid = loaded.runDateHybrid;
export const runAuthorHybrid = loaded.runAuthorHybrid;
