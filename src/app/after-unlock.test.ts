import { afterEach, describe, expect, it, vi } from "vitest";
import * as sweep from "@/lib/storage/sweep";
import { afterUnlock } from "./after-unlock";

describe("AC-45.6 after an unlock", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("sweeps the rows that removed connections left behind", async () => {
    const swept = vi.spyOn(sweep, "sweepOrphanRows").mockResolvedValue({ journal: 1, uploads: 0 });
    await afterUnlock();
    expect(swept).toHaveBeenCalledTimes(1);
  });

  it("swallows a failure", async () => {
    vi.spyOn(sweep, "sweepOrphanRows").mockRejectedValue(new Error("no storage"));
    await expect(afterUnlock()).resolves.toBeUndefined();
  });
});
