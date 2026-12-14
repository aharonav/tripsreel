import { describe, it, expect } from "vitest";
import { STEPS, nextStep, prevStep, statusCopy, waShareLink, clipUrl } from "./wizard";

describe("wizard step progression", () => {
  it("walks forward through the funnel and clamps at the end", () => {
    expect(nextStep("export")).toBe("upload");
    expect(nextStep("upload")).toBe("add");
    expect(nextStep("add")).toBe("customize");
    expect(nextStep("share")).toBe("share");
  });
  it("walks back and clamps at the start", () => {
    expect(prevStep("upload")).toBe("export");
    expect(prevStep("export")).toBe("export");
  });
  it("has add-photos between upload and customize (never blocks preview)", () => {
    expect(STEPS.indexOf("add")).toBeGreaterThan(STEPS.indexOf("upload"));
    expect(STEPS.indexOf("add")).toBeLessThan(STEPS.indexOf("preview"));
  });
});

describe("status copy + share links", () => {
  it("gives playful copy per state", () => {
    expect(statusCopy("ingested")).toMatch(/reading/i);
    expect(statusCopy("previewed")).toMatch(/ready/i);
  });
  it("builds a WhatsApp deep link with the clip url", () => {
    const link = waShareLink("https://tripreel.app/clip/abc");
    expect(link.startsWith("https://wa.me/?text=")).toBe(true);
    expect(decodeURIComponent(link)).toContain("https://tripreel.app/clip/abc");
  });
  it("builds the clip landing url", () => {
    expect(clipUrl("https://tripreel.app", "abc")).toBe("https://tripreel.app/clip/abc");
  });
});
