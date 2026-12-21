import type { MCPTool } from "../mcplib";

export const CHARACTER_TOOLS: MCPTool[] = [
      {
        description: "Get basic information about a Risuai character.",
        inputSchema: {
          properties: {
            fields: {
              description: "Specific fields to include in the result.",
              items: {
                enum: [
                  "alternateGreetings",
                  "backgroundEmbedding",
                  "description",
                  "greeting",
                  "id",
                  "name",
                  "replaceGlobalNote",
                ],
                type: "string",
              },
              type: "array",
            },
            id: {
              description:
                "The ID or name of the character. Use an empty string for the currently selected character.",
              type: "string",
            },
          },
          required: ["id"],
          type: "object",
        },
        name: "risu-get-character-info",
      },
      {
        description: "List the lorebooks of a Risuai character.",
        inputSchema: {
          properties: {
            count: {
              default: 100,
              description: "The maximum number of lorebooks to return.",
              type: "integer",
            },
            id: {
              description:
                "The ID or name of the character. Use an empty string for the currently selected character.",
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
        name: "risu-list-character-lorebooks",
      },
      {
        description:
          "Get lorebooks with specific names from a Risuai character.",
        inputSchema: {
          properties: {
            id: {
              description:
                "The ID or name of the character. Use an empty string for the currently selected character.",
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
        name: "risu-get-character-lorebook",
      },
      {
        description: "Set basic information about a Risuai character.",
        inputSchema: {
          properties: {
            data: {
              description: "A map of fields to their new values.",
              properties: {
                alternateGreetings: {
                  items: { type: "string" },
                  type: "array",
                },
                backgroundEmbedding: { type: "string" },
                description: { type: "string" },
                greeting: { type: "string" },
                name: { type: "string" },
                replaceGlobalNote: { type: "string" },
              },
              type: "object",
            },
            id: {
              description:
                "The ID or name of the character. Use an empty string for the currently selected character.",
              type: "string",
            },
          },
          required: ["data", "id"],
          type: "object",
        },
        name: "risu-set-character-info",
      },
      {
        description:
          "Update an existing lorebook of a Risuai character, or create a new one if it does not exist.",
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
              description:
                "The ID or name of the character. Use an empty string for the currently selected character.",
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
        name: "risu-set-character-lorebook",
      },
      {
        description: "Delete a lorebook from a Risuai character.",
        inputSchema: {
          properties: {
            id: {
              description:
                "The ID or name of the character. Use an empty string for the currently selected character.",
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
        name: "risu-delete-character-lorebook",
      },
      {
        description: "Get regex scripts from a Risuai character.",
        inputSchema: {
          properties: {
            id: {
              description:
                "The ID or name of the character. Use an empty string for the currently selected character.",
              type: "string",
            },
          },
          required: ["id"],
          type: "object",
        },
        name: "risu-get-character-regex-scripts",
      },
      {
        description:
          "Update an existing regex script in a Risuai character, or create a new one if it does not exist.",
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
              description:
                "The ID or name of the character. Use an empty string for the currently selected character.",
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
        name: "risu-set-character-regex-scripts",
      },
      {
        description: "Delete a regex script from a Risuai character.",
        inputSchema: {
          properties: {
            id: {
              description:
                "The ID or name of the character. Use an empty string for the currently selected character.",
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
        name: "risu-delete-character-regex-scripts",
      },
      {
        description: "Get additional assets from a Risuai character.",
        inputSchema: {
          properties: {
            id: {
              description:
                "The ID or name of the character. Use an empty string for the currently selected character.",
              type: "string",
            },
          },
          required: ["id"],
          type: "object",
        },
        name: "risu-get-character-additional-assets",
      },
      {
        description: "Get the Lua script from a Risuai character trigger.",
        inputSchema: {
          properties: {
            id: {
              description:
                "The ID or name of the character. Use an empty string for the currently selected character.",
              type: "string",
            },
          },
          required: ["id"],
          type: "object",
        },
        name: "risu-get-character-lua-script",
      },
      {
        description: "Update the Lua script of a Risuai character.",
        inputSchema: {
          properties: {
            code: {
              description: "The new Lua code.",
              type: "string",
            },
            id: {
              description:
                "The ID or name of the character. Use an empty string for the currently selected character.",
              type: "string",
            },
          },
          required: ["code", "id"],
          type: "object",
        },
        name: "risu-set-character-lua-script",
      },
      {
        description: "Delete an additional asset from a Risuai character.",
        inputSchema: {
          properties: {
            assetName: {
              description: "The name of the asset to delete.",
              type: "string",
            },
            id: {
              description:
                "The ID or name of the character. Use an empty string for the currently selected character.",
              type: "string",
            },
          },
          required: ["assetName", "id"],
          type: "object",
        },
        name: "risu-delete-character-additional-assets",
      },
      {
        description: "List all Risuai characters.",
        inputSchema: {
          properties: {
            count: {
              default: 100,
              description: "The maximum number of characters to return.",
              type: "integer",
            },
            offset: {
              description: "The number of characters to skip for pagination.",
              type: "integer",
            },
          },
          required: [],
          type: "object",
        },
        name: "risu-list-characters",
      },
];
