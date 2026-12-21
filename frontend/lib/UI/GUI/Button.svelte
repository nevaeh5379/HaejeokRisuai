<button
    onclick={onclick}
    {disabled}
    class="{getButtonClass(styled, selected)} rs-button border text-textcolor rounded-md shadow-xs focus:outline-hidden focus:ring-2 transition-colors duration-200{className ? (" " + className) : ""}"
    class:opacity-50={disabled}
    class:cursor-not-allowed={disabled}
    class:px-4 = {size == "md"}
    class:px-2 = {size == "sm"}
    class:px-6 = {size == "lg"}
    class:py-2 = {size == "md"}
    class:py-1 = {size == "sm"}
    class:py-3 = {size == "lg"}
    class:text-md = {size == "md"}
    class:text-sm = {size == "sm"}
    class:text-lg = {size == "lg"}>
    {@render children?.()}
</button>
<script lang="ts">
    /**
     * Computes the visual style classes for the button variant.
     * 버튼 변형에 대한 시각적 스타일 클래스를 계산합니다.
     *
     * @param styled - Button style variant. 버튼 스타일 변형입니다.
     * @param selected - Whether the button is selected. 버튼 선택 여부입니다.
     * @returns Tailwind class names for the variant. 변형에 대한 Tailwind 클래스 이름입니다.
     */
    function getButtonClass(styled: 'primary' | 'danger' | 'outlined', selected: boolean): string {
        if (styled === 'outlined') {
            return 'bg-transparent hover:bg-darkbg focus:ring-selected border-darkborderc text-textcolor2';
        }
        if (styled === 'primary') {
            return (selected ? 'bg-bg-selected' : 'bg-darkbutton') + " hover:bg-selected focus:ring-selected border-darkborderc";
        }
        return (selected ? 'bg-red-800' : 'bg-red-700') + ' hover:bg-red-500 focus:ring-red-600 border-red-600';
    }

    interface Props {
        selected?: boolean;
        styled?: 'primary'|'danger'|'outlined';
        className?: string;
        size?: "sm" | "md" | "lg";
        disabled?: boolean;
        children?: import('svelte').Snippet;
        onclick?: (event: MouseEvent & {
            currentTarget: EventTarget & HTMLButtonElement;
        }) => void
    }

    let {
        selected = false,
        styled = 'primary',
        className = "",
        size = "md",
        disabled = false,
        children,
        onclick
    }: Props = $props();
</script>