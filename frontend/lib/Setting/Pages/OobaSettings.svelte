<script lang="ts">

  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { PRESET_SETTING_KEYS, createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
  import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import type { OobaChatCompletionRequestParams } from "@risuai/protocol/domain/ooba.ts";
  import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import OptionalInput from "src/lib/UI/GUI/OptionalInput.svelte";

    
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import * as m from "src/paraglide/messages";
    import { PlusIcon, TrashIcon } from "@lucide/svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import Accordion from "src/lib/UI/Accordion.svelte";
    import ChatFormatSettings from "./ChatFormatSettings.svelte";
    import { untrack } from "svelte";
    interface Props {
        instructionMode?: boolean;
    }

    let { instructionMode = false }: Props = $props();
    const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
        "id",
        "position",
        "name",
        "image",
        ...PRESET_SETTING_KEYS,
    ];
    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            const targetId =
                active?.id ??
                (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
                null;
            if (!targetId) {
                return {
                    id: null,
                    name: "",
                    image: "",
                    settings: createPresetSettings(),
                };
            }
            const raw = await sql.preset.read(targetId, ...ALL_PRESET_READ_KEYS);
            return {
                id: targetId,
                name: raw.name ?? "",
                image: raw.image ?? "",
                settings: createPresetSettings(raw),
            };
        },
    });
    let oobaArgs = $state<OobaChatCompletionRequestParams>({ mode: "instruct" });
    let localStopStrings = $state<string[] | undefined>(undefined);
    let hydrated = $state(false);
    let lastPersistedJson = "";
    let pendingWrites = 0;

    $effect(() => {
        const settings = presetQuery.data?.settings;
        if (!settings) return;
        const incomingArgs: OobaChatCompletionRequestParams = {
            ...(settings.reverseProxyOobaArgs ?? { mode: "instruct" as const }),
        };
        const incomingStop = Array.isArray(settings.localStopStrings)
            ? [...settings.localStopStrings]
            : undefined;
        const incomingJson = JSON.stringify([incomingArgs, incomingStop ?? null]) ?? "";
        if (!untrack(() => hydrated)) {
            oobaArgs = incomingArgs;
            localStopStrings = incomingStop;
            lastPersistedJson = incomingJson;
            hydrated = true;
            return;
        }
        if (pendingWrites > 0) return;
        const localJson = untrack(() =>
            JSON.stringify([oobaArgs, localStopStrings ?? null]) ?? "",
        );
        if (incomingJson !== localJson) {
            oobaArgs = incomingArgs;
            localStopStrings = incomingStop;
            lastPersistedJson = incomingJson;
        }
    });

    $effect(() => {
        if (!hydrated) return;
        const json = JSON.stringify([oobaArgs, localStopStrings ?? null]) ?? "";
        if (json === lastPersistedJson) return;
        lastPersistedJson = json;
        const argsSnapshot: OobaChatCompletionRequestParams = { ...oobaArgs };
        const stopSnapshot = Array.isArray(localStopStrings)
            ? [...localStopStrings]
            : undefined;
        pendingWrites += 1;
        void (async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            const targetId =
                active?.id ??
                (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
                null;
            if (targetId) {
                await sql.preset.update(targetId, {
                    reverseProxyOobaArgs: argsSnapshot,
                    localStopStrings: stopSnapshot,
                });
            }
        })().finally(() => {
            pendingWrites -= 1;
        });
    });
</script>

