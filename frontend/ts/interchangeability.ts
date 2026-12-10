import { v4 } from "uuid";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { RisuPersona } from "@risuai/protocol/domain/database.ts";

export function convertPersonaToModule(p: RisuPersona): RisuModule {
  const baseModule: RisuModule = p.embeddedModule
    ? { ...p.embeddedModule, id: v4() }
    : {
        name: "",
        description: "",
        id: v4(),
      };

  baseModule.name = p.name;
  baseModule.description = p.note || "";
  baseModule.lorebook = [
    {
      key: "",
      secondkey: "",
      insertorder: 0,
      comment: "From Persona Prompt",
      content: `@@indicator persona\n\n${p.personaPrompt}`,
      mode: "constant",
      alwaysActive: true,
      selective: false,
    },
  ];

  return safeStructuredClone(baseModule);
}

export function convertModuleToPersona(m: RisuModule): RisuPersona {
  let personaPrompt = "";
  const remainingLores = [];
  for (const lore of m.lorebook || []) {
    if (lore.content?.startsWith("@@indicator persona")) {
      personaPrompt = lore.content.replace("@@indicator persona", "").trim();
    } else remainingLores.push(lore);
  }

  const basePersona: RisuPersona = {
    name: m.name,
    icon: "",
    personaPrompt,
    embeddedModule: {
      ...m,
      lorebook: remainingLores,
      id: "$embedded",
    },
  };

  return safeStructuredClone(basePersona);
}
