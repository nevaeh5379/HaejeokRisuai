/**
 * Window augmentation for the Google AdSense queue injected by the external
 * adsbygoogle script at runtime.
 * 런타임에 외부 adsbygoogle 스크립트가 주입하는 Google AdSense 큐를 위한 Window 확장입니다.
 */
interface Window {
  /** Ad configuration queue consumed by the injected AdSense script. 주입된 AdSense 스크립트가 사용하는 광고 설정 큐입니다. */
  adsbygoogle?: object[];
}
