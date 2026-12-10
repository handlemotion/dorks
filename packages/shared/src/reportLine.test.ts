import { describe, expect, it } from "vite-plus/test";
import { withoutDoneLead } from "./reportLine.ts";

describe("withoutDoneLead", () => {
  it("drops a leading Done: and raises the next letter", () => {
    expect(withoutDoneLead("Done: add the invoices table.")).toBe("Add the invoices table.");
    expect(withoutDoneLead("Finished - wired the API")).toBe("Wired the API");
  });
  it("keeps a line that does not lead with it, or is nothing else", () => {
    expect(withoutDoneLead("Done.")).toBe("Done.");
    expect(withoutDoneLead("Donation page is live")).toBe("Donation page is live");
    expect(withoutDoneLead("The tests pass")).toBe("The tests pass");
  });
});