<Accordion name="Ooba Settings" styled>
    {#if instructionMode}
        <ChatFormatSettings />
    {:else}
        <span class="text-textcolor">Ooba Mode</span>
        <SelectInput className="mt-2 mb-4" bind:value={oobaArgs.mode}>
            <OptionInput value="instruct">Instruct</OptionInput>
            <OptionInput value="chat">Chat</OptionInput>
            <OptionInput value="chat-instruct">Chat-Instruct</OptionInput>
        </SelectInput>
        <!-- name1 = user | name2 = bot --->

        {#if oobaArgs.mode === 'instruct'}
            <span class="text-textcolor">user prefix</span>
            <OptionalInput marginBottom={true} bind:value={oobaArgs.name1_instruct} />
            <span class="text-textcolor">bot prefix</span>
            <OptionalInput marginBottom={true} bind:value={oobaArgs.name2_instruct} />
            <span class="text-textcolor">system prefix</span>
            <OptionalInput marginBottom={true} bind:value={oobaArgs.context_instruct} />
            <span class="text-textcolor">system message</span>
            <OptionalInput marginBottom={true} bind:value={oobaArgs.system_message} />
        {/if}
        {#if oobaArgs.mode === 'chat' || oobaArgs.mode === 'chat-instruct'}
            <span class="text-textcolor">user prefix</span>
            <OptionalInput marginBottom={true} bind:value={oobaArgs.name1} />
            <span class="text-textcolor">bot prefix</span>
            <OptionalInput marginBottom={true} bind:value={oobaArgs.name2} />
            <span class="text-textcolor">system prefix</span>
            <OptionalInput marginBottom={true} bind:value={oobaArgs.context} />
            <span class="text-textcolor">start message</span>
            <OptionalInput marginBottom={true} bind:value={oobaArgs.greeting} />
        {/if}
        {#if oobaArgs.mode === 'chat-instruct'}
            <span class="text-textcolor">chat_instruct_command</span>
            <OptionalInput marginBottom={true} bind:value={oobaArgs.chat_instruct_command} />
        {/if}
    {/if}
    <span class="text-textcolor">tokenizer</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.tokenizer} />
    <span class="text-textcolor">min_p</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.min_p} numberMode />
    <span class="text-textcolor">top_k</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.top_k} numberMode />
    <span class="text-textcolor">repetition_penalty</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.repetition_penalty} numberMode />
    <span class="text-textcolor">repetition_penalty_range</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.repetition_penalty_range} numberMode />
    <span class="text-textcolor">typical_p</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.typical_p} numberMode />
    <span class="text-textcolor">tfs</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.tfs} numberMode />
    <span class="text-textcolor">top_a</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.top_a} numberMode />
    <span class="text-textcolor">epsilon_cutoff</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.epsilon_cutoff} numberMode />
    <span class="text-textcolor">eta_cutoff</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.eta_cutoff} numberMode />
    <span class="text-textcolor">guidance_scale</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.guidance_scale} numberMode />
    <span class="text-textcolor">penalty_alpha</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.penalty_alpha} numberMode />
    <span class="text-textcolor">mirostat_mode</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.mirostat_mode} numberMode />
    <span class="text-textcolor">mirostat_tau</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.mirostat_tau} numberMode />
    <span class="text-textcolor">mirostat_eta</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.mirostat_eta} numberMode />
    <span class="text-textcolor">encoder_repetition_penalty</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.encoder_repetition_penalty} numberMode />
    <span class="text-textcolor">no_repeat_ngram_size</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.no_repeat_ngram_size} numberMode />
    <span class="text-textcolor">min_length</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.min_length} numberMode />
    <span class="text-textcolor">num_beams</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.num_beams} numberMode />
    <span class="text-textcolor">length_penalty</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.length_penalty} numberMode />
    <span class="text-textcolor">truncation_length</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.truncation_length} numberMode />
    <span class="text-textcolor">max_tokens_second</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.max_tokens_second} numberMode />
    <span class="text-textcolor">negative_prompt</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.negative_prompt} />
    <span class="text-textcolor">custom_token_bans</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.custom_token_bans} />
    <span class="text-textcolor">grammar_string</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.grammar_string} />

    <span class="text-textcolor">temperature_last</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.temperature_last} boolMode />
    <span class="text-textcolor">do_sample</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.do_sample} boolMode />
    <span class="text-textcolor">early_stopping</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.early_stopping} boolMode />
    <span class="text-textcolor">auto_max_new_tokens</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.auto_max_new_tokens} boolMode />

    <span class="text-textcolor">ban_eos_token</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.ban_eos_token} boolMode />
    <span class="text-textcolor">add_bos_token</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.add_bos_token} boolMode />
    <span class="text-textcolor">skip_special_tokens</span>
    <OptionalInput marginBottom={true} bind:value={oobaArgs.skip_special_tokens} boolMode />


    {#if instructionMode}
        <div class="flex items-center mt-4">
            <CheckInput check={!!localStopStrings} name={m.customStopWords()} onChange={(checked) => {
                localStopStrings = checked ? (localStopStrings ?? []) : undefined;
            }} />
        </div>
        {#if localStopStrings}
            <div class="flex flex-col p-2 rounded-sm border border-selected mt-2 gap-1">
                <div class="p-2">
                    <button class="font-medium flex justify-center items-center h-full cursor-pointer hover:text-green-500 w-full" onclick={() => {
                        localStopStrings = [...(localStopStrings ?? []), ''];
                    }}><PlusIcon /></button>
                </div>
                {#each localStopStrings as stopString, i}
                    <div class="flex w-full">
                        <div class="grow">
                            <TextInput marginBottom bind:value={() => localStopStrings?.[i] ?? "", (value: string) => {
                                localStopStrings = (localStopStrings ?? []).map((item, index) => index === i ? value : item);
                            }} fullwidth fullh/>
                        </div>
                        <div>
                            <button class="font-medium flex justify-center items-center h-full cursor-pointer hover:text-green-500 w-full" onclick={() => {
                                localStopStrings = (localStopStrings ?? []).filter((_, index) => index !== i);
                            }}><TrashIcon /></button>
                        </div>
                    </div>
                {/each}
            </div>
        {/if}
    {/if}
</Accordion>
