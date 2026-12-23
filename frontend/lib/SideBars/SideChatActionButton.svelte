<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    onClick: (event: MouseEvent) => void;
    margin?: boolean;
    children: Snippet;
  }

  let { onClick, margin = true, children }: Props = $props();

  /**
   * Stops click propagation so action buttons do not trigger the parent row's
   * selection or folder toggle handler, then invokes `onClick`.
   * 액션 버튼 클릭이 부모 행의 선택이나 폴더 접기 핸들러를 실행하지 않도록
   * 이벤트 전파를 중단한 뒤 `onClick`을 호출함.
   *
   * @param event - Mouse click event from the action element. 액션 요소의 마우스 클릭 이벤트.
   */
  function handleClick(event: MouseEvent): void {
    event.stopPropagation();
    onClick(event);
  }

  /**
   * Activates the button-like div when the Enter key is pressed.
   * Enter 키를 누르면 버튼 역할의 div를 활성화함.
   *
   * @param event - Keyboard event from the action element. 액션 요소의 키보드 이벤트.
   */
  function handleKeyActivate(event: KeyboardEvent): void {
    if (event.key === "Enter" && event.currentTarget instanceof HTMLElement) {
      event.stopPropagation();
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
  onclick={handleClick}
>
  {@render children()}
</div>
