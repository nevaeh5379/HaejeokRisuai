<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    dom: Element;
    textBox: Snippet;
    senderIcon: Snippet<[{ rounded?: boolean; styleFix?: string }]>;
    iconButtons: Snippet<[{ applyTextColors?: boolean }]>;
    genInfo: Snippet;
  }

  let { dom, textBox, senderIcon, iconButtons, genInfo }: Props = $props();

  const ALLOWED_TAGS = new Set([
    "SPAN",
    "DIV",
    "P",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "UL",
    "OL",
    "LI",
    "TABLE",
    "TR",
    "TD",
    "TH",
    "CODE",
    "PRE",
    "BLOCKQUOTE",
    "EM",
    "STRONG",
    "U",
    "DEL",
    "BUTTON",
  ]);
  const VOID_TAGS = new Set(["HR", "BR"]);

  /**
   * Reads an optional DOM attribute with an empty string fallback.
   * 선택적 DOM 속성을 빈 문자열 기본값과 함께 읽습니다.
   *
   * @param element - Element to inspect. 검사할 요소입니다.
   * @param name - Attribute name. 속성 이름입니다.
   * @returns Attribute value or an empty string. 속성 값 또는 빈 문자열입니다.
   */
  function attributeValue(element: Element, name: string): string {
    return element.getAttribute(name) ?? "";
  }

  /**
   * Returns a safe external link target for an anchor element.
   * 앵커 요소에 대한 안전한 외부 링크 대상을 반환합니다.
   *
   * @param element - Anchor element. 앵커 요소입니다.
   * @returns HTTPS href or an empty string. HTTPS href 또는 빈 문자열입니다.
   */
  function safeExternalHref(element: Element): string {
    const href = element.getAttribute("href");
    return href && href.startsWith("https") ? href : "";
  }
</script>

{#snippet renderPart(element: Element)}
  {#if element.tagName === "IMG"}
    <img
      class={attributeValue(element, "class")}
      alt=""
      style={attributeValue(element, "style")}
    />
  {:else if element.tagName === "A"}
    <a
      target="_blank"
      rel="noreferrer"
      href={safeExternalHref(element)}
      class={attributeValue(element, "class")}
      style={attributeValue(element, "style")}
    >
      {@render renderChildren(element)}
    </a>
  {:else if element.tagName === "RISUTEXTBOX"}
    {@render textBox()}
  {:else if element.tagName === "RISUICON"}
    {@render senderIcon({})}
  {:else if element.tagName === "RISUBUTTONS"}
    {@render iconButtons({})}
  {:else if element.tagName === "RISUGENINFO"}
    {@render genInfo()}
  {:else if element.tagName === "STYLE"}
    <svelte:element this={"style"}>
      {element.innerHTML}
    </svelte:element>
  {:else if VOID_TAGS.has(element.tagName)}
    <svelte:element
      this={element.tagName.toLowerCase()}
      class={attributeValue(element, "class")}
      style={attributeValue(element, "style")}
    ></svelte:element>
  {:else if ALLOWED_TAGS.has(element.tagName)}
    <svelte:element
      this={element.tagName.toLowerCase()}
      class={attributeValue(element, "class")}
      style={attributeValue(element, "style")}
    >
      {@render renderChildren(element)}
    </svelte:element>
  {:else}
    <div
      class={attributeValue(element, "class")}
      style={attributeValue(element, "style")}
    >
      {@render renderChildren(element)}
    </div>
  {/if}
{/snippet}

{#snippet renderChildren(element: Element)}
  {#each Array.from(element.childNodes) as node, index (index)}
    {#if node.nodeType === Node.TEXT_NODE}
      {node.textContent}
    {:else if node instanceof Element}
      {@render renderPart(node)}
    {/if}
  {/each}
{/snippet}

{@render renderPart(dom)}
