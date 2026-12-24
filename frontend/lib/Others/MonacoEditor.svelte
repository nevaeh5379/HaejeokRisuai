<script lang="ts">
    import { onMount, onDestroy } from 'svelte';
    import * as monaco from 'monaco-editor';
    import { registerCBSMonaco } from 'src/ts/gui/codearea/cbsMonaco';
    import { registerLuaMonaco } from 'src/ts/gui/codearea/luaMonaco';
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

    let suggestDocsInitialized = false;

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
        const createdEditor = monaco.editor.create(container, {
            value,
            language,
            theme,
            readOnly: readonly,
            automaticLayout: true,
            minimap: { enabled: false },
            wordWrap: 'on',
            lineNumbers: 'on',
            folding: true,
            showFoldingControls: 'always',
            scrollBeyondLastLine: false,
            fontSize: 14,
            fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
            padding: { top: 8, bottom: 8 },
            renderLineHighlight: 'gutter',
            overviewRulerBorder: false,
            suggest: {
                showInlineDetails: true,
                showStatusBar: true,
            },
            parameterHints: {
                enabled: true,
            },
            scrollbar: {
                verticalScrollbarSize: 6,
                horizontalScrollbarSize: 6,
            },
        });

        editor = createdEditor;
        if (!suggestDocsInitialized) {
            suggestDocsInitialized = true;
            try {
                const suggestController = createdEditor.getContribution('editor.contrib.suggestController');
                if (suggestController && typeof suggestController === 'object' && 'widget' in suggestController) {
                    const widgetHolder = suggestController.widget;
                    if (widgetHolder && typeof widgetHolder === 'object' && 'value' in widgetHolder) {
                        const suggestWidget = widgetHolder.value;
                        if (
                            suggestWidget &&
                            typeof suggestWidget === 'object' &&
                            '_setDetailsVisible' in suggestWidget &&
                            typeof suggestWidget._setDetailsVisible === 'function'
                        ) {
                            const isVisible =
                                '_isDetailsVisible' in suggestWidget &&
                                typeof suggestWidget._isDetailsVisible === 'function'
                                    ? suggestWidget._isDetailsVisible()
                                    : false;
                            if (!isVisible) {
                                suggestWidget._setDetailsVisible(true);
                            }
                        }
                    }
                }
            } catch {
                // Ignore if Monaco internal suggest widget API changes
            }
        }
        createdEditor.onDidChangeModelContent(() => {
            const newValue = createdEditor.getValue();
            value = newValue;
            onchange?.(newValue);
        });

        return () => {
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

    $effect(() => {
        const nextLanguage = language;
        if (editor) {
            const model = editor.getModel();
            if (model && model.getLanguageId() !== nextLanguage) {
                monaco.editor.setModelLanguage(model, nextLanguage);
            }
        }
    });

    $effect(() => {
        const nextTheme = theme;
        if (editor) {
            monaco.editor.setTheme(nextTheme);
        }
    });
</script>

<div bind:this={container} class="w-full h-full"></div>
