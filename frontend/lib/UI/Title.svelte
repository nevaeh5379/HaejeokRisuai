<script lang="ts">
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { openURL } from "src/ts/core/globalApi.svelte";
    
    const settingsKeys = ["language"] as const;
    const settingsDefaults = { language: "en" };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({ ...settingsDefaults, ...(settingsQuery.data ?? {}) });
    const today = new Date()

    type SpecialDay = 'christmas' | 'newYear' | 'aprilFool' | 'anniversary' | 'halloween' | 'chuseok' | 'midAutumn' | ''

    /** Fixed calendar windows that map to a special-day theme. 고정 날짜별 special-day 테마 매핑 윈도우. */
    const FIXED_SPECIAL_DAYS: readonly { month: number; minDay: number; maxDay: number; day: SpecialDay }[] = [
        { month: 11, minDay: 19, maxDay: 25, day: 'christmas' },
        { month: 0, minDay: 1, maxDay: 3, day: 'newYear' },
        { month: 3, minDay: 1, maxDay: 1, day: 'aprilFool' },
        { month: 3, minDay: 13, maxDay: 13, day: 'anniversary' },
        { month: 9, minDay: 31, maxDay: 31, day: 'halloween' },
    ]

    /**
     * Resolves the fixed-date special day for a month/day pair.
     * 월/일 쌍에 대한 고정 날짜 special day를 조회합니다.
     *
     * @param month - Zero-based month index. 0-기반 월 인덱스입니다.
     * @param day - Day of month. 월의 날입니다.
     * @returns Matching special-day theme, or an empty string. 일치하는 special-day 테마이며 없으면 빈 문자열입니다.
     */
    function fixedSpecialDay(month: number, day: number): SpecialDay {
        for (const entry of FIXED_SPECIAL_DAYS) {
            if (entry.month === month && day >= entry.minDay && day <= entry.maxDay) {
                return entry.day
            }
        }
        return ''
    }

    /**
     * Resolves the language-specific regional special day (Chuseok / Mid-Autumn).
     * 언어별 지역 special day(추석 / 중추절)를 조회합니다.
     *
     * @param month - Zero-based month index. 0-기반 월 인덱스입니다.
     * @param day - Day of month. 월의 날입니다.
     * @param language - Active UI language. 활성 UI 언어입니다.
     * @returns Matching regional theme, or an empty string. 일치하는 지역 테마이며 없으면 빈 문자열입니다.
     */
    function regionalSpecialDay(month: number, day: number, language: string): SpecialDay {
        if (month !== 8 || day !== 16) return ''
        if (language === 'ko') return 'chuseok'
        if (language === 'zh-Hant' || language === 'zh') return 'midAutumn'
        return ''
    }

    let specialDay = $derived.by(() => {
        const month = today.getMonth()
        const day = today.getDate()
        return fixedSpecialDay(month, day) || regionalSpecialDay(month, day, settings.language)
    })
    let iconAnimation = $state(0)
    let clicks = $state(0)
    let score = $state(0)
    let time = $state(20)
    let miniGameStart = $state(false)

    const onClick = () => {
        // No click behavior is defined for the New Year sun yet.
        // 새해 태양에는 아직 클릭 동작이 정의되어 있지 않습니다.
    }

    function getNumberPostfix(num: number): string {
        const lastDigit = num % 10
        const lastTwoDigits = num % 100

        if (lastTwoDigits >= 11 && lastTwoDigits <= 13) {
            return 'th'
        }

        switch (lastDigit) {
            case 1:
                return 'st'
            case 2:
                return 'nd'
            case 3:
                return 'rd'
            default:
                return 'th'
        }
    }

</script>


<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<h2 class="text-4xl text-textcolor mb-0 mt-6 font-black relative" class:text-bordered={specialDay === 'newYear'} onclick={onClick}>
    {#if specialDay === 'midAutumn'}
        <span class="text-amber-400">🐉Risuai🐉</span>
    {:else if specialDay === 'chuseok'}
        <div class="flex">
            <span class="text-blue-500">R</span>
            <span class="text-red-500">i</span>
            <span class="text-yellow-500">s</span>
            <span class="text-white">u</span>
            <span class="text-black">A</span>
            <span class="text-blue-500">I</span>
        </div>
    {:else}
        Risuai
    {/if}
    {#if specialDay === 'christmas'}
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        {#if clicks < 5}
            <img src="./santa.png" alt="santa" class="absolute logo-top"
                style:top={(-20 + iconAnimation).toFixed(0) + 'px'}
                style:right="-30px"
                onclick={() => {
                    iconAnimation = Math.random() * 300
                    clicks++
                    if(clicks === 5){
                        iconAnimation = 0
                    }
                }}
            >
        {/if}
    {/if}
    {#if specialDay === 'anniversary'}
        {#if clicks < 5}
            <img src="./birthday.png" alt="birthday" class="absolute logo-top"
                style:top={(-28 + iconAnimation).toFixed(0) + 'px'}
                style:right="-30px"
            >
        {/if}
    {/if}
    {#if specialDay === 'newYear'}
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <img src="./sun.webp" alt="sun" class="absolute -z-10"
            style:top="-50px"
            style:right="0px"
            onclick={onClick}
        >
    {/if}
</h2>

{#if specialDay === 'anniversary'}
    <h1>
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <span class="text-2xl font-extralight italic text-amber-400 hover:text-amber-600 cursor-pointer transition" role="button" tabindex="-1" onclick={() => {
            openURL('https://risuai.net')
        }}>Happy {
            new Date().getFullYear() - 2023
        }{getNumberPostfix(new Date().getFullYear() - 2023)} Anniversary!</span>
    </h1>
{/if}
{#if clicks >= 5}
    <div class="bg-black w-full p-3 mt-4 mb-4 rounded-md max-w-2xl" id="minigame-div">
        <span class="font-semibold text-lg">Score: {score}</span><br>
        <span class="font-semibold text-lg">Time: {time.toFixed(0)}</span>
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <img src="./santa.png" alt="santa"
            style:margin-left={iconAnimation + 'px'}
            class:grayscale={!miniGameStart}
            onclick={() => {
                const miniGameDiv = document.getElementById('minigame-div')
                if (!miniGameDiv) return
                const max = miniGameDiv.clientWidth - 70
                iconAnimation = Math.random() * max
                if(!miniGameStart){
                    if(time === 0){
                        time = 20
                        iconAnimation = 0
                        return
                    }
                    time = 20
                    score = 1
                    miniGameStart = true
                    const timer = setInterval(() => {
                        time -= 1
                        if(time <= 0){
                            miniGameStart = false
                            clearInterval(timer)
                        }
                    }, 700)
                }
                else{
                    score++
                }
            }}
        >
    </div>
{/if}