<script lang="ts">
    import { onMount, onDestroy } from 'svelte';
    import * as monaco from 'monaco-editor';
    import { registerCBSMonaco } from 'src/ts/gui/codearea/cbsMonaco';
    import { registerLuaMonaco } from 'src/ts/gui/codearea/luaMonaco';
    import { isMobileOrTablet } from 'src/ts/core/platform';
    import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
    import CssWorker from 'monaco-editor/language/css/css.worker.js?worker';
    import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker';
    import TypeScriptWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';
    import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';

    // Set up workers once globally
    if (typeof globalThis.MonacoEnvironment === 'undefined') {
        globalThis.MonacoEnvironment = {
            getWorker(_: string, label: string) {
                switch (label) {
                    case 'json':
                        return new JsonWorker();
                    case 'css':
                    case 'scss':
                    case 'less':
                        return new CssWorker();
                    case 'html':
                    case 'handlebars':
                    case 'razor':
                        return new HtmlWorker();
                    case 'typescript':
                    case 'javascript':
                        return new TypeScriptWorker();
                    default:
                        return new EditorWorker();
                }
            }
        };
    }


    registerCBSMonaco()
    registerLuaMonaco()

    interface Props {
        value: string;
        language?: string;
        theme?: string;
        readonly?: boolean;
        onchange?: (value: string) => void;
    }

    let {
        value = $bindable(''),
        language = 'markdown',
        theme = 'vs-dark',
        readonly = false,
        onchange,
    }: Props = $props();

    let container: HTMLDivElement;
    let editor: monaco.editor.IStandaloneCodeEditor | null = null;

    onMount(() => {
        const isTouch = isMobileOrTablet();
        const isNarrowScreen = typeof window !== 'undefined' && window.innerWidth < 640;

        const createdEditor = monaco.editor.create(container, {
            value,
            language,
            theme,
            readOnly: readonly,
            automaticLayout: true,
            minimap: { enabled: false },
            glyphMargin: false,
            wordWrap: 'on',
            lineNumbers: 'on',
            lineNumbersMinChars: isNarrowScreen ? 3 : 5,
            lineDecorationsWidth: isNarrowScreen ? 4 : 10,
            scrollBeyondLastLine: false,
            fontSize: isTouch ? 16 : 14,
            fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
            padding: { top: 8, bottom: 8 },
            renderLineHighlight: 'gutter',
            overviewRulerBorder: false,
            dragAndDrop: !isTouch,
            scrollbar: {
                verticalScrollbarSize: isTouch ? 10 : 6,
                horizontalScrollbarSize: isTouch ? 10 : 6,
            },
        });

        editor = createdEditor;
        createdEditor.onDidChangeModelContent(() => {
            const newValue = createdEditor.getValue();
            value = newValue;
            onchange?.(newValue);
        });

        const vv = isTouch ? window.visualViewport : null;
        const handleViewportResize = () => {
            createdEditor.layout();
        };
        vv?.addEventListener('resize', handleViewportResize);

        return () => {
            vv?.removeEventListener('resize', handleViewportResize);
            createdEditor.dispose();
            if (editor === createdEditor) {
                editor = null;
            }
        };
    });

    onDestroy(() => {
        if (editor) {
            editor.dispose();
            editor = null;
        }
    });

    // Sync external value changes into editor without triggering onDidChangeModelContent loop
    $effect(() => {
        if (editor && editor.getValue() !== value) {
            const model = editor.getModel();
            if (model) {
                model.pushEditOperations(
                    [],
                    [{ range: model.getFullModelRange(), text: value }],
                    () => null
                );
            }
        }
    });
</script>

<div bind:this={container} class="w-full h-full"></div>
