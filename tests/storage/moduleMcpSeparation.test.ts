// @vitest-environment node

import { expect, test } from "vitest";
import {
  describeSqlStorage,
  withSqlStorage,
} from "./helpers/storageDrivers.ts";
import {
  isMcpModule,
  listMcpModuleCatalog,
  listStandardModuleCatalog,
} from "../../frontend/lib/Setting/Pages/Module/moduleStorage.ts";

describeSqlStorage("ISqlStorage module and MCP catalog separation", (driver) => {
  test("listStandardModuleCatalog and listMcpModuleCatalog partition modules and MCP entries", async () => {
    await withSqlStorage(driver, async (storage) => {
      const regularMod = await storage.module.create("Regular Module");
      await regularMod.update({
        description: "A standard module",
        namespace: "regular.mod",
      });

      const mcpMod = await storage.module.create("Dice MCP");
      await mcpMod.update({
        description: "MCP from internal:dice",
        mcp: { url: "internal:dice" },
      });

      const secondRegular = await storage.module.create("Second Module");
      await secondRegular.update({
        description: "Another regular module",
      });

      const [standardCatalog, mcpCatalog] = await Promise.all([
        listStandardModuleCatalog(storage),
        listMcpModuleCatalog(storage),
      ]);

      expect(standardCatalog.map((entry) => entry.id)).toEqual([
        regularMod.id,
        secondRegular.id,
      ]);
      expect(standardCatalog.every((entry) => !isMcpModule(entry))).toBe(true);

      expect(mcpCatalog.map((entry) => entry.id)).toEqual([mcpMod.id]);
      expect(mcpCatalog[0]?.mcp?.url).toBe("internal:dice");
      expect(mcpCatalog.every(isMcpModule)).toBe(true);
    }, "risuai-mcp-sep-");
  });
});
