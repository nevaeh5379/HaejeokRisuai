<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    onClick: (event: MouseEvent) => void;
    margin?: boolean;
    children: Snippet;
  }

  let { onClick, margin = true, children }: Props = $props();

  /**
   * Activates the button-like div when the Enter key is pressed.
   * Enter 키를 누르면 버튼 역할의 div를 활성화합니다.
   *
   * @param event - Keyboard event from the action element. 액션 요소의 키보드 이벤트입니다.
   */
  function handleKeyActivate(event: KeyboardEvent): void {
    if (event.key === "Enter" && event.currentTarget instanceof HTMLElement) {
      event.currentTarget.click();
    }
  }
</script>

<div
  role="button"
  tabindex="0"
  onkeydown={handleKeyActivate}
  class="text-textcolor2 hover:text-green-500 {margin
    ? 'mr-1'
    : ''} cursor-pointer"
  onclick={onClick}
>
  {@render children()}
</div>
