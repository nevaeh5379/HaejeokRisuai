//@name test_fetch_error_plugin
//@display-name Test Fetch Error Plugin
//@api 3.0
//@version 1.0.0
//@update-url https://plugin-update-fail.invalid/test-fetch-error-plugin.js

/* global risuai */

const BUTTON_NAME = "Trigger Fetch Error";
const FAILING_ENDPOINT =
  "https://plugin-fetch-fail.invalid/v1/test?api_key=SECRET_TOKEN";

/**
 * Invokes `risuai.nativeFetch` against an unreachable endpoint without catching
 * so E2E tests can reproduce a plugin-triggered `Failed to fetch` rejection.
 * E2E 테스트가 플러그인에서 유발된 `Failed to fetch` 거부를 재현할 수 있도록
 * 예외를 잡지 않고 도달 불가능한 엔드포인트에 `risuai.nativeFetch`를 호출함.
 *
 * @returns {Promise<void>} Resolves only if the fetch unexpectedly succeeds. 페치가 예기치 않게 성공할 때만 완료됨.
 */
async function triggerPluginFetchFailure() {
  await risuai.nativeFetch(FAILING_ENDPOINT, {
    method: "POST",
    body: JSON.stringify({ ping: true }),
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Registers the floating action button used by Playwright E2E tests.
 * Playwright E2E 테스트에서 사용하는 플로팅 액션 버튼을 등록함.
 *
 * @returns {Promise<void>} Resolves once the button is registered. 버튼 등록이 완료되면 해결됨.
 */
async function initPlugin() {
  await risuai.registerButton(
    {
      name: BUTTON_NAME,
      icon: "<span>FETCH_ERR</span>",
      iconType: "html",
      location: "action",
    },
    triggerPluginFetchFailure,
  );
}

void initPlugin();
