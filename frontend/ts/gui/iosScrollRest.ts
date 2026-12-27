/**
 * Keeps the document resting at 1px vertical scroll on iOS Safari so Safari's
 * stuck top-layer compositing bug clears when modals or keyboards dismiss.
 * iOS Safari에서 모달이나 키보드가 닫힐 때 상단 레이어가 고정되는 버그를 해소하기 위해
 * 문서 스크롤을 1px 아래로 유지합니다.
 */
export function startIosScrollRest(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  document.documentElement.classList.add("risu-ios-rest");

  const nudgeScroll = () => {
    if (window.scrollY === 0) {
      window.scrollTo(0, 1);
    }
  };

  nudgeScroll();
  window.addEventListener("scroll", nudgeScroll, { passive: true });
  window.addEventListener("orientationchange", nudgeScroll, { passive: true });
  window.visualViewport?.addEventListener("resize", nudgeScroll, {
    passive: true,
  });

  return () => {
    document.documentElement.classList.remove("risu-ios-rest");
    window.removeEventListener("scroll", nudgeScroll);
    window.removeEventListener("orientationchange", nudgeScroll);
    window.visualViewport?.removeEventListener("resize", nudgeScroll);
  };
}
