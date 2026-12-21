<script lang="ts">
  import { scale } from "svelte/transition";
  import { Check, ChevronDown, Globe } from "@lucide/svelte";
  import * as m from "src/paraglide/messages";
  import { isTauriMacOS } from "src/ts/core/platform";
  import { WELCOME_LANGUAGES } from "./WelcomeRisuConfig";

  interface Props {
    langCodeState: string;
    t: (fn: () => string) => string;
    onSelectLanguage: (langCode: string) => void;
  }

  let { langCodeState, t, onSelectLanguage }: Props = $props();

  let langMenuOpen = $state(false);
  const languages = WELCOME_LANGUAGES;
  let currentLangItem = $derived(
    languages.find((lang) => lang.code === langCodeState) || languages[0],
  );

  /**
   * Closes the language menu and forwards the selected language code.
   * 언어 메뉴를 닫고 선택한 언어 코드를 전달합니다.
   *
   * @param langCode - Selected language code. 선택한 언어 코드입니다.
   */
  function handleLanguageSelect(langCode: string) {
    langMenuOpen = false;
    onSelectLanguage(langCode);
  }
</script>

  <!-- Top Navigation & Language Bar -->
  <header
    class="w-full flex items-center justify-end py-1.5 px-0.5 shrink-0 z-30"
    data-tauri-drag-region={isTauriMacOS ? "true" : undefined}
  >
    <!-- Mobile Compact Language Selector Button -->
    <div class="relative shrink-0">
      <button
        onclick={() => (langMenuOpen = !langMenuOpen)}
        class="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-darkbg border border-borderc text-xs font-medium text-textcolor shadow-sm active:scale-95 transition-all"
        aria-label="Select Language"
      >
        <Globe class="w-3.5 h-3.5 text-textcolor2 shrink-0" />
        <span class="text-[11px] font-semibold">{currentLangItem.label}</span>
        <ChevronDown
          class="w-3 h-3 text-textcolor2 transition-transform duration-150 {langMenuOpen
            ? 'rotate-180'
            : ''}"
        />
      </button>

      <!-- Language Dropdown Menu / Popover -->
      {#if langMenuOpen}
        <!-- Backdrop to close dropdown on outside click -->
        <button
          type="button"
          tabindex="-1"
          class="fixed inset-0 z-40 bg-black/30 backdrop-blur-[1px] cursor-default w-full h-full border-none outline-none"
          onclick={() => (langMenuOpen = false)}
          aria-label="Close menu"
        ></button>

        <div
          in:scale={{ duration: 150, start: 0.95 }}
          class="absolute right-0 top-9 z-50 bg-darkbg border border-borderc rounded-2xl p-1.5 shadow-2xl min-w-[170px] flex flex-col gap-1 backdrop-blur-md"
        >
          <div
            class="px-2.5 py-1 text-[10px] font-bold text-textcolor2 uppercase tracking-wider border-b border-borderc/40 flex items-center gap-1"
          >
            <Globe class="w-3 h-3 text-textcolor2" />
            <span>{t(m.language) || "Language"}</span>
          </div>

          <div class="flex flex-col gap-0.5 max-h-60 overflow-y-auto">
            {#each languages as item (item.code)}
              <button
                onclick={() => handleLanguageSelect(item.code)}
                class="flex items-center justify-between px-2.5 py-1.5 rounded-xl text-xs font-medium transition-colors {langCodeState ===
                item.code
                  ? 'bg-selected text-white font-semibold'
                  : 'text-textcolor hover:bg-darkbutton/60'}"
              >
                <span>{item.label}</span>
                {#if langCodeState === item.code}
                  <Check class="w-3.5 h-3.5 text-white shrink-0" />
                {/if}
              </button>
            {/each}
          </div>
        </div>
      {/if}
    </div>
  </header>
