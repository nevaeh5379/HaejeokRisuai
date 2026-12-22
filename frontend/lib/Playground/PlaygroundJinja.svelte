<script lang="ts">
    import { Template } from '@huggingface/jinja';
    import { z } from "zod";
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
    const onInput = () => {
        try {
            const template = new Template(input);
            const parsed: unknown = JSON.parse(json);
            const values = z.record(z.string(), z.unknown()).parse(parsed);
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