<!--
    A rewrite of Chat.svelte for future-proofing and better maintainability.

    Unlike Chat.svelte, this component doesn't have side-effects,
    and all data is passed in as props and only renders based on that data.
-->

<script lang="ts">

    interface Props {
        characterIcon: string;
        characterName: string;
        characterIconType: 'normal'|'portrait'

        onCopy: () => void;
        onBookmark: () => void;
        onRegenerate: () => void;
        onDegenerate: () => void;
        onRemove: () => void;
        onDisableButtonClick: () => void;
        onCutButtonClick: () => void;
        pagesString: string;
        isTranslation: boolean;
        isBookmarked: boolean;
        isComment: boolean;
        isDisabled: boolean;
        message: string;
    }

    export const props: Props = $props();

    /**
     * Snapshot of every received prop, kept for the pending rewrite and for
     * debugging the stub without rendering any markup.
     *
     * 대기 중인 재작성과 마크업을 렌더링하지 않는 스텁 디버깅을 위해
     * 수신한 모든 prop의 스냅샷을 보관함.
     */
    const propsSnapshot = $derived({
        characterIcon: props.characterIcon,
        characterName: props.characterName,
        characterIconType: props.characterIconType,
        onCopy: props.onCopy,
        onBookmark: props.onBookmark,
        onRegenerate: props.onRegenerate,
        onDegenerate: props.onDegenerate,
        onRemove: props.onRemove,
        onDisableButtonClick: props.onDisableButtonClick,
        onCutButtonClick: props.onCutButtonClick,
        pagesString: props.pagesString,
        isTranslation: props.isTranslation,
        isBookmarked: props.isBookmarked,
        isComment: props.isComment,
        isDisabled: props.isDisabled,
        message: props.message,
    });

    /**
     * Returns a snapshot of every received prop for debugging the stub.
     * 스텁 디버깅용 모든 수신 prop 스냅샷을 반환함.
     */
    export function getPropsSnapshot() {
        return propsSnapshot;
    }

</script>

<!-- TODO -->