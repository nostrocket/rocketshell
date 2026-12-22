import { describe, expect, it } from "vitest";
import {
  isSecretSetting,
  nappletSettingsSections,
  settingsControlKind,
  settingsInitialTextValue,
  settingsTextInputType,
  sortedPropertyKeys
} from "./napplet-settings-modal";

describe("napplet settings modal field planning", () => {
  it("orders fields by x-napplet-order, then alphabetically", () => {
    const schema = {
      properties: {
        zeta: { type: "string" },
        second: { type: "string", "x-napplet-order": 2 },
        alpha: { type: "string" },
        first: { type: "string", "x-napplet-order": 1 }
      }
    };
    expect(sortedPropertyKeys(schema)).toEqual(["first", "second", "alpha", "zeta"]);
  });

  it("groups fields into ordered sections and honors a requested section", () => {
    const schema = {
      properties: {
        account: { type: "string", "x-napplet-section": "Account", "x-napplet-order": 2 },
        token: { type: "string", "x-napplet-section": "Account", "x-napplet-order": 1 },
        theme: { type: "string", "x-napplet-section": "Appearance", "x-napplet-order": 3 },
        plain: { type: "string" }
      }
    };
    const sections = nappletSettingsSections(schema);
    expect(sections.map((entry) => entry.section)).toEqual(["Account", "Appearance", ""]);
    expect(sections[0]!.keys).toEqual(["token", "account"]);
    expect(nappletSettingsSections(schema, "Appearance")).toEqual([{ section: "Appearance", keys: ["theme"] }]);
    expect(nappletSettingsSections(schema, "Missing").map((entry) => entry.section)).toEqual(["Account", "Appearance", ""]);
    expect(nappletSettingsSections({ properties: {} })).toEqual([]);
  });

  it("selects controls from schema type, enum, and object shape", () => {
    expect(settingsControlKind({ type: "object" })).toBe("group");
    expect(settingsControlKind({ type: "string", enum: ["a", "b"] })).toBe("select");
    expect(settingsControlKind({ type: "boolean" })).toBe("checkbox");
    expect(settingsControlKind({ type: "number" })).toBe("number");
    expect(settingsControlKind({ type: "integer" })).toBe("number");
    expect(settingsControlKind({ type: "array" })).toBe("textarea");
    expect(settingsControlKind({ type: "string" })).toBe("text");
    expect(settingsControlKind({ type: ["string", "null"] })).toBe("text");
  });

  it("masks secret settings and formats text inputs", () => {
    expect(isSecretSetting({ "x-napplet-secret": true })).toBe(true);
    expect(isSecretSetting({ "x-napplet-secret": "true" })).toBe(false);
    expect(settingsTextInputType({ "x-napplet-secret": true, format: "email" })).toBe("password");
    expect(settingsTextInputType({ format: "email" })).toBe("email");
    expect(settingsTextInputType({ format: "uri" })).toBe("url");
    expect(settingsTextInputType({ format: "date" })).toBe("date");
    expect(settingsTextInputType({ format: "date-time" })).toBe("datetime-local");
    expect(settingsTextInputType({ format: "color" })).toBe("color");
    expect(settingsTextInputType({ format: "hostname" })).toBe("text");
  });

  it("omits stored secret values from the initial input value", () => {
    expect(settingsInitialTextValue({ "x-napplet-secret": true }, "stored-secret")).toBe("");
    expect(settingsInitialTextValue({}, "visible-value")).toBe("visible-value");
    expect(settingsInitialTextValue({}, 42)).toBe("");
    expect(settingsInitialTextValue({}, undefined)).toBe("");
  });
});
