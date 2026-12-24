import { describe, expect, it } from "vitest";
import { editLabel } from "../src/gmail.ts";
import { setLang, tError } from "../src/i18n/index.ts";

describe("Gmail labels in settings", () => {
  it("adds a trimmed label", () => {
    expect(editLabel(["Režije"], "  Računi ")).toEqual(["Režije", "Računi"]);
  });

  it("renames in place and allows changing only the case", () => {
    expect(editLabel(["Režije", "Računi"], "Komunalije", 1)).toEqual(["Režije", "Komunalije"]);
    expect(editLabel(["Režije"], "REŽIJE", 0)).toEqual(["REŽIJE"]);
  });

  it("refuses empty names and duplicates", () => {
    expect(editLabel([], "   ")).toEqual({ error: "Upiši naziv oznake." });
    expect(editLabel(["Režije"], "režije")).toEqual({ error: "Ta oznaka je već na popisu." });
    expect(editLabel(["Režije", "Računi"], "računi", 0)).toEqual({ error: "Ta oznaka je već na popisu." });
  });
});

describe("Mail messages in English", () => {
  it("translates Rust errors, also with a variable part", () => {
    setLang("en");
    expect(tError("U Gmailu nema oznake „Režije”.")).toBe("Gmail has no label \"Režije\".");
    expect(tError("Google je odbio prijavu (access_denied).")).toBe("Google refused the sign-in (access_denied).");
    expect(tError("Outlook.com nije dostupan: timeout")).toBe("Outlook.com is not reachable: timeout");
    expect(tError("Prijava u Gmail je istekla ili je opozvana. Ponovno poveži Gmail."))
      .toBe("The Gmail sign-in has expired or was revoked. Connect Gmail again.");
  });
});
