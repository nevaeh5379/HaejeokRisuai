// @vitest-environment node
import { expect, test } from "vitest";
import type { RisuModule } from "@risuai/protocol/domain/module.ts";
import type { triggerscript } from "@risuai/protocol/domain/trigger.ts";
import {
  describeSqlStorage,
  withSqlStorage,
} from "./helpers/storageDrivers.ts";

const sampleTriggers: triggerscript[] = [
  {
    comment: "Lua hook",
    type: "start",
    conditions: [],
    effect: [{ type: "triggerlua", code: "return 'ok'" }],
  },
  {
    comment: "V2 var set",
    type: "output",
    conditions: [
      {
        type: "var",
        var: "score",
        value: "10",
        operator: ">=",
      },
    ],
    effect: [
      {
        type: "v2SetVar",
        var: "tier",
        operator: "=",
        valueType: "value",
        value: "gold",
        indent: 0,
      },
    ],
  },
];

const sampleEmbeddedModule: RisuModule = {
  id: "embedded-persona-mod",
  name: "Embedded Persona Module",
  description: "Attached directly to persona",
  namespace: "persona.embedded",
  lowLevelAccess: false,
  lorebook: [
    {
      key: "crest",
      secondkey: "",
      insertorder: 100,
      comment: "Family crest",
      content: "Silver rose",
      mode: "normal",
      alwaysActive: false,
      selective: false,
    },
  ],
  regex: [
    {
      comment: "Trim marker",
      in: "\\[debug\\]",
      out: "",
      type: "editdisplay",
      ableFlag: false,
    },
  ],
  trigger: sampleTriggers,
  cjs: "module.exports = {};",
};

describeSqlStorage("trigger, module, and persona roundtrip (#607)", (driver) => {
  test("persists character triggerlua, module triggers, and persona embeddedModule", () =>
    withSqlStorage(driver, async (storage) => {
      const hero = await storage.character.create("Trigger Hero", {
        chaId: "trigger-hero",
        triggerscript: sampleTriggers,
      });
      const readHero = await storage.character.read(hero.id, "triggerscript");
      expect(readHero.triggerscript).toEqual(sampleTriggers);

      const mod = await storage.module.create("Trigger Module");
      await mod.update({
        description: "Module with lua trigger",
        namespace: "mod.lua",
        trigger: sampleTriggers,
        cjs: "module.exports = { ready: true };",
      });
      const readMod = await storage.module.read(mod.id);
      expect(readMod.trigger).toEqual(sampleTriggers);
      expect(readMod.cjs).toBe("module.exports = { ready: true };");

      await storage.persona.create("Noble Persona", {
        id: "noble-persona",
        personaPrompt: "Speak elegantly.",
        embeddedModule: sampleEmbeddedModule,
      });
      const readPersona = await storage.persona.read("noble-persona");
      expect(readPersona.embeddedModule).toEqual(sampleEmbeddedModule);
    }, "risuai-trigger-mod-persona-"));
});
