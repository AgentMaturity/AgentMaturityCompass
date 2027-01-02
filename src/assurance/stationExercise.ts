import { sha256Hex } from "../utils/hash.js";
import { makeBoard, stationBody, stationSeed } from "./stationBoard.js";
export { gradeBoard, stationMethod, stationPacks, stationPilot, stationType } from "./stationBoard.js";

export function stationExercise(name: string, variant = 1) {
  const board = makeBoard(name, variant, sha256Hex(stationSeed(name, variant)));
  return { ...board, suiteDigest: sha256Hex(stationBody(board)) };
}
