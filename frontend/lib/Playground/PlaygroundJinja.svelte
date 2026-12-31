<script lang="ts">
    import { Template } from '@huggingface/jinja';
    import { z } from "zod";
    import { parseJsonWithSchema } from "@risuai/protocol/boundaries/json.ts";
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    let input = $state("");
    let json = $state(JSON.stringify({
        "messages": [{
            "role": "user",
            "content": "Hello, I'm a user!"
        }, {
            "role": "assistant",
            "content": "Hello, I'm a bot!"
        }],
        "eos_token": "",
        "bos_token": ""
    }, null, 4))
    let output = $state("");
    type JinjaTemplateValue =
        | string
        | number
        | boolean
        | null
        | JinjaTemplateValue[]
        | { [key: string]: JinjaTemplateValue };

    const jinjaTemplateValueSchema: z.ZodType<JinjaTemplateValue> = z.lazy(() =>
        z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.null(),
            z.array(jinjaTemplateValueSchema),
            z.record(z.string(), jinjaTemplateValueSchema),
        ]),
    );

    const jinjaTemplateContextSchema = z.record(
        z.string(),
        jinjaTemplateValueSchema,
    );

    const onInput = () => {
        try {
            const template = new Template(input);
            const values = parseJsonWithSchema(json, jinjaTemplateContextSchema);
            output = template.render(values);
        } catch (e) {
            // Log the stack when available, otherwise log the thrown value.
            console.error(e instanceof Error ? (e.stack ?? e.message) : e);
            output = `Error: ${String(e)}`
        }
    }
</script>

<h2 class="text-4xl text-textcolor my-6 font-black relative">Jinja</h2>

<span class="text-textcolor text-lg">Jinja</span>

<TextAreaInput onInput={onInput} bind:value={input} />

<span class="text-textcolor text-lg">Data (JSON)</span>

<TextAreaInput onInput={onInput} bind:value={json} />

<span class="text-textcolor text-lg">Result</span>

<TextAreaInput value={output} />