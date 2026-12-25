/** Survey points stay visible. Only a full point per question reaches L1. Evidence scoring has its own path. */
export function selfReportedLevel(percentage: number): "L0" | "L1" {
  return Number.isFinite(percentage) && percentage >= 20 ? "L1" : "L0";
}
