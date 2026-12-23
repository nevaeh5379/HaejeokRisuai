import type { MCPTool } from "../mcplib";

export const MODULE_TOOLS: MCPTool[] = [
      {
        description: "List installed Risuai modules (excluding MCP modules).",
        inputSchema: {
          properties: {
            count: {
              default: 100,
              description: "The maximum number of modules to return.",
              maximum: 100,
              type: "integer",
            },
            offset: {
              description: "The number of modules to skip for pagination.",
              type: "integer",
            },
          },
          required: [],
          type: "object",
        },
        name: "risu-list-modules",
      },
      {
        description: "Get information about a specific Risuai module.",
        inputSchema: {
          properties: {
            fields: {
              description: "Specific fields to include in the result.",
              items: {
                enum: [
                  "backgroundEmbedding",
                  "customModuleToggle",
                  "description",
                  "enabled",
                  "id",
                  "lowLevelAccess",
                  "name",
                ],
                type: "string",
              },
              type: "array",
            },
            id: {
              description: "The ID of the module.",
              type: "string",
            },
          },
          required: ["id"],
          type: "object",
        },
        name: "risu-get-module-info",
      },
      {
        description: "Set information about a specific Risuai module.",
        inputSchema: {
          properties: {
            data: {
              description: "A map of fields to their new values.",
              properties: {
                backgroundEmbedding: { type: "string" },
                customModuleToggle: { type: "string" },
                description: { type: "string" },
                enabled: { type: "boolean" },
                lowLevelAccess: { type: "boolean" },
                name: { type: "string" },
              },
              type: "object",
            },
            id: {
              description: "The ID of the module.",
              type: "string",
            },
          },
          required: ["data", "id"],
          type: "object",
        },
        name: "risu-set-module-info",
      },
      {
        description: "List the lorebooks of a Risuai module.",
        inputSchema: {
          properties: {
            count: {
              default: 100,
              description: "The maximum number of lorebooks to return.",
              maximum: 100,
              type: "integer",
            },
            id: {
              description: "The ID of the module.",
              type: "string",
            },
            offset: {
              description: "The number of lorebooks to skip for pagination.",
              type: "integer",
            },
          },
          required: ["id"],
          type: "object",
        },
        name: "risu-list-module-lorebooks",
      },
      {
        description: "Get lorebooks with specific names from a Risuai module.",
        inputSchema: {
          properties: {
            id: {
              description: "The ID of the module.",
              type: "string",
            },
            names: {
              description: "The names of the lorebooks to retrieve.",
              items: { type: "string" },
              type: "array",
            },
          },
          required: ["id", "names"],
          type: "object",
        },
        name: "risu-get-module-lorebook",
      },
      {
        description:
          "Update an existing lorebook of a Risuai module, or create a new one if it does not exist.",
        inputSchema: {
          properties: {
            alwaysActive: {
              default: false,
              description:
                "If true, the lorebook is always active regardless of keywords.",
              type: "boolean",
            },
            content: {
              description: "The text content to be inserted into the context.",
              type: "string",
            },
            id: {
              description: "The ID of the module.",
              type: "string",
            },
            keys: {
              description: "An array of keywords that activate this lorebook.",
              items: { type: "string" },
              type: "array",
            },
            name: {
              description: "The name of the lorebook to update.",
              type: "string",
            },
            newName: {
              description: "Optional new name for the lorebook.",
              type: "string",
            },
          },
          required: ["id", "name"],
          type: "object",
        },
        name: "risu-set-module-lorebook",
      },
      {
        description: "Delete a lorebook from a Risuai module.",
        inputSchema: {
          properties: {
            id: {
              description: "The ID of the module.",
              type: "string",
            },
            name: {
              description: "The name of the lorebook to delete.",
              type: "string",
            },
          },
          required: ["id", "name"],
          type: "object",
        },
        name: "risu-delete-module-lorebook",
      },
      {
        description: "Get regex scripts from a Risuai module.",
        inputSchema: {
          properties: {
            id: {
              description: "The ID of the module.",
              type: "string",
            },
          },
          required: ["id"],
          type: "object",
        },
        name: "risu-get-module-regex-scripts",
      },
      {
        description:
          "Update an existing regex script in a Risuai module, or create a new one if it does not exist.",
        inputSchema: {
          properties: {
            ableFlag: {
              default: false,
              description: 'Set to true to use the custom "flag" string.',
              type: "boolean",
            },
            flag: {
              description:
                'Regex flags (e.g., "g", "i", "m") used when "ableFlag" is true.',
              type: "string",
            },
            id: {
              description: "The ID of the module.",
              type: "string",
            },
            in: {
              description: "The regex pattern to match.",
              type: "string",
            },
            name: {
              description: "The name of the script to update.",
              type: "string",
            },
            newName: {
              description: "Optional new name for the script.",
              type: "string",
            },
            out: {
              description: "The string to replace matches with.",
              type: "string",
            },
            type: {
              description: "The hook where the regex is applied.",
              enum: ["editdisplay", "editinput", "editoutput", "editprocess"],
              type: "string",
            },
          },
          required: ["id", "name"],
          type: "object",
        },
        name: "risu-set-module-regex-script",
      },
      {
        description: "Delete a regex script from a Risuai module.",
        inputSchema: {
          properties: {
            id: {
              description: "The ID of the module.",
              type: "string",
            },
            name: {
              description: "The name of the regex script to delete.",
              type: "string",
            },
          },
          required: ["id", "name"],
          type: "object",
        },
        name: "risu-delete-module-regex-script",
      },
      {
        description: "Get the Lua script from a Risuai module trigger.",
        inputSchema: {
          properties: {
            id: {
              description: "The ID of the module.",
              type: "string",
            },
          },
          required: ["id"],
          type: "object",
        },
        name: "risu-get-module-lua-script",
      },
      {
        description: "Update the Lua script of a Risuai module.",
        inputSchema: {
          properties: {
            code: {
              description: "The new Lua code.",
              type: "string",
            },
            id: {
              description: "The ID of the module.",
              type: "string",
            },
          },
          required: ["code", "id"],
          type: "object",
        },
        name: "risu-set-module-lua-script",
      },
];
