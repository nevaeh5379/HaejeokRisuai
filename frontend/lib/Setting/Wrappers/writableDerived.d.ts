/**
 * Type augmentation restoring the writable `$derived.by({ get, set })` form.
 * 쓰기 가능한 `$derived.by({ get, set })` 형태를 복원하는 타입 확장입니다.
 *
 * Svelte 5.57.2's ambient declarations only type the function form of
 * `$derived.by`, while the compiler has supported the writable form since
 * 5.25.0. The merged overload keeps type checking for the wrappers intact.
 * Svelte 5.57.2의 ambient 선언은 `$derived.by`의 함수 형태만 타입으로 제공하지만,
 * 컴파일러는 5.25.0부터 쓰기 가능한 형태를 지원합니다. 병합된 오버로드는
 * 래퍼들의 타입 검사를 온전히 유지합니다.
 */
export {};

declare global {
    namespace $derived {
        export function by<T>(fn: { get: () => T; set: (value: T) => void }): T;
    }
}